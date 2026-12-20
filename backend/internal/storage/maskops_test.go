package storage

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"testing"
)

func saveTestPNG(t *testing.T, s *Service, img image.Image) string {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	sf, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "x.png", "test")
	if err != nil {
		t.Fatal(err)
	}
	return sf.URL
}

func readTestImage(t *testing.T, s *Service, ref string) image.Image {
	t.Helper()
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		t.Fatal(err)
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	return img
}

// Mask a red patch on green, erode, dilate, invert, place on blue and composite back.
func TestMaskPipeline(t *testing.T) {
	s := New(t.TempDir(), 10<<20)
	screen := image.NewNRGBA(image.Rect(0, 0, 120, 80))
	photo := image.NewNRGBA(image.Rect(0, 0, 120, 80))
	for y := 0; y < 80; y++ {
		for x := 0; x < 120; x++ {
			inside := x >= 40 && x < 80 && y >= 20 && y < 60
			c := color.NRGBA{R: 5, G: 245, B: 10, A: 255}
			if inside {
				c = color.NRGBA{R: 210, G: 30, B: 40, A: 255}
			}
			screen.SetNRGBA(x, y, c)
			photo.SetNRGBA(x, y, color.NRGBA{R: uint8(x * 2), G: 90, B: uint8(y * 3), A: 255})
		}
	}
	a, W, H, err := s.KeyMask(saveTestPNG(t, s, screen))
	if err != nil {
		t.Fatal(err)
	}
	if a[50*W+60] < 0.99 || a[5*W+5] > 0.01 {
		t.Fatalf("key mask inside=%.2f outside=%.2f", a[50*W+60], a[5*W+5])
	}
	sf, err := s.SaveMask(a, W, H, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := readTestImage(t, s, sf.URL).(*image.Gray); !ok {
		t.Fatalf("mask should be saved as grayscale")
	}
	// Read grayscale masks by luminance.
	back, _, _, err := s.LoadMask(sf.URL, 0, 0)
	if err != nil || back[50*W+60] < 0.99 || back[5*W+5] > 0.01 {
		t.Fatalf("reload mask: %v", err)
	}

	shrunk := AdjustMask(a, W, H, -5, 0, 0, false)
	if shrunk[20*W+42] > 0.01 || shrunk[40*W+60] < 0.99 {
		t.Fatalf("shrink: edge=%.2f centre=%.2f", shrunk[20*W+42], shrunk[40*W+60])
	}
	grown := AdjustMask(a, W, H, 5, 0, 0, false)
	if grown[17*W+60] < 0.99 {
		t.Fatalf("grow should cover pixels just outside the subject")
	}
	inv := AdjustMask(a, W, H, 0, 0, 0, true)
	if inv[5*W+5] < 0.99 || inv[40*W+60] > 0.01 {
		t.Fatalf("invert")
	}
	sub := CombineMasks(a, shrunk, "subtract")
	if sub[40*W+60] > 0.01 || sub[20*W+41] < 0.99 {
		t.Fatalf("subtract should leave only the rim")
	}

	photoURL := saveTestPNG(t, s, photo)
	onScreen, err := s.PlaceOnScreen(photoURL, sf.URL, ScreenRGB("blue"), "test")
	if err != nil {
		t.Fatal(err)
	}
	os1 := readTestImage(t, s, onScreen.URL)
	if r, g, b, _ := os1.At(5, 5).RGBA(); r>>8 != 0 || g>>8 != 0 || b>>8 != 255 {
		t.Fatalf("outside the mask should be blue screen")
	}
	if r, _, _, _ := os1.At(60, 40).RGBA(); r>>8 != 120 {
		t.Fatalf("inside the mask should keep the photo pixel")
	}

	// Scale an overlay at twice the resolution to align with the base.
	big := image.NewNRGBA(image.Rect(0, 0, 240, 160))
	for y := 0; y < 160; y++ {
		for x := 0; x < 240; x++ {
			big.SetNRGBA(x, y, color.NRGBA{R: 250, G: 250, B: 250, A: 255})
		}
	}
	comp, err := s.Composite(photoURL, saveTestPNG(t, s, big), sf.URL, 1, false, "test")
	if err != nil {
		t.Fatal(err)
	}
	if comp.Width != 120 || comp.Height != 80 {
		t.Fatalf("composite size %dx%d", comp.Width, comp.Height)
	}
	raw, _ := os.ReadFile(comp.DiskPath)
	out, _, _ := image.Decode(bytes.NewReader(raw))
	if r, _, _, _ := out.At(60, 40).RGBA(); r>>8 < 240 {
		t.Fatalf("inside mask should be overlay")
	}
	if r, g, _, _ := out.At(5, 5).RGBA(); r>>8 > 20 || g>>8 < 80 || g>>8 > 100 {
		t.Fatalf("outside mask should stay base")
	}

	// Pixel locking preserves the original overlay size and pixels and downsamples the generated base from twice the size.
	locked, err := s.Composite(saveTestPNG(t, s, big), photoURL, sf.URL, 1, true, "test")
	if err != nil {
		t.Fatal(err)
	}
	if locked.Width != 120 || locked.Height != 80 {
		t.Fatalf("locked composite size %dx%d", locked.Width, locked.Height)
	}
	raw, _ = os.ReadFile(locked.DiskPath)
	out, _, _ = image.Decode(bytes.NewReader(raw))
	if r, g, b, _ := out.At(60, 40).RGBA(); r>>8 != 120 || g>>8 != 90 || b>>8 != 120 {
		t.Fatalf("locked region should be the photo's own pixel, got %d %d %d", r>>8, g>>8, b>>8)
	}
	if r, _, _, _ := out.At(5, 5).RGBA(); r>>8 < 240 {
		t.Fatalf("outside the mask should come from the (downscaled) base")
	}
}

func TestShapeMask(t *testing.T) {
	// On a 100 × 50 canvas, the upper-left 20% × 40% rectangle covers pixels (0..19, 0..19).
	r := ShapeMask(100, 50, 0, 0, 0.2, 0.4, false)
	if r[10*100+10] != 1 || r[10*100+20] != 0 || r[20*100+10] != 0 {
		t.Fatalf("rect mask bounds wrong")
	}
	// A centered ellipse selects the center and excludes all four corners.
	e := ShapeMask(100, 50, 0, 0, 1, 1, true)
	if e[25*100+50] != 1 || e[0] != 0 || e[49*100+99] != 0 {
		t.Fatalf("ellipse mask wrong")
	}
}

func TestApplyMaskPreservesSoftEdges(t *testing.T) {
	s := New(t.TempDir(), 10<<20)
	img := image.NewNRGBA(image.Rect(0, 0, 3, 1))
	for x := 0; x < 3; x++ {
		img.SetNRGBA(x, 0, color.NRGBA{199, 73, 12, 128})
	}
	mask, err := s.SaveMask([]float64{0, .5, 1}, 3, 1, "test")
	if err != nil {
		t.Fatal(err)
	}
	out, err := s.ApplyMask(saveTestPNG(t, s, img), mask.URL, "test")
	if err != nil {
		t.Fatal(err)
	}
	got := readTestImage(t, s, out.URL)
	for x, alpha := range []uint8{0, 64, 128} {
		p := color.NRGBAModel.Convert(got.At(x, 0)).(color.NRGBA)
		if p.A != alpha || (alpha != 0 && (p.R != 199 || p.G != 73 || p.B != 12)) {
			t.Errorf("pixel %d got %v", x, p)
		}
	}
}
