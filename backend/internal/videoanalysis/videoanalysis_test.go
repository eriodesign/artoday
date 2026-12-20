package videoanalysis

import (
	"context"
	"fmt"
	"math"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func runFFmpeg(t *testing.T, args ...string) {
	t.Helper()
	cmd := exec.Command("ffmpeg", append([]string{"-nostdin", "-y", "-v", "error"}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg failed: %v\n%s", err, string(out))
	}
}

func writeRawRGBVideo(t *testing.T, outPath string, w, h, fps int, frames [][]byte) {
	t.Helper()
	cmd := exec.Command("ffmpeg",
		"-nostdin", "-y", "-v", "error",
		"-f", "rawvideo", "-pix_fmt", "rgb24", "-s", fmt.Sprintf("%dx%d", w, h), "-r", fmt.Sprintf("%d", fps),
		"-i", "pipe:0",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-preset", "ultrafast",
		outPath,
	)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	for _, fr := range frames {
		if _, err := stdin.Write(fr); err != nil {
			t.Fatal(err)
		}
	}
	_ = stdin.Close()
	if err := cmd.Wait(); err != nil {
		t.Fatalf("encode raw video failed: %v", err)
	}
}

func makeCheckerFrame(w, h, block int, c1, c2 [3]byte) []byte {
	buf := make([]byte, w*h*3)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := c1
			if ((x/block)+(y/block))%2 == 1 {
				c = c2
			}
			off := (y*w + x) * 3
			buf[off], buf[off+1], buf[off+2] = c[0], c[1], c[2]
		}
	}
	return buf
}

func makeStripeFrame(w, h int, c1, c2 [3]byte) []byte {
	buf := make([]byte, w*h*3)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := c1
			if ((x+y)/16)%2 == 0 {
				c = c2
			}
			off := (y*w + x) * 3
			buf[off], buf[off+1], buf[off+2] = c[0], c[1], c[2]
		}
	}
	return buf
}

func makeDotPatternFrame(w, h int, bg, fg [3]byte) []byte {
	buf := make([]byte, w*h*3)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			dx := (x % 24) - 12
			dy := (y % 24) - 12
			c := bg
			if dx*dx+dy*dy < 49 {
				c = fg
			}
			off := (y*w + x) * 3
			buf[off], buf[off+1], buf[off+2] = c[0], c[1], c[2]
		}
	}
	return buf
}

func TestDetectShotsAmidMotion(t *testing.T) {
	// Simulate a busy take where the candidate falls below the long-window
	// threshold and the next frame is too active to count as a quiet jump.
	const n, cut = 40, 20
	before := GrayFrame{W: 2, H: 2, Pix: []byte{70, 170, 170, 70}}
	after := GrayFrame{W: 2, H: 2, Pix: []byte{170, 70, 170, 70}}
	for _, tc := range []struct {
		name   string
		adjust func(*FrameTrack)
		want   int
	}{
		{"cut into motion", nil, 2},
		{"sustained movement", func(tr *FrameTrack) {
			tr.PixDiff[cut+1] = 0.15
		}, 1},
		{"pan with similar colour distribution", func(tr *FrameTrack) {
			tr.HistDist[cut], tr.PixDiff[cut] = 0.07, 0.21
		}, 1},
		{"brief occlusion", func(tr *FrameTrack) {
			tr.Thumbs[cut+3] = before
		}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tr := &FrameTrack{
				FPS: 20, Thumbs: make([]GrayFrame, n), Luma: make([]float64, n),
				HistDist: make([]float64, n), PixDiff: make([]float64, n), Changed: make([]float64, n),
			}
			for i := range tr.Thumbs {
				tr.Luma[i], tr.Thumbs[i] = 120, before
				if i >= cut {
					tr.Thumbs[i] = after
				}
				tr.HistDist[i], tr.PixDiff[i], tr.Changed[i] = 0.07, 0.06, 0.13
			}
			tr.HistDist[cut], tr.PixDiff[cut], tr.Changed[cut] = 0.24, 0.15, 0.57
			tr.PixDiff[cut+1], tr.Changed[cut+1] = 0.09, 0.32
			if tc.adjust != nil {
				tc.adjust(tr)
			}
			shots := DetectShots(tr, DetectOptions{})
			if len(shots) != tc.want || (tc.want == 2 && shots[1].StartFrame != cut) {
				t.Fatalf("expected %d shots, got %+v", tc.want, shots)
			}
		})
	}
}

func TestAnalyzeVideoHardCutAndFade(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "cuts_and_fade.mp4")

	// Shot 1 (0..1.5s): orange/navy checker
	// Hard cut at 1.5s
	// Shot 2 (1.5..3.0s): teal/cream diagonal stripes
	// Fade through black (3.0..3.6s)
	// Shot 3 (3.6..5.1s): magenta/dark dots
	w, h, fps := 320, 180, 20
	s1 := makeCheckerFrame(w, h, 24, [3]byte{220, 90, 30}, [3]byte{25, 45, 110})
	s2 := makeStripeFrame(w, h, [3]byte{20, 170, 150}, [3]byte{245, 240, 210})
	s3 := makeDotPatternFrame(w, h, [3]byte{40, 20, 60}, [3]byte{240, 80, 180})

	var frames [][]byte
	for i := 0; i < 30; i++ {
		frames = append(frames, s1)
	}
	for i := 0; i < 30; i++ {
		frames = append(frames, s2)
	}
	// Fade out to black (6 frames), hold black (3 frames), fade in from black (6 frames).
	scaleFrame := func(src []byte, factor float64) []byte {
		out := make([]byte, len(src))
		for i, v := range src {
			out[i] = byte(clampFloat(math.Round(float64(v)*factor), 0, 255))
		}
		return out
	}
	for i := 1; i <= 6; i++ {
		frames = append(frames, scaleFrame(s2, 1.0-float64(i)/6.0))
	}
	black := make([]byte, w*h*3)
	for i := 0; i < 3; i++ {
		frames = append(frames, black)
	}
	for i := 1; i <= 6; i++ {
		frames = append(frames, scaleFrame(s3, float64(i)/6.0))
	}
	for i := 0; i < 30; i++ {
		frames = append(frames, s3)
	}
	writeRawRGBVideo(t, path, w, h, fps, frames)

	res, err := AnalyzeVideo(context.Background(), path, AnalyzeOptions{
		IncludeMotion:  true,
		IncludePalette: true,
	})
	if err != nil {
		t.Fatalf("AnalyzeVideo error: %v", err)
	}
	if res.ShotCount != 3 {
		t.Fatalf("expected 3 shots, got %d: %+v", res.ShotCount, res.Shots)
	}
	if res.Shots[1].TransitionIn != "cut" {
		t.Errorf("shot 2 expected transition_in=cut, got %q", res.Shots[1].TransitionIn)
	}
	if res.Shots[2].TransitionIn != "fade" {
		t.Errorf("shot 3 expected transition_in=fade, got %q (detail=%+v)", res.Shots[2].TransitionIn, res.Shots[2].Transition)
	}
	if res.Shots[2].Transition == nil || res.Shots[2].Transition.Via != "black" {
		t.Errorf("shot 3 expected fade via black, got %+v", res.Shots[2].Transition)
	}
	if res.Blueprint == nil || len(res.Blueprint.Shots) != 3 || res.Blueprint.Ratio != "16:9" {
		t.Errorf("unexpected blueprint: %+v", res.Blueprint)
	}
	if res.Palette == nil || len(res.Palette.Colours) == 0 {
		t.Errorf("expected extracted colour palette")
	}
}

func TestAnalyzeVideoDissolveAndWipe(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	dir := t.TempDir()
	w, h, fps := 320, 180, 20
	s1 := makeCheckerFrame(w, h, 20, [3]byte{230, 80, 40}, [3]byte{30, 50, 120})
	s2 := makeDotPatternFrame(w, h, [3]byte{35, 130, 95}, [3]byte{245, 225, 90})

	// 1) Cross-dissolve video (0.8s linear blend).
	dissolvePath := filepath.Join(dir, "dissolve.mp4")
	var dFrames [][]byte
	for i := 0; i < 30; i++ {
		dFrames = append(dFrames, s1)
	}
	for i := 1; i <= 16; i++ {
		alpha := float64(i) / 17.0
		blended := make([]byte, len(s1))
		for p := range s1 {
			blended[p] = byte(math.Round((1-alpha)*float64(s1[p]) + alpha*float64(s2[p])))
		}
		dFrames = append(dFrames, blended)
	}
	for i := 0; i < 30; i++ {
		dFrames = append(dFrames, s2)
	}
	writeRawRGBVideo(t, dissolvePath, w, h, fps, dFrames)

	resD, err := AnalyzeVideo(context.Background(), dissolvePath, AnalyzeOptions{})
	if err != nil {
		t.Fatalf("dissolve analyze failed: %v", err)
	}
	if resD.ShotCount != 2 || resD.Shots[1].TransitionIn != "dissolve" {
		t.Fatalf("expected 2 shots with dissolve, got count=%d shots=%+v", resD.ShotCount, resD.Shots)
	}

	// 2) Wipe right-to-left video (edge travels leftward).
	wipePath := filepath.Join(dir, "wipe.mp4")
	var wFrames [][]byte
	for i := 0; i < 30; i++ {
		wFrames = append(wFrames, s1)
	}
	for i := 1; i <= 16; i++ {
		d := int(math.Round(float64(i) / 17.0 * float64(w)))
		fr := make([]byte, len(s1))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				off := (y*w + x) * 3
				src := s1
				if x >= w-d {
					src = s2
				}
				fr[off], fr[off+1], fr[off+2] = src[off], src[off+1], src[off+2]
			}
		}
		wFrames = append(wFrames, fr)
	}
	for i := 0; i < 30; i++ {
		wFrames = append(wFrames, s2)
	}
	writeRawRGBVideo(t, wipePath, w, h, fps, wFrames)

	resW, err := AnalyzeVideo(context.Background(), wipePath, AnalyzeOptions{})
	if err != nil {
		t.Fatalf("wipe analyze failed: %v", err)
	}
	if resW.ShotCount != 2 || resW.Shots[1].TransitionIn != "wipe" {
		t.Fatalf("expected 2 shots with wipe, got count=%d shots=%+v", resW.ShotCount, resW.Shots)
	}
	if resW.Shots[1].Transition == nil || resW.Shots[1].Transition.Direction != "left" {
		t.Errorf("expected wipe direction=left, got %+v", resW.Shots[1].Transition)
	}
}

func TestContinuousPullbackKeepsCutAndEffectEvidence(t *testing.T) {
	smooth := motionSpanFeatures{tracked: 31, zoom: .6, rx: .8, ry: .7}
	if !continuousPullback(smooth, 40, 24) {
		t.Fatal("a sustained, well tracked pullback should stay in one shot")
	}
	if continuousPullback(smooth, 12, 24) {
		t.Fatal("a short zoom may be an edit")
	}
	for _, vary := range []func(*motionSpanFeatures){
		func(f *motionSpanFeatures) { f.jumps = 1 },
		func(f *motionSpanFeatures) { f.tracked = 10 },
		func(f *motionSpanFeatures) { f.back = 1 },
		func(f *motionSpanFeatures) { f.ry = .25 },
		func(f *motionSpanFeatures) { f.softBoth = true },
	} {
		f := smooth
		vary(&f)
		if continuousPullback(f, 40, 24) {
			t.Fatalf("should retain possible transition: %+v", f)
		}
	}
}

func TestAnalyzeMotionStaggeredBarsAndStaticElement(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "stagger.mp4")
	w, h, fps := 360, 240, 15

	drawRect := func(buf []byte, x0, y0, rw, rh int, col [3]byte) {
		for y := max(0, y0); y < min(h, y0+rh); y++ {
			for x := max(0, x0); x < min(w, x0+rw); x++ {
				off := (y*w + x) * 3
				buf[off], buf[off+1], buf[off+2] = col[0], col[1], col[2]
			}
		}
	}

	var frames [][]byte
	for f := 0; f < 45; f++ {
		buf := make([]byte, w*h*3)
		for i := 0; i < w*h; i++ {
			buf[i*3], buf[i*3+1], buf[i*3+2] = 245, 245, 248
		}
		// Static horizontal rule at top.
		drawRect(buf, 20, 18, 320, 6, [3]byte{30, 35, 50})
		// Three staggered cards appearing at frames 6, 15, 24 (0.6s apart, each ~0.3s fade/grow).
		starts := []int{6, 15, 24}
		for idx, st := range starts {
			if f >= st {
				p := clampFloat(float64(f-st+1)/5.0, 0, 1)
				rw := int(math.Round(80 * p))
				drawRect(buf, 30+idx*105, 80, rw, 110, [3]byte{40, 110, 235})
			}
		}
		frames = append(frames, buf)
	}
	writeRawRGBVideo(t, path, w, h, fps, frames)

	info, err := Probe(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	m, pal, err := AnalyzeMotion(context.Background(), path, info, 0, info.Duration)
	if err != nil {
		t.Fatalf("AnalyzeMotion failed: %v", err)
	}
	if len(m.Events) < 3 {
		t.Fatalf("expected >=3 motion events, got %d: %+v", len(m.Events), m.Events)
	}
	if len(m.Sequences) == 0 {
		t.Errorf("expected stagger sequence for 3 bars, events=%+v", m.Events)
	}
	if len(m.Static) == 0 {
		t.Errorf("expected static top rule detected")
	}
	if pal == nil || pal.Background == "" {
		t.Errorf("expected palette background colour")
	}
}

func TestMeasureCurveGSAPEasingAndCompare(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	dir := t.TempDir()
	w, h, fps := 320, 200, 30

	renderSlideVideo := func(filename string, easeFn func(u float64) float64) string {
		p := filepath.Join(dir, filename)
		var frames [][]byte
		for f := 0; f < 60; f++ {
			buf := make([]byte, w*h*3)
			for i := 0; i < w*h; i++ {
				buf[i*3], buf[i*3+1], buf[i*3+2] = 250, 250, 250
			}
			// Hold 6 frames, animate 24 frames (0.8s), hold 30 frames.
			var u float64
			switch {
			case f < 6:
				u = 0
			case f <= 30:
				u = float64(f-6) / 24.0
			default:
				u = 1
			}
			cx := 60.0 + 160.0*easeFn(u)
			x0 := int(math.Round(cx - 20))
			y0 := 80
			for y := y0; y < y0+40; y++ {
				for x := max(4, x0); x < min(w-4, x0+40); x++ {
					off := (y*w + x) * 3
					buf[off], buf[off+1], buf[off+2] = 20, 95, 240
				}
			}
			frames = append(frames, buf)
		}
		writeRawRGBVideo(t, p, w, h, fps, frames)
		return p
	}

	backOut17 := func(u float64) float64 {
		s := 1.7
		return 1 + (s+1)*math.Pow(u-1, 3) + s*math.Pow(u-1, 2)
	}
	power3Out := func(u float64) float64 {
		return 1 - math.Pow(1-u, 4)
	}

	refPath := renderSlideVideo("back_out.mp4", backOut17)
	samePath := renderSlideVideo("back_out_copy.mp4", backOut17)
	diffPath := renderSlideVideo("power3_out.mp4", power3Out)

	info, err := Probe(context.Background(), refPath)
	if err != nil {
		t.Fatal(err)
	}
	roi := [4]float64{0, 0, 1, 1} // normalized full frame
	refCurve, err := MeasureCurve(context.Background(), refPath, info, 0, 2.0, roi, CurveOptions{NormalizedROI: true})
	if err != nil {
		t.Fatalf("MeasureCurve ref failed: %v", err)
	}
	var xMove *CurveMove
	for i := range refCurve.Moves {
		if refCurve.Moves[i].Prop == "x" && !refCurve.Moves[i].Pulse {
			xMove = &refCurve.Moves[i]
			break
		}
	}
	if xMove == nil {
		t.Fatalf("expected horizontal move, got %+v", refCurve.Moves)
	}
	if !strings.HasPrefix(xMove.Ease, "back.out(") {
		t.Errorf("expected back.out ease, got %q (rmse=%.3f, overshoot=%.1f%%)", xMove.Ease, xMove.RMSE, xMove.OvershootPct)
	}
	if xMove.RMSE > 0.05 {
		t.Errorf("expected low RMSE <= 0.05, got %.3f", xMove.RMSE)
	}
	if xMove.OvershootPct < 5.0 {
		t.Errorf("expected positive overshoot > 5%%, got %.1f%%", xMove.OvershootPct)
	}
	if !strings.Contains(xMove.GSAP, "gsap.fromTo") {
		t.Errorf("expected GSAP snippet, got %q", xMove.GSAP)
	}

	sameCurve, err := MeasureCurve(context.Background(), samePath, info, 0, 2.0, roi, CurveOptions{NormalizedROI: true})
	if err != nil {
		t.Fatal(err)
	}
	diffCurve, err := MeasureCurve(context.Background(), diffPath, info, 0, 2.0, roi, CurveOptions{NormalizedROI: true})
	if err != nil {
		t.Fatal(err)
	}
	cmpSame := CompareCurves(refCurve, sameCurve)
	cmpDiff := CompareCurves(refCurve, diffCurve)
	if len(cmpSame) == 0 || cmpSame[0].SameFamily == nil || !*cmpSame[0].SameFamily {
		t.Errorf("expected identical curve to match family: %+v", cmpSame)
	}
	if len(cmpDiff) == 0 || cmpDiff[0].SameFamily == nil || *cmpDiff[0].SameFamily {
		t.Errorf("expected different curve (power vs back) to report same_family=false: %+v", cmpDiff)
	}
}
