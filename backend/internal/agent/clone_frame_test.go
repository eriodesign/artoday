package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/png"
	"testing"

	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// A provider can honour both references but deliver a neighbouring native
// canvas. Do not treat this as a lost input and trigger another paid request.
func TestCloneFrameKeepsPosterWithoutRetry(t *testing.T) {
	e := &Engine{Storage: storage.New(t.TempDir(), 0)}
	portrait := image.Pt(3, 4)
	for _, tc := range []struct {
		name                      string
		size, target              image.Point
		clone, ignored, wantRetry bool
	}{
		{"near portrait", image.Pt(256, 384), portrait, true, false, false},
		{"near landscape", image.Pt(384, 256), image.Pt(4, 3), true, false, false},
		{"native", image.Pt(288, 384), portrait, true, false, false},
		{"ignored input", image.Pt(256, 384), portrait, true, true, true},
		{"wrong aspect", image.Pt(216, 384), portrait, true, false, true},
		{"rotated", image.Pt(384, 288), portrait, true, false, true},
		{"ordinary edit", image.Pt(256, 384), portrait, false, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := image.NewNRGBA(image.Rectangle{Max: tc.size})
			for y := range tc.size.Y {
				for x := range tc.size.X {
					src.SetNRGBA(x, y, color.NRGBA{R: byte(x), G: byte(y), B: 75, A: 255})
				}
			}
			var buf bytes.Buffer
			if err := png.Encode(&buf, src); err != nil {
				t.Fatal(err)
			}
			if tc.ignored {
				buf.WriteString("c2pa Created by Google Generative AI")
			}
			result := &rustai.ImageResult{B64s: []string{base64.StdEncoding.EncodeToString(buf.Bytes())}}
			frame := storage.EditFrame{Output: tc.target, KeepLayout: tc.clone}
			got, err := e.framedShot(context.Background(), 1, 0, result, frame, ratioLabel(tc.target), nil)
			if tc.wantRetry {
				if !errors.Is(err, errRefDropped) || len(got) != 0 {
					t.Fatalf("invalid output accepted: %v %v", got, err)
				}
				return
			}
			if err != nil || len(got) != 1 {
				t.Fatalf("valid layout discarded: %v", err)
			}
			raw, w, h, _ := e.Storage.InspectEdit(got[0].Local)
			if w*h == 0 || w*tc.target.Y != h*tc.target.X || max(w, h) != 384 || got[0].W != w || got[0].H != h {
				t.Fatalf("incorrect delivery dimensions %dx%d", w, h)
			}
			img, err := png.Decode(bytes.NewReader(raw))
			if err != nil {
				t.Fatal(err)
			}
			dx, dy := (w-tc.size.X)/2, (h-tc.size.Y)/2
			for y := range h {
				for x := range w {
					p := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
					if p.B != 75 || p.A != 255 {
						t.Fatalf("empty or discoloured margin at %d,%d", x, y)
					}
					if image.Pt(x-dx, y-dy).In(src.Bounds()) && p != src.NRGBAAt(x-dx, y-dy) {
						t.Fatalf("printed pixels changed at %d,%d", x, y)
					}
				}
			}
		})
	}
}
