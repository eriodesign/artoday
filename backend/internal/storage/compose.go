package storage

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"strconv"
	"strings"

	xdraw "golang.org/x/image/draw"
)

// Deterministic local product layout operations cost no credits.
// Stitch sections into a long product page or position a cutout on a solid background at the requested dimensions and coverage.

// ParseHexColor parses #RGB / #RGBA / #RRGGBB / #RRGGBBAA (the # is optional);
// "transparent" / "none" is fully clear. Anything else returns def.
func ParseHexColor(s string, def color.NRGBA) color.NRGBA {
	s = strings.ToLower(strings.TrimSpace(s))
	switch s {
	case "":
		return def
	case "transparent", "none":
		return color.NRGBA{}
	}
	s = strings.TrimPrefix(s, "#")
	if len(s) == 3 || len(s) == 4 {
		var b strings.Builder
		for _, c := range s {
			b.WriteRune(c)
			b.WriteRune(c)
		}
		s = b.String()
	}
	if len(s) == 6 {
		s += "ff"
	}
	if len(s) != 8 {
		return def
	}
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return def
	}
	return color.NRGBA{R: uint8(v >> 24), G: uint8(v >> 16), B: uint8(v >> 8), A: uint8(v)}
}

// StitchOptions controls StitchImages.
type StitchOptions struct {
	Horizontal bool
	// Size is the common width (vertical) or height (horizontal) every image is
	// scaled to; 0 = the first image's. Clamped to 320–2000.
	Size       int
	Gap        int // px between images, 0–80
	Background color.NRGBA
}

// StitchInfo reports what StitchImages actually did.
type StitchInfo struct {
	Size   int  // common width / height after limits
	Shrunk bool // the requested size was reduced to stay within the length / pixel limits
}

const (
	stitchMinSize   = 320
	stitchMaxSize   = 2000
	stitchMaxGap    = 80
	stitchMaxLen    = 30000      // Limit the long edge for browsers and marketplaces. JPEG supports at most 65,535 pixels per side.
	stitchMaxPixels = 40_000_000 // Cap the total pixel count at about 160 MB of memory.
)

// stitchLayout returns the common size and each tile's rectangle for images of
// the given native sizes, shrinking the size when the result would be too long.
func stitchLayout(dims [][2]int, opt StitchOptions) (size int, rects []image.Rectangle, bounds image.Rectangle, shrunk bool) {
	size = opt.Size
	if size <= 0 {
		if opt.Horizontal {
			size = dims[0][1]
		} else {
			size = dims[0][0]
		}
	}
	size = min(stitchMaxSize, max(stitchMinSize, size))
	gap := min(stitchMaxGap, max(0, opt.Gap))
	length := func(size int) (int, []int) {
		total := gap * (len(dims) - 1)
		ls := make([]int, len(dims))
		for i, d := range dims {
			along, across := d[1], d[0] // For a vertical stack, height follows the stacking axis and width spans it.
			if opt.Horizontal {
				along, across = d[0], d[1]
			}
			ls[i] = max(1, int(math.Round(float64(along)*float64(size)/float64(max(1, across)))))
			total += ls[i]
		}
		return total, ls
	}
	total, ls := length(size)
	for i := 0; i < 4 && (total > stitchMaxLen || total*size > stitchMaxPixels); i++ {
		f := math.Min(float64(stitchMaxLen)/float64(total), math.Sqrt(float64(stitchMaxPixels)/float64(total*size)))
		size = max(16, int(float64(size)*f*0.995))
		total, ls = length(size)
		shrunk = true
	}
	pos := 0
	rects = make([]image.Rectangle, len(dims))
	for i, l := range ls {
		if opt.Horizontal {
			rects[i] = image.Rect(pos, 0, pos+l, size)
		} else {
			rects[i] = image.Rect(0, pos, size, pos+l)
		}
		pos += l + gap
	}
	if opt.Horizontal {
		bounds = image.Rect(0, 0, total, size)
	} else {
		bounds = image.Rect(0, 0, size, total)
	}
	return size, rects, bounds, shrunk
}

// stitch lays the images out (loaded one at a time, so only the output and one
// source are in memory) and draws each one scaled into its tile over the background.
func stitch(dims [][2]int, load func(i int) (image.Image, error), opt StitchOptions) (*image.RGBA, StitchInfo, error) {
	if len(dims) < 2 {
		return nil, StitchInfo{}, errors.New("拼接至少需要 2 张图片")
	}
	for i, d := range dims {
		if d[0] <= 0 || d[1] <= 0 {
			return nil, StitchInfo{}, fmt.Errorf("第 %d 张图片无法读取", i+1)
		}
	}
	size, rects, bounds, shrunk := stitchLayout(dims, opt)
	out := image.NewRGBA(bounds)
	xdraw.Draw(out, bounds, &image.Uniform{C: opt.Background}, image.Point{}, xdraw.Src)
	for i, r := range rects {
		src, err := load(i)
		if err != nil {
			return nil, StitchInfo{}, fmt.Errorf("第 %d 张图片无法读取：%w", i+1, err)
		}
		xdraw.CatmullRom.Scale(out, r, src, src.Bounds(), xdraw.Over, nil)
	}
	return out, StitchInfo{Size: size, Shrunk: shrunk}, nil
}

// Stitch concatenates decoded images (vertical by default), each scaled to the
// common width / height keeping its aspect ratio.
func Stitch(imgs []image.Image, opt StitchOptions) (*image.RGBA, StitchInfo, error) {
	dims := make([][2]int, len(imgs))
	for i, im := range imgs {
		dims[i] = [2]int{im.Bounds().Dx(), im.Bounds().Dy()}
	}
	return stitch(dims, func(i int) (image.Image, error) { return imgs[i], nil }, opt)
}

// StitchImages concatenates the referenced images into one picture and stores
// it: JPEG q92 when the result is opaque, PNG when it has transparency.
func (s *Service) StitchImages(refs []string, opt StitchOptions, subdir string) (*StoredFile, StitchInfo, error) {
	dims := make([][2]int, len(refs))
	for i, ref := range refs {
		w, h := s.ImageSize(ref)
		if w == 0 || h == 0 {
			return nil, StitchInfo{}, fmt.Errorf("第 %d 张图片无法读取（演示占位图或不支持的格式不能做像素处理）", i+1)
		}
		dims[i] = [2]int{w, h}
	}
	out, info, err := stitch(dims, func(i int) (image.Image, error) { return s.loadNRGBA(refs[i], 0, 0) }, opt)
	if err != nil {
		return nil, info, err
	}
	sf, err := s.saveComposed(out, 92, false, "stitch", subdir)
	return sf, info, err
}

// FitOptions controls FitCanvas.
type FitOptions struct {
	Width, Height int     // exact output size
	Fill          float64 // share of the canvas the content box takes on its longer side (0.3–1)
	Background    color.NRGBA
	Bottom        bool // sit the product on the bottom margin instead of centring it vertically
}

// FitCanvasImage places the image's content on a W×H canvas: a transparent
// image is trimmed to its alpha bounding box, an opaque one is used whole; the
// content is scaled so its box fills opt.Fill of the canvas, centred (or on the
// bottom margin) and flattened onto the background. trimmed reports whether
// the alpha box was used. img must start at (0,0) (loadNRGBA / toNRGBA do).
func FitCanvasImage(img *image.NRGBA, opt FitOptions) (out *image.RGBA, trimmed bool, err error) {
	W, H := opt.Width, opt.Height
	if W <= 0 || H <= 0 {
		return nil, false, errors.New("画布尺寸无效")
	}
	fill := math.Max(0.3, math.Min(1, opt.Fill))
	box := img.Rect
	if hasAlpha(img) {
		r, ok := opaqueBounds(img, 10)
		if !ok {
			return nil, false, errors.New("图片是全透明的，没有可放置的内容")
		}
		box, trimmed = r, true
	}
	bw, bh := float64(box.Dx()), float64(box.Dy())
	scale := math.Min(fill*float64(W)/bw, fill*float64(H)/bh)
	tw, th := max(1, int(math.Round(bw*scale))), max(1, int(math.Round(bh*scale)))
	x0 := (W - tw) / 2
	y0 := (H - th) / 2
	if opt.Bottom {
		margin := int(math.Round((1 - fill) * float64(H) / 2))
		y0 = max(0, H-margin-th)
	}
	out = image.NewRGBA(image.Rect(0, 0, W, H))
	xdraw.Draw(out, out.Rect, &image.Uniform{C: opt.Background}, image.Point{}, xdraw.Src)
	xdraw.CatmullRom.Scale(out, image.Rect(x0, y0, x0+tw, y0+th), img, box, xdraw.Over, nil)
	return out, trimmed, nil
}

// FitCanvas loads ref, runs FitCanvasImage and stores the result: JPEG q95 on
// an opaque background, PNG when the background has alpha.
func (s *Service) FitCanvas(ref string, opt FitOptions, subdir string) (*StoredFile, bool, error) {
	img, err := s.loadNRGBA(ref, 0, 0)
	if err != nil {
		return nil, false, fmt.Errorf("图片无法读取（演示占位图或不支持的格式不能做像素处理）：%w", err)
	}
	out, trimmed, err := FitCanvasImage(img, opt)
	if err != nil {
		return nil, false, err
	}
	sf, err := s.saveComposed(out, 95, opt.Background.A < 255, "fit", subdir)
	return sf, trimmed, err
}

// saveComposed stores a premultiplied RGBA result: JPEG at quality q when it is
// fully opaque (and forcePNG is unset), otherwise a PNG keeping the alpha.
func (s *Service) saveComposed(img *image.RGBA, q int, forcePNG bool, name, subdir string) (*StoredFile, error) {
	var buf bytes.Buffer
	if !forcePNG && opaqueRGBA(img) {
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: q}); err != nil {
			return nil, err
		}
		return s.SaveBytes(buf.Bytes(), "jpg", "image/jpeg", name+".jpg", subdir)
	}
	n := image.NewNRGBA(img.Rect)
	for i := 0; i+3 < len(img.Pix); i += 4 {
		a := img.Pix[i+3]
		n.Pix[i+3] = a
		if a == 0 {
			continue
		}
		for c := 0; c < 3; c++ {
			n.Pix[i+c] = uint8(min(255, (int(img.Pix[i+c])*255+int(a)/2)/int(a)))
		}
	}
	if err := png.Encode(&buf, n); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "png", "image/png", name+".png", subdir)
}

func opaqueRGBA(img *image.RGBA) bool {
	for i := 3; i < len(img.Pix); i += 4 {
		if img.Pix[i] != 255 {
			return false
		}
	}
	return true
}
