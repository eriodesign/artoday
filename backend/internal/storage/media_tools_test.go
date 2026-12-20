package storage

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func TestNativeToolPixels(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	makeFile := func(left, right color.NRGBA) string {
		img := image.NewNRGBA(image.Rect(0, 0, 2, 1))
		img.SetNRGBA(0, 0, left)
		img.SetNRGBA(1, 0, right)
		var b bytes.Buffer
		if err := png.Encode(&b, img); err != nil {
			t.Fatal(err)
		}
		f, err := s.SaveBytes(b.Bytes(), "png", "image/png", "f.png", "local")
		if err != nil {
			t.Fatal(err)
		}
		return f.URL
	}
	white := color.NRGBA{255, 255, 255, 255}
	black := color.NRGBA{0, 0, 0, 255}
	red := color.NRGBA{255, 0, 0, 255}
	original := makeFile(red, white)
	mask := makeFile(black, white)
	result := makeFile(black, black)
	if _, err := s.ToolMask(result); err == nil {
		t.Fatal("empty mask")
	}
	f, err := s.FinishTool("erase", original, result, mask, "", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	locked, err := s.LoadImage(f.URL)
	if err != nil || locked.NRGBAAt(0, 0) != red || locked.NRGBAAt(1, 0) != black {
		t.Fatal("pixel lock")
	}
	alpha := makeFile(color.NRGBA{}, red)
	f, err = s.FinishTool("white", "", alpha, "", "", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	replaced, err := s.LoadImage(f.URL)
	if err != nil || replaced.NRGBAAt(0, 0) != white || replaced.NRGBAAt(1, 0) != red {
		t.Fatal("background")
	}
	if _, err = s.FinishTool("cutout", "", original, "", "", 0, 0); err == nil {
		t.Fatal("opaque result")
	}
}
