package storage

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
)

// Portrait phone shot with a 40 × 20 landscape sensor, EXIF orientation 6, red on the left and blue on the right.
func exifJPEG(t *testing.T, orientation uint16) []byte {
	img := image.NewRGBA(image.Rect(0, 0, 40, 20))
	for y := 0; y < 20; y++ {
		for x := 0; x < 40; x++ {
			c := color.RGBA{220, 20, 20, 255}
			if x >= 20 {
				c = color.RGBA{20, 20, 220, 255}
			}
			img.Set(x, y, c)
		}
	}
	var enc bytes.Buffer
	if err := jpeg.Encode(&enc, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	// Little-endian TIFF with a single orientation entry in IFD0.
	tiff := []byte("II*\x00\x08\x00\x00\x00")
	ifd := make([]byte, 2+12+4)
	binary.LittleEndian.PutUint16(ifd[0:], 1)
	binary.LittleEndian.PutUint16(ifd[2:], 0x0112)
	binary.LittleEndian.PutUint16(ifd[4:], 3)
	binary.LittleEndian.PutUint32(ifd[6:], 1)
	binary.LittleEndian.PutUint16(ifd[10:], orientation)
	payload := append([]byte("Exif\x00\x00"), append(tiff, ifd...)...)
	seg := []byte{0xFF, 0xE1, 0, 0}
	binary.BigEndian.PutUint16(seg[2:], uint16(len(payload)+2))
	b := enc.Bytes()
	return append(append(append([]byte{}, b[:2]...), append(seg, payload...)...), b[2:]...)
}

func TestSanitizeJPEGAppliesOrientation(t *testing.T) {
	raw := exifJPEG(t, 6)
	if o := jpegOrientation(raw); o != 6 {
		t.Fatalf("orientation = %d", o)
	}
	out, err := SanitizeJPEG(raw)
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 20 || b.Dy() != 40 {
		t.Fatalf("rotated size %v", b)
	}
	// A 90-degree clockwise turn moves the red left half to the top.
	if r, _, b, _ := img.At(10, 5).RGBA(); r>>8 < 150 || b>>8 > 100 {
		t.Fatalf("top should be red after rotation")
	}
	if jpegOrientation(out) != 1 {
		t.Fatal("metadata should be stripped")
	}
}
