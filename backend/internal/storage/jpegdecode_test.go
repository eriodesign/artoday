package storage

import (
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"testing"
)

// The reference PNG in testdata comes from PIL's libjpeg decoder and matches browser pixels.
func TestJPEGDecodeMatchesLibjpeg(t *testing.T) {
	for _, name := range []string{"fancy420", "fancy422"} {
		f, err := os.Open("testdata/" + name + ".jpg")
		if err != nil {
			t.Fatal(err)
		}
		img, err := jpeg.Decode(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		g, err := os.Open("testdata/" + name + ".png")
		if err != nil {
			t.Fatal(err)
		}
		want, err := png.Decode(g)
		g.Close()
		if err != nil {
			t.Fatal(err)
		}
		got := toNRGBA(img, 0, 0)
		worst, exact, n := 0, 0, 0
		b := want.Bounds()
		for y := b.Min.Y; y < b.Max.Y; y++ {
			for x := b.Min.X; x < b.Max.X; x++ {
				r, gg, bb, _ := want.At(x, y).RGBA()
				p := got.Pix[got.PixOffset(x, y):]
				d := max(absInt(int(p[0])-int(r>>8)), absInt(int(p[1])-int(gg>>8)), absInt(int(p[2])-int(bb>>8)))
				worst = max(worst, d)
				if d == 0 {
					exact++
				}
				n++
			}
		}
		t.Logf("%s (%v): exact %d/%d, worst %d", name, img.(*image.YCbCr).SubsampleRatio, exact, n, worst)
		if worst > 3 || exact*10 < n*8 {
			t.Fatalf("%s: decode differs from libjpeg (exact %d/%d, worst %d)", name, exact, n, worst)
		}
	}
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
