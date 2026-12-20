package storage

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"os/exec"
	"testing"
)

func TestToolFrames(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	img := image.NewNRGBA(image.Rect(0, 0, 40, 40))
	for y := 5; y < 35; y++ {
		for x := 5; x < 35; x++ {
			img.Set(x, y, color.Black)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	src, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "demo.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		op, choice   string
		source, want image.Point
	}{
		{"translate", "original", image.Pt(80, 60), image.Pt(40, 30)},
		{"translate", "original", image.Pt(60, 80), image.Pt(30, 40)},
		{"cutout", "4:5", image.Pt(60, 80), image.Pt(32, 40)},
		{"standard", "original", image.Pt(60, 80), image.Pt(240, 320)},
		{"standard", "1:1", image.Pt(60, 80), image.Pt(320, 320)},
	} {
		ratio, err := ToolAspect(tc.choice, tc.source)
		if err != nil {
			t.Fatal(err)
		}
		f, err := s.FinishToolFrame(tc.op, "", src.URL, "", "#ffffff", 320, 8, ratio)
		if err != nil {
			t.Fatal(err)
		}
		if image.Pt(f.Width, f.Height) != tc.want {
			t.Fatal(tc, f.Width, f.Height)
		}
		if tc.op == "cutout" {
			out, err := s.LoadImage(f.URL)
			if err != nil || out.NRGBAAt(0, 0).A != 0 {
				t.Fatal("lost alpha")
			}
		}
	}
	if _, err := ToolAspect("other", image.Point{}); err == nil {
		t.Fatal("invalid aspect")
	}
}

func TestToolVideoFrames(t *testing.T) {
	for _, bin := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(bin); err != nil {
			t.Skip(bin)
		}
	}
	s := New(t.TempDir(), 20<<20)
	ctx := context.Background()
	data, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:size=160x90:duration=0.3", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil {
		t.Fatal(err)
	}
	frame, err := VideoAspect(ctx, "original", data)
	if err != nil || frame != image.Pt(160, 90) {
		t.Fatal(frame, err)
	}
	src, err := s.SaveBytes(data, "mp4", "video/mp4", "test.mp4", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	unchanged, err := s.FitToolVideo(ctx, src, frame)
	if err != nil || unchanged != src {
		t.Fatal("unnecessary video conversion", err)
	}
	result, err := s.FitToolVideo(ctx, src, image.Pt(9, 16))
	if err != nil {
		t.Fatal(err)
	}
	size, err := videoFrame(ctx, result.DiskPath)
	if err != nil || size != image.Pt(90, 160) {
		t.Fatal(size, err)
	}
}
