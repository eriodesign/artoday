package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"creator-backend/internal/rustai"
	"creator-backend/internal/videoanalysis"
)

func TestVideoPerformanceModelRoute(t *testing.T) {
	catalog := []rustai.ModelInfo{
		{Code: "av-route", Modality: "vision", EstimatedUSD: .02, Roles: []string{"video_understanding"}},
		{Code: "unknown-price", Modality: "vision"},
		{Code: "offline", Modality: "vision", Deprecated: true, EstimatedUSD: .01},
		{Code: "text-only", Modality: "text", EstimatedUSD: .01},
		{Code: "configured-av", Modality: "vision", EstimatedUSD: .03},
	}
	for _, tc := range []struct {
		pref, route string
		estimate    float64
	}{
		{"", "av-route", .02},
		{"unknown-price, offline, text-only, configured-av, av-route", "configured-av", .03},
		{"disabled, offline, unknown-price, text-only", "", 0},
	} {
		t.Setenv("VIDEO_PERFORMANCE_MODEL", tc.pref)
		if got, price := selectPerformanceModel(catalog); got != tc.route || price != tc.estimate {
			t.Errorf("configured %q, got %q with %g", tc.pref, got, price)
		}
	}
}

func TestVideoPerformanceSafetyEvidence(t *testing.T) {
	feedback := map[string]any{"promptFeedback": map[string]any{"blockReason": "SAFETY"}}
	if !performanceBlocked(&rustai.ChatResult{Raw: feedback}, nil) ||
		!performanceBlocked(&rustai.ChatResult{FinishReason: "content_filter"}, nil) ||
		!performanceBlocked(nil, &rustai.GatewayError{Code: "SAFETY"}) {
		t.Fatal("missed explicit safety rejection")
	}
	if performanceBlocked(&rustai.ChatResult{Text: "SAFETY"}, nil) ||
		performanceBlocked(nil, context.DeadlineExceeded) ||
		performanceBlocked(nil, &rustai.GatewayError{Status: 403, Message: "Safety service unavailable"}) {
		t.Fatal("incorrectly inferred rejection")
	}
}

func TestVideoPerformanceWindows(t *testing.T) {
	if !validPerformanceWindows([]performanceWindow{{0, 1.833}, {1.833, 15.083}}, 15.083333) {
		t.Fatal("fractional windows")
	}
	for _, windows := range [][]performanceWindow{nil, {{1, 15}}, {{0, 8}, {7, 15}}, {{0, 5}, {7, 15}}, {{0, 0}, {0, 15}}, {{0, 20}}} {
		if validPerformanceWindows(windows, 15) {
			t.Fatal(windows)
		}
	}
	if validPerformanceWindows([]performanceWindow{{0, 125}}, 125) {
		t.Fatal("oversize")
	}
}

func TestVideoPerformanceNotes(t *testing.T) {
	windows := []performanceWindow{{0, 1.833}, {1.833, 5.125}}
	raw := `{"shots":[{"index":1,"start":7,"end":88,"action":"Turn\nback","accent":"US","tone":"Quick","language":"EN"},{"index":2,"language":"und","accent":"guess","tone":"guess","action":"Point"}]}`
	for _, audio := range []bool{true, false} {
		notes, err := performanceNotes(raw, windows, audio)
		if err != nil || len(notes) != 2 || notes[0].performanceWindow != windows[0] || notes[1].Tone != "" || notes[1].Accent != "" || notes[0].Action != "Turn back" {
			t.Fatalf("malformed result: %#v, %v", notes, err)
		}
		if audio && (notes[0].Language != "en" || notes[0].Accent != "US") || !audio && (notes[0].Accent != "" || notes[0].Tone != "" || notes[0].Language != "und") {
			t.Fatal(notes)
		}
	}
	for _, invalid := range []string{"", `{"shots":[]}`, strings.Replace(raw, `"index":2`, `"index":1`, 1), strings.Replace(raw, "Point", "", 1)} {
		if _, err := performanceNotes(invalid, windows, true); err == nil {
			t.Fatalf("accepted wrong shot map %q", invalid)
		}
	}
}
func TestVideoPerformanceFile(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("ffmpeg needed")
	}
	dir := t.TempDir()
	src := filepath.Join(dir, "source.mp4")
	if err := exec.Command("ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=120x200:d=2:r=24", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-c:a", "aac", src).Run(); err != nil {
		t.Fatal(err)
	}
	file, err := performanceFile(context.Background(), src, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	media, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(file, "data:video/mp4;base64,"))
	dst := filepath.Join(dir, "take.mp4")
	if err != nil || os.WriteFile(dst, media, 0600) != nil {
		t.Fatal("invalid MP4 attachment")
	}
	info, err := videoanalysis.Probe(context.Background(), dst)
	if err != nil || !info.HasAudio || info.FPS != 6 || info.Duration < 1.95 || info.Duration > 2.1 {
		t.Fatalf("lost time or sound: %#v %v", info, err)
	}
	paired, err := performanceSample(t.Context(), src, src, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	sample, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(paired, "data:video/mp4;base64,"))
	if err != nil || os.WriteFile(dst, sample, 0600) != nil {
		t.Fatal("invalid comparison attachment")
	}
	pair, err := videoanalysis.Probe(t.Context(), dst)
	if err != nil || pair.HasAudio || pair.FPS != 8 || pair.Duration != 2 || pair.Width != 720 || pair.Height != 480 {
		t.Fatalf("unexpected comparison %#v %v", pair, err)
	}
	anchors, err := videoanalysis.ContactSheet(t.Context(), src, []float64{0.55, 1.55}, 2)
	if err != nil || !strings.HasPrefix(anchors, "data:image/jpeg;base64,") {
		t.Fatal("missing short-shot anchors", err)
	}
	req := performanceRequest("av-route", file, anchors, []performanceWindow{{0, 1}, {1, 2}}, "zh", true)
	b, _ := json.Marshal(req)
	if !strings.Contains(string(b), `"type":"image_url"`) || !strings.Contains(string(b), `"type":"file"`) || !strings.Contains(string(b), file[:40]) || !strings.Contains(string(b), "Simplified Chinese") {
		t.Fatal("lost AV reference")
	}
}

func TestVideoPerformanceLongSample(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("ffmpeg needed")
	}
	dir := t.TempDir()
	src := filepath.Join(dir, "source.mp4")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=6:d=120", "-f", "lavfi", "-i", "sine=duration=120:sample_rate=24000", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", src).CombinedOutput(); err != nil {
		t.Fatalf("synthesize reference: %v %s", err, out)
	}
	windows := []performanceWindow{{0, 1}, {1, 10}}
	for start := 10.; start < 120; start += 5 {
		windows = append(windows, performanceWindow{start, start + 5})
	}
	var midpoints []float64
	for _, shot := range windows {
		midpoints = append(midpoints, (shot.Start+shot.End)/2)
	}
	anchors, err := videoanalysis.ContactSheet(t.Context(), src, midpoints, 5)
	if err != nil || len(anchors) == 0 {
		t.Fatalf("contact sheet: %v", err)
	}
	file, err := performanceFile(t.Context(), src, 120, len(anchors))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(performanceRequest("configured-av", file, anchors, windows, "en", true))
	if err != nil || len(raw) > 4_000_000 {
		t.Fatalf("oversize request: %v %d bytes", err, len(raw))
	}
	t.Logf("120s / 24 shots / %d bytes incl. %d-byte contact sheet", len(raw), len(anchors))
	media, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(file, "data:video/mp4;base64,"))
	dst := filepath.Join(dir, "sample.mp4")
	if err != nil || os.WriteFile(dst, media, 0600) != nil {
		t.Fatal("invalid MP4")
	}
	info, err := videoanalysis.Probe(t.Context(), dst)
	if err != nil || info.Duration < 119.9 || info.Duration > 120.1 || !info.HasAudio || info.FPS != 6 {
		t.Fatalf("lost time, frames or sound: %#v %v", info, err)
	}
}
