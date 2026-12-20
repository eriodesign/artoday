package flowrun

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func neutralGestureFrames(n int) []gestureFrame {
	f := make([]gestureFrame, n)
	for i := range f {
		f[i].width = .32
	}
	return f
}

func TestGesturesObserveDirectionsTimingAndUncertainty(t *testing.T) {
	turn := func(start int, yaw float64) []gestureFrame {
		f := neutralGestureFrames(26)
		for j := 0; j < 4; j++ {
			f[start+j].yaw = yaw
		}
		return f
	}
	source := gestureEvents(turn(6, -24))
	if len(source) != 1 || source[0].action != "turn_left" {
		t.Fatal(source)
	}
	for _, tc := range []struct {
		status string
		output []gestureFrame
		onset  float64
	}{
		{"match", turn(6, -24), 1.2},
		{"different", turn(6, 24), 1.2},
		{"different", turn(6, -12), 1.2},
		{"drift", turn(10, -21), 2},
		{"missing", neutralGestureFrames(26), -1},
		{"unclear", make([]gestureFrame, 26), -1},
	} {
		checks := checkGestures(source, tc.output)
		if len(checks) != 1 {
			t.Fatal(checks)
		}
		got := checks[0]
		if got.Status != tc.status || got.Start != 1.2 || got.End != 1.8 || got.Evidence == "" ||
			tc.onset < 0 && got.Observed != nil || tc.onset >= 0 && (got.Observed == nil || *got.Observed != tc.onset) {
			t.Fatalf("%s: %+v", tc.status, got)
		}
		data, err := json.Marshal(got)
		var fields map[string]any
		if err != nil || json.Unmarshal(data, &fields) != nil || len(fields) != 6 || fields["action"] != "turn_left" || fields["status"] != tc.status ||
			fields["start"] != 1.2 || fields["end"] != 1.8 || fields["evidence"] == nil || (fields["observed"] == nil) != (tc.onset < 0) {
			t.Fatalf("malformed evidence %q", data)
		}
	}
}

func TestGesturesDoNotReuseOutputOrInferActionFromOneFrame(t *testing.T) {
	frames := neutralGestureFrames(28)
	for i := range frames {
		frames[i].yaw = -25
	}
	frames[8].roll = 30
	frames[9].pitch = 24
	frames[15].hands = []gesturePoint{{0, -1}}
	frames[20].width = .6
	if a := gestureEvents(frames); len(a) != 0 {
		t.Fatalf("still profile or outlier: %+v", a)
	}
	frames = neutralGestureFrames(28)
	for _, i := range []int{5, 6, 7, 12, 13, 14} {
		frames[i].yaw = 25
	}
	src := gestureEvents(frames)
	for _, i := range []int{12, 13, 14} {
		frames[i].yaw = 0
	}
	checks := checkGestures(src, frames)
	if len(checks) != 2 || checks[0].Status != "match" || checks[1].Status != "missing" {
		t.Fatalf("reused a gesture: %+v", checks)
	}
}

func TestGesturesUseHandPathAndFinalPose(t *testing.T) {
	src := neutralGestureFrames(32)
	src[2].hands = []gesturePoint{{-.2, -.4}}
	src[3].hands = []gesturePoint{{-.55, -.4}}
	src[4].hands = []gesturePoint{{-.95, -.25}}
	for i := 8; i < 12; i++ {
		src[i].pitch = 14
	}
	for i := 13; i < 16; i++ {
		src[i].roll = -24
	}
	for i := 19; i < 23; i++ {
		src[i].width = .47
	}
	for i := 26; i < 29; i++ {
		src[i].hands = []gesturePoint{{-.25, -1.1}}
	}
	for i := 29; i < len(src); i++ {
		src[i].armHigh = true
	}
	out := checkGestures(gestureEvents(src), src)
	expected := []string{"hair_sweep_left", "look_down", "tilt_right", "approach", "hand_over_head"}
	if len(out) != len(expected) {
		t.Fatal(out)
	}
	for i, check := range out {
		if check.Action != expected[i] || check.Status != "match" {
			t.Fatalf("%d: %+v", i, check)
		}
	}
	dst := neutralGestureFrames(32)
	for i := 19; i < len(dst); i++ {
		dst[i].width = .47
	}
	out = checkGestures(gestureEvents(src), dst)
	if out[0].Status != "unclear" || out[3].Status != "different" || out[4].Status != "unclear" {
		t.Fatalf("missing hands and changed final placement: %+v", out)
	}
}

func TestGesturesRejectMultipleSubjectsAndLowConfidenceJoints(t *testing.T) {
	r := visionRow{
		Faces: [][]float64{{.5, .4, .4, .2, .95, -12, 4, 3}},
		Hands: [][][]float64{{{.1, .1, .8}, {.2, .2, .6}, {.2, .2, .1}}},
	}
	p := r.pose()
	if p.width != .4 || p.yaw != -12 || len(p.hands) != 0 {
		t.Fatal(p)
	}
	r.Hands[0][2][2] = .8
	if p = r.pose(); len(p.hands) != 1 || p.hands[0].x > -.7 || p.hands[0].y > -.8 {
		t.Fatal(p)
	}
	r.Faces = append(r.Faces, r.Faces[0])
	if p = r.pose(); p.width != 0 || len(p.hands) > 0 {
		t.Fatalf("ambiguous cast: %+v", p)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if checks := directorGestures(ctx, "none", "none", false); checks != nil {
		t.Fatal("claimed evidence without a detector")
	}
}

func TestGestureCacheBoundToContent(t *testing.T) {
	gestureSlot <- struct{}{}
	prior := gestureCache
	defer func() { gestureCache = prior; <-gestureSlot }()
	file := filepath.Join(t.TempDir(), "source.mp4")
	body := []byte("cached input")
	if err := os.WriteFile(file, body, 0600); err != nil {
		t.Fatal(err)
	}
	gestureCache = []gestureEntry{
		{sha256.Sum256(body), time.Now().Add(-time.Minute), neutralGestureFrames(3)},
		{sha256.Sum256(body), time.Now().Add(time.Minute), neutralGestureFrames(8)},
	}
	if got := gestureTrack(t.Context(), file); len(got) != 8 || len(gestureCache) != 1 {
		t.Fatalf("wrong cache entry: %d", len(got))
	}
	if err := os.WriteFile(file, []byte("new contents"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := gestureTrack(t.Context(), file); got != nil {
		t.Fatal("used old measurements for replaced media")
	}
}
