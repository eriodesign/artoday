package flowrun

import (
	"bytes"
	"os/exec"
	"testing"
)

func TestDirectorOpeningFollowsStableScaleChange(t *testing.T) {
	samples := bytes.Repeat([]byte{230}, matchArea*6)
	for i := range 6 {
		size := 13
		if i < 3 {
			size = 16
		}
		for y := matchH/2 - size*2; y < matchH/2+size*2; y++ {
			for x := matchW/2 - size; x < matchW/2+size; x++ {
				samples[i*matchArea+y*matchW+x] = 35
			}
		}
	}
	p, ok := matchOpening(samples)
	if !ok || p.zoom < 1.13 || p.zoom > 1.24 || p.left != .5 || p.top != .5 {
		t.Fatalf("crop %+v", p)
	}
	// A coincidentally aligned pair amid an unrelated action cannot anchor a shot.
	clear(samples[4*matchArea : 5*matchArea])
	for _, bad := range [][]byte{nil, samples, bytes.Repeat([]byte{100}, matchArea*6)} {
		if _, ok := matchOpening(bad); ok {
			t.Fatal("reframed weak evidence")
		}
	}
	if !CanJoinVideo() {
		t.Skip("ffmpeg required")
	}
	filter := "format=yuv420p" + p.filter(90, 160, 30)
	raw, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=90x160:r=30:d=1", "-vf", filter, "-f", "rawvideo", "-").Output()
	if err != nil || len(raw) != 30*90*160*3/2 {
		t.Fatalf("changed frame count %d: %v", len(raw), err)
	}
}
