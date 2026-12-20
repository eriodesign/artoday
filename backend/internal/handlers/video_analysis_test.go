package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

func TestMotionTemplatesAndRulesHandlers(t *testing.T) {
	app := &App{Cfg: &config.Config{}}

	// List templates
	req := httptest.NewRequest(http.MethodGet, "/api/motion-templates?category=captions&limit=5", nil)
	rec := httptest.NewRecorder()
	app.ListMotionTemplates(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("ListMotionTemplates status=%d body=%s", rec.Code, rec.Body.String())
	}
	var listResp struct {
		Code int `json:"code"`
		Data struct {
			Total int `json:"total"`
			Items []struct {
				ID string `json:"id"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if listResp.Code != 0 || listResp.Data.Total < 8 || len(listResp.Data.Items) != 5 {
		t.Fatalf("unexpected list response: %+v", listResp)
	}

	// Get single template
	req2 := httptest.NewRequest(http.MethodGet, "/api/motion-templates/lt-clean-bar", nil)
	req2.SetPathValue("id", "lt-clean-bar")
	rec2 := httptest.NewRecorder()
	app.GetMotionTemplate(rec2, req2)
	if rec2.Code != http.StatusOK || !bytes.Contains(rec2.Body.Bytes(), []byte("lt-clean-bar")) {
		t.Fatalf("GetMotionTemplate failed: status=%d", rec2.Code)
	}

	// Missing template -> 404
	req3 := httptest.NewRequest(http.MethodGet, "/api/motion-templates/nonexistent", nil)
	req3.SetPathValue("id", "nonexistent")
	rec3 := httptest.NewRecorder()
	app.GetMotionTemplate(rec3, req3)
	if rec3.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec3.Code)
	}

	// Motion rules
	req4 := httptest.NewRequest(http.MethodGet, "/api/motion-rules?topic=all", nil)
	rec4 := httptest.NewRecorder()
	app.GetMotionRules(rec4, req4)
	if rec4.Code != http.StatusOK || !bytes.Contains(rec4.Body.Bytes(), []byte("Playful")) {
		t.Fatalf("GetMotionRules failed: status=%d body=%s", rec4.Code, rec4.Body.String())
	}
}

func TestAnalyzeAndCurveHandlersRejectUnsafeURL(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	dir := t.TempDir()
	app := &App{
		Cfg:     &config.Config{},
		Storage: storage.New(dir, 50<<20),
	}

	for _, bad := range []string{"http://127.0.0.1/secret.mp4", "/storage/private/talents/1/a.mp4", "/storage/../etc/passwd", "file:///etc/passwd"} {
		body, _ := json.Marshal(map[string]any{"video_url": bad})
		req := httptest.NewRequest(http.MethodPost, "/api/video/analyze", bytes.NewReader(body))
		rec := httptest.NewRecorder()
		app.AnalyzeVideo(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("expected 400 for unsafe url %q, got %d (%s)", bad, rec.Code, rec.Body.String())
		}
	}

	// Now create a real synthetic video inside storage/uploads and analyze + measure curve.
	uploadDir := filepath.Join(dir, "uploads")
	if err := os.MkdirAll(uploadDir, 0o755); err != nil {
		t.Fatal(err)
	}
	vidPath := filepath.Join(uploadDir, "sample.mp4")
	cmd := exec.Command("ffmpeg", "-nostdin", "-y", "-v", "error",
		"-f", "lavfi", "-i", "color=c=#223355:s=240x160:d=1.2:r=20",
		"-f", "lavfi", "-i", "testsrc2=s=240x160:d=1.2:r=20",
		"-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
		"-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
		vidPath,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg synthetic video failed: %v\n%s", err, string(out))
	}

	analyzeBody, _ := json.Marshal(map[string]any{
		"video_url":           "/storage/uploads/sample.mp4",
		"include_motion":      true,
		"include_palette":     true,
		"include_performance": true,
	})
	req := httptest.NewRequest(http.MethodPost, "/api/video/analyze", bytes.NewReader(analyzeBody))
	rec := httptest.NewRecorder()
	app.AnalyzeVideo(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("AnalyzeVideo failed: status=%d body=%s", rec.Code, rec.Body.String())
	}
	var aResp struct {
		Code int                          `json:"code"`
		Data videoanalysis.AnalysisResult `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &aResp); err != nil {
		t.Fatal(err)
	}
	if aResp.Code != 0 || aResp.Data.ShotCount != 2 {
		t.Fatalf("expected 2 shots, got %d (body=%s)", aResp.Data.ShotCount, rec.Body.String())
	}

	if shots := aResp.Data.Shots; len(shots) != 2 || shots[0].Performance == nil || shots[0].Performance.Audio != "none" {
		t.Fatalf("expected opt-in performance on silent video, got %+v", shots)
	}

	curveBody, _ := json.Marshal(map[string]any{
		"video_url":      "/storage/uploads/sample.mp4",
		"start":          0,
		"seconds":        1.0,
		"roi":            []float64{0, 0, 1, 1},
		"normalized_roi": true,
	})
	reqC := httptest.NewRequest(http.MethodPost, "/api/video/measure-curve", bytes.NewReader(curveBody))
	recC := httptest.NewRecorder()
	app.MeasureVideoCurve(recC, reqC)
	if recC.Code != http.StatusOK {
		t.Fatalf("MeasureVideoCurve failed: status=%d body=%s", recC.Code, recC.Body.String())
	}
	if !bytes.Contains(recC.Body.Bytes(), []byte(fmt.Sprintf(`"fps":20`))) {
		t.Errorf("expected fps:20 in curve response: %s", recC.Body.String())
	}
}
