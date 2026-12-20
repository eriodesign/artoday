package agent

import (
	"context"
	"errors"
	"fmt"
	"image"
	"net/http"
	"strings"

	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

func ratioPoint(aspect string) image.Point {
	w, h := aspectParts(aspect)
	if w > 16384 || h > 16384 || w < 1 || h < 1 {
		return image.Point{}
	}
	return image.Pt(int(w), int(h))
}

func ratioLabel(size image.Point) string {
	a, b := size.X, size.Y
	for b > 0 {
		a, b = b, a%b
	}
	if a <= 0 {
		return ""
	}
	return fmt.Sprintf("%d:%d", size.X/a, size.Y/a)
}

// The image endpoints request one result per shot. Inspect the provider's
// original bytes before conversion, and register only the final asset.
func (e *Engine) framedShot(ctx context.Context, uid, pid int64, res *rustai.ImageResult, frame storage.EditFrame, expectedAspect string, valid func([]byte) bool) ([]persistedImage, error) {
	release, err := acquirePixels(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	var ref string
	if len(res.B64s) > 0 {
		ref = res.B64s[0]
		if !strings.HasPrefix(ref, "data:") {
			ref = "data:image/png;base64," + ref
		}
	} else if len(res.URLs) > 0 {
		ref = res.URLs[0]
	}
	raw, w, h, dropped := e.Storage.InspectGeneratedEdit(ctx, ref)
	if len(raw) == 0 || w < 1 || h < 1 {
		return nil, errors.New("无法读取生成图片以校验画幅")
	}
	if expectedAspect != "" {
		mismatch := aspectMismatch(persistedImage{W: w, H: h}, expectedAspect) && !frame.Matches(image.Pt(w, h))
		if dropped || (mismatch && !frame.CanFitLayout(image.Pt(w, h))) || (valid != nil && !valid(raw)) {
			return nil, errRefDropped
		}
	}
	result, err := frame.Restore(raw)
	if err != nil {
		return nil, err
	}
	if frame.Matches(image.Pt(w, h)) && storage.IsImageCDN(ref) {
		sf, err := e.Storage.GeneratedImage(ref, "png")
		if err != nil {
			return nil, err
		}
		sf.Width, sf.Height = w, h
		e.insertAsset(ctx, uid, pid, sf, 0)
		return []persistedImage{{Local: sf.URL, Remote: sf.URL, W: w, H: h}}, nil
	}
	mime := http.DetectContentType(result)
	ext := strings.TrimPrefix(mime, "image/")
	sf, err := e.Storage.SaveBytes(result, ext, mime, "result."+ext, "generated")
	if err != nil {
		return nil, err
	}
	e.insertAsset(ctx, uid, pid, sf, 0)
	return []persistedImage{{Local: sf.URL, W: sf.Width, H: sf.Height}}, nil
}
