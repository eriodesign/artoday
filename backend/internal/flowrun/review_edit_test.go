package flowrun

import (
	"encoding/json"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestReviewEdit(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	ctx := t.Context()
	src := filepath.Join(t.TempDir(), "test.mp4")
	dst := filepath.Join(t.TempDir(), "preview.mp4")
	if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=144x256:r=30:d=2", "-vf", "drawbox=color=white:t=fill:h=24", "-c:v", "libx264", src).Run(); err != nil {
		t.Fatal(err)
	}
	var e ReviewEdit
	if err := json.Unmarshal([]byte(`{"fps":24,"shots":[{"in":0.2,"out":1.3,"frames":24,"crop_top":30},{"in":1.3,"out":2,"frames":17}]}`), &e); err != nil {
		t.Fatal(err)
	}
	e.Shots[0].File, e.Shots[1].File = src, src
	if err := e.Render(ctx, dst); err != nil {
		t.Fatal(err)
	}
	b, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-i", dst, "-vf", "crop=4:4:64:6", "-pix_fmt", "gray", "-f", "rawvideo", "-").Output()
	if err != nil || len(b) != 41*16 || b[0] > 48 || b[24*16] < 200 {
		t.Fatalf("crop or timing error: %d bytes, %v", len(b), err)
	}
	if e.Render(ctx, dst) == nil {
		t.Fatal("overwrote an existing review")
	}
	e.Shots[0].Frames = 2
	if e.Render(ctx, src+".copy.mp4") == nil {
		t.Fatal("allowed extreme change of speed")
	}
}
