package storage

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"testing"
)

func TestKeyToCutout(t *testing.T) {
	dir := t.TempDir()
	s := New(dir, 10<<20)
	img := image.NewNRGBA(image.Rect(0, 0, 200, 100))
	for y := 0; y < 100; y++ {
		for x := 0; x < 200; x++ {
			c := color.NRGBA{R: 8, G: 250, B: 12, A: 255}
			// The red center square encloses a screen-colored gap to remove and a dark green pattern to preserve.
			if x >= 60 && x < 140 && y >= 20 && y < 80 {
				c = color.NRGBA{R: 220, G: 40, B: 30, A: 255}
				if x >= 95 && x < 105 && y >= 45 && y < 55 {
					c = color.NRGBA{R: 8, G: 250, B: 12, A: 255}
				}
				if x >= 70 && x < 80 && y >= 30 && y < 40 {
					c = color.NRGBA{R: 40, G: 140, B: 60, A: 255}
				}
			}
			img.SetNRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	src, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "src.png", "test")
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.KeyToCutout(src.URL, 0, 0, true, "test")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(res.File.DiskPath)
	if err != nil {
		t.Fatal(err)
	}
	out, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if b := out.Bounds(); b.Dx() < 78 || b.Dx() > 86 || b.Dy() < 58 || b.Dy() > 66 {
		t.Fatalf("crop size = %v, want about 80x60", b)
	}
	if res.Box[0] < 0.27 || res.Box[0] > 0.31 || res.Box[2] < 0.69 || res.Box[2] > 0.73 {
		t.Fatalf("box = %v", res.Box)
	}
	ox, oy := int(res.Box[0]*200), int(res.Box[1]*100)
	if _, _, _, a := out.At(100-ox, 50-oy).RGBA(); a>>8 > 5 {
		t.Fatalf("enclosed backdrop gap should be keyed, alpha=%d", a>>8)
	}
	if _, _, _, a := out.At(75-ox, 35-oy).RGBA(); a>>8 < 250 {
		t.Fatalf("dark green pattern on the subject should stay opaque, alpha=%d", a>>8)
	}
	if _, _, _, a := out.At(10, 10).RGBA(); a>>8 < 250 {
		t.Fatalf("subject pixel should be opaque, alpha=%d", a>>8)
	}
	if s.ScreenColorFor(src.URL) != "blue" {
		t.Fatalf("mostly green source should use a blue screen")
	}
}

func TestCompositeLocked(t *testing.T) {
	s := New(t.TempDir(), 10<<20)
	save := func(img *image.NRGBA) string {
		var buf bytes.Buffer
		_ = png.Encode(&buf, img)
		sf, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "x.png", "test")
		if err != nil {
			t.Fatal(err)
		}
		return sf.URL
	}
	fill := func(c color.NRGBA) *image.NRGBA {
		img := image.NewNRGBA(image.Rect(0, 0, 400, 400))
		for i := 0; i < len(img.Pix); i += 4 {
			img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = c.R, c.G, c.B, c.A
		}
		return img
	}
	orig := fill(color.NRGBA{200, 160, 90, 255}) // Original blonde hair.
	result := fill(color.NRGBA{40, 30, 30, 255}) // The generated result changed the color.
	mask := fill(color.NRGBA{0, 0, 0, 0})        // The top half of the mask covers hair.
	for y := 0; y < 200; y++ {
		for x := 0; x < 400; x++ {
			mask.SetNRGBA(x, y, color.NRGBA{0, 0, 0, 255})
		}
	}
	sf, err := s.CompositeLocked(save(result), save(orig), save(mask), 400, 400, "test")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(sf.DiskPath)
	out, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	r, _, _, _ := out.At(200, 60).RGBA()
	if r>>8 < 190 {
		t.Fatalf("locked region should come from the original, r=%d", r>>8)
	}
	r, _, _, _ = out.At(200, 340).RGBA()
	if r>>8 > 55 {
		t.Fatalf("outside the lock should keep the result, r=%d", r>>8)
	}
	if _, err := s.CompositeLocked(save(result), save(orig), save(fill(color.NRGBA{})), 400, 400, "test"); err == nil {
		t.Fatal("empty mask should fail")
	}
}

func TestAlignment(t *testing.T) {
	s := New(t.TempDir(), 10<<20)
	save := func(img *image.NRGBA) string {
		var buf bytes.Buffer
		_ = png.Encode(&buf, img)
		sf, _ := s.SaveBytes(buf.Bytes(), "png", "image/png", "x.png", "test")
		return sf.URL
	}
	scene := func(ox int, tint uint8) *image.NRGBA {
		img := image.NewNRGBA(image.Rect(0, 0, 300, 400))
		for y := 0; y < 400; y++ {
			for x := 0; x < 300; x++ {
				v := uint8(40)
				if (x-ox-150)*(x-ox-150)+(y-180)*(y-180) < 90*90 {
					v = 220
				}
				if y > 300 {
					v = 120
				}
				img.SetNRGBA(x, y, color.NRGBA{v, v, v - tint/2, 255})
			}
		}
		return img
	}
	orig := save(scene(0, 0))
	same, _ := s.Alignment(orig, save(scene(0, 30)), "")
	moved, _ := s.Alignment(orig, save(scene(110, 0)), "")
	if same < 0.9 || moved > same-0.2 {
		t.Fatalf("alignment same=%.2f moved=%.2f", same, moved)
	}
}

func TestInputIgnored(t *testing.T) {
	s := New(t.TempDir(), 10<<20)
	save := func(b []byte) string {
		sf, _ := s.SaveBytes(b, "jpg", "image/jpeg", "x.jpg", "test")
		return sf.URL
	}
	jpegHead := []byte{0xFF, 0xD8, 0xFF, 0xEB}
	created := []byte("jumdc2pa ... c2pa.created Created by Google Generative AI. ")
	withInput := save(append(append(append([]byte{}, jpegHead...), created...), []byte("c2pa.ingredient.v3 image/png relationshipginputTo")...))
	textOnly := save(append(append([]byte{}, jpegHead...), created...))
	plain := save(append([]byte{}, jpegHead...))
	if s.InputIgnored(withInput) {
		t.Fatal("output with an inputTo ingredient used the reference")
	}
	if !s.InputIgnored(textOnly) {
		t.Fatal("Google output without inputTo ingredient means the reference was dropped")
	}
	if s.InputIgnored(plain) {
		t.Fatal("no provenance = unknown, not dropped")
	}
}

func TestFullFrameCutoutAlpha(t *testing.T) {
	s := New(t.TempDir(), 1<<20)
	img := image.NewNRGBA(image.Rect(0, 0, 64, 48))
	for y := 0; y < 48; y++ {
		for x := 0; x < 64; x++ {
			img.SetNRGBA(x, y, color.NRGBA{G: 255, A: 255})
		}
	}
	key := func() *CutoutResult {
		t.Helper()
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		file, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "photo.png", "test")
		if err != nil {
			t.Fatal(err)
		}
		out, _ := s.KeyToCutout(file.URL, 0, 0, false, "test")
		return out
	}
	if key() != nil {
		t.Fatal("empty green screen returned as a successful cutout")
	}
	for y := 12; y < 36; y++ {
		for x := 16; x < 48; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 255, A: 255})
		}
	}
	cut := key()
	if cut == nil {
		t.Fatal("expected a cutout")
	}
	raw, err := os.ReadFile(cut.File.DiskPath)
	if err != nil {
		t.Fatal(err)
	}
	out, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, back := out.At(0, 0).RGBA()
	_, _, _, front := out.At(32, 24).RGBA()
	if out.Bounds() != img.Bounds() || back != 0 || front != 65535 {
		t.Errorf("wrong size or alpha: %v, %d,%d", out.Bounds(), back, front)
	}
}
