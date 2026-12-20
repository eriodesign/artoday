package agent

import (
	"context"
	"image"
	"image/color"
	"testing"
)

func TestCanvasFiltersKeepStraightAlpha(t *testing.T) {
	img := image.NewNRGBA(image.Rect(7, 2, 10, 3))
	img.SetNRGBA(7, 2, color.NRGBA{R: 30, G: 80, B: 140, A: 100})
	img.SetNRGBA(8, 2, color.NRGBA{R: 200, G: 200, B: 200, A: 255})
	img.SetNRGBA(9, 2, color.NRGBA{R: 10, G: 10, B: 10, A: 0})
	run := func(op string, args map[string]any) color.NRGBA {
		dst, err := filterPixels(context.Background(), img, op, args)
		if err != nil {
			t.Fatal(err)
		}
		first := color.NRGBAModel.Convert(dst.At(0, 0)).(color.NRGBA)
		if first.A != 100 || dst.Bounds().Dx() != 3 {
			t.Fatal(op, first)
		}
		return first
	}
	if got := run("invert", nil); got != (color.NRGBA{R: 225, G: 175, B: 115, A: 100}) {
		t.Error(got)
	}
	for _, op := range []string{"color_adjust", "levels"} {
		if got := run(op, map[string]any{"black_point": 0, "white_point": 255}); got != img.NRGBAAt(7, 2) {
			t.Error(op, got)
		}
	}
	if got := run("grayscale", nil); got.R != got.B || got.R != got.G {
		t.Error(got)
	}
	if got := run("threshold", nil); got.R != 0 || got.G != 0 || got.B != 0 {
		t.Error(got)
	}
	if got := run("pixelate", nil); got.R != 152 {
		t.Error(got)
	}
	if got := run("sharpen", nil); got.R >= 30 {
		t.Error(got)
	}
	if out, err := filterPixels(context.Background(), img, "trim_alpha", map[string]any{"alpha_threshold": 100}); err != nil || out.Bounds().Dx() != 1 {
		t.Error(out, err)
	}
	if _, err := filterPixels(context.Background(), img, "levels", map[string]any{"black_point": 190, "white_point": 150}); err == nil {
		t.Error("invalid levels accepted")
	}
	if _, err := filterPixels(context.Background(), img, "unknown", nil); err == nil {
		t.Error("unknown operation silently returned the source")
	}
	if _, err := filterPixels(context.Background(), image.NewNRGBA(image.Rect(0, 0, 2, 1)), "trim_alpha", nil); err == nil {
		t.Error("fully transparent image is empty")
	}
}

func TestMaskExtractionProducesOpaqueGrayscale(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 2, 1))
	src.SetNRGBA(0, 0, color.NRGBA{255, 0, 0, 128})
	src.SetNRGBA(1, 0, color.NRGBA{255, 255, 255, 0})
	for op, v := range map[string]uint8{"alpha_mask": 128, "luma_mask": 38} {
		mask, err := filterPixels(context.Background(), src, op, nil)
		if err != nil {
			t.Fatal(err)
		}
		if got := mask.At(0, 0); got != (color.NRGBA{v, v, v, 255}) {
			t.Errorf("%s got %v", op, got)
		}
		if got := mask.At(1, 0); got != (color.NRGBA{0, 0, 0, 255}) {
			t.Errorf("%s got %v", op, got)
		}
	}
}

func TestToneCurvePreservesSourceAlphaAndBounds(t *testing.T) {
	img := image.NewNRGBA(image.Rect(5, 8, 261, 9))
	for x := 0; x <= 255; x++ {
		img.SetNRGBA(5+x, 8, color.NRGBA{R: uint8(x), G: 128, B: 224, A: 93})
	}
	args := map[string]any{"curve_black": 8, "curve_low": 45, "curve_mid": 154, "curve_high": 210, "curve_white": 250}
	out, err := filterPixels(context.Background(), img, "curves", args)
	if err != nil {
		t.Fatal(err)
	}
	if out.Bounds().Size() != img.Bounds().Size() {
		t.Fatal(out.Bounds())
	}
	for x, v := range map[int]uint8{0: 8, 32: 27, 64: 45, 128: 154, 192: 210, 224: 230, 255: 250} {
		got := out.At(x, 0).(color.NRGBA)
		if got != (color.NRGBA{R: v, G: 154, B: 230, A: 93}) {
			t.Errorf("x=%d got=%v", x, got)
		}
		if img.NRGBAAt(5+x, 8).R != uint8(x) {
			t.Fatal("source overwritten")
		}
	}
	for _, v := range []any{-1, 256, 12.5, "10"} {
		if _, err := filterPixels(context.Background(), img, "curves", map[string]any{"curve_mid": v}); err == nil {
			t.Fatal("accepted invalid point", v)
		}
	}
}
