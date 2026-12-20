package storage

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"

	"golang.org/x/image/draw"
)

// EditFrame separates the source composition from the requested delivery frame.
// Source is set only for in-place edits. Bleed extends the background of an
// advertisement without trimming the generated product or typography.
type EditFrame struct {
	Source, Output, Model image.Point
	Bleed                 bool
	KeepLayout            bool // Preserve a designed layout when the model rounds to a nearby canvas.
}

func (f EditFrame) Padded() bool {
	return f.Source.X > 0 && f.Source.Y > 0 && f.Model.X > 0 && f.Model.Y > 0 && f.Source.X*f.Model.Y != f.Source.Y*f.Model.X
}

func decodeFrame(raw []byte) (image.Image, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > (8192*8192)/cfg.Height {
		return nil, errors.New("图片尺寸无效或过大")
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	return img, err
}

// Extend the edge pixels instead of scaling the subject into a different ratio.
// The inverse uses the same centred rectangle at the provider's output resolution.
func (s *Service) PadEdit(ref string, f EditFrame, mask bool) (string, error) {
	defer holdBuffer(inputBuffers)()
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return "", err
	}
	img, err := decodeFrame(raw)
	if err != nil {
		return "", err
	}
	src := img.Bounds().Size()
	scale := math.Max(float64(src.X)/float64(f.Model.X), float64(src.Y)/float64(f.Model.Y))
	long := min(4096, int(math.Ceil(scale*float64(max(f.Model.X, f.Model.Y)))))
	size := frameSize(long, f.Model)
	dst := image.NewNRGBA(image.Rectangle{Max: size})
	r := contain(f.Source, size, 0)
	draw.CatmullRom.Scale(dst, r, img, img.Bounds(), draw.Src, nil)
	extendFrameMargins(dst, r, mask)
	var b bytes.Buffer
	mime := "image/png"
	if mask || !dst.Opaque() {
		err = png.Encode(&b, dst)
	} else {
		mime = "image/jpeg"
		err = jpeg.Encode(&b, dst, &jpeg.Options{Quality: 97})
	}
	if err != nil {
		return "", err
	}
	if b.Len() > 20<<20 {
		return "", errors.New("适配画幅后图片超过 20 MB")
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(b.Bytes()), nil
}

func extendFrameMargins(dst *image.NRGBA, r image.Rectangle, mask bool) {
	size := dst.Bounds().Size()
	for y := 0; y < size.Y; y++ {
		for x := 0; x < size.X; x++ {
			if x == r.Min.X && y >= r.Min.Y && y < r.Max.Y {
				x = r.Max.X - 1
				continue
			}
			if mask {
				dst.SetNRGBA(x, y, color.NRGBA{A: 255})
				continue
			}
			sx, sy := max(r.Min.X, min(x, r.Max.X-1)), max(r.Min.Y, min(y, r.Max.Y-1))
			dst.SetNRGBA(x, y, dst.NRGBAAt(sx, sy))
		}
	}
}

func (f EditFrame) Matches(size image.Point) bool {
	return frameSize(max(size.X, size.Y), f.Output) == size && (!f.Padded() || f.Output == f.Source)
}

// CanFitLayout handles adjacent provider formats such as 2:3 for a 3:4
// poster. Limit the extension to 1/16 of the source on either side. Ads
// reserve a 10% border for bleed (3:2 to 16:9 needs 9.26% on each side).
// Never accept a flipped orientation, a padded edit or an unrelated ratio.
func (f EditFrame) CanFitLayout(size image.Point) bool {
	if !f.KeepLayout || f.Source != (image.Point{}) || min(size.X, size.Y, f.Output.X, f.Output.Y) <= 0 {
		return false
	}
	if (size.X < size.Y && f.Output.X > f.Output.Y) || (size.X > size.Y && f.Output.X < f.Output.Y) {
		return false
	}
	target := frameSize(max(size.X, size.Y), f.Output)
	content := contain(size, target, 0).Size()
	limit := 8
	if f.Bleed {
		limit = 5
	}
	return (target.X-content.X)*limit <= content.X && (target.Y-content.Y)*limit <= content.Y
}

func (f EditFrame) Restore(raw []byte) ([]byte, error) {
	w, h := probeImageSize(raw)
	if w <= 0 || h <= 0 || f.Output.X < 1 || f.Output.Y < 1 {
		return nil, errors.New("无法确认输出画幅")
	}
	size := image.Pt(w, h)
	if f.Matches(size) {
		return raw, nil
	}
	img, err := decodeFrame(raw)
	if err != nil {
		return nil, err
	}
	if f.Padded() && frameSize(max(w, h), f.Source) != size {
		// Remove only the margins introduced by PadEdit. An unrelated frame
		// must not silently lose real image content.
		if math.Abs(float64(w)*float64(f.Model.Y)/(float64(h)*float64(f.Model.X))-1) > .015 {
			return nil, errors.New("模型返回画幅异常，无法安全还原原图")
		}
		r := contain(f.Source, size, 0)
		cropped := image.NewNRGBA(image.Rectangle{Max: r.Size()})
		draw.Draw(cropped, cropped.Bounds(), img, r.Min, draw.Src)
		img = cropped
	}
	bg := color.Color(color.White)
	if opaque, ok := img.(interface{ Opaque() bool }); ok && !opaque.Opaque() {
		bg = color.Transparent
	}
	result := fitToolImage(img, f.Output, bg)
	if dst, ok := result.(*image.NRGBA); ok && f.Source == (image.Point{}) {
		// Even a valid native response may be far from the original layout
		// when the requested ratio was clamped to the provider's supported set.
		switch {
		case !f.Bleed && f.CanFitLayout(size):
			extendLayoutEdges(dst, contain(size, dst.Bounds().Size(), 0))
		case f.Bleed:
			extendAdEdges(dst, contain(size, dst.Bounds().Size(), 0))
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, result); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

// Retain the entire image. Spread only the outer background into the empty
// strips. The scale transitions smoothly to 1 at the join so the product,
// typography and the rest of the image keep their original proportions.
func extendAdEdges(dst *image.NRGBA, content image.Rectangle) {
	b := dst.Bounds()
	if content == b || content.Empty() {
		return
	}
	// Process each scan line from the outside in: the source pixels ahead
	// of the write cursor are untouched, even for odd-sized margins.
	extend := func(pad, length, lines, origin, step, stride int) {
		if pad == 0 {
			return
		}
		band := min(pad, length*6/100)
		span := float64(band + pad)
		for d := 0; d < band+pad; d++ {
			offset := float64(d*band*band) / (span*span - float64(pad*d))
			near := min(length-1, int(offset))
			far := min(length-1, near+1)
			weight := int((offset - float64(near)) * 256)
			for i := 0; i < lines; i++ {
				line := origin + i*stride
				out, a, b := line+d*step, line+(pad+near)*step, line+(pad+far)*step
				for c := range 4 {
					dst.Pix[out+c] = byte((int(dst.Pix[a+c])*(256-weight) + int(dst.Pix[b+c])*weight + 128) >> 8)
				}
			}
		}
	}
	extend(content.Min.X, content.Dx(), b.Dy(), 0, 4, dst.Stride)
	extend(b.Max.X-content.Max.X, content.Dx(), b.Dy(), dst.PixOffset(b.Max.X-1, 0), -4, dst.Stride)
	extend(content.Min.Y, content.Dy(), b.Dx(), 0, dst.Stride, 4)
	extend(b.Max.Y-content.Max.Y, content.Dy(), b.Dx(), dst.PixOffset(0, b.Max.Y-1), -dst.Stride, 4)
}

// Extend only the missing margins of a poster. Copying a single row produces
// streaks, and mirroring can duplicate text. Average a growing neighbourhood
// inside the trim, leaving every pixel of the supplied artwork untouched.
// A running column sum keeps this linear in the number of added pixels.
func extendLayoutEdges(dst *image.NRGBA, content image.Rectangle) {
	b := dst.Bounds()
	if content.Empty() || content == b {
		return
	}
	fill := func(pad, length, lines, origin, step, stride int) {
		if pad == 0 {
			return
		}
		// Stay near the edge so inset type cannot bleed into the margin.
		depth := max(1, length/64)
		sums := make([][4]int, lines+1)
		for d := 1; d <= pad; d++ {
			if d <= depth {
				var prefix [4]int
				for i := range lines {
					src := origin + (d-1)*step + i*stride
					for c := range 4 {
						prefix[c] += int(dst.Pix[src+c])
						sums[i+1][c] += prefix[c]
					}
				}
			}
			for i := range lines {
				radius := (d - 1) / 2
				lo, hi := max(0, i-radius), min(lines, i+radius+1)
				n := (hi - lo) * min(d, depth)
				p := origin - d*step + i*stride
				for c := range 4 {
					dst.Pix[p+c] = byte((sums[hi][c] - sums[lo][c] + n/2) / n)
				}
			}
		}
	}
	fill(content.Min.X-b.Min.X, content.Dx(), b.Dy(), dst.PixOffset(content.Min.X, b.Min.Y), 4, dst.Stride)
	fill(b.Max.X-content.Max.X, content.Dx(), b.Dy(), dst.PixOffset(content.Max.X-1, b.Min.Y), -4, dst.Stride)
	fill(content.Min.Y-b.Min.Y, content.Dy(), b.Dx(), dst.PixOffset(b.Min.X, content.Min.Y), dst.Stride, 4)
	fill(b.Max.Y-content.Max.Y, content.Dy(), b.Dx(), dst.PixOffset(b.Min.X, content.Max.Y-1), -dst.Stride, 4)
}
