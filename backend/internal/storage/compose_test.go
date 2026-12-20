package storage

import (
	"image"
	"image/color"
	"strings"
	"testing"
)

func solid(w, h int, c color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < w*h; i++ {
		img.Pix[i*4], img.Pix[i*4+1], img.Pix[i*4+2], img.Pix[i*4+3] = c.R, c.G, c.B, c.A
	}
	return img
}

func near(a, b color.RGBA, tol int) bool {
	d := func(x, y uint8) bool { return int(x)-int(y) <= tol && int(y)-int(x) <= tol }
	return d(a.R, b.R) && d(a.G, b.G) && d(a.B, b.B) && d(a.A, b.A)
}

func TestParseHexColor(t *testing.T) {
	def := color.NRGBA{1, 2, 3, 255}
	cases := map[string]color.NRGBA{
		"#FFFFFF":     {255, 255, 255, 255},
		"0e0":         {0, 238, 0, 255},
		"#11223380":   {0x11, 0x22, 0x33, 0x80},
		"transparent": {},
		"":            def,
		"#12":         def,
		"zzzzzz":      def,
	}
	for in, want := range cases {
		if got := ParseHexColor(in, def); got != want {
			t.Errorf("ParseHexColor(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestStitchVerticalScalesToCommonWidth(t *testing.T) {
	red := solid(400, 200, color.NRGBA{220, 20, 20, 255})
	blue := solid(800, 800, color.NRGBA{20, 20, 220, 255})
	out, info, err := Stitch([]image.Image{red, blue}, StitchOptions{Gap: 10, Background: color.NRGBA{255, 255, 255, 255}})
	if err != nil {
		t.Fatal(err)
	}
	// Use the first width of 400. The second image scales from 800 × 800 to 400 × 400 for a total height of 200 + 10 + 400.
	if info.Size != 400 || out.Rect.Dx() != 400 || out.Rect.Dy() != 610 {
		t.Fatalf("size %d, bounds %v", info.Size, out.Rect)
	}
	if c := out.RGBAAt(200, 100); !near(c, color.RGBA{220, 20, 20, 255}, 2) {
		t.Fatalf("first tile should be red: %v", c)
	}
	if c := out.RGBAAt(200, 205); c != (color.RGBA{255, 255, 255, 255}) {
		t.Fatalf("gap should be the background: %v", c)
	}
	if c := out.RGBAAt(200, 400); !near(c, color.RGBA{20, 20, 220, 255}, 2) {
		t.Fatalf("second tile should be blue: %v", c)
	}
}

func TestStitchHorizontalClampsAndLimits(t *testing.T) {
	a := solid(300, 100, color.NRGBA{10, 200, 10, 255})
	b := solid(100, 100, color.NRGBA{200, 200, 10, 255})
	// For a horizontal layout, clamp the first image's height of 100 to the minimum of 320.
	out, info, err := Stitch([]image.Image{a, b}, StitchOptions{Horizontal: true, Background: color.NRGBA{255, 255, 255, 255}})
	if err != nil {
		t.Fatal(err)
	}
	if info.Size != 320 || out.Rect.Dy() != 320 || out.Rect.Dx() != 960+320 {
		t.Fatalf("horizontal bounds %v size %d", out.Rect, info.Size)
	}
	// Reduce the common width so an unusually tall stack fits the length limit.
	tall := solid(100, 2000, color.NRGBA{0, 0, 0, 255})
	imgs := make([]image.Image, 12)
	for i := range imgs {
		imgs[i] = tall
	}
	dims := make([][2]int, len(imgs))
	for i := range dims {
		dims[i] = [2]int{100, 2000}
	}
	size, _, bounds, shrunk := stitchLayout(dims, StitchOptions{Size: 2000})
	if !shrunk || bounds.Dy() > stitchMaxLen || bounds.Dx()*bounds.Dy() > stitchMaxPixels || size != bounds.Dx() {
		t.Fatalf("limits not applied: size %d bounds %v shrunk %v", size, bounds, shrunk)
	}
	if _, _, err := Stitch(imgs[:1], StitchOptions{}); err == nil {
		t.Fatal("one image must be refused")
	}
}

func TestStitchImagesFormat(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	a := saveTestPNG(t, s, solid(400, 300, color.NRGBA{200, 50, 50, 255}))
	b := saveTestPNG(t, s, solid(400, 300, color.NRGBA{50, 50, 200, 255}))
	sf, _, err := s.StitchImages([]string{a, b}, StitchOptions{Background: color.NRGBA{255, 255, 255, 255}}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(sf.URL, ".jpg") || sf.Width != 400 || sf.Height != 600 {
		t.Fatalf("opaque stitch should be a 400×600 JPEG: %s %dx%d", sf.URL, sf.Width, sf.Height)
	}
	// Use PNG for a transparent background with gaps.
	sf, _, err = s.StitchImages([]string{a, b}, StitchOptions{Gap: 20, Background: color.NRGBA{}}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(sf.URL, ".png") || sf.Height != 620 {
		t.Fatalf("transparent gap should give a PNG: %s %dx%d", sf.URL, sf.Width, sf.Height)
	}
	if _, _, err := s.StitchImages([]string{a, "/storage/missing.png"}, StitchOptions{}, "test"); err == nil {
		t.Fatal("unreadable image must fail")
	}
}

func TestFitCanvasTrimsCutoutAndFills(t *testing.T) {
	// A transparent 400 × 400 image with a red 100 × 50 product above and left of center.
	cut := image.NewNRGBA(image.Rect(0, 0, 400, 400))
	for y := 40; y < 90; y++ {
		for x := 30; x < 130; x++ {
			cut.SetNRGBA(x, y, color.NRGBA{200, 30, 30, 255})
		}
	}
	white := color.NRGBA{255, 255, 255, 255}
	out, trimmed, err := FitCanvasImage(cut, FitOptions{Width: 1000, Height: 1000, Fill: 0.8, Background: white})
	if err != nil {
		t.Fatal(err)
	}
	if !trimmed || out.Rect.Dx() != 1000 || out.Rect.Dy() != 1000 {
		t.Fatalf("trimmed=%v bounds=%v", trimmed, out.Rect)
	}
	// At 80% coverage the 100 × 50 product becomes 800 × 400, centered at x=100–900 and y=300–700.
	if c := out.RGBAAt(500, 500); !near(c, color.RGBA{200, 30, 30, 255}, 2) {
		t.Fatalf("centre should be the product: %v", c)
	}
	if c := out.RGBAAt(110, 310); !near(c, color.RGBA{200, 30, 30, 255}, 8) {
		t.Fatalf("product should reach its corner box: %v", c)
	}
	for _, p := range []image.Point{{90, 500}, {910, 500}, {500, 290}, {500, 710}, {5, 5}} {
		if c := out.RGBAAt(p.X, p.Y); c != (color.RGBA{255, 255, 255, 255}) {
			t.Fatalf("outside the box should be white at %v: %v", p, c)
		}
	}

	// Bottom alignment leaves a margin of (1 - 0.8) / 2 × 1000 = 100 px.
	out, _, err = FitCanvasImage(cut, FitOptions{Width: 1000, Height: 1000, Fill: 0.8, Background: white, Bottom: true})
	if err != nil {
		t.Fatal(err)
	}
	if c := out.RGBAAt(500, 880); !near(c, color.RGBA{200, 30, 30, 255}, 2) {
		t.Fatalf("bottom-aligned product should sit low: %v", c)
	}
	if c := out.RGBAAt(500, 905); c != (color.RGBA{255, 255, 255, 255}) {
		t.Fatalf("bottom margin should stay white: %v", c)
	}

	// Scale the whole opaque image without cropping.
	opaque := solid(200, 100, color.NRGBA{10, 120, 200, 255})
	out, trimmed, err = FitCanvasImage(opaque, FitOptions{Width: 800, Height: 600, Fill: 1, Background: white})
	if err != nil {
		t.Fatal(err)
	}
	if trimmed || !near(out.RGBAAt(400, 300), color.RGBA{10, 120, 200, 255}, 2) || out.RGBAAt(400, 20) != (color.RGBA{255, 255, 255, 255}) {
		t.Fatalf("opaque image should be scaled whole to 800×400 and centred")
	}
	if _, _, err := FitCanvasImage(image.NewNRGBA(image.Rect(0, 0, 10, 10)), FitOptions{Width: 100, Height: 100, Fill: 0.85}); err == nil {
		t.Fatal("fully transparent image must fail")
	}
}

func TestFitCanvasFormat(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	cut := image.NewNRGBA(image.Rect(0, 0, 100, 100))
	for y := 20; y < 80; y++ {
		for x := 20; x < 80; x++ {
			cut.SetNRGBA(x, y, color.NRGBA{30, 30, 30, 255})
		}
	}
	ref := saveTestPNG(t, s, cut)
	sf, trimmed, err := s.FitCanvas(ref, FitOptions{Width: 2000, Height: 2000, Fill: 0.85, Background: color.NRGBA{255, 255, 255, 255}}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if !trimmed || !strings.HasSuffix(sf.URL, ".jpg") || sf.Width != 2000 || sf.Height != 2000 {
		t.Fatalf("white background should be a 2000×2000 JPEG: %s %dx%d", sf.URL, sf.Width, sf.Height)
	}
	sf, _, err = s.FitCanvas(ref, FitOptions{Width: 600, Height: 800, Fill: 0.5, Background: color.NRGBA{}}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(sf.URL, ".png") || sf.Width != 600 || sf.Height != 800 {
		t.Fatalf("transparent background should be a PNG: %s", sf.URL)
	}
	back := readTestImage(t, s, sf.URL)
	if _, _, _, a := back.At(5, 5).RGBA(); a != 0 {
		t.Fatalf("corner should stay transparent, alpha %d", a)
	}
}
