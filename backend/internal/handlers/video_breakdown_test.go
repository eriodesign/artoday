package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/httpx"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

func TestParseVideoBreakdown(t *testing.T) {
	windows := []performanceWindow{{Start: 0, End: 1.5}, {Start: 1.5, End: 4.25}}
	raw := "```json\n" + `{
		"playbook": {
			"hook_type": "效果对比  痛点共鸣",
			"presenter_type": "feet",
			"presenter_label": "仅脚部实穿出镜",
			"speech_type": "无口播",
			"promo_mechanic": "无显性促销",
			"opening": "第一视角展示毛绒细节",
			"pain_point": "秋冬居家外穿都保暖",
			"visual_elements": ["脚部特写", "俯拍视角", "脚部特写", "木地板居家光"],
			"summary": "纯画面快切展现上脚质感与搭配。"
		},
		"shots": [
			{
				"index": 1,
				"start": 99,
				"end": 120,
				"shot_type": "特写",
				"camera": "top_down",
				"framing": "俯拍45度特写",
				"visual": "手部轻提毛绒鞋面展示柔软度",
				"frame_prompt": "Top-down close-up of hands holding [PRODUCT] on warm oak floor, soft natural daylight",
				"motion_prompt": "Gentle slight camera push-in as fingers softly press the plush rim",
				"speech": "开场痛点",
				"on_screen_text": "居中卖点标题"
			},
			{
				"index": 2,
                "events":[{"at":0,"note":"step in"},{"at":0,"note":"duplicate"},{"at":-1,"note":"early"},
                          {"note":"missing time"},{"at":1.1,"note":"  turn  "},{"at":2.75,"note":"next shot"}],
				"shot_type": "中景",
				"camera": "handheld",
				"framing": "中景侧面实穿",
				"visual": "双脚踏入拖鞋并轻走两步展示舒适贴合",
				"frame_prompt": "Low-angle medium shot of feet wearing [PRODUCT] stepping on wood flooring",
				"motion_prompt": "Smooth handheld follow as feet take two natural steps forward",
				"speech": "",
				"on_screen_text": ""
			}
		]
	}` + "\n```"

	res, err := parseVideoBreakdown(raw, windows, true)
	if err != nil {
		t.Fatalf("parseVideoBreakdown error: %v", err)
	}
	if events := res.Shots[1].Events; len(events) != 2 || *events[0].At != 0 || events[1].Note != "turn" {
		t.Fatalf("events must use sorted, local shot times: %+v", events)
	}
	if res.Playbook.PresenterType != "hands" {
		t.Fatalf("expected presenter_type=hands, got %q", res.Playbook.PresenterType)
	}
	if len(res.Playbook.VisualElements) != 3 {
		t.Fatalf("expected deduplicated visual_elements len 3, got %v", res.Playbook.VisualElements)
	}
	if len(res.Shots) != 2 || res.Shots[0].Start != 0 || res.Shots[0].End != 1.5 || res.Shots[1].Start != 1.5 || res.Shots[1].End != 4.25 {
		t.Fatalf("expected exact editor windows preserved, got %+v", res.Shots)
	}
	if res.Shots[0].Camera != "overhead" || res.Shots[1].Camera != "handheld" {
		t.Fatalf("unexpected cameras: %q, %q", res.Shots[0].Camera, res.Shots[1].Camera)
	}
	if res.Shots[0].Speech != "开场痛点" {
		t.Fatalf("expected speech kept when audio=true, got %q", res.Shots[0].Speech)
	}

	muted, err := parseVideoBreakdown(raw, windows, false)
	if err != nil {
		t.Fatalf("parseVideoBreakdown muted error: %v", err)
	}
	if muted.Shots[0].Speech != "" {
		t.Fatalf("expected speech cleared when audio=false, got %q", muted.Shots[0].Speech)
	}

	for _, bad := range []string{
		"",
		`{"playbook":{},"shots":[]}`,
		strings.Replace(raw, `"index": 2`, `"index": 3`, 1),
		`{"playbook":{},"shots":[{"index":1,"visual":"","frame_prompt":""},{"index":2,"visual":"ok"}]}`,
	} {
		if _, err := parseVideoBreakdown(bad, windows, true); err == nil {
			t.Fatalf("expected error for invalid payload: %s", bad)
		}
	}
}

func TestBreakdownRequestFormat(t *testing.T) {
	req := breakdownRequest("av-route", "data:video/mp4;base64,AAAA", "data:image/jpeg;base64,BBBB", []performanceWindow{{0, 1.5}, {1.5, 4}}, "en", true)
	b, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, want := range []string{`"type":"file"`, `"type":"image_url"`, "English", "frame_prompt", "motion_prompt", "playbook"} {
		if !strings.Contains(s, want) {
			t.Fatalf("missing %q in breakdown request", want)
		}
	}
}

func TestShotAnchorTime(t *testing.T) {
	if got := shotAnchorTime(0, 1.5, 6); got != 0.525 {
		t.Fatalf("got %v, want 0.525", got)
	}
	if got := shotAnchorTime(0, 5, 6); got != 0.8 {
		t.Fatalf("expected +0.8 cap, got %v", got)
	}
	if got := shotAnchorTime(5.9, 6.0, 6.0); got > 5.96 {
		t.Fatalf("expected clamped below duration-0.04, got %v", got)
	}
	cands := shotCandidateTimes(5.1, 8.0, 14.567)
	if len(cands) != 3 || cands[0] < 5.2 || cands[0] > 5.4 {
		t.Fatalf("unexpected shot candidates: %v", cands)
	}
	if short := shotCandidateTimes(0, 0.8, 6); len(short) != 1 {
		t.Fatalf("expected 1 candidate for short shot, got %v", short)
	}
}

func TestExtractShotFramesEndpoint(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("ffmpeg/ffprobe unavailable")
	}
	dir := t.TempDir()
	st := storage.New(dir, 50<<20)
	app := &App{Cfg: &config.Config{}, Storage: st}

	src := filepath.Join(dir, "uploads", "sample.mp4")
	if err := os.MkdirAll(filepath.Dir(src), 0755); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=240x426:d=4:r=24",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", src).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg failed: %v %s", err, string(out))
	}

	body, _ := json.Marshal(map[string]any{
		"video_url": "/storage/uploads/sample.mp4",
		"shots": []map[string]float64{
			{"start": 0, "end": 1.2},
			{"start": 1.2, "end": 2.6},
			{"start": 2.6, "end": 4.0},
		},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/video/shot-frames", bytes.NewReader(body))
	req = req.WithContext(httpx.WithUserID(req.Context(), 42))
	rec := httptest.NewRecorder()
	app.ExtractShotFrames(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			Frames []extractedShotFrame `json:"frames"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Code != 0 || len(resp.Data.Frames) != 3 {
		t.Fatalf("unexpected frames response: %+v", resp)
	}
	for i, f := range resp.Data.Frames {
		if f.Index != i+1 || !strings.HasPrefix(f.URL, "/storage/imports/") || f.Width != 240 || f.Height != 426 {
			t.Fatalf("unexpected frame %d: %+v", i, f)
		}
		diskPath, err := st.DiskPathFromURL(f.URL)
		if err != nil {
			t.Fatalf("DiskPathFromURL(%q) error: %v", f.URL, err)
		}
		if _, err := os.Stat(diskPath); err != nil {
			t.Fatalf("frame file missing on disk: %v", err)
		}
	}

	// Reject >8 shots
	var tooMany []map[string]float64
	for i := 0; i < 9; i++ {
		tooMany = append(tooMany, map[string]float64{"start": float64(i) * 0.4, "end": float64(i+1) * 0.4})
	}
	badBody, _ := json.Marshal(map[string]any{"video_url": "/storage/uploads/sample.mp4", "shots": tooMany})
	badReq := httptest.NewRequest(http.MethodPost, "/api/video/shot-frames", bytes.NewReader(badBody))
	badReq = badReq.WithContext(httpx.WithUserID(badReq.Context(), 42))
	badRec := httptest.NewRecorder()
	app.ExtractShotFrames(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >8 shots, got %d", badRec.Code)
	}
}
