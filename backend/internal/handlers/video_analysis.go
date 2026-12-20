package handlers

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/httpx"
	"creator-backend/internal/motiontemplates"
	"creator-backend/internal/pubid"
	"creator-backend/internal/videoanalysis"
)

func (a *App) resolveOwnedVideo(ctx context.Context, r *http.Request, uid, projectID int64, rawURL string, assetID pubid.ID) (string, error) {
	if a.Storage == nil {
		return "", errors.New("存储服务不可用")
	}
	u := strings.TrimSpace(rawURL)
	if idx := strings.IndexAny(u, "?#"); idx >= 0 {
		u = u[:idx]
	}

	canReadProject := false
	if projectID > 0 && a.DB != nil {
		if a.ownsProject(r, projectID, uid) {
			canReadProject = true
		} else if _, role := a.projectMember(r, projectID, uid); role != "" {
			canReadProject = true
		}
	}

	if u == "" && assetID > 0 && a.DB != nil {
		var found string
		var err error
		if canReadProject {
			err = a.DB.QueryRowContext(ctx,
				"SELECT url FROM ai_assets WHERE id=? AND type='video' AND (user_id=? OR project_id=?) LIMIT 1",
				assetID.Int64(), uid, projectID,
			).Scan(&found)
		} else {
			err = a.DB.QueryRowContext(ctx,
				"SELECT url FROM ai_assets WHERE id=? AND user_id=? AND type='video' LIMIT 1",
				assetID.Int64(), uid,
			).Scan(&found)
		}
		if err != nil || found == "" {
			return "", errors.New("未找到可访问的视频素材")
		}
		u = found
	}

	if !restorablePath(u) {
		return "", errors.New("仅支持分析已上传到本平台的视频素材")
	}
	if a.DB != nil {
		var one int
		var err error
		if canReadProject {
			err = a.DB.QueryRowContext(ctx,
				"SELECT 1 FROM ai_assets WHERE BINARY url=? AND type='video' AND (user_id=? OR project_id=?) LIMIT 1",
				u, uid, projectID,
			).Scan(&one)
		} else {
			err = a.DB.QueryRowContext(ctx,
				"SELECT 1 FROM ai_assets WHERE BINARY url=? AND type='video' AND user_id=? LIMIT 1",
				u, uid,
			).Scan(&one)
		}
		if err != nil {
			// Also allow non-removed public community video templates.
			if a.DB.QueryRowContext(ctx,
				"SELECT 1 FROM ai_community_assets a JOIN ai_community_posts p ON p.id=a.post_id WHERE p.removed_at IS NULL AND a.type='video' AND BINARY a.url=? LIMIT 1",
				u,
			).Scan(&one) != nil {
				return "", errors.New("只能分析本人或当前项目已保存的视频")
			}
		}
	}

	localPath, _, err := a.Storage.EnsureLocalMedia(ctx, u)
	if err != nil {
		return "", errors.New("读取视频素材失败，请确认文件存在：" + err.Error())
	}
	return localPath, nil
}

// AnalyzeVideo handles POST /api/video/analyze (0 credits, pure FFmpeg + Go).
func (a *App) AnalyzeVideo(w http.ResponseWriter, r *http.Request) {
	if !videoanalysis.Available() {
		httpx.Error(w, "视频分析依赖 ffmpeg/ffprobe，当前环境不可用", http.StatusServiceUnavailable)
		return
	}
	var body struct {
		VideoURL           string   `json:"video_url"`
		AssetID            pubid.ID `json:"asset_id"`
		ProjectID          pubid.ID `json:"project_id"`
		IncludeMotion      *bool    `json:"include_motion"`
		IncludePalette     *bool    `json:"include_palette"`
		IncludePerformance bool     `json:"include_performance"`
		MinShotSec         float64  `json:"min_shot_s"`
		CutThreshold       float64  `json:"cut_threshold"`
		MaxMotionShots     int      `json:"max_motion_shots"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "请求格式不正确", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()

	w, progress := startVideoImport(w, r)
	progress.stage("source")
	uid := httpx.UserID(r)
	path, err := a.resolveOwnedVideo(ctx, r, uid, body.ProjectID.Int64(), body.VideoURL, body.AssetID)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	includeMotion := true
	if body.IncludeMotion != nil {
		includeMotion = *body.IncludeMotion
	}
	includePalette := true
	if body.IncludePalette != nil {
		includePalette = *body.IncludePalette
	}

	var report videoanalysis.AnalysisProgress
	if progress != nil {
		var last time.Time
		var previous string
		report = func(stage string, done, total int) {
			if stage != previous || done == total || time.Since(last) >= 150*time.Millisecond {
				progress(videoImportEvent{Stage: stage, Completed: done, Total: int64(total)})
				last, previous = time.Now(), stage
			}
		}
	}
	res, err := videoanalysis.AnalyzeVideo(ctx, path, videoanalysis.AnalyzeOptions{
		Progress:           report,
		IncludeMotion:      includeMotion,
		IncludePalette:     includePalette,
		IncludePerformance: body.IncludePerformance,
		MinShotSec:         body.MinShotSec,
		CutThreshold:       body.CutThreshold,
		MaxMotionShots:     body.MaxMotionShots,
	})
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	httpx.OK(w, res)
}

// MeasureVideoCurve handles POST /api/video/measure-curve (0 credits, pure FFmpeg + Go).
func (a *App) MeasureVideoCurve(w http.ResponseWriter, r *http.Request) {
	if !videoanalysis.Available() {
		httpx.Error(w, "曲线测量依赖 ffmpeg/ffprobe，当前环境不可用", http.StatusServiceUnavailable)
		return
	}
	var body struct {
		VideoURL        string     `json:"video_url"`
		AssetID         pubid.ID   `json:"asset_id"`
		ProjectID       pubid.ID   `json:"project_id"`
		Start           float64    `json:"start"`
		Seconds         float64    `json:"seconds"`
		ROI             [4]float64 `json:"roi"`
		NormalizedROI   bool       `json:"normalized_roi"`
		BG              *[3]int    `json:"bg"`
		Threshold       int        `json:"thr"`
		CompareVideoURL string     `json:"compare_video_url"`
		CompareAssetID  pubid.ID   `json:"compare_asset_id"`
		CompareStart    *float64   `json:"compare_start"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "请求格式不正确", http.StatusBadRequest)
		return
	}
	if body.Seconds <= 0 {
		body.Seconds = 2.0
	}
	if body.ROI[2] <= 0 || body.ROI[3] <= 0 {
		body.ROI = [4]float64{0, 0, 1, 1}
		body.NormalizedROI = true
	}

	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()

	uid := httpx.UserID(r)
	path, err := a.resolveOwnedVideo(ctx, r, uid, body.ProjectID.Int64(), body.VideoURL, body.AssetID)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	info, err := videoanalysis.Probe(ctx, path)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	opts := videoanalysis.CurveOptions{
		NormalizedROI: body.NormalizedROI,
		BG:            body.BG,
		Threshold:     body.Threshold,
	}
	curve, err := videoanalysis.MeasureCurve(ctx, path, info, body.Start, body.Seconds, body.ROI, opts)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	resp := map[string]any{
		"curve": curve,
		"video": info,
	}
	if strings.TrimSpace(body.CompareVideoURL) != "" || body.CompareAssetID > 0 {
		cmpPath, cerr := a.resolveOwnedVideo(ctx, r, uid, body.ProjectID.Int64(), body.CompareVideoURL, body.CompareAssetID)
		if cerr != nil {
			httpx.Error(w, "对比视频不可访问: "+cerr.Error(), http.StatusBadRequest)
			return
		}
		cmpInfo, cerr := videoanalysis.Probe(ctx, cmpPath)
		if cerr != nil {
			httpx.Error(w, cerr.Error(), http.StatusBadRequest)
			return
		}
		cmpStart := body.Start
		if body.CompareStart != nil {
			cmpStart = *body.CompareStart
		}
		cmpCurve, cerr := videoanalysis.MeasureCurve(ctx, cmpPath, cmpInfo, cmpStart, body.Seconds, body.ROI, opts)
		if cerr != nil {
			httpx.Error(w, cerr.Error(), http.StatusBadRequest)
			return
		}
		resp["compare_curve"] = cmpCurve
		resp["comparison"] = videoanalysis.CompareCurves(curve, cmpCurve)
	}
	httpx.OK(w, resp)
}

// ListMotionTemplates handles GET /api/motion-templates.
func (a *App) ListMotionTemplates(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	cat := r.URL.Query().Get("category")
	tag := r.URL.Query().Get("tag")
	offset := httpx.QueryInt(r, "offset", 0)
	limit := httpx.QueryInt(r, "limit", 30)
	w.Header().Set("Cache-Control", "public, max-age=3600")
	httpx.OK(w, motiontemplates.Search(q, cat, tag, offset, limit))
}

// GetMotionTemplate handles GET /api/motion-templates/{id}.
func (a *App) GetMotionTemplate(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tpl, ok := motiontemplates.Get(id)
	if !ok {
		httpx.Error(w, "未找到该动效模板", http.StatusNotFound)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=3600")
	httpx.OK(w, tpl)
}

// GetMotionRules handles GET /api/motion-rules.
func (a *App) GetMotionRules(w http.ResponseWriter, r *http.Request) {
	topic := r.URL.Query().Get("topic")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	httpx.OK(w, motiontemplates.Rules(topic))
}
