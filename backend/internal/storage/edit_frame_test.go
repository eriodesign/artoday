package storage

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func TestAdBleedPreservesEdgesAndProduct(t *testing.T) {
	for _, tc := range []struct{ src, ratio, want image.Point }{
		{image.Pt(320, 180), image.Pt(2, 1), image.Pt(320, 160)},
		{image.Pt(183, 319), image.Pt(1, 2), image.Pt(160, 319)},
		{image.Pt(99, 99), image.Pt(1, 1), image.Pt(99, 99)},
	} {
		src := image.NewRGBA(image.Rectangle{Max: tc.src})
		for y := range tc.src.Y {
			for x := range tc.src.X {
				src.SetRGBA(x, y, color.RGBA{R: 130, A: 255})
				// A shoe at the bottom or lettering at the very top cannot be trimmed.
				if x < 4 || y < 4 || x >= tc.src.X-4 || y >= tc.src.Y-4 {
					src.SetRGBA(x, y, color.RGBA{G: 225, A: 255})
				}
			}
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, src); err != nil {
			t.Fatal(err)
		}
		for _, bleed := range []bool{true, false} {
			f := EditFrame{Output: tc.ratio, Bleed: bleed}
			raw, err := f.Restore(buf.Bytes())
			if err != nil {
				t.Fatal(err)
			}
			if tc.src == tc.want && !bytes.Equal(raw, buf.Bytes()) {
				t.Fatal("native ratio should pass through")
			}
			got, err := decodeFrame(raw)
			if err != nil || got.Bounds().Size() != tc.want {
				t.Fatalf("wrong output for %v: %v", tc, err)
			}
			if !bleed && tc.src != tc.want {
				_, _, blue, _ := got.At(0, 0).RGBA()
				if blue != 65535 {
					t.Fatal("ordinary fit did not retain white padding")
				}
				continue
			}
			w, h := tc.want.X, tc.want.Y
			for _, p := range []image.Point{{0, h / 2}, {w - 1, h / 2}, {w / 2, 0}, {w / 2, h - 1}, {0, 0}, {w - 1, h - 1}} {
				r, g, b, _ := got.At(p.X, p.Y).RGBA()
				if g <= r || g <= b {
					t.Fatalf("lost edge marker for %v at %v", tc, p)
				}
			}
			r, g, _, _ := got.At(w/2, h/2).RGBA()
			if r <= g {
				t.Fatal("central product changed")
			}
		}
	}
}

func TestCloneMarginsRespectDeliveredRatio(t *testing.T) {
	// A native 2:3 result can fill a 3:4 poster, but must not be smeared
	// across a much longer reference when the provider clamped its ratio.
	src := image.NewRGBA(image.Rect(0, 0, 128, 192))
	for i := 3; i < len(src.Pix); i += 4 {
		src.Pix[i] = 255
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, src); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		ratio  image.Point
		extend bool
	}{
		{image.Pt(3, 4), true},
		{image.Pt(143, 192), true}, // odd number of added columns
		{image.Pt(145, 192), false},
		{image.Pt(1, 3), false},
	} {
		f := EditFrame{Output: tc.ratio, KeepLayout: true}
		raw, err := f.Restore(buf.Bytes())
		if err != nil {
			t.Fatal(err)
		}
		img, err := decodeFrame(raw)
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range []image.Point{{}, img.Bounds().Max.Sub(image.Pt(1, 1))} {
			r, _, _, a := img.At(p.X, p.Y).RGBA()
			if (r == 0) != tc.extend || a != 65535 {
				t.Fatalf("unexpected margin for %v at %v", tc.ratio, p)
			}
		}
	}
}

func TestEditFrameRegistration(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	for _, source := range []image.Point{{1040, 1300}, {1300, 1040}, {1001, 999}} {
		model := image.Pt(3, 4)
		if source.X > source.Y {
			model = image.Pt(4, 3)
		}
		f := EditFrame{Source: source, Model: model, Output: source}
		img := image.NewNRGBA(image.Rectangle{Max: source})
		for _, p := range []image.Point{{0, 0}, source.Div(2), source.Sub(image.Pt(1, 1))} {
			img.SetNRGBA(p.X, p.Y, color.NRGBA{255, 255, 255, 255})
		}
		input := saveTestPNG(t, s, img)
		ref, err := s.PadEdit(input, f, true)
		if err != nil {
			t.Fatal(err)
		}
		raw, _, err := s.ReadBytes(ref)
		if err != nil {
			t.Fatal(err)
		}
		out, err := f.Restore(raw)
		if err != nil {
			t.Fatal(err)
		}
		restored, err := png.Decode(bytes.NewReader(out))
		if err != nil {
			t.Fatal(err)
		}
		if restored.Bounds() != img.Bounds() {
			t.Fatalf("got %v want %v", restored.Bounds(), img.Bounds())
		}
		for _, p := range []image.Point{{0, 0}, source.Div(2), source.Sub(image.Pt(1, 1))} {
			red, _, _, _ := restored.At(p.X, p.Y).RGBA()
			if red == 0 {
				t.Fatalf("marker moved from %v in %v", p, source)
			}
		}
	}
}
func TestEditFrameScaledReturn(t *testing.T) {
	img := image.NewGray(image.Rect(0, 0, 1440, 1920))
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	f := EditFrame{Source: image.Pt(1040, 1300), Model: image.Pt(3, 4), Output: image.Pt(1040, 1300)}
	for _, tt := range []struct{ target, want image.Point }{
		{f.Source, image.Pt(1440, 1800)}, {image.Pt(1, 1), image.Pt(1800, 1800)},
	} {
		f.Output = tt.target
		out, err := f.Restore(b.Bytes())
		if err != nil {
			t.Fatal(err)
		}
		if w, h := probeImageSize(out); image.Pt(w, h) != tt.want {
			t.Fatalf("got %dx%d want %v", w, h, tt.want)
		}
	}
}
