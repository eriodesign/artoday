package storage

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"net/http"
	"testing"

	pigo "github.com/esimov/pigo/core"
)

func TestWigFaceKeepsHairlineTemplesAndEnds(t *testing.T) {
	im := image.NewNRGBA(image.Rect(0, 0, 300, 400))
	for y := range 400 {
		for x := range 300 {
			im.SetNRGBA(x, y, color.NRGBA{R: uint8(x % 2 * 255), G: uint8(y % 2 * 255), A: 255})
		}
	}
	before := bytes.Clone(im.Pix)
	face := pigo.Detection{Row: 155, Col: 148, Scale: 120, Q: 120}
	for _, hits := range [][]pigo.Detection{
		nil, {face, face}, {{Row: 155, Col: 148, Scale: 120, Q: 12}},
		{{Row: 155, Col: 148, Scale: 32, Q: 100}}, {{Row: 155, Col: 8, Scale: 120, Q: 100}},
	} {
		if softenWigFace(im, hits) || !bytes.Equal(im.Pix, before) {
			t.Fatalf("modified ambiguous input: %v", hits)
		}
	}
	if !softenWigFace(im, []pigo.Detection{face}) {
		t.Fatal("missed a clear face")
	}
	for y := range 400 {
		for x := range 300 {
			i := im.PixOffset(x, y)
			if x >= 108 && x < 188 && y >= 110 && y < 208 {
				continue
			}
			if !bytes.Equal(before[i:i+4], im.Pix[i:i+4]) {
				t.Fatalf("modified outside the face at %d,%d", x, y)
			}
		}
	}
	for _, p := range []image.Point{{128, 143}, {168, 143}, {148, 187}} {
		c := im.NRGBAAt(p.X, p.Y)
		if c.R < 90 || c.R > 165 || c.A != 255 {
			t.Fatalf("facial detail retained at %v: %v", p, c)
		}
	}
}

func TestWigReferenceFallbackAndCacheIsolation(t *testing.T) {
	s := New(t.TempDir(), 0)
	s.Client.Transport = cdnTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected network read")
		return nil, nil
	})
	ref := saveTestPNG(t, s, image.NewNRGBA(image.Rect(0, 0, 200, 200)))
	original, _, _ := s.ReadBytes(ref)
	ctx := context.Background()
	// Simulate a cached clothing variant for this exact file.
	if s.maskedReference(ctx, ref, "garment", func(*image.NRGBA) bool { return true }) == "" {
		t.Fatal("missing fixture")
	}
	for _, input := range []string{ref, ref + "?signed=1", "https://example.org/wig.jpg", "/storage/../external.jpg"} {
		if s.WigReference(ctx, input) != "" {
			t.Fatalf("unexpected mask for %q", input)
		}
	}
	after, _, _ := s.ReadBytes(ref)
	if !bytes.Equal(original, after) || len(s.garments.items) != 2 {
		t.Fatal("source changed or cache variants not isolated")
	}
}
