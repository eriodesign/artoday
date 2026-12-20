package agent

import (
	"context"
	"errors"
	"image"
	"image/draw"
	"math"
)

// Full equirectangular sources can be 64 MP. Limit simultaneous decodes and
// projections independently of the model queue, including direct canvas calls.
var panoramaSlots = make(chan struct{}, 2)

type PanoramaView struct {
	Yaw, Pitch, FOV float64
	Width, Height   int
}

func ParsePanorama(args map[string]any) (PanoramaView, error) {
	point := func(key string, def float64) float64 {
		if _, ok := args[key]; !ok {
			return def
		}
		return floatArg(args, key, math.NaN())
	}
	p := PanoramaView{Yaw: point("yaw", 0), Pitch: point("pitch", 0), FOV: point("fov", 85)}
	for _, v := range []float64{p.Yaw, p.Pitch, p.FOV} {
		if math.Trunc(v) != v {
			return p, errors.New("机位角度必须是整数")
		}
	}
	if p.Yaw < -180 || p.Yaw > 180 || p.Pitch < -90 || p.Pitch > 90 || p.FOV < 30 || p.FOV > 120 {
		return p, errors.New("方向应为 -180° 至 180°，俯仰应为 -90° 至 90°，水平视场应为 30° 至 120°")
	}
	ratios := map[string][2]int{"16:9": {16, 9}, "9:16": {9, 16}, "4:3": {4, 3}, "3:4": {3, 4}, "1:1": {1, 1}, "4:5": {4, 5}, "5:4": {5, 4}, "3:2": {3, 2}, "2:3": {2, 3}}
	key := "16:9"
	if raw, exists := args["aspect_ratio"]; exists {
		key, _ = raw.(string)
	}
	r, ok := ratios[key]
	if !ok {
		return p, errors.New("请选择支持的机位画幅")
	}
	scale := 1920 / max(r[0], r[1])
	p.Width, p.Height = r[0]*scale, r[1]*scale
	return p, nil
}

// Map a rectilinear camera ray to longitude/latitude. Wrap the two horizontal
// samples at the seam, clamp at the poles and interpolate premultiplied RGBA.
func projectPanorama(ctx context.Context, src image.Image, p PanoramaView) (image.Image, error) {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if w < 2 || h < 1 || math.Abs(float64(w)/float64(h)-2) > .02 {
		return nil, errors.New("请上传宽高比为 2:1 的等距柱状全景图")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	img, ok := src.(*image.RGBA)
	if !ok {
		img = image.NewRGBA(image.Rect(0, 0, w, h))
		draw.Draw(img, img.Bounds(), src, b.Min, draw.Src)
	}
	out := image.NewRGBA(image.Rect(0, 0, p.Width, p.Height))
	s, c := math.Sincos(p.Pitch * math.Pi / 180)
	inv := 2 * math.Tan(p.FOV*math.Pi/360) / float64(p.Width)
	offset := (.5+p.Yaw/360)*float64(w) - .5
	fw, fh := float64(w)/(2*math.Pi), float64(h)/math.Pi
	for y := 0; y < p.Height; y++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		up := (float64(p.Height)/2 - float64(y) - .5) * inv
		vy, vz := s+c*up, c-s*up
		for x := 0; x < p.Width; x++ {
			vx := (float64(x) + .5 - float64(p.Width)/2) * inv
			u := offset + math.Atan2(vx, vz)*fw
			v := min(float64(h-1), max(0, float64(h-1)/2-math.Atan2(vy, math.Sqrt(vx*vx+vz*vz))*fh))
			left, top := int(math.Floor(u)), int(v)
			dx, dy := u-float64(left), v-float64(top)
			left = (left + w) % w
			right := (left + 1) % w
			base := top * img.Stride
			next := min(top+1, h-1) * img.Stride
			i := y*out.Stride + 4*x
			for k := 0; k < 4; k++ {
				a := float64(img.Pix[base+4*left+k])*(1-dx) + float64(img.Pix[base+4*right+k])*dx
				b := float64(img.Pix[next+4*left+k])*(1-dx) + float64(img.Pix[next+4*right+k])*dx
				out.Pix[i+k] = uint8(a*(1-dy) + b*dy + .5)
			}
		}
	}
	return out, nil
}
