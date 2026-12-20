package videoanalysis

import (
	"encoding/json"
	"math"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// One uniform, textured card with optional side-to-side motion in each
// second. Provide known boundaries here to test the measurements separately
// from the detector, including deliberate cut-only edits.
func metricCard(move func(int) bool) reviewTrack {
	const w, h, fps, n = 48, 36, 10, 40
	frames := make([]RGBFrame, n)
	for i := range frames {
		shift := 0
		if move(i) {
			shift = (i % 2) * 4
		}
		frame := RGBFrame{W: w, H: h, Pix: make([]byte, w*h*3)}
		for p := 0; p < w*h; p++ {
			v := byte(55 + ((p%w+shift)/4%2)*80)
			frame.Pix[3*p], frame.Pix[3*p+1], frame.Pix[3*p+2] = v, v, v
		}
		frames[i] = frame
	}
	m := reviewTrack{FrameTrack: frameTrack(frames, fps, n/fps), palettes: make([][]float64, n)}
	for i := 0; i < n; i += 4 {
		m.palettes[i] = rgbToHSVHist(frames[i])
	}
	m.shots = []Shot{{Start: 0, End: 2, Duration: 2, StartFrame: 0, EndFrame: 20}, {Start: 2, End: 4, Duration: 2, StartFrame: 20, EndFrame: 40, TransitionIn: "cut"}}
	return m
}

func measureCards(t *testing.T, a, b reviewTrack, joins ...float64) EditReview {
	t.Helper()
	review := compareShots(a.shots, b.shots, nil, a.FPS, false)
	review.measure(t.Context(), a, b, joins)
	return review
}

func TestDirectorBlankFramesOnSourceClock(t *testing.T) {
	still := func(int) bool { return false }
	for _, tc := range []struct {
		name      string
		from, to  int
		value     byte
		match     bool
		wantShots []int
	}{
		{"black opening", 0, 5, 0, false, []int{0}},
		{"bright tail", 36, 40, 253, false, []int{1}},
		{"across cut", 17, 23, 5, false, []int{0, 1}},
		{"intentional transition", 12, 24, 0, true, nil},
		{"brief flash", 8, 11, 255, false, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			source, output := metricCard(still), metricCard(still)
			for i := tc.from; i < tc.to; i++ {
				for p := range output.Thumbs[i].Pix {
					output.Thumbs[i].Pix[p] = tc.value
				}
				if tc.match {
					source.Thumbs[i] = output.Thumbs[i]
				}
			}
			r := compareShots(source.shots, output.shots, nil, source.FPS, false)
			r.checkBlanks(source, output)
			if len(tc.wantShots) > 0 {
				if r.Status != "attention" || !slices.Equal(r.Issues, []string{"blank_frames"}) {
					t.Fatalf("missing or duplicate flag %+v", r)
				}
			} else if len(r.Issues) > 0 || r.Status != "unverified" {
				t.Fatalf("false positive %+v", r)
			}
			for j, shot := range r.Shots {
				at := shot.BlankAt
				if (at != nil) != slices.Contains(tc.wantShots, j) || at != nil &&
					(*at < shot.Start || *at >= shot.End || *at*source.FPS < float64(tc.from) || *at*source.FPS >= float64(tc.to)) {
					t.Fatalf("bad blank sample for shot %d: %+v", j, shot)
				}
			}
		})
	}
}

func TestDirectorBlankStaticMovieAndManualCompatibility(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	dir := t.TempDir()
	src, out := filepath.Join(dir, "card.mp4"), filepath.Join(dir, "black.mp4")
	runFFmpeg(t, "-f", "lavfi", "-i", "color=black:s=128x96:r=12:d=2", "-vf", "drawbox=w=64:h=96:color=white:t=fill", src)
	runFFmpeg(t, "-f", "lavfi", "-i", "color=black:s=128x96:r=12:d=2", out)
	r := ReviewDirectorEdit(t.Context(), src, out, nil)
	if !slices.Equal(r.Issues, []string{"blank_frames"}) || len(r.Shots) != 1 ||
		r.Shots[0].BlankAt == nil || r.Shots[0].ReviewMotion != nil {
		t.Fatalf("missed a completely blank static shot %+v", r)
	}
	r = ReviewEdit(t.Context(), src, out, nil)
	data, err := json.Marshal(r)
	if err != nil || len(r.Issues) != 0 || len(r.Shots) != 1 || strings.Contains(string(data), "blank_at_sec") {
		t.Fatalf("manual review changed: %s %v", data, err)
	}
}

func TestDirectorProtectsDarkAndBrightScenes(t *testing.T) {
	source := GrayFrame{W: 2, H: 2, Pix: []byte{38, 182, 38, 182}}
	for _, frame := range []GrayFrame{
		{W: 2, H: 2, Pix: []byte{0, 11, 0, 11}},
		{W: 2, H: 2, Pix: []byte{236, 255, 236, 255}},
		{W: 2, H: 2, Pix: []byte{128, 128, 128, 128}},
	} {
		if unexpectedBlank(source, frame) {
			t.Errorf("unexpected blank for %v", frame.Pix)
		}
	}
}

func TestReviewMovementLossAndAbstention(t *testing.T) {
	both := metricCard(func(int) bool { return true })
	first := metricCard(func(i int) bool { return i < 20 })
	still := metricCard(func(int) bool { return false })
	r := measureCards(t, both, first, 2)
	if !slices.Equal(r.Issues, []string{"motion_loss"}) || r.Status != "attention" || r.WorstShot != 2 || !r.Shots[1].Loss ||
		r.Shots[1].Output != 0 || r.Shots[1].At < 2 || r.Shots[1].At >= 4 || r.Shots[1].Score != 0 || r.Shots[0].Score != 100 ||
		r.Metrics["motion"] != 50 || r.Metrics["rhythm"] != 50 {
		t.Fatalf("missed a frozen shot %+v", r)
	}
	encoded, err := json.Marshal(r)
	if err != nil || !strings.Contains(string(encoded), `"motion_output":0`) || !strings.Contains(string(encoded), `"score":0`) {
		t.Fatalf("a real zero must survive serialization %s %v", encoded, err)
	}
	same := measureCards(t, both, both, 2)
	if same.WorstShot != 0 || len(same.Issues) != 0 || same.Status != "unverified" {
		t.Fatalf("self-comparison cannot verify semantics: %+v", same)
	}
	for _, name := range []string{"structure", "transition", "motion", "rhythm", "color", "composition"} {
		if same.Metrics[name] != 100 {
			t.Errorf("%s mismatch for identical input %+v", name, same.Metrics)
		}
	}
	quiet := measureCards(t, still, still)
	if quiet.WorstShot != 0 || quiet.Shots[0].ReviewMotion != nil || len(quiet.Issues) != 0 {
		t.Fatalf("quiet scene: %+v", quiet)
	}
	for _, key := range []string{"motion", "rhythm", "camera"} {
		if _, ok := quiet.Metrics[key]; ok {
			t.Errorf("claimed %s without motion", key)
		}
	}
}

func TestReviewTimingIndependentOfEnergy(t *testing.T) {
	early := metricCard(func(i int) bool { return i >= 2 && i <= 9 })
	late := metricCard(func(i int) bool { return i >= 10 && i <= 17 })
	r := measureCards(t, early, late)
	if r.Metrics["motion"] != 100 || r.Metrics["rhythm"] > 25 || r.Shots[0].Score >= 75 || r.Shots[0].Loss {
		t.Fatalf("same amount of movement, different time: %+v", r)
	}
}

func TestReviewDetectsUnexpectedCutDuringContinuousMotion(t *testing.T) {
	source := metricCard(func(int) bool { return false })
	output := metricCard(func(int) bool { return false })
	// Match the case where the adjacent luma deltas look almost identical,
	// but only one of the two changes is an isolated cut.
	for i := 7; i <= 13; i++ {
		source.PixDiff[i] = .06
		output.PixDiff[i] = .007
	}
	source.PixDiff[10] = .1478
	output.PixDiff[10] = .1578
	output.shots = append(output.shots, Shot{StartFrame: 10, Start: 1, TransitionIn: "cut"})
	s := compareSeam(source, output, 1, 10, 40)
	if !s.Jump || s.At != 1 || s.Source != 14.78 || s.Output != 15.78 {
		t.Fatalf("missed an abrupt join %+v", s)
	}
	if compareSeam(source, source, 1, 10, 40).Jump || compareSeam(output, output, 1, 10, 40).Jump {
		t.Fatal("source motion or an intentional cut was flagged")
	}
	output.shots = output.shots[:2]
	if compareSeam(source, output, 1, 10, 40).Jump {
		t.Fatal("isolated motion without a confirmed new cut")
	}
	source.PixDiff[10] = .001
	source.PixDiff[9], source.PixDiff[11] = .001, .001
	r := measureCards(t, source, output, -1, 1, 2, 4, math.NaN())
	if len(r.Seams) != 2 || !r.Seams[0].Jump || r.Seams[1].Jump || !slices.Contains(r.Issues, "seam_jump") {
		t.Fatalf("seams on the wrong clock %+v", r)
	}
}

func TestReviewCameraDirectionAndCutMetric(t *testing.T) {
	a := reviewTrack{FrameTrack: movingCard(20, 20, 1, "pan", .5, 1.5, 2.5)}
	b := reviewTrack{FrameTrack: movingCard(20, 20, -1, "pan", .5, 1.5, 2.5)}
	breaks := make([]bool, len(a.Thumbs))
	same, ok := cameraSimilarity(t.Context(), a, a, breaks)
	reversed, known := cameraSimilarity(t.Context(), a, b, breaks)
	if !ok || !known || same != 1 || reversed > .4 {
		t.Fatalf("pan: %v %v %v %v", same, ok, reversed, known)
	}
	src := []Shot{{Duration: 1}, {Start: 1, Duration: 1, TransitionIn: "cut"}, {Start: 2, Duration: 1, TransitionIn: "cut"}}
	dst := []Shot{{Duration: 1}, {Start: 1, Duration: 1, TransitionIn: "jump"}}
	result := cutMetrics(src, dst)
	if val, ok := result["transition"]; !ok || val != 0 || result["structure"] != 67 {
		t.Fatalf("mismatched cuts: %v", result)
	}
	if _, ok := cutMetrics(src, dst[:1])["transition"]; ok {
		t.Fatal("reported transition without a match")
	}
}
