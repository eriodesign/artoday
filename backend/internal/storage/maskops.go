package storage

import (
	"bytes"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"math"
)

// Primitives for canvas screen extraction, mask adjustment, mask arithmetic, screen placement and compositing.
// Read mask coverage from alpha when present or luminance otherwise. White selects pixels. Write masks as grayscale PNG.

// maskOf reads a mask from an image: alpha when it has transparency, otherwise luminance.
func maskOf(img *image.NRGBA) []float64 {
	n := img.Rect.Dx() * img.Rect.Dy()
	out := make([]float64, n)
	transparent := false
	for i := 0; i < n; i++ {
		if img.Pix[i*4+3] < 250 {
			transparent = true
			break
		}
	}
	for i := 0; i < n; i++ {
		p := img.Pix[i*4 : i*4+4]
		if transparent {
			out[i] = float64(p[3]) / 255
		} else {
			out[i] = (0.299*float64(p[0]) + 0.587*float64(p[1]) + 0.114*float64(p[2])) / 255
		}
	}
	return out
}

func (s *Service) loadNRGBA(ref string, w, h int) (*image.NRGBA, error) {
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return nil, err
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	return toNRGBA(img, w, h), nil
}

// LoadImage decodes ref (local /storage path, data: URL, …) as NRGBA at native size.
func (s *Service) LoadImage(ref string) (*image.NRGBA, error) {
	return s.loadNRGBA(ref, 0, 0)
}

// LoadMask decodes ref as a mask, scaled to w×h (0 = native size).
func (s *Service) LoadMask(ref string, w, h int) ([]float64, int, int, error) {
	img, err := s.loadNRGBA(ref, w, h)
	if err != nil {
		return nil, 0, 0, err
	}
	return maskOf(img), img.Rect.Dx(), img.Rect.Dy(), nil
}

// SaveMask stores a mask as a grayscale PNG (white = selected).
func (s *Service) SaveMask(a []float64, W, H int, subdir string) (*StoredFile, error) {
	if len(a) != W*H || W == 0 {
		return nil, errors.New("遮罩尺寸无效")
	}
	g := image.NewGray(image.Rect(0, 0, W, H))
	for i, v := range a {
		g.Pix[i] = clamp8(v * 255)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, g); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "png", "image/png", "mask.png", subdir)
}

// KeyMask turns a subject on a flat backdrop (green / blue / white screen) into
// a mask of the subject. Images that already carry transparency use their alpha.
func (s *Service) KeyMask(ref string) ([]float64, int, int, error) {
	img, err := s.loadNRGBA(ref, 0, 0)
	if err != nil {
		return nil, 0, 0, err
	}
	if !hasTransparentBorder(img) {
		keyBackdrop(img)
	}
	W, H := img.Rect.Dx(), img.Rect.Dy()
	a := make([]float64, W*H)
	covered := 0
	for i := range a {
		a[i] = float64(img.Pix[i*4+3]) / 255
		if a[i] > 0.5 {
			covered++
		}
	}
	if covered < W*H/500 {
		return nil, 0, 0, errors.New("没有抠出主体：图片边缘不是纯色幕布，或主体和幕布颜色太接近")
	}
	return a, W, H, nil
}

// dilate grows the mask: each value becomes the maximum in a (2r+1) square.
func dilate(a []float64, W, H, r int) []float64 {
	inv := make([]float64, len(a))
	for i, v := range a {
		inv[i] = 1 - v
	}
	out := erode(inv, W, H, r)
	for i, v := range out {
		out[i] = 1 - v
	}
	return out
}

// AdjustMask grows (grow > 0) or shrinks (grow < 0) the mask by |grow| pixels,
// optionally binarises it at threshold (0..1, 0 = keep soft edges), feathers
// the edge by feather pixels and inverts it.
func AdjustMask(a []float64, W, H, grow, feather int, threshold float64, invert bool) []float64 {
	out := append([]float64(nil), a...)
	if threshold > 0 {
		for i, v := range out {
			if v >= threshold {
				out[i] = 1
			} else {
				out[i] = 0
			}
		}
	}
	if grow > 0 {
		out = dilate(out, W, H, grow)
	} else if grow < 0 {
		out = erode(out, W, H, -grow)
	}
	if feather > 0 {
		// Two box blur passes approximate a Gaussian.
		r := max(1, feather/2)
		out = boxBlur(boxBlur(out, W, H, r), W, H, r)
	}
	if invert {
		for i, v := range out {
			out[i] = 1 - v
		}
	}
	return out
}

// ShapeMask draws a rectangle or ellipse mask on a W×H canvas. The box is in
// fractions of the canvas (0..1): left, top, width, height.
func ShapeMask(W, H int, left, top, width, height float64, ellipse bool) []float64 {
	a := make([]float64, W*H)
	x0, y0 := left*float64(W), top*float64(H)
	x1, y1 := x0+width*float64(W), y0+height*float64(H)
	cx, cy := (x0+x1)/2, (y0+y1)/2
	rx, ry := math.Max(0.5, (x1-x0)/2), math.Max(0.5, (y1-y0)/2)
	for y := 0; y < H; y++ {
		py := float64(y) + 0.5
		for x := 0; x < W; x++ {
			px := float64(x) + 0.5
			in := px >= x0 && px < x1 && py >= y0 && py < y1
			if ellipse {
				dx, dy := (px-cx)/rx, (py-cy)/ry
				in = dx*dx+dy*dy <= 1
			}
			if in {
				a[y*W+x] = 1
			}
		}
	}
	return a
}

// CombineMasks merges two equally sized masks: union / intersect / subtract (a − b).
func CombineMasks(a, b []float64, mode string) []float64 {
	out := make([]float64, len(a))
	for i := range a {
		switch mode {
		case "intersect":
			out[i] = math.Min(a[i], b[i])
		case "subtract":
			out[i] = math.Max(0, a[i]-b[i])
		default:
			out[i] = math.Max(a[i], b[i])
		}
	}
	return out
}

// ScreenRGB maps a screen colour name to RGB.
func ScreenRGB(name string) [3]float64 {
	switch name {
	case "blue":
		return [3]float64{0, 0, 255}
	case "white":
		return [3]float64{255, 255, 255}
	case "black":
		return [3]float64{0, 0, 0}
	case "grey", "gray":
		return [3]float64{128, 128, 128}
	default:
		return [3]float64{0, 255, 0}
	}
}

// PlaceOnScreen keeps the image's pixels inside the mask and paints everything
// else a flat colour. Output has the image's size; the mask is scaled to fit.
func (s *Service) PlaceOnScreen(imgRef, maskRef string, rgb [3]float64, subdir string) (*StoredFile, error) {
	return s.renderMask(imgRef, maskRef, &rgb, subdir)
}

// ApplyMask multiplies the original alpha by mask coverage. Keep straight RGB at soft edges.
func (s *Service) ApplyMask(imgRef, maskRef, subdir string) (*StoredFile, error) {
	return s.renderMask(imgRef, maskRef, nil, subdir)
}

func (s *Service) renderMask(imgRef, maskRef string, rgb *[3]float64, subdir string) (*StoredFile, error) {
	img, err := s.loadNRGBA(imgRef, 0, 0)
	if err != nil {
		return nil, err
	}
	W, H := img.Rect.Dx(), img.Rect.Dy()
	m, _, _, err := s.LoadMask(maskRef, W, H)
	if err != nil {
		return nil, err
	}
	out := image.NewNRGBA(image.Rect(0, 0, W, H))
	for i, a := range m {
		a *= float64(img.Pix[i*4+3]) / 255
		if rgb == nil {
			if a > 0 {
				copy(out.Pix[4*i:4*i+3], img.Pix[4*i:4*i+3])
				out.Pix[4*i+3] = clamp8(255 * a)
			}
			continue
		}
		for c := 0; c < 3; c++ {
			out.Pix[i*4+c] = clamp8(float64(img.Pix[i*4+c])*a + rgb[c]*(1-a))
		}
		out.Pix[i*4+3] = 255
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "png", "image/png", "onscreen.png", subdir)
}

// Composite pastes overlay onto base through a mask (or the overlay's own alpha
// when maskRef is empty). Everything is scaled to the base size, or to the
// overlay size when toOverlay is set — then the overlay's pixels are copied
// untouched (pixel lock: a generated result is usually larger than the photo).
// opacity is 0..1. The result keeps transparency only when the base has it.
func (s *Service) Composite(baseRef, overlayRef, maskRef string, opacity float64, toOverlay bool, subdir string) (*StoredFile, error) {
	var base, over *image.NRGBA
	var err error
	if toOverlay {
		if over, err = s.loadNRGBA(overlayRef, 0, 0); err != nil {
			return nil, err
		}
		base, err = s.loadNRGBA(baseRef, over.Rect.Dx(), over.Rect.Dy())
	} else {
		if base, err = s.loadNRGBA(baseRef, 0, 0); err != nil {
			return nil, err
		}
		over, err = s.loadNRGBA(overlayRef, base.Rect.Dx(), base.Rect.Dy())
	}
	if err != nil {
		return nil, err
	}
	W, H := base.Rect.Dx(), base.Rect.Dy()
	var m []float64
	if maskRef != "" {
		if m, _, _, err = s.LoadMask(maskRef, W, H); err != nil {
			return nil, err
		}
	}
	out := image.NewNRGBA(image.Rect(0, 0, W, H))
	opaque := true
	for i := 0; i < W*H; i++ {
		a := float64(over.Pix[i*4+3]) / 255
		if m != nil {
			a *= m[i]
		}
		a *= opacity
		for c := 0; c < 3; c++ {
			out.Pix[i*4+c] = clamp8(float64(over.Pix[i*4+c])*a + float64(base.Pix[i*4+c])*(1-a))
		}
		ba := float64(base.Pix[i*4+3]) / 255
		out.Pix[i*4+3] = clamp8((a + ba*(1-a)) * 255)
		if out.Pix[i*4+3] < 255 {
			opaque = false
		}
	}
	var buf bytes.Buffer
	// Use lossless PNG for pixel locks and JPEG for other opaque results to save space.
	if opaque && !toOverlay {
		rgb := image.NewRGBA(out.Rect)
		for i := 0; i < W*H; i++ {
			copy(rgb.Pix[i*4:i*4+3], out.Pix[i*4:i*4+3])
			rgb.Pix[i*4+3] = 255
		}
		if err := jpeg.Encode(&buf, rgb, &jpeg.Options{Quality: 95}); err != nil {
			return nil, err
		}
		return s.SaveBytes(buf.Bytes(), "jpg", "image/jpeg", "composite.jpg", subdir)
	}
	if err := png.Encode(&buf, out); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "png", "image/png", "composite.png", subdir)
}
