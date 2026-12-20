package agent

import (
	"image"
	"math"
	"slices"
	"strings"
	"testing"

	"creator-backend/internal/videoanalysis"
)

func TestWindOcclusionRequiresMovingStrandsAndRecovery(t *testing.T) {
	box := image.Rect(10, 10, 110, 110)
	frame := image.NewGray(image.Rect(0, 0, 120, 120))
	for i := range frame.Pix {
		frame.Pix[i] = 155
	}
	light, lines := crossingTexture(frame, box)
	clear := actionSample{face: box, light: light, lines: lines}
	if lines != 0 || light != 155 {
		t.Fatal("flat background registered texture")
	}
	shadow := func(n int) actionSample {
		for y := 50; y < 90; y++ {
			for x := 30; x < 90; x++ {
				frame.Pix[y*frame.Stride+x] = 100
				if (x/4+y+n)%6 == 0 {
					frame.Pix[y*frame.Stride+x] = 32
				}
			}
		}
		light, lines := crossingTexture(frame, box)
		return actionSample{light: light, lines: lines}
	}
	a, b := shadow(0), shadow(2)
	samples := []actionSample{clear, clear, a, b, clear, clear, clear, clear, clear, a, b, clear}
	expected := []windOcclusion{{.2, .4}, {.9, 1.1}}
	if got := sweepWindows(samples); !slices.Equal(got, expected) {
		t.Fatalf("lost separate events: %+v", got)
	}
	for _, patch := range []actionSample{{light: 60}, {light: 150, lines: .1}, {light: 90, lines: .1, cut: true}, clear} {
		if got := sweepWindows([]actionSample{clear, clear, patch, patch, clear, clear, clear}); got == nil || len(got) != 0 {
			t.Fatalf("false wind for %+v: %v", patch, got)
		}
	}
	if got := sweepWindows([]actionSample{clear, clear, clear, clear, clear, a, b}); got == nil || len(got) != 0 {
		t.Fatal("must re-acquire subject")
	}
	if got := sweepWindows(make([]actionSample, 30)); got != nil {
		t.Fatal("lack of a subject must not imply a wind-free clip")
	}
	for _, length := range []float64{0, -1, 1.999, 15.1, math.NaN()} {
		if event, ok := CheckWindOcclusion(t.Context(), "", 0, length); event || ok {
			t.Fatal("invalid duration accepted")
		}
	}
}

func TestActionEvidenceSeparateScreenSidesAndCut(t *testing.T) {
	frames := make([]actionSample, 22)
	for i := 1; i <= 2; i++ {
		frames[i].right = 35
		frames[i+10].left = 40
	}
	// One hard cut and a global camera move have higher apparent motion.
	frames[10].right = 200
	frames[17] = actionSample{right: 60, top: 50}
	frames[18] = frames[17]
	shots := []videoanalysis.ShotReport{{Shot: videoanalysis.Shot{End: 1}}, {Shot: videoanalysis.Shot{Start: 1, End: 2.2}}}
	_, note := actionEvidence(nil, shots, frames, nil, "", true, true, true)
	for _, key := range []string{"0.2s: strongest side motion on screen-right", "1.2s: strongest side motion on screen-left", "Do not mirror"} {
		if !strings.Contains(note, key) {
			t.Fatalf("missing %s: %s", key, note)
		}
	}
	for _, override := range []string{"Action: \"use opposite hand\".", "Action beats 0.4s."} {
		_, text := actionEvidence(nil, shots, frames, nil, "\nShot 2 [1-2.2s]: "+override, true, true, true)
		if strings.Contains(text, "screen-left") || !strings.Contains(text, "screen-right") {
			t.Fatalf("ignored explicit action %q: %s", override, text)
		}
	}
	_, text := actionEvidence(nil, shots, frames, nil, "", false, true, false)
	if strings.Contains(text, "screen-left") || strings.Contains(text, "screen-right") {
		t.Fatal("disabled hand hints were sent")
	}
}

func TestMotionTilesPreserveCameraAndOcclusionPeaks(t *testing.T) {
	frames := make([]actionSample, 50)
	for i := range frames {
		size := 100 - i/2
		frames[i] = actionSample{face: image.Rect(0, 0, size, size)}
	}
	shots := []videoanalysis.ShotReport{{Shot: videoanalysis.Shot{End: 5}}}
	times := []float64{0, .7, 2.1, 3, 4.9}
	samples, note := actionEvidence(slices.Clone(times), shots, frames, []windOcclusion{{1.2, 1.5}, {3.8, 4.9}}, "", true, true, true)
	if !slices.IsSorted(samples) || len(samples) > 18 || !strings.Contains(note, "opens wider") || !strings.Contains(note, "wind gust") {
		t.Fatalf("missing measured visual cues: %v %s", samples, note)
	}
	for _, at := range append(times, 1.3, 4.3) {
		if !slices.Contains(samples, at) {
			t.Fatalf("dropped keyframe %.2f: %v", at, samples)
		}
	}
	_, override := actionEvidence(nil, shots, frames, nil, "\nShot 1 [0-5s]: Slow push-in.", true, true, true)
	if strings.Contains(override, "opens wider") {
		t.Fatal("overrode manual camera direction")
	}
	_, off, wind := observeShotAction(t.Context(), "", nil, nil, "Match the reference shot sequence within the target duration: cut timing and rhythm.", false)
	if off != "" || wind != nil {
		t.Fatal("disabled cues produced notes")
	}
}
