package storage

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"strings"

	xdraw "golang.org/x/image/draw"
)

// ReviewImage loads a bounded preview of an already authorised product.
// Never follow an arbitrary URL or keep a job waiting on a CDN after cancellation.
func (s *Service) ReviewImage(ctx context.Context, ref string) image.Image {
	defer holdBuffer(inputBuffers)()
	var raw []byte
	var err error
	switch {
	case IsImageCDN(ref):
		raw, _, err = s.fetchCDN(ctx, ref)
	case strings.HasPrefix(ref, "/storage/") && !strings.HasPrefix(ref, "/storage/private/"):
		path, e := s.DiskPathFromURL(ref)
		if e != nil {
			return nil
		}
		info, e := os.Stat(path)
		if e != nil || !info.Mode().IsRegular() || info.Size() > s.MaxSize {
			return nil
		}
		raw, err = os.ReadFile(path)
	default:
		return nil
	}
	if err != nil || ctx.Err() != nil {
		return nil
	}
	img, err := decodeFrame(raw)
	if err != nil {
		return nil
	}
	b := img.Bounds()
	side := max(b.Dx(), b.Dy())
	if side <= 256 {
		return img
	}
	return scaledImage(img, max(1, b.Dx()*256/side), max(1, b.Dy()*256/side), true)
}

// ThumbnailDataURL decodes an image reference (local /storage url, data: url or
// http(s) url) and returns a JPEG data URL whose longest side is at most
// maxSide. Transparent pixels are flattened onto white. Used to give vision
// models a cheap look at reference images.
func (s *Service) ThumbnailDataURL(ref string, maxSide int) (string, error) {
	defer holdBuffer(inputBuffers)()
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return "", err
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	data, err := thumbnailJPEG(src, maxSide)
	if err != nil {
		return "", err
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(data), nil
}

func thumbnailJPEG(src image.Image, maxSide int) ([]byte, error) {
	if maxSide <= 0 {
		maxSide = 768
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= 0 || h <= 0 {
		return nil, image.ErrFormat
	}
	tw, th := w, h
	if w > maxSide || h > maxSide {
		if w >= h {
			tw, th = maxSide, max(1, h*maxSide/w)
		} else {
			tw, th = max(1, w*maxSide/h), maxSide
		}
	}
	dst := scaledImage(src, tw, th, true)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 80}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// ImageSize returns the pixel dimensions of an image reference without fully
// decoding it. Returns 0,0 when unknown (e.g. SVG).
func (s *Service) ImageSize(ref string) (int, int) {
	defer holdBuffer(inputBuffers)()
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return 0, 0
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}

func scaledImage(src image.Image, width, height int, flatten bool) *image.RGBA {
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	if flatten {
		xdraw.Draw(dst, dst.Bounds(), &image.Uniform{C: color.White}, image.Point{}, xdraw.Src)
	}
	xdraw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), xdraw.Over, nil)
	return dst
}
