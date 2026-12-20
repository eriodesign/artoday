package handlers

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/httpx"
	"creator-backend/internal/linkimport"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

func TestDouyinShareCopy(t *testing.T) {
	const link = "https://v.douyin.com/jwcqWyrn_3I/"
	for _, text := range []string{
		"5.35 复制打开抖音，看看【创作者的作品】# AI武侠持剑打斗 # 抖音ai创作 # 小女侠... " + link + " 01/27 Q@x.FU WmQ:/ :1pm",
		"复制打开抖音\n" + link + "\n01/27",
		"抖音分享【" + link + "】复制到抖音",
	} {
		if got := extractFirstURL(text); got != link {
			t.Errorf("got %q", got)
		}
	}
}

func TestExtractScrapedVideoAndURL(t *testing.T) {
	u := extractFirstURL("Look at this viral find! https://www.tiktok.com/@demo/video/7251387037834595630?is_from_webapp=1 #tiktokmademebuyit")
	if u != "https://www.tiktok.com/@demo/video/7251387037834595630?is_from_webapp=1" {
		t.Fatalf("unexpected extracted url: %q", u)
	}
	if detectVideoPlatform("vm.tiktok.com") != "tiktok" {
		t.Fatal("expected tiktok")
	}
	if detectVideoPlatform("www.instagram.com") != "instagram" {
		t.Fatal("expected instagram")
	}
	if detectVideoPlatform("v.douyin.com") != "douyin" {
		t.Fatal("expected douyin")
	}

	info := extractScrapedVideo("tiktok", map[string]any{
		"aweme_detail": map[string]any{
			"desc": "Best portable blender",
			"author": map[string]any{
				"nickname": "shopguru",
			},
			"statistics": map[string]any{
				"play_count": 125000,
				"digg_count": 8900,
			},
			"video": map[string]any{
				"duration": 14200,
				"play_addr": map[string]any{
					"url_list": []any{"https://cdn.example.com/clean.mp4"},
				},
				"cover": map[string]any{
					"url_list": []any{"https://cdn.example.com/cover.jpg"},
				},
			},
		},
	}, &rustai.DataQueryResult{
		Data: map[string]any{
			"transcript": "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nStop carrying bulky bottles.\n\n00:00:03.000 --> 00:00:07.000\nThis folds flat in one second.",
		},
	})
	if len(info.VideoCandidates) != 1 || info.VideoCandidates[0] != "https://cdn.example.com/clean.mp4" {
		t.Fatalf("unexpected candidates: %+v", info.VideoCandidates)
	}
	if info.DurationSec != 14.2 || info.Author != "shopguru" {
		t.Fatalf("unexpected metadata: %+v", info)
	}
	if info.Transcript != "Stop carrying bulky bottles. This folds flat in one second." || len(info.TranscriptCues) != 2 {
		t.Fatalf("unexpected transcript: %q", info.Transcript)
	}

	// Instagram Reels returns "transcripts" array.
	igInfo := extractScrapedVideo("instagram", map[string]any{
		"post": map[string]any{
			"video_url":      "https://cdn.example.com/reel.mp4",
			"video_duration": 9.2,
			"caption":        map[string]any{"text": "Summer desk upgrade"},
			"owner":          map[string]any{"username": "desksetup"},
		},
	}, &rustai.DataQueryResult{
		Data: map[string]any{
			"transcripts": []any{
				map[string]any{"id": "1", "text": "Here is how I cleaned up every cable on my desk."},
			},
		},
	})
	if len(igInfo.VideoCandidates) != 1 || igInfo.Author != "desksetup" || igInfo.Transcript != "Here is how I cleaned up every cable on my desk." {
		t.Fatalf("unexpected instagram extract: %+v", igInfo)
	}
}

func TestImportVideoLinkEndToEndMockSuanxi(t *testing.T) {
	// Generate a tiny real MP4 if ffmpeg is present, else a minimal ftyp stub.
	var mp4Bytes []byte
	if _, err := exec.LookPath("ffmpeg"); err == nil {
		b, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x284:d=2:r=15", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
		if err == nil && len(b) > 0 {
			mp4Bytes = b
		}
	}
	if len(mp4Bytes) == 0 {
		mp4Bytes = []byte{0, 0, 0, 20, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0, 0, 0, 1, 'i', 's', 'o', 'm'}
	}

	mediaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(mp4Bytes)
	}))
	defer mediaSrv.Close()

	suanxiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch body["source"] {
		case "douyin.video":
			if cap, ok := body["max_cost_micro"].(float64); !ok || cap != 10000 {
				t.Error("unexpected Douyin price cap")
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"aweme_id": "6918273131559881997", "kind": "video", "desc": "Douyin sample", "transcript": "Test caption", "author": map[string]any{"nickname": "artist"},
					"video": map[string]any{"duration": 2000, "play_addr": map[string]any{"url_list": []any{mediaSrv.URL + "/clip.mp4"}}}},
				"usage": map[string]any{"cost_micro": 1000, "cost_usd": "0.001"}})
		case "tiktok.video":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"aweme_detail": map[string]any{
						"desc":   "Viral cup test",
						"author": map[string]any{"nickname": "creator"},
						"video": map[string]any{
							"duration":  2000,
							"play_addr": map[string]any{"url_list": []any{mediaSrv.URL + "/clip.mp4"}},
						},
					},
				},
				"usage": map[string]any{"cost_micro": 1500, "cost_usd": "0.0015"},
			})
		case "tiktok.transcript":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data":  map[string]any{"transcript": "WEBVTT\n\n00:00.100 --> 00:01.900\nLook how clean this cup folds."},
				"usage": map[string]any{"cost_micro": 1500, "cost_usd": "0.0015"},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer suanxiSrv.Close()

	oldPolicy := videoFetchPolicy
	videoFetchPolicy = linkimport.Policy{
		AllowIP:   func(netip.Addr) bool { return true },
		AllowPort: func(string) bool { return true },
	}
	defer func() { videoFetchPolicy = oldPolicy }()

	app := &App{
		RustAI:  rustai.NewClient(suanxiSrv.URL, "sk-test"),
		Storage: storage.New(t.TempDir(), 20*1024*1024),
	}
	reqBody := bytes.NewBufferString(`{"url":"https://www.tiktok.com/@creator/video/123456"}`)
	req := httptest.NewRequest(http.MethodPost, "/api/import/video-link", reqBody)
	req = req.WithContext(httpx.WithUserID(req.Context(), 1))
	rec := httptest.NewRecorder()
	app.ImportVideoLink(rec, req)

	t.Run("douyin", func(t *testing.T) {
		rq := httptest.NewRequest(http.MethodPost, "/api/import/video-link", strings.NewReader(`{"text":"复制分享 https://v.douyin.com/L4FJNR3/ 打开抖音"}`))
		rr := httptest.NewRecorder()
		app.ImportVideoLink(rr, rq.WithContext(httpx.WithUserID(rq.Context(), 1)))
		var env struct {
			Data map[string]any `json:"data"`
		}
		if rr.Code != http.StatusOK || json.Unmarshal(rr.Body.Bytes(), &env) != nil {
			t.Fatalf("%d %s", rr.Code, rr.Body.String())
		}
		out := env.Data
		if out["platform"] != "douyin" || out["author"] != "artist" || out["title"] != "Douyin sample" || out["source_url"] != "https://www.douyin.com/video/6918273131559881997" || out["transcript"] != "Test caption" || strFieldMap(out, "url") == "" || strFieldMap(out, "poster_url") == "" || numFieldMap(out, "duration") <= 0 {
			t.Fatalf("unexpected douyin import: %+v", out)
		}
	})
	t.Run("stream", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/import/video-link", strings.NewReader(`{"url":"https://www.tiktok.com/@creator/video/123456"}`))
		req.Header.Set("Accept", "application/x-ndjson")
		w := httptest.NewRecorder()
		app.ImportVideoLink(w, req.WithContext(httpx.WithUserID(req.Context(), 1)))
		if !w.Flushed || w.Result().Header.Get("Content-Type") != "application/x-ndjson" {
			t.Fatal("no progress stream")
		}
		lines := bytes.Split(bytes.TrimSpace(w.Body.Bytes()), []byte("\n"))
		var stages []string
		for _, line := range lines[:len(lines)-1] {
			var e videoImportEvent
			if err := json.Unmarshal(line, &e); err != nil {
				t.Fatal(err)
			}
			if e.Stage == "download" && e.Total > 0 && e.Total == e.Bytes && e.Bytes != int64(len(mp4Bytes)) {
				t.Fatal("incorrect download size")
			}
			if len(stages) == 0 || stages[len(stages)-1] != e.Stage {
				stages = append(stages, e.Stage)
			}
		}
		if strings.Join(stages, ",") != "parse,lookup,resolve,download,probe,store,poster,captions,register" {
			t.Fatal(stages)
		}
		if !bytes.Contains(lines[len(lines)-1], []byte(`"code":0`)) {
			t.Fatal("missing result")
		}
	})

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var env struct {
		Code int            `json:"code"`
		Data map[string]any `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	out := env.Data
	if out["platform"] != "tiktok" || out["transcript"] != "Look how clean this cup folds." || len(out["transcript_cues"].([]any)) != 1 {
		t.Fatalf("unexpected import payload: %+v", out)
	}
	urlStr, _ := out["url"].(string)
	if urlStr == "" {
		t.Fatalf("expected stored video url: %+v", out)
	}
	if poster, _ := out["poster_url"].(string); poster == "" {
		t.Fatalf("expected extracted poster_url: %+v", out)
	}

	if _, ok := out["asset_id"]; !ok {
		t.Fatalf("expected asset_id alongside id in import response: %+v", out)
	}

	t.Run("analysis stream", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/video/analyze", strings.NewReader(`{"video_url":"`+urlStr+`","include_performance":true}`))
		req.Header.Set("Accept", "application/x-ndjson")
		w := httptest.NewRecorder()
		app.AnalyzeVideo(w, req.WithContext(httpx.WithUserID(req.Context(), 1)))
		lines := bytes.Split(bytes.TrimSpace(w.Body.Bytes()), []byte("\n"))
		seen := map[string]videoImportEvent{}
		for _, line := range lines[:len(lines)-1] {
			var event videoImportEvent
			if err := json.Unmarshal(line, &event); err != nil {
				t.Fatal(err)
			}
			seen[event.Stage] = event
		}
		for _, stage := range []string{"decode", "motion"} {
			e := seen[stage]
			if e.Total <= 0 || e.Completed != int(e.Total) {
				t.Fatalf("incomplete %s: %+v", stage, seen)
			}
		}
		if seen["performance"].Stage == "" || !bytes.Contains(lines[len(lines)-1], []byte(`"shots":`)) {
			t.Fatal("missing performance stage or analysis result")
		}
	})

	// Test TrimVideo on the imported clip (0-credit golden-clip trimmer), using frontend payload keys {url, start_sec, end_sec}.
	if _, err := exec.LookPath("ffmpeg"); err == nil {
		trimReq := httptest.NewRequest(http.MethodPost, "/api/video/trim",
			bytes.NewBufferString(`{"url":"`+urlStr+`","start_sec":0.5,"end_sec":1.5}`))
		trimReq = trimReq.WithContext(httpx.WithUserID(trimReq.Context(), 1))
		trimRec := httptest.NewRecorder()
		app.TrimVideo(trimRec, trimReq)
		if trimRec.Code != http.StatusOK {
			t.Fatalf("expected trim 200, got %d: %s", trimRec.Code, trimRec.Body.String())
		}
		var tEnv struct {
			Data map[string]any `json:"data"`
		}
		_ = json.Unmarshal(trimRec.Body.Bytes(), &tEnv)
		if tEnv.Data["url"] == "" || tEnv.Data["url"] == urlStr {
			t.Fatalf("expected new trimmed video url, got %+v", tEnv.Data)
		}
		if _, ok := tEnv.Data["asset_id"]; !ok || tEnv.Data["start_sec"] == nil || tEnv.Data["end_sec"] == nil {
			t.Fatalf("expected asset_id/start_sec/end_sec in trim response, got %+v", tEnv.Data)
		}
	}
}

type fakeLibraryRow []any

func (r fakeLibraryRow) Scan(dest ...any) error {
	for i := range dest {
		switch d := dest[i].(type) {
		case *int64:
			*d = r[i].(int64)
		case *int:
			*d = r[i].(int)
		case *string:
			*d = r[i].(string)
		case *sql.NullString:
			*d = r[i].(sql.NullString)
		case *sql.NullInt64:
			*d = r[i].(sql.NullInt64)
		}
	}
	return nil
}

func TestScanLibraryRowExposesVideoDurationAndImportedMetadata(t *testing.T) {
	row := fakeLibraryRow{
		int64(22211), "video", "external", "1797329744215_x.mp4",
		sql.NullString{String: "mocktails_drinks_jonnysips.mp4", Valid: true},
		sql.NullString{}, sql.NullString{}, 0,
		sql.NullInt64{Int64: 720, Valid: true},
		sql.NullInt64{Int64: 1280, Valid: true},
		sql.NullInt64{Int64: 60, Valid: true},
		"https://cdn.example.com/assets/creator/storage/imports/2026/12/15/clip.mp4",
		"2026-12-15 18:15:00",
		sql.NullString{String: "video/mp4", Valid: true},
		sql.NullInt64{Int64: 4200000, Valid: true},
		sql.NullString{String: `{"poster_url":"https://cdn.example.com/poster.jpg","platform":"tiktok","author":"JonnySips","transcript":"Pour over ice.","source_url":"https://www.tiktok.com/@jonnysips/video/1"}`, Valid: true},
	}
	got, err := scanLibraryRow(row)
	if err != nil {
		t.Fatalf("scanLibraryRow failed: %v", err)
	}
	if got["duration"] != int64(60) || got["poster_url"] != "https://cdn.example.com/poster.jpg" || got["transcript"] != "Pour over ice." || got["platform"] != "tiktok" {
		t.Fatalf("expected duration & video metadata in library item, got %+v", got)
	}
}

func TestVideoLinkLocalUploadSkipsProvider(t *testing.T) {
	var requests atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		var payload struct {
			Source string `json:"source"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		if payload.Source == "douyin.video" {
			_, _ = w.Write([]byte(`{"data":{"kind":"images","images":["https://example.org/img.jpg"]},"usage":{"cost_micro":1000}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":{"title":"test, no media"},"usage":{"cost_micro":1500}}`))
	}))
	defer provider.Close()
	app := &App{RustAI: rustai.NewClient(provider.URL, "unused"), Storage: storage.New(t.TempDir(), 0)}
	check := func(raw, code string) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"url": raw})
		req := httptest.NewRequest(http.MethodPost, "/api/import/video-link", bytes.NewReader(body))
		rec := httptest.NewRecorder()
		app.ImportVideoLink(rec, req.WithContext(httpx.WithUserID(req.Context(), 1)))
		if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), code) || !strings.Contains(rec.Body.String(), "上传本地视频") {
			t.Fatalf("%s: %d %s", raw, rec.Code, rec.Body.String())
		}
	}
	for _, raw := range []string{"https://m.youtube.com/watch?v=abc", "https://www.youtube.com/shorts/abc", "https://youtu.be/abc?t=4"} {
		check(raw, "youtube_upload_fallback")
	}
	if requests.Load() != 0 {
		t.Fatal("queried unsupported provider")
	}
	check("https://www.instagram.com/reel/abc/", "no_direct_video_stream")
	check("https://v.douyin.com/abc/", "douyin_photo_post")
	if requests.Load() != 2 {
		t.Fatalf("queried captions without footage, requests: %d", requests.Load())
	}
}

func TestVideoLinkCanonicalIdentity(t *testing.T) {
	for _, tc := range []struct{ raw, key string }{
		{"https://www.douyin.com/video/6918273131559881997?share_token=xxx", "douyin:6918273131559881997"},
		{"https://www.iesdouyin.com/share/video/6918273131559881997/", "douyin:6918273131559881997"},
		{"https://www.tiktok.com/@abc/video/1234?t=456&q=wigs#clip", "tiktok:1234"},
		{"https://m.tiktok.com/v/1234.html?_t=123", "tiktok:1234"},
		{"https://vm.tiktok.com/XYZ/?_r=1&_t=abc", "https://vm.tiktok.com/XYZ/"},
		{"https://www.instagram.com/reel/AB-CD_/?igsh=123", "instagram:AB-CD_"},
		{"https://instagr.am/p/ab-CD_/?utm_source=test", "instagram:ab-CD_"},
		{"https://example.net/1234.webm?sign=hello&t=12&q=x#test", "https://example.net/1234.webm?sign=hello&t=12&q=x"},
	} {
		u, err := url.Parse(tc.raw)
		if err != nil {
			t.Fatal(err)
		}
		raw, key := canonicalVideoLink(u, detectVideoPlatform(u.Hostname()))
		if key != tc.key || strings.ContainsAny(raw, "#") || strings.Contains(raw, "?igsh=") || strings.Contains(raw, "utm_source=") {
			t.Errorf("got %q %q for %s", raw, key, tc.raw)
		}
	}
}

func TestVideoTranscriptCues(t *testing.T) {
	want := []transcriptCue{{0.9, 1.5, "Hello & goodbye"}, {1.5, 4.2, "Two lines"}}
	for _, data := range []map[string]any{
		{"transcript_with_timestamp": "WEBVTT\r\n\r\n1\r\n00:00.900 --> 00:01.500 align:start\r\n<c> Hello &amp; goodbye</c>\r\n\r\n2\r\n00:01.500 --> 00:04.200\r\nTwo\r\nlines"},
		{"transcript": "plain text", "transcript_with_timestamp": []any{
			map[string]any{"text": "Two lines", "start_ms": 1500, "duration_ms": 2700},
			map[string]any{"text": "Hello & goodbye", "start": "00:00:00.900", "end": 1.5},
		}},
		{"transcripts": []any{map[string]any{"transcript": "WEBVTT\n\n00:00.900 --> 00:01.500\nHello & goodbye\n\n00:01.500 --> 00:04.200\nTwo lines"}}},
	} {
		var out scrapedVideoInfo
		out.readTranscript(data)
		if !reflect.DeepEqual(out.TranscriptCues, want) || out.Transcript != "Hello & goodbye Two lines" {
			t.Errorf("bad timeline: %#v %q", out.TranscriptCues, out.Transcript)
		}
	}
	if got := clipTranscriptCues(want, 1.1, 2); !reflect.DeepEqual(got, []transcriptCue{{0, .4, "Hello & goodbye"}, {.4, .9, "Two lines"}}) {
		t.Errorf("trimmed cues: %#v", got)
	}
	if got := clipTranscriptCues(want, 1.5, 3); len(got) != 1 || got[0].Text != "Two lines" {
		t.Errorf("boundary leaked: %#v", got)
	}
	var textOnly scrapedVideoInfo
	textOnly.readTranscript(map[string]any{"transcript_only_text": "Full transcript"})
	if len(textOnly.TranscriptCues) != 0 || textOnly.Transcript != "Full transcript" {
		t.Fatal("invented timings")
	}
}

func TestStreamVideoBounds(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	prefix := []byte{0, 0, 0, 20, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'}
	payload := append(prefix, make([]byte, 512)...)
	for _, tc := range []struct {
		status   int
		length   int64
		data     []byte
		wantRead int
	}{
		{200, 513, payload, 0},
		{403, -1, payload, 0},
		{200, -1, payload, 65},
		{200, -1, []byte("<html>not video</html>"), 22},
	} {
		reader := bytes.NewReader(tc.data)
		_, err := streamVideo(t.Context(), &http.Response{StatusCode: tc.status, ContentLength: tc.length, Body: io.NopCloser(reader)}, 64, nil, 1)
		if err == nil || len(tc.data)-reader.Len() != tc.wantRead {
			t.Errorf("status %d bytes read: %d, err %v", tc.status, len(tc.data)-reader.Len(), err)
		}
	}
	if files, _ := filepath.Glob(filepath.Join(dir, "artoday-video-*")); len(files) != 0 {
		t.Fatalf("left partial files %v", files)
	}
}

func TestCachedVideoImportOwnerAndTrim(t *testing.T) {
	app := nodeTestDB(t)
	app.DB.SetMaxOpenConns(1)
	app.Storage = storage.New(t.TempDir(), 0)
	// Connection-local fixture shadows any test schema's permanent table.
	if _, err := app.DB.Exec(`CREATE TEMPORARY TABLE ai_assets (
		id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT, project_id BIGINT, type VARCHAR(20), source VARCHAR(20), hidden INT DEFAULT 0,
		filename VARCHAR(255), original_filename VARCHAR(255), mime_type VARCHAR(100), file_size BIGINT, width INT, height INT, duration INT, url VARCHAR(500), metadata_json JSON
	)`); err != nil {
		t.Fatal(err)
	}
	insert := func(user, hidden int, raw, meta string) {
		t.Helper()
		if _, err := app.DB.Exec(`INSERT INTO ai_assets(user_id,hidden,type,source,url,duration,metadata_json) VALUES(?,?,'video','external',?,3,?)`, user, hidden, raw, meta); err != nil {
			t.Fatal(err)
		}
	}
	legacy := `{"platform":"tiktok","source_url":"https://www.tiktok.com/@old/video/77223?utm_source=xx&t=123","duration_s":2.825,"transcript_cues":[{"start":0.1,"end":0.5,"text":"early"},{"start":0.6,"end":1.1,"text":"inside"},{"start":1.6,"end":2.5,"text":"late"}]}`
	insert(1, 0, "/storage/imports/original.mp4", legacy)
	for i := 0; i < 44; i++ {
		insert(1, 0, "filler", `{"source_key":"tiktok:123","source_url":"https://www.tiktok.com/@filler/video/123"}`)
	}
	insert(1, 1, "removed", legacy)
	insert(2, 0, "private", legacy)
	insert(1, 0, "dy-video", `{"platform":"douyin","source_key":"douyin:6918273131559881997","source_url":"https://www.douyin.com/video/6918273131559881997","source_alias":"https://v.douyin.com/L4FJNR3/"}`)
	for _, key := range []string{"douyin:6918273131559881997", "https://v.douyin.com/L4FJNR3/"} {
		if item, ok := app.findCachedVideoImport(t.Context(), 1, key); !ok || item["url"] != "dy-video" {
			t.Error("missing saved video", key)
		}
		if _, ok := app.findCachedVideoImport(t.Context(), 2, key); ok {
			t.Fatal("cross-user short link cache hit")
		}
	}
	out, hit := app.findCachedVideoImport(t.Context(), 1, "tiktok:77223")
	if !hit || out["url"] != "/storage/imports/original.mp4" || out["duration"] != 2.825 || out["source_url"] != "https://www.tiktok.com/@old/video/77223" {
		t.Fatalf("owner cache miss: %#v", out)
	}
	if _, hit := app.findCachedVideoImport(t.Context(), 3, "tiktok:77223"); hit {
		t.Fatal("cross-account hit")
	}
	if _, hit := app.findCachedVideoImport(t.Context(), 1, "tiktok:123"); !hit {
		t.Fatal("canonical cache miss")
	}
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("requires ffmpeg")
	}
	src := filepath.Join(app.Storage.BaseDir, "imports", "original.mp4")
	if err := os.MkdirAll(filepath.Dir(src), 0700); err != nil {
		t.Fatal(err)
	}
	if err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x284:d=3:r=30", "-c:v", "libx264", "-pix_fmt", "yuv420p", src).Run(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/video/trim", strings.NewReader(`{"asset_id":1,"start_sec":0.525,"end_sec":1.525}`))
	rec := httptest.NewRecorder()
	app.TrimVideo(rec, req.WithContext(httpx.WithUserID(req.Context(), 1)))
	var got struct {
		Data importedVideoMeta `json:"data"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.Data.Transcript != "inside" || !reflect.DeepEqual(got.Data.TranscriptCues, []transcriptCue{{.075, .575, "inside"}}) {
		t.Fatalf("bad trim result: %s", rec.Body.String())
	}
	var raw string
	if err := app.DB.QueryRow(`SELECT metadata_json FROM ai_assets WHERE user_id=1 AND source='upload'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var stored importedVideoMeta
	if json.Unmarshal([]byte(raw), &stored) != nil || !reflect.DeepEqual(stored.TranscriptCues, got.Data.TranscriptCues) {
		t.Fatalf("stored trim: %s", raw)
	}
}

// The browser must receive the first percentage before the remote download
// finishes. A buffered proxy or handler would deadlock this handshake.
func TestVideoImportProgressOverHTTP(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("requires ffprobe")
	}
	for _, known := range []bool{true, false} {
		t.Run(fmt.Sprint(known), func(t *testing.T) {
			release := make(chan struct{}, 1)
			media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/bad" {
					w.WriteHeader(404)
					return
				}
				if known {
					w.Header().Set("Content-Length", "120")
				}
				w.Write([]byte("0000ftypisom"))
				w.(http.Flusher).Flush()
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
				w.Write(make([]byte, 108))
			}))
			defer media.Close()
			old := videoFetchPolicy
			videoFetchPolicy = linkimport.Policy{AllowIP: func(netip.Addr) bool { return true }, AllowPort: func(string) bool { return true }}
			defer func() { videoFetchPolicy = old }()
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w, progress := startVideoImport(w, r)
				_, err := downloadSafeVideo(r.Context(), []string{media.URL + "/bad", media.URL + "/video"}, "direct", progress)
				if err == nil {
					t.Error("expected invalid media")
				}
				httpx.Error(w, "invalid media", 422)
			}))
			defer api.Close()
			defer close(release)
			req, _ := http.NewRequest("POST", api.URL, nil)
			req.Header.Set("Accept", "application/x-ndjson")
			resp, err := (&http.Client{Timeout: 4 * time.Second}).Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			dec := json.NewDecoder(resp.Body)
			for _, want := range []videoImportEvent{
				{Stage: "download", Attempt: 1},
				{Stage: "download", Attempt: 2},
				{Stage: "download", Attempt: 2, Bytes: 12, Total: map[bool]int64{true: 120}[known]},
			} {
				var event videoImportEvent
				if err := dec.Decode(&event); err != nil || event != want {
					t.Fatalf("got %+v, want %+v: %v", event, want, err)
				}
			}
			release <- struct{}{}
			var terminal struct {
				Code int `json:"code"`
			}
			for terminal.Code == 0 {
				if err := dec.Decode(&terminal); err != nil {
					t.Fatal(err)
				}
			}
			if terminal.Code != 422 {
				t.Fatal(terminal.Code)
			}
		})
	}
}
