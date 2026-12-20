package agent

import (
	"context"
	"errors"
	"image"
	"image/color"
	"math"
	"testing"
)

func TestPanoramaView(t *testing.T) {
	for _, tc := range []struct {
		ratio string
		w, h  int
	}{{"16:9", 1920, 1080}, {"9:16", 1080, 1920}, {"4:5", 1536, 1920}, {"1:1", 1920, 1920}} {
		v, err := ParsePanorama(map[string]any{"aspect_ratio": tc.ratio})
		if err != nil || v.Width != tc.w || v.Height != tc.h || v.FOV != 85 {
			t.Fatal(tc, v, err)
		}
	}
	for _, bad := range []map[string]any{{"yaw": -181.0}, {"pitch": 91.0}, {"pitch": 2.5}, {"fov": 29.0}, {"fov": 121.0}, {"yaw": math.NaN()}, {"pitch": true}, {"aspect_ratio": "auto"}} {
		if _, err := ParsePanorama(bad); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
}

func TestPanoramaSeamAndPoles(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 8, 4))
	// Distinct values at the seam and at the center.
	for y := 0; y < 4; y++ {
		for x := 0; x < 8; x++ {
			src.SetNRGBA(x, y, color.NRGBA{uint8(x * x * 4), uint8(y * 60), 0, 255})
		}
	}
	for _, tc := range []struct {
		yaw, pitch float64
		r, g       uint8
	}{
		{0, 0, 50, 90}, {90, 0, 122, 90}, {-90, 0, 10, 90}, {180, 0, 98, 90}, {-180, 0, 98, 90}, {0, 90, 50, 0}, {0, -90, 50, 180},
	} {
		dst, err := projectPanorama(context.Background(), src, PanoramaView{Yaw: tc.yaw, Pitch: tc.pitch, FOV: 90, Width: 1, Height: 1})
		if err != nil {
			t.Fatal(err)
		}
		if got := dst.At(0, 0); got != (color.RGBA{tc.r, tc.g, 0, 255}) {
			t.Fatalf("%v got %v", tc, got)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := projectPanorama(ctx, src, PanoramaView{}); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := projectPanorama(context.Background(), image.NewRGBA(image.Rect(0, 0, 4, 4)), PanoramaView{}); err == nil {
		t.Fatal("accepted square input")
	}
}
