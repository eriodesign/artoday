package storage

import (
	"errors"
	"image"
	"image/png"
	"math"
	"os"
	"testing"
)

// An enclosed gap in curls or braids must have no visible green after extraction. This fixture comes from actual model output.
func TestKeyBackdropEnclosedCurls(t *testing.T) {
	f, err := os.Open("testdata/curls_greenscreen.png")
	if errors.Is(err, os.ErrNotExist) {
		t.Skip("testdata/curls_greenscreen.png is not distributed; see TestKeyBackdropEnclosedRings")
	}
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	src, err := png.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	img := toNRGBA(src, 0, 0)
	keyBackdrop(img)
	green := 0
	opaque := 0
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			c := img.NRGBAAt(x, y)
			if c.A < 128 {
				continue
			}
			opaque++
			if int(c.G) > int(max(c.R, c.B))+40 {
				green++
			}
		}
	}
	if opaque == 0 {
		t.Fatal("everything keyed out")
	}
	if ratio := float64(green) / float64(opaque); ratio > 0.002 {
		t.Fatalf("green fringe left in %.2f%% of opaque pixels", ratio*100)
	}
	_ = image.Rect
}

// Synthetic version of the curls case: rings of anti-aliased strands enclose
// green gaps that do not touch the border, on an unevenly lit backdrop.
func TestKeyBackdropEnclosedRings(t *testing.T) {
	const w, h = 420, 420
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	set := func(x, y int, r, g, b float64) {
		o := img.PixOffset(x, y)
		img.Pix[o], img.Pix[o+1], img.Pix[o+2], img.Pix[o+3] = uint8(r), uint8(g), uint8(b), 255
	}
	backdrop := func(x, y int) (float64, float64, float64) {
		// Uneven green screen: brighter top left, darker in the gaps' corners.
		shade := 0.78 + 0.22*math.Sin(float64(x)/37)*math.Cos(float64(y)/29)
		return 12, 225 * shade, 18
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			r, g, b := backdrop(x, y)
			set(x, y, r, g, b)
		}
	}
	// A grid of curls: each ring is a strand of hair around an enclosed gap.
	for cy := 70; cy < h-40; cy += 70 {
		for cx := 70; cx < w-40; cx += 70 {
			radius := 22 + float64((cx+cy)%11)
			for y := cy - 40; y <= cy+40; y++ {
				for x := cx - 40; x <= cx+40; x++ {
					d := math.Abs(math.Hypot(float64(x-cx), float64(y-cy)) - radius)
					cover := math.Min(1, math.Max(0, 5.5-d)) // 5px strand, 1px anti-aliased edge
					if cover <= 0 {
						continue
					}
					br, bg, bb := backdrop(x, y)
					hr, hg, hb := 92.0, 62.0, 40.0
					set(x, y, hr*cover+br*(1-cover), hg*cover+bg*(1-cover), hb*cover+bb*(1-cover))
				}
			}
		}
	}
	keyBackdrop(img)
	green, opaque := 0, 0
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := img.NRGBAAt(x, y)
			if c.A < 128 {
				continue
			}
			opaque++
			if int(c.G) > int(max(c.R, c.B))+40 {
				green++
			}
		}
	}
	if opaque == 0 {
		t.Fatal("everything keyed out")
	}
	if ratio := float64(green) / float64(opaque); ratio > 0.002 {
		t.Fatalf("green left in %.2f%% of opaque pixels", ratio*100)
	}
	// The gap inside a ring must be transparent, not kept as part of the subject.
	if a := img.NRGBAAt(70, 70).A; a > 5 {
		t.Fatalf("enclosed gap kept (alpha %d)", a)
	}
}

// Preserve green patterns on the subject when no pixels are near the pure screen color.
func TestKeyBackdropKeepsGreenSubject(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 60, 60))
	for y := 0; y < 60; y++ {
		for x := 0; x < 60; x++ {
			img.Pix[img.PixOffset(x, y)+0], img.Pix[img.PixOffset(x, y)+1], img.Pix[img.PixOffset(x, y)+2], img.Pix[img.PixOffset(x, y)+3] = 0, 255, 0, 255
		}
	}
	// A gray garment with a mint-green patch far from the screen color.
	for y := 10; y < 50; y++ {
		for x := 10; x < 50; x++ {
			o := img.PixOffset(x, y)
			img.Pix[o], img.Pix[o+1], img.Pix[o+2] = 120, 120, 120
			if x > 22 && x < 38 && y > 22 && y < 38 {
				img.Pix[o], img.Pix[o+1], img.Pix[o+2] = 110, 200, 160
			}
		}
	}
	keyBackdrop(img)
	if a := img.NRGBAAt(30, 30).A; a < 250 {
		t.Fatalf("green pattern on the subject was keyed (alpha %d)", a)
	}
	if a := img.NRGBAAt(2, 2).A; a > 5 {
		t.Fatalf("backdrop not keyed (alpha %d)", a)
	}
}
