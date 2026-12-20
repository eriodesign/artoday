package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/httpx"
	"creator-backend/internal/linkimport"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

// videoFetchPolicy controls outbound video downloads (replaced in tests for loopback httptest).
var videoFetchPolicy = linkimport.Policy{}

var reAnyHTTPURL = regexp.MustCompile(`https?://[^\s<>'"\)\]\},，。！？；、：”“【】（）《》]+`)

type importedVideoMeta struct {
	SourceURL      string          `json:"source_url,omitempty"`
	SourceKey      string          `json:"source_key,omitempty"`
	SourceAlias    string          `json:"source_alias,omitempty"`
	Duration       float64         `json:"duration_s,omitempty"`
	TranscriptCues []transcriptCue `json:"transcript_cues,omitempty"`
	TrimmedFrom    string          `json:"trimmed_from,omitempty"`
	Start          float64         `json:"start_s,omitempty"`
	Platform       string          `json:"platform,omitempty"`
	Title          string          `json:"title,omitempty"`
	Author         string          `json:"author,omitempty"`
	Transcript     string          `json:"transcript,omitempty"`
	PosterURL      string          `json:"poster_url,omitempty"`
	Stats          map[string]any  `json:"stats,omitempty"`
}

// ImportVideoLink handles POST /api/import/video-link {url?, text?, project_id?}.
// Calls Suanxi's deployed Data Sources API (POST /v1/data/query) to fetch Douyin / TikTok /
// Instagram video metadata + native captions, downloads the video safely,
// extracts a poster frame, and persists it into Storage + ai_assets.
func (a *App) ImportVideoLink(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		URL       string   `json:"url"`
		Text      string   `json:"text"`
		ProjectID pubid.ID `json:"project_id"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "请求格式不正确", http.StatusBadRequest, map[string]any{"error": "invalid_json"})
		return
	}
	w, progress := startVideoImport(w, r)
	progress.stage("parse")
	if body.ProjectID > 0 && a.DB != nil && !a.ownsProject(r, body.ProjectID.Int64(), uid) {
		httpx.Error(w, "项目不存在", http.StatusNotFound, map[string]any{"error": "project_not_found"})
		return
	}

	rawURL := extractFirstURL(firstNonEmptyHandler(body.URL, body.Text))
	if rawURL == "" {
		httpx.Error(w, "请粘贴抖音、TikTok、Instagram Reels 或视频直链", http.StatusBadRequest, map[string]any{"error": "invalid_video_url"})
		return
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Hostname() == "" || parsed.User != nil {
		httpx.Error(w, "视频链接格式不正确，请粘贴完整的 https:// 链接", http.StatusBadRequest, map[string]any{"error": "invalid_video_url"})
		return
	}
	platform := detectVideoPlatform(parsed.Hostname())
	isDirectVideo := false
	if platform == "" {
		lowerPath := strings.ToLower(parsed.Path)
		if strings.HasSuffix(lowerPath, ".mp4") || strings.HasSuffix(lowerPath, ".mov") || strings.HasSuffix(lowerPath, ".webm") || strings.HasSuffix(lowerPath, ".m4v") {
			platform = "direct"
			isDirectVideo = true
		}
	}
	if platform == "" {
		httpx.Error(w, "请粘贴抖音、TikTok、Instagram Reels 或视频直链", http.StatusUnprocessableEntity, map[string]any{"error": "unsupported_video_platform"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()

	progress.stage("lookup")
	// 1. Reuse already-imported video for the same user + canonical link (0 extra scrape cost).
	rawURL, sourceKey := canonicalVideoLink(parsed, platform)
	var sourceAlias string
	if cached, ok := a.findCachedVideoImport(ctx, uid, sourceKey); ok {
		progress.stage("cached")
		httpx.OK(w, cached)
		return
	}

	if platform == "youtube" {
		httpx.Error(w, "YouTube 链接暂不支持直接导入，请上传本地视频。本次未扣费。", http.StatusUnprocessableEntity, map[string]any{"error": "youtube_upload_fallback"})
		return
	}
	if a.Storage == nil {
		httpx.Error(w, "保存参考视频失败，请稍后重试", http.StatusServiceUnavailable)
		return
	}

	var extracted scrapedVideoInfo
	var apiKey string
	var totalCostUSD float64
	var dataHold billing.Hold
	dataDone := false
	videoSource, transcriptSource := suanxiSourcesForPlatform(platform)
	if isDirectVideo {
		baseName := strings.TrimSuffix(filepath.Base(parsed.Path), filepath.Ext(parsed.Path))
		extracted = scrapedVideoInfo{
			VideoCandidates: []string{rawURL},
			Title:           firstNonEmptyHandler(baseName, "参考视频"),
		}
	} else {
		if a.RustAI == nil {
			httpx.Error(w, "算力引擎未配置，无法解析视频链接", http.StatusServiceUnavailable, map[string]any{"error": "engine_unavailable"})
			return
		}
		if a.Executor != nil {
			apiKey = a.Executor.ResolveRustAIKey(ctx, uid)
		}
		if strings.TrimSpace(apiKey) == "" && strings.TrimSpace(a.RustAI.DefaultKey) == "" {
			httpx.Error(w, "平台引擎密钥未就绪，请先联系管理员或改用「上传本地视频」", http.StatusServiceUnavailable, map[string]any{"error": "missing_engine_key"})
			return
		}

		// Reserve the maximum for the video and optional transcript before either paid call.
		const capMicro int64 = 10000
		if a.Billing.Enabled() {
			ceiling := capMicro
			if transcriptSource != "" {
				ceiling += capMicro
			}
			ref := billing.Ref{Type: "data_query", Key: fmt.Sprintf("import_%d", time.Now().UnixNano()), Label: "解析爆款视频链接"}
			h, e := a.Billing.Reserve(ctx, uid, ref, a.Billing.ToCredits(float64(ceiling)/1e6))
			if e != nil {
				if !creditErr(w, e, nil) {
					httpx.Error(w, "无法预留积分", 503)
				}
				return
			}
			dataHold = h
			ctx = billing.WithHold(ctx, h)
			defer func() {
				if !dataDone {
					_, _ = a.Billing.Finish(context.WithoutCancel(ctx), uid, h, 0, false, nil)
				}
			}()
		}
		// 2. Don't pay for a transcript until the footage is usable.
		progress.stage("resolve")
		vidRes, vidErr := a.RustAI.DataQuery(ctx, apiKey, videoSource, map[string]any{"url": rawURL}, capMicro)
		if vidErr != nil {
			log.Printf("[video-import] %s: %v", videoSource, vidErr)
			httpx.Error(w, friendlyVideoParseError(vidErr, platform), http.StatusBadGateway, map[string]any{"error": "video_parse_failed"})
			return
		}
		if platform == "douyin" {
			if vidRes.CostMicro < 1000 || vidRes.CostMicro > capMicro || math.Abs(vidRes.CostUSD*1e6-float64(vidRes.CostMicro)) > 1e-6 {
				httpx.Error(w, "抖音解析费用异常，请上传本地视频。本次未扣费。", 502, map[string]any{"error": "unexpected_import_charge"})
				return
			}
			if strFieldMap(vidRes.Data, "kind") == "images" {
				httpx.Error(w, "这是抖音图文作品，请使用视频分享链接或上传本地视频。本次未扣费。", 422, map[string]any{"error": "douyin_photo_post"})
				return
			}
			if id := strFieldMap(vidRes.Data, "aweme_id"); douyinID.MatchString(id) {
				canonical := "douyin:" + id
				// Keep the stripped short link so identical pastes need no new lookup.
				if strings.HasPrefix(sourceKey, "https://v.douyin.com/") {
					sourceAlias = sourceKey
				}
				if canonical != sourceKey {
					if cached, ok := a.findCachedVideoImport(ctx, uid, canonical); ok {
						progress.stage("cached")
						httpx.OK(w, cached)
						return
					}
				}
				rawURL = "https://www.douyin.com/video/" + id
				sourceKey = canonical
			}
		}
		totalCostUSD = vidRes.CostUSD
		extracted = extractScrapedVideo(platform, vidRes.Data, nil)
	}
	const unavailable = "未获取到可用的视频，请上传本地视频。本次未扣费。"
	if len(extracted.VideoCandidates) == 0 {
		httpx.Error(w, unavailable, http.StatusUnprocessableEntity, map[string]any{"error": "no_direct_video_stream"})
		return
	}

	// 3. Download to a bounded, temporary file and probe before publishing.
	video, err := downloadSafeVideo(ctx, extracted.VideoCandidates, platform, progress)
	if err != nil {
		log.Printf("[video-import] download failed (%s): %T", platform, err)
		httpx.Error(w, unavailable, http.StatusBadGateway, map[string]any{"error": "video_download_failed"})
		return
	}
	defer os.Remove(video.path)
	fileTitle := sanitizeVideoFilename(firstNonEmptyHandler(extracted.Title, platform+"_video")) + filepath.Ext(video.path)
	progress.stage("store")
	sf, err := a.Storage.SaveVideoFile(ctx, video.path, "imports", fileTitle)
	if err != nil {
		httpx.Error(w, "保存参考视频失败，请稍后重试", http.StatusInternalServerError, map[string]any{"error": "video_save_failed"})
		return
	}
	width, height, duration := video.Width, video.Height, video.Duration
	if duration <= 0 {
		duration = extracted.DurationSec
	}
	progress.stage("poster")
	posterURL := ""
	if videoanalysis.Available() {
		posterURL, _ = a.extractPoster(ctx, video.path)
	}
	if posterURL == "" && extracted.PosterURL != "" {
		if psf, perr := a.downloadSafePoster(ctx, extracted.PosterURL); perr == nil {
			posterURL = psf.URL
		}
	}

	if transcriptSource != "" && len(extracted.TranscriptCues) == 0 {
		progress.stage("captions")
		tctx, tcancel := context.WithTimeout(ctx, 20*time.Second)
		defer tcancel()
		if tr, err := a.RustAI.DataQuery(tctx, apiKey, transcriptSource, map[string]any{"url": rawURL}, 10000); err == nil {
			totalCostUSD += tr.CostUSD
			extracted.readTranscript(tr.Data)
		}
	}
	progress.stage("register")
	meta := importedVideoMeta{
		SourceURL:      rawURL,
		SourceKey:      sourceKey,
		SourceAlias:    sourceAlias,
		Duration:       duration,
		TranscriptCues: clipTranscriptCues(extracted.TranscriptCues, 0, duration),
		Platform:       platform,
		Title:          truncateRunes(extracted.Title, 200),
		Author:         truncateRunes(extracted.Author, 80),
		Transcript:     truncateRunes(extracted.Transcript, 4000),
		PosterURL:      posterURL,
		Stats:          extracted.Stats,
	}
	if len(extracted.TranscriptCues) > 0 {
		meta.Transcript = transcriptFromCues(meta.TranscriptCues)
	}
	metaBytes, _ := json.Marshal(meta)

	var pid any
	if body.ProjectID > 0 {
		pid = body.ProjectID.Int64()
	}
	var durCol any
	if duration > 0 {
		durCol = int(math.Round(duration))
	}
	var assetID pubid.ID
	if a.DB != nil {
		res, err := a.DB.ExecContext(ctx,
			`INSERT INTO ai_assets (user_id, project_id, type, source, filename, original_filename, mime_type, file_size, width, height, duration, url, metadata_json)
			 VALUES (?, ?, 'video', 'external', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			uid, pid, sf.Filename, sf.OriginalFilename, sf.MimeType, sf.FileSize, width, height, durCol, sf.URL, string(metaBytes),
		)
		if err != nil {
			log.Printf("[video-import] insert asset: %v", err)
			a.Storage.DeleteByURL(sf.URL)
			httpx.Error(w, "保存参考视频记录失败", http.StatusInternalServerError, map[string]any{"error": "db_insert_failed"})
			return
		}
		aid, _ := res.LastInsertId()
		assetID = pubid.ID(aid)
	}

	// Settle only after the reference has been stored and is available for use.
	if dataHold.ID > 0 {
		dataDone = true
		_, e := a.Billing.Finish(context.WithoutCancel(ctx), uid, dataHold, a.Billing.ToCredits(totalCostUSD), true, &billing.Usage{
			Kind: "llm", Label: "解析爆款视频链接", Details: map[string]any{"source": videoSource, "cost_usd": totalCostUSD}})
		if e != nil {
			log.Printf("[billing] import settlement: %v", e)
			httpx.Error(w, "任务已完成，积分结算待核对", 503)
			return
		}
	}
	httpx.OK(w, map[string]any{
		"id":              assetID,
		"asset_id":        assetID,
		"url":             sf.URL,
		"poster_url":      posterURL,
		"width":           width,
		"height":          height,
		"duration":        duration,
		"name":            sf.OriginalFilename,
		"platform":        platform,
		"title":           meta.Title,
		"author":          meta.Author,
		"transcript":      meta.Transcript,
		"transcript_cues": meta.TranscriptCues,
		"source_url":      rawURL,
		"stats":           meta.Stats,
		"cached":          false,
	})
}

// TrimVideo handles POST /api/video/trim {video_url?, url?, asset_id?, project_id?, start_s?, start_sec?, duration_s?, end_s?, end_sec?}.
// FFmpeg trimming is free. Captions stay relative to the selected interval.
func (a *App) TrimVideo(w http.ResponseWriter, r *http.Request) {
	if !videoanalysis.Available() {
		httpx.Error(w, "视频裁切依赖 ffmpeg/ffprobe，当前环境不可用", http.StatusServiceUnavailable)
		return
	}
	var body struct {
		VideoURL  string   `json:"video_url"`
		URL       string   `json:"url"`
		AssetID   pubid.ID `json:"asset_id"`
		ProjectID pubid.ID `json:"project_id"`
		StartS    *float64 `json:"start_s"`
		StartSec  *float64 `json:"start_sec"`
		DurationS *float64 `json:"duration_s"`
		EndS      *float64 `json:"end_s"`
		EndSec    *float64 `json:"end_sec"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "请求格式不正确", http.StatusBadRequest)
		return
	}
	videoURL := firstNonEmptyHandler(body.VideoURL, body.URL)
	var startVal float64
	if body.StartS != nil {
		startVal = *body.StartS
	} else if body.StartSec != nil {
		startVal = *body.StartSec
	}
	if startVal < 0 || math.IsNaN(startVal) || math.IsInf(startVal, 0) {
		startVal = 0
	}
	var durVal float64
	if body.DurationS != nil {
		durVal = *body.DurationS
	} else if body.EndSec != nil && *body.EndSec > startVal {
		durVal = *body.EndSec - startVal
	} else if body.EndS != nil && *body.EndS > startVal {
		durVal = *body.EndS - startVal
	}
	if durVal <= 0 || math.IsNaN(durVal) || math.IsInf(durVal, 0) {
		durVal = 10
	}
	if durVal < 1 {
		durVal = 1
	}
	if durVal > 60 {
		httpx.Error(w, "单次最多裁剪 60 秒，请缩短片段或使用完整视频。", http.StatusUnprocessableEntity)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 180*time.Second)
	defer cancel()

	uid := httpx.UserID(r)
	if body.ProjectID > 0 && a.DB != nil && !a.ownsProject(r, body.ProjectID.Int64(), uid) {
		if _, role := a.projectMember(r, body.ProjectID.Int64(), uid); role == "" {
			httpx.Error(w, "项目不存在", http.StatusNotFound)
			return
		}
	}
	srcPath, err := a.resolveOwnedVideo(ctx, r, uid, body.ProjectID.Int64(), videoURL, body.AssetID)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	info, err := videoanalysis.Probe(ctx, srcPath)
	if err != nil {
		httpx.Error(w, "无法读取视频信息："+err.Error(), http.StatusBadRequest)
		return
	}
	start := startVal
	if info.Duration > 0 && start >= info.Duration {
		start = math.Max(0, info.Duration-durVal)
	}
	dur := durVal
	if info.Duration > 0 && start+dur > info.Duration {
		dur = info.Duration - start
	}

	tmpDir, err := os.MkdirTemp("", "artoday-trim-*")
	if err != nil {
		httpx.Error(w, "无法创建临时目录", http.StatusInternalServerError)
		return
	}
	defer os.RemoveAll(tmpDir)
	outPath := filepath.Join(tmpDir, "clip.mp4")

	// Fast H.264 re-encode guarantees frame-accurate cut points and non-fragmented MP4.
	args := []string{
		"-v", "error", "-nostdin", "-y",
		"-ss", fmt.Sprintf("%.3f", start),
		"-i", srcPath,
		"-t", fmt.Sprintf("%.3f", dur),
		"-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
		"-c:a", "aac", "-b:a", "128k",
		"-movflags", "+faststart",
		outPath,
	}
	if out, err := exec.CommandContext(ctx, "ffmpeg", args...).CombinedOutput(); err != nil {
		log.Printf("[video-trim] ffmpeg failed: %v %s", err, strings.TrimSpace(string(out)))
		httpx.Error(w, "视频片段裁切失败，请重试", http.StatusInternalServerError)
		return
	}

	clipName := fmt.Sprintf("clip_%ds_%ds.mp4", int(math.Round(start)), int(math.Round(start+dur)))
	sf, err := a.Storage.SaveVideoFile(ctx, outPath, "uploads", clipName)
	if err != nil {
		httpx.Error(w, "保存裁切片段失败", http.StatusInternalServerError)
		return
	}

	outInfo, _ := videoanalysis.Probe(ctx, outPath)
	wOut, hOut := info.Width, info.Height
	durOut := dur
	if outInfo.Width > 0 {
		wOut = outInfo.Width
	}
	if outInfo.Height > 0 {
		hOut = outInfo.Height
	}
	if outInfo.Duration > 0 {
		durOut = outInfo.Duration
	}
	posterURL, _ := a.extractPoster(ctx, outPath)

	var pid any
	if body.ProjectID > 0 {
		pid = body.ProjectID.Int64()
	}
	var assetID pubid.ID
	meta := importedVideoMeta{PosterURL: posterURL, Duration: durOut, Start: start, TrimmedFrom: videoURL}
	if a.DB != nil {
		// A community or shared clip can be playable without granting access
		// to the uploader's private metadata. Only inherit the caller's own.
		var raw sql.NullString
		var sourceURL string
		cleanURL, _, _ := strings.Cut(videoURL, "?")
		cleanURL, _, _ = strings.Cut(cleanURL, "#")
		err := a.DB.QueryRowContext(ctx,
			`SELECT url,metadata_json FROM ai_assets WHERE user_id=? AND type='video'
			 AND (BINARY url=? OR (?='' AND id=?)) ORDER BY id DESC LIMIT 1`,
			uid, cleanURL, cleanURL, body.AssetID.Int64()).Scan(&sourceURL, &raw)
		var src importedVideoMeta
		if err == nil && raw.Valid && json.Unmarshal([]byte(raw.String), &src) == nil {
			meta.TrimmedFrom = sourceURL
			meta.SourceURL, meta.Author, meta.Platform = src.SourceURL, src.Author, src.Platform
			meta.TranscriptCues = clipTranscriptCues(src.TranscriptCues, start, start+min(dur, durOut))
			meta.Transcript = transcriptFromCues(meta.TranscriptCues)
		}
		metaBytes, _ := json.Marshal(meta)
		res, err := a.DB.ExecContext(ctx,
			`INSERT INTO ai_assets (user_id, project_id, type, source, filename, original_filename, mime_type, file_size, width, height, duration, url, metadata_json)
			 VALUES (?, ?, 'video', 'upload', ?, ?, 'video/mp4', ?, ?, ?, ?, ?, ?)`,
			uid, pid, sf.Filename, sf.OriginalFilename, sf.FileSize, wOut, hOut, int(math.Round(durOut)), sf.URL, string(metaBytes),
		)
		if err != nil {
			a.Storage.DeleteByURL(sf.URL)
			httpx.Error(w, "保存参考视频记录失败", http.StatusInternalServerError)
			return
		}
		aid, _ := res.LastInsertId()
		assetID = pubid.ID(aid)
	}

	startRounded := math.Round(start*1000) / 1000
	endRounded := math.Round((start+dur)*1000) / 1000
	httpx.OK(w, map[string]any{
		"id":              assetID,
		"asset_id":        assetID,
		"url":             sf.URL,
		"poster_url":      posterURL,
		"width":           wOut,
		"height":          hOut,
		"duration":        durOut,
		"transcript":      meta.Transcript,
		"transcript_cues": meta.TranscriptCues,
		"start_s":         startRounded,
		"end_s":           endRounded,
		"start_sec":       startRounded,
		"end_sec":         endRounded,
		"name":            sf.OriginalFilename,
	})
}

func (a *App) extractPoster(ctx context.Context, videoPath string) (string, error) {
	if a.Storage == nil {
		return "", errors.New("no storage")
	}
	tmpDir, err := os.MkdirTemp("", "artoday-poster-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmpDir)
	jpgPath := filepath.Join(tmpDir, "poster.jpg")
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-y", "-ss", "0.2", "-i", videoPath, "-vframes", "1", "-q:v", "4", jpgPath)
	if err := cmd.Run(); err != nil {
		cmd = exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-y", "-i", videoPath, "-vframes", "1", "-q:v", "4", jpgPath)
		if err := cmd.Run(); err != nil {
			return "", err
		}
	}
	data, err := os.ReadFile(jpgPath)
	if err != nil || len(data) == 0 {
		return "", errors.New("empty poster")
	}
	sf, err := a.Storage.SaveBytes(data, "jpg", "image/jpeg", "poster.jpg", "imports")
	if err != nil {
		return "", err
	}
	return sf.URL, nil
}

func (a *App) downloadSafePoster(ctx context.Context, rawURL string) (*storage.StoredFile, error) {
	if a.Storage == nil {
		return nil, errors.New("no storage")
	}
	client := videoFetchPolicy.SafeClient(15 * time.Second)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("poster status %d", resp.StatusCode)
	}
	const maxPosterBytes = 5 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxPosterBytes+1))
	if err != nil || len(data) == 0 || len(data) > maxPosterBytes {
		return nil, errors.New("invalid poster size")
	}
	mime := http.DetectContentType(data)
	ext := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}[mime]
	if ext == "" {
		return nil, errors.New("invalid poster type")
	}
	return a.Storage.SaveBytes(data, ext, mime, "poster."+ext, "imports")
}

func (a *App) findCachedVideoImport(ctx context.Context, uid int64, sourceKey string) (map[string]any, bool) {
	if a.DB == nil || uid <= 0 || sourceKey == "" {
		return nil, false
	}
	rows, err := a.DB.QueryContext(ctx,
		`SELECT id, url, original_filename, width, height, duration, metadata_json
		 FROM ai_assets
		 WHERE user_id=? AND type='video' AND source='external' AND hidden=0 AND metadata_json IS NOT NULL
		   AND (BINARY JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.source_key')) = ?
		        OR (? AND BINARY JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.source_alias')) = ?)
		        OR JSON_EXTRACT(metadata_json, '$.source_key') IS NULL)
		 ORDER BY id DESC`, uid, sourceKey, strings.HasPrefix(sourceKey, "https://v.douyin.com/"), sourceKey)
	if err != nil {
		return nil, false
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var u string
		var orig, rawMeta sql.NullString
		var w, h, dur sql.NullInt64
		if rows.Scan(&id, &u, &orig, &w, &h, &dur, &rawMeta) != nil || !rawMeta.Valid {
			continue
		}
		var meta importedVideoMeta
		if json.Unmarshal([]byte(rawMeta.String), &meta) != nil {
			continue
		}
		// Legacy assets predate source_key and may include tracking parameters.
		if meta.SourceKey == "" {
			parsed, err := url.Parse(meta.SourceURL)
			if err != nil || parsed.Hostname() == "" {
				continue
			}
			meta.SourceURL, meta.SourceKey = canonicalVideoLink(parsed, detectVideoPlatform(parsed.Hostname()))
		}
		if meta.SourceKey != sourceKey && meta.SourceAlias != sourceKey {
			continue
		}
		duration := meta.Duration
		if duration <= 0 {
			duration = float64(dur.Int64)
		}
		return map[string]any{
			"id":              pubid.Of(id),
			"asset_id":        pubid.Of(id),
			"url":             u,
			"poster_url":      meta.PosterURL,
			"width":           w.Int64,
			"height":          h.Int64,
			"duration":        duration,
			"name":            orig.String,
			"platform":        meta.Platform,
			"title":           meta.Title,
			"author":          meta.Author,
			"transcript":      meta.Transcript,
			"transcript_cues": meta.TranscriptCues,
			"source_url":      meta.SourceURL,
			"stats":           meta.Stats,
			"cached":          true,
		}, true
	}
	return nil, false
}

func extractFirstURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	m := reAnyHTTPURL.FindString(raw)
	return strings.TrimRight(m, ".,;!?")
}

func detectVideoPlatform(host string) string {
	h := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	switch {
	case h == "tiktok.com" || strings.HasSuffix(h, ".tiktok.com") || h == "tiktokshop.com" || strings.HasSuffix(h, ".tiktokshop.com"):
		return "tiktok"
	case h == "instagram.com" || strings.HasSuffix(h, ".instagram.com") || h == "instagr.am" || strings.HasSuffix(h, ".instagr.am"):
		return "instagram"
	case h == "youtube.com" || strings.HasSuffix(h, ".youtube.com") || h == "youtu.be" || strings.HasSuffix(h, ".youtu.be"):
		return "youtube"
	case h == "douyin.com" || strings.HasSuffix(h, ".douyin.com") || h == "iesdouyin.com" || strings.HasSuffix(h, ".iesdouyin.com"):
		return "douyin"
	default:
		return ""
	}
}

func suanxiSourcesForPlatform(platform string) (videoSource, transcriptSource string) {
	switch platform {
	case "douyin":
		return "douyin.video", ""
	case "tiktok":
		return "tiktok.video", "tiktok.transcript"
	case "instagram":
		return "instagram.post", "instagram.transcript"
	default:
		return "", ""
	}
}

type scrapedVideoInfo struct {
	VideoCandidates []string
	PosterURL       string
	Title           string
	Author          string
	Transcript      string
	TranscriptCues  []transcriptCue
	DurationSec     float64
	Stats           map[string]any
}

func extractScrapedVideo(platform string, data map[string]any, trans *rustai.DataQueryResult) scrapedVideoInfo {
	var out scrapedVideoInfo
	seen := map[string]bool{}
	addVideo := func(u string) {
		u = strings.TrimSpace(u)
		if (strings.HasPrefix(u, "https://") || strings.HasPrefix(u, "http://")) && !seen[u] {
			seen[u] = true
			out.VideoCandidates = append(out.VideoCandidates, u)
		}
	}
	addList := func(raw any) {
		arr, ok := raw.([]any)
		if !ok {
			return
		}
		for _, item := range arr {
			if s, ok := item.(string); ok {
				addVideo(s)
			}
		}
	}

	switch platform {
	case "tiktok", "douyin":
		detail := mapField(data, "aweme_detail")
		if detail == nil {
			detail = data
		}
		out.Title = firstNonEmptyHandler(strFieldMap(detail, "desc"), strFieldMap(detail, "title"))
		if author := mapField(detail, "author"); author != nil {
			out.Author = firstNonEmptyHandler(strFieldMap(author, "nickname"), strFieldMap(author, "unique_id"))
		}
		if stats := mapField(detail, "statistics"); stats != nil {
			out.Stats = map[string]any{
				"plays":    numFieldMap(stats, "play_count"),
				"likes":    numFieldMap(stats, "digg_count"),
				"comments": numFieldMap(stats, "comment_count"),
				"shares":   numFieldMap(stats, "share_count"),
			}
		}
		if vid := mapField(detail, "video"); vid != nil {
			if d := numFieldMap(vid, "duration"); d > 0 {
				out.DurationSec = d / 1000
			}
			// Prefer watermark-free play_addr / bit_rate streams before download_addr.
			if pa := mapField(vid, "play_addr"); pa != nil {
				addList(pa["url_list"])
			}
			if br, ok := vid["bit_rate"].([]any); ok {
				for _, item := range br {
					if bm, ok := item.(map[string]any); ok {
						if pa := mapField(bm, "play_addr"); pa != nil {
							addList(pa["url_list"])
						}
					}
				}
			}
			if da := mapField(vid, "download_addr"); da != nil {
				addList(da["url_list"])
			}
			for _, ck := range []string{"origin_cover", "cover", "dynamic_cover"} {
				if cm := mapField(vid, ck); cm != nil {
					if arr, ok := cm["url_list"].([]any); ok && len(arr) > 0 {
						if s, ok := arr[0].(string); ok && strings.HasPrefix(s, "http") {
							out.PosterURL = s
							break
						}
					}
				}
			}
		}
		for _, k := range []string{"video_url", "play", "hdplay", "wmplay"} {
			addVideo(strFieldMap(detail, k))
		}
	case "instagram":
		post := mapField(data, "post")
		if post == nil {
			post = mapField(data, "xdt_shortcode_media")
		}
		if post == nil {
			post = data
		}
		addVideo(strFieldMap(post, "video_url"))
		if vv, ok := post["video_versions"].([]any); ok {
			for _, item := range vv {
				if vm, ok := item.(map[string]any); ok {
					addVideo(strFieldMap(vm, "url"))
				}
			}
		}
		out.PosterURL = firstNonEmptyHandler(strFieldMap(post, "display_url"), strFieldMap(post, "thumbnail_src"))
		if capMap := mapField(post, "caption"); capMap != nil {
			out.Title = strFieldMap(capMap, "text")
		}
		if out.Title == "" {
			out.Title = firstNonEmptyHandler(strFieldMap(post, "title"), strFieldMap(post, "text"))
		}
		if owner := mapField(post, "owner"); owner != nil {
			out.Author = firstNonEmptyHandler(strFieldMap(owner, "username"), strFieldMap(owner, "full_name"))
		} else if user := mapField(post, "user"); user != nil {
			out.Author = firstNonEmptyHandler(strFieldMap(user, "username"), strFieldMap(user, "full_name"))
		}
		if d := numFieldMap(post, "video_duration"); d > 0 {
			out.DurationSec = d
		}
		out.Stats = map[string]any{
			"plays": numFieldMap(post, "video_view_count"),
			"likes": numFieldMap(post, "like_count"),
		}
	}

	out.readTranscript(data)
	if trans != nil {
		out.readTranscript(trans.Data)
	}
	return out
}

func friendlyVideoParseError(err error, platform string) string {
	if platform == "douyin" {
		var ge *rustai.GatewayError
		if errors.As(err, &ge) && ge.Status == 429 {
			return "解析服务繁忙，请稍后重试或改用「上传本地视频」"
		}
		return "无法读取抖音公开作品，请检查分享链接或上传本地视频。本次未扣费。"
	}
	var gw *rustai.GatewayError
	if errors.As(err, &gw) {
		switch gw.Status {
		case 404:
			return "未找到该公开视频（可能已删除、设为私密或链接失效）"
		case 400, 422:
			return "视频链接无法识别，请确认粘贴的是完整的公开视频链接"
		case 429:
			return "解析服务繁忙，请稍后重试或改用「上传本地视频」"
		case 402:
			return "平台数据源余额不足，请联系管理员或改用「上传本地视频」"
		}
		if gw.Message != "" {
			return gw.Message
		}
	}
	return fmt.Sprintf("解析 %s 视频失败，请检查链接或改用「上传本地视频」", platform)
}

func sanitizeVideoFilename(s string) string {
	s = strings.TrimSpace(s)
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' || (r >= 0x4e00 && r <= 0x9fff) {
			b.WriteRune(r)
		} else if r == ' ' {
			b.WriteByte('_')
		}
		if b.Len() >= 48 {
			break
		}
	}
	out := strings.Trim(b.String(), "_-")
	if out == "" {
		return "reference_video"
	}
	return out
}

func firstNonEmptyHandler(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func mapField(m map[string]any, k string) map[string]any {
	if m == nil {
		return nil
	}
	v, _ := m[k].(map[string]any)
	return v
}

func strFieldMap(m map[string]any, k string) string {
	if m == nil {
		return ""
	}
	s, _ := m[k].(string)
	return strings.TrimSpace(s)
}

func numFieldMap(m map[string]any, k string) float64 {
	if m == nil {
		return 0
	}
	switch v := m[k].(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case int64:
		return float64(v)
	case string:
		f, _ := strconv.ParseFloat(v, 64)
		return f
	}
	return 0
}
