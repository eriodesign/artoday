package storage

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"testing"
)

func TestGarmentCropKeepsOnlySelectedRows(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	im := image.NewRGBA(image.Rect(0, 0, 60, 100))
	draw.Draw(im, im.Bounds(), image.NewUniform(color.RGBA{B: 254, A: 255}), image.Point{}, draw.Src)
	draw.Draw(im, image.Rect(0, 0, 60, 30), image.NewUniform(color.RGBA{R: 254, A: 255}), image.Point{}, draw.Src)
	ref := saveTestPNG(t, s, im)
	original, _, _ := s.ReadBytes(ref)
	for _, tc := range []struct {
		bottom bool
		keep   int
	}{{false, 30}, {true, 70}} {
		crop, err := s.GarmentCrop(ref, tc.keep, tc.bottom)
		if err != nil {
			t.Fatal(err)
		}
		b, _, err := s.ReadBytes(crop)
		if err != nil {
			t.Fatal(err)
		}
		got, err := decodeFrame(b)
		if err != nil || got.Bounds().Size() != image.Pt(60, tc.keep) {
			t.Fatalf("wrong crop for %v: %v", tc, err)
		}
		for y := 0; y < tc.keep; y++ {
			red, _, blue, _ := got.At(30, y).RGBA()
			if tc.bottom != (blue > red) {
				t.Fatalf("wrong garment at row %d of %v", y, tc)
			}
		}
	}
	if _, err := s.GarmentCrop(ref, 0, true); err == nil {
		t.Fatal("accepted empty crop")
	}
	if after, _, _ := s.ReadBytes(ref); !bytes.Equal(original, after) {
		t.Fatal("source was modified")
	}
}

func TestGarmentReferenceKeepsInputsLocalAndUnchanged(t *testing.T) {
	s := New(t.TempDir(), 0)
	im := image.NewRGBA(image.Rect(0, 0, 280, 380))
	draw.Draw(im, im.Bounds(), &image.Uniform{C: color.RGBA{230, 91, 25, 255}}, image.Point{}, draw.Src)
	var data bytes.Buffer
	if err := png.Encode(&data, im); err != nil {
		t.Fatal(err)
	}
	stored, err := s.SaveBytes(data.Bytes(), "png", "image/png", "flat.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	for _, ref := range []string{stored.URL, stored.URL + "?sig=123", "https://example.invalid/photo", "/storage/../not-allowed"} {
		if result := s.GarmentReference(context.Background(), ref); result != "" {
			t.Error("unexpected mask on flat lay or non-local input")
		}
	}
	if len(s.garments.items) != 1 {
		t.Error("expected one cached detection for identical local files")
	}
	got, err := os.ReadFile(stored.DiskPath)
	if err != nil || !bytes.Equal(got, data.Bytes()) {
		t.Fatal("source changed")
	}
}

func TestFrameOutfitLeavesHeadAndFloorRoom(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	im := image.NewRGBA(image.Rect(0, 0, 300, 450))
	draw.Draw(im, im.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(im, image.Rect(75, 10, 225, 440), image.NewUniform(color.Black), image.Point{}, draw.Src)
	ref := saveTestPNG(t, s, im)
	before, _, _ := s.ReadBytes(ref)
	framed, err := s.FrameOutfit(ref, image.Pt(3, 4))
	if err != nil {
		t.Fatal(err)
	}
	raw, _, _ := s.ReadBytes(framed)
	photo, err := decodeFrame(raw)
	if err != nil || photo.Bounds().Size() != image.Pt(450, 600) {
		t.Fatalf("invalid frame %v", err)
	}
	for y, wantWhite := range map[int]bool{0: true, 90: true, 112: false, 535: false, 560: true, 599: true} {
		red, _, _, _ := photo.At(225, y).RGBA()
		if (red > 0x8000) != wantWhite {
			t.Fatalf("bad margin at row %d", y)
		}
	}
	if after, _, _ := s.ReadBytes(ref); !bytes.Equal(after, before) {
		t.Fatal("original modified")
	}
	if _, err := s.FrameOutfit("https://example.org/image.webp", image.Pt(3, 4)); err == nil {
		t.Fatal("external photo was fetched")
	}
}
