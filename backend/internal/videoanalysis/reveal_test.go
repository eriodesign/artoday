package videoanalysis

import "testing"

func makeRevealFrame(w, h int, bg, fg byte) GrayFrame {
	pix := make([]byte, w*h)
	cx0, cx1 := w*24/100, w*76/100
	cy0, cy1 := h*18/100, h*90/100
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			v := bg
			if x >= cx0 && x < cx1 && y >= cy0 && y < cy1 {
				v = fg
			}
			pix[y*w+x] = v
		}
	}
	return GrayFrame{W: w, H: h, Pix: pix}
}

func TestDetectRevealSameRoomTransformation(t *testing.T) {
	const w, h = 48, 80
	before := makeRevealFrame(w, h, 180, 60)
	after := makeRevealFrame(w, h, 184, 215)
	thumbs := make([]GrayFrame, 100)
	for i := 0; i < 45; i++ {
		thumbs[i] = before
	}
	for i := 45; i < 100; i++ {
		thumbs[i] = after
	}
	track := &FrameTrack{FPS: 10, Thumbs: thumbs, Duration: 10}
	shots := []ShotReport{
		{Shot: Shot{Index: 1, StartFrame: 0, EndFrame: 45, Start: 0, End: 4.5, Duration: 4.5, TransitionIn: "start"}},
		{Shot: Shot{
			Index: 2, StartFrame: 45, EndFrame: 100, Start: 4.5, End: 10, Duration: 5.5, TransitionIn: "fade",
			Transition: &TransitionDetail{Type: "fade", Via: "white", StartFrame: 41, EndFrame: 49, Start: 4.1, End: 4.9, Duration: 0.8},
		}},
	}
	cue := DetectReveal(track, shots, 10)
	if cue == nil {
		t.Fatal("expected reveal cue for same-room white-fade transformation")
	}
	if cue.RevealShot != 2 || cue.Transition != "fade_white" || cue.Confidence < 0.85 {
		t.Fatalf("unexpected reveal cue: %+v", cue)
	}
}

func TestDetectRevealIgnoresConsistentOutfitAndSceneChange(t *testing.T) {
	const w, h = 48, 80
	// Case 1: Consistent outfit in same room across a cut.
	sameA := makeRevealFrame(w, h, 180, 120)
	sameB := makeRevealFrame(w, h, 182, 128)
	thumbs := make([]GrayFrame, 100)
	for i := 0; i < 45; i++ {
		thumbs[i] = sameA
	}
	for i := 45; i < 100; i++ {
		thumbs[i] = sameB
	}
	track := &FrameTrack{FPS: 10, Thumbs: thumbs, Duration: 10}
	shots := []ShotReport{
		{Shot: Shot{Index: 1, StartFrame: 0, EndFrame: 45, Start: 0, End: 4.5, Duration: 4.5, TransitionIn: "start"}},
		{Shot: Shot{Index: 2, StartFrame: 45, EndFrame: 100, Start: 4.5, End: 10, Duration: 5.5, TransitionIn: "cut"}},
	}
	if cue := DetectReveal(track, shots, 10); cue != nil {
		t.Fatalf("unexpected reveal on consistent outfit: %+v", cue)
	}

	// Case 2: Whole-scene location change (outer border shifts as much as center).
	roomA := makeRevealFrame(w, h, 40, 60)
	roomB := makeRevealFrame(w, h, 210, 220)
	for i := 0; i < 45; i++ {
		thumbs[i] = roomA
	}
	for i := 45; i < 100; i++ {
		thumbs[i] = roomB
	}
	if cue := DetectReveal(track, shots, 10); cue != nil {
		t.Fatalf("unexpected reveal on full location change: %+v", cue)
	}
}
