package storage

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"math"
)

// CropToFile crops the normalized region (x1,y1)-(x2,y2) in 0..1 of an image
// reference, pads it by `pad` (fraction of the region size), and saves it as a
// JPEG under subdir. Used to isolate the attribute region of a reference image
// before sending it to an image model.
func (s *Service) CropToFile(ref string, x1, y1, x2, y2, pad float64, subdir string) (*StoredFile, error) {
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return nil, err
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	b := src.Bounds()
	w, h := float64(b.Dx()), float64(b.Dy())
	if x2 < x1 {
		x1, x2 = x2, x1
	}
	if y2 < y1 {
		y1, y2 = y2, y1
	}
	pw, ph := (x2-x1)*pad, (y2-y1)*pad
	rx1 := int(math.Max(0, (x1-pw)*w))
	ry1 := int(math.Max(0, (y1-ph)*h))
	rx2 := int(math.Min(w, (x2+pw)*w))
	ry2 := int(math.Min(h, (y2+ph)*h))
	if rx2-rx1 < 32 || ry2-ry1 < 32 {
		return nil, errors.New("crop region too small")
	}
	rect := image.Rect(rx1, ry1, rx2, ry2).Add(b.Min)
	dst := image.NewRGBA(image.Rect(0, 0, rect.Dx(), rect.Dy()))
	draw.Draw(dst, dst.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
	draw.Draw(dst, dst.Bounds(), src, rect.Min, draw.Over)

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 92}); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "jpg", "image/jpeg", "reference-crop.jpg", subdir)
}
