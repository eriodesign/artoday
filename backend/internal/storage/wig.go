package storage

import (
	"context"
	"image"

	pigo "github.com/esimov/pigo/core"
	"golang.org/x/image/draw"
)

// WigReference removes competing facial detail from the engine input only.
// Keep the original when the reference is ambiguous or has transparency.
func (s *Service) WigReference(ctx context.Context, ref string) string {
	return s.maskedReference(ctx, ref, "wig", func(im *image.NRGBA) bool {
		return im.Opaque() && softenWigFace(im, detectReferenceFaces(im))
	})
}

func softenWigFace(im *image.NRGBA, hits []pigo.Detection) bool {
	var face pigo.Detection
	for _, hit := range hits {
		if hit.Q < 10 {
			continue
		}
		if face.Scale != 0 {
			return false
		}
		face = hit
	}
	size := im.Bounds().Size()
	if face.Q < 30 || face.Scale < max(64, min(size.X, size.Y)/7) || face.Row > size.Y*2/3 {
		return false
	}
	// Stay inside the detected face. The wide garment mask would cover
	// the temples, part and hairline, which are product features here.
	cx, cy := face.Col, face.Row+face.Scale/25
	rx, ry := face.Scale*34/100, face.Scale*41/100
	box := image.Rect(cx-rx, cy-ry, cx+rx, cy+ry)
	if !box.In(im.Bounds()) {
		return false
	}
	// Retain broad shading without copying the donor's eyes, lips or makeup.
	tiny := image.NewNRGBA(image.Rect(0, 0, 3, 3))
	draw.BiLinear.Scale(tiny, tiny.Bounds(), im, box, draw.Src, nil)
	soft := image.NewNRGBA(box)
	draw.BiLinear.Scale(soft, box, tiny, tiny.Bounds(), draw.Src, nil)
	for y := box.Min.Y; y < box.Max.Y; y++ {
		dy := float64(y-cy) / float64(ry)
		for x := box.Min.X; x < box.Max.X; x++ {
			dx := float64(x-cx) / float64(rx)
			weight := min(1.0, (1-dx*dx-dy*dy*dy*dy)*4)
			if weight <= 0 {
				continue
			}
			i, j := im.PixOffset(x, y), soft.PixOffset(x, y)
			for c := range 3 {
				im.Pix[i+c] = uint8(float64(im.Pix[i+c])*(1-weight) + float64(soft.Pix[j+c])*weight + .5)
			}
		}
	}
	return true
}
