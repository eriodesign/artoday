package agent

import (
	"context"
	"errors"
	"image"
	"image/draw"
	"math"
)

// Use straight-alpha pixels for channel math. Inverting a premultiplied channel
// directly creates bright fringes around transparent product edges.
func filterPixels(ctx context.Context, src image.Image, op string, args map[string]any) (image.Image, error) {
	b := src.Bounds()
	img := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(img, img.Bounds(), src, b.Min, draw.Src)
	w, h := b.Dx(), b.Dy()
	buf := img.Pix
	if op == "pixelate" {
		size := clampInt(intArg(args, "block_size", 16), 2, 256)
		for y := 0; y < h; y += size {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			for x := 0; x < w; x += size {
				right, bottom := min(x+size, w), min(y+size, h)
				var sum [3]int
				alpha := 0
				for r := y; r < bottom; r++ {
					for i := r*img.Stride + x*4; i < r*img.Stride+right*4; i += 4 {
						a := int(buf[i+3])
						alpha += a
						for c := range sum {
							sum[c] += int(buf[i+c]) * a
						}
					}
				}
				if alpha == 0 {
					continue
				}
				var avg [3]byte
				for c := range avg {
					avg[c] = byte((sum[c] + alpha/2) / alpha)
				}
				for r := y; r < bottom; r++ {
					for i := r*img.Stride + x*4; i < r*img.Stride+right*4; i += 4 {
						copy(buf[i:i+3], avg[:])
					}
				}
			}
		}
		return img, nil
	}
	if op == "trim_alpha" {
		limit := uint8(clampInt(intArg(args, "alpha_threshold", 0), 0, 254))
		left, top, right, bottom := w, h, -1, -1
		for y := 0; y < h; y++ {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			for x := 0; x < w; x++ {
				if buf[y*img.Stride+x*4+3] > limit {
					left, top = min(left, x), min(top, y)
					right, bottom = max(right, x), max(bottom, y)
				}
			}
		}
		if right < left {
			return nil, errors.New("整张图片都低于透明度阈值，请调低阈值")
		}
		return img.SubImage(image.Rect(left, top, right+1, bottom+1)), nil
	}
	// Prepare a single LUT per job. No pow() in the hot loop.
	var lut [256]byte
	if op == "curves" {
		// Fixed x coordinates and linear interpolation mirror toneCurve.ts.
		x := [...]int{0, 64, 128, 192, 255}
		y := x
		for i, key := range []string{"curve_black", "curve_low", "curve_mid", "curve_high", "curve_white"} {
			if _, ok := args[key]; !ok {
				continue
			}
			v := floatArg(args, key, -1)
			if v < 0 || v > 255 || math.Trunc(v) != v {
				return nil, errors.New("曲线控制点须为 0–255 的整数")
			}
			y[i] = int(v)
		}
		for i := 1; i < len(x); i++ {
			span := x[i] - x[i-1]
			for v := x[i-1]; v <= x[i]; v++ {
				lut[v] = byte(((x[i]-v)*y[i-1] + (v-x[i-1])*y[i] + span/2) / span)
			}
		}
	} else if op == "levels" {
		lo, hi := intArg(args, "black_point", 12), intArg(args, "white_point", 242)
		gamma := floatArg(args, "gamma", 1)
		if lo < 0 || hi > 255 || lo >= hi || gamma < 0.1 || gamma > 5 {
			return nil, errors.New("黑场须低于白场，伽马值应在 0.1 到 5 之间")
		}
		for v := range lut {
			t := float64(clampInt(v, lo, hi)-lo) / float64(hi-lo)
			lut[v] = clampByte(255 * math.Pow(t, 1/gamma))
		}
	}
	// Keep only the previous source row. The next row is still untouched.
	var previous []byte
	if op == "sharpen" {
		previous = make([]byte, img.Stride)
	}
	strength := float64(clampInt(intArg(args, "strength", 60), 0, 200)) / 100
	threshold := float64(clampInt(intArg(args, "threshold", 128), 0, 255))
	br := 1 + floatArg(args, "brightness", 0)/100
	co := 1 + floatArg(args, "contrast", 0)/100
	sa := 1 + floatArg(args, "saturation", 0)/100
	for y := 0; y < h; y++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var left [4]byte
		for x := 0; x < w; x++ {
			i := y*img.Stride + 4*x
			p := buf[i : i+4]
			switch op {
			case "alpha_mask":
				p[0], p[1], p[2], p[3] = p[3], p[3], p[3], 255
			case "luma_mask":
				v := clampByte((.299*float64(p[0]) + .587*float64(p[1]) + .114*float64(p[2])) * float64(p[3]) / 255)
				p[0], p[1], p[2], p[3] = v, v, v, 255
			case "invert":
				p[0], p[1], p[2] = 255-p[0], 255-p[1], 255-p[2]
			case "levels", "curves":
				p[0], p[1], p[2] = lut[p[0]], lut[p[1]], lut[p[2]]
			case "color_adjust", "grayscale", "threshold":
				r, g, b := float64(p[0]), float64(p[1]), float64(p[2])
				if op == "color_adjust" {
					r, g, b = ((r-127.5)*co+127.5)*br, ((g-127.5)*co+127.5)*br, ((b-127.5)*co+127.5)*br
				}
				luma := .299*r + .587*g + .114*b
				if op == "color_adjust" {
					p[0], p[1], p[2] = clampByte(luma+(r-luma)*sa), clampByte(luma+(g-luma)*sa), clampByte(luma+(b-luma)*sa)
				} else {
					v := clampByte(luma)
					if op == "threshold" {
						if float64(v) >= threshold {
							v = 255
						} else {
							v = 0
						}
					}
					p[0], p[1], p[2] = v, v, v
				}
			case "sharpen":
				prev := previous[4*x : 4*x+4]
				original := [4]byte(p)
				for c := 0; c < 3; c++ {
					center := float64(original[c])
					diff := 0.0
					if x > 0 {
						diff += (center - float64(left[c])) * float64(left[3])
					}
					if x+1 < w {
						diff += (center - float64(buf[i+4+c])) * float64(buf[i+7])
					}
					if y > 0 {
						diff += (center - float64(prev[c])) * float64(prev[3])
					}
					if y+1 < h {
						diff += (center - float64(buf[i+img.Stride+c])) * float64(buf[i+img.Stride+3])
					}
					p[c] = clampByte(center + strength*diff/(4*255))
				}
				copy(prev, original[:])
				left = original
			default:
				return nil, errors.New("不支持的图像处理操作")
			}
		}
	}
	return img, nil
}
