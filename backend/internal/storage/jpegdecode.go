package storage

import "image"

// Browser JPEG decoders use libjpeg-turbo's triangular chroma upsampling. Go's image/jpeg samples the nearest neighbor.
// Fine details such as hair can differ by over 10 levels. Pixel locking should restore what the user saw in the browser.
// Match libjpeg's RGB conversion. Measurements showed 96% exact agreement and at most three levels of IDCT rounding elsewhere.

// ycbcrToNRGBA converts a decoded JPEG like libjpeg does: fancy chroma
// upsampling (4:2:0 / 4:2:2) and libjpeg's fixed-point YCbCr→RGB.
// Returns nil for layouts it does not handle; callers fall back to image/draw.
func ycbcrToNRGBA(src *image.YCbCr) *image.NRGBA {
	b := src.Rect
	if b.Min.X != 0 || b.Min.Y != 0 {
		return nil
	}
	sx, sy := 0, 0
	switch src.SubsampleRatio {
	case image.YCbCrSubsampleRatio420:
		sx, sy = 2, 2
	case image.YCbCrSubsampleRatio422:
		sx, sy = 2, 1
	case image.YCbCrSubsampleRatio444:
		sx, sy = 1, 1
	default:
		return nil
	}
	W, H := b.Dx(), b.Dy()
	cw, ch := (W+sx-1)/sx, (H+sy-1)/sy
	cb := upsampleChroma(src.Cb, src.CStride, cw, ch, W, H, sx, sy)
	cr := upsampleChroma(src.Cr, src.CStride, cw, ch, W, H, sx, sy)
	out := image.NewNRGBA(b)
	for y := 0; y < H; y++ {
		for x := 0; x < W; x++ {
			i := y*W + x
			yy := int32(src.Y[y*src.YStride+x])
			cbv, crv := int32(cb[i])-128, int32(cr[i])-128
			const half = 1 << 15
			p := out.Pix[i*4 : i*4+4]
			p[0] = clampInt32(yy + (91881*crv+half)>>16)
			p[1] = clampInt32(yy + (-22554*cbv-46802*crv+half)>>16)
			p[2] = clampInt32(yy + (116130*cbv+half)>>16)
			p[3] = 255
		}
	}
	return out
}

func clampInt32(v int32) uint8 {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(v)
}

// upsampleChroma is libjpeg's h2v2 / h2v1 fancy upsampling (jdsample.c); edges
// replicate the nearest chroma sample like libjpeg's context rows.
func upsampleChroma(p []uint8, stride, cw, ch, W, H, sx, sy int) []uint8 {
	out := make([]uint8, W*H)
	at := func(x, y int) int32 {
		return int32(p[max(0, min(ch-1, y))*stride+max(0, min(cw-1, x))])
	}
	for oy := 0; oy < H; oy++ {
		cy := oy / sy
		// For 4:2:0, first mix the nearest two rows vertically with weights of 3:1.
		ny := cy
		if sy == 2 {
			ny = cy - 1
			if oy%2 == 1 {
				ny = cy + 1
			}
		}
		col := func(x int) int32 {
			if sy == 2 {
				return at(x, cy)*3 + at(x, ny)
			}
			return at(x, cy)
		}
		row := out[oy*W : oy*W+W]
		for ox := 0; ox < W; ox++ {
			cx := ox / sx
			if sx == 1 {
				row[ox] = uint8(at(cx, cy))
				continue
			}
			this := col(cx)
			even := ox%2 == 0
			var v int32
			switch {
			case sy == 2 && even && cx == 0:
				v = (this*4 + 8) >> 4
			case sy == 2 && even:
				v = (this*3 + col(cx-1) + 8) >> 4
			case sy == 2 && cx >= cw-1:
				v = (this*4 + 7) >> 4
			case sy == 2:
				v = (this*3 + col(cx+1) + 7) >> 4
			case even && cx == 0, !even && cx >= cw-1:
				v = this
			case even:
				v = (this*3 + col(cx-1) + 1) >> 2
			default:
				v = (this*3 + col(cx+1) + 2) >> 2
			}
			row[ox] = uint8(v)
		}
	}
	return out
}
