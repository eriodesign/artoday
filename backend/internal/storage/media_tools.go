package storage

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"strconv"

	"golang.org/x/image/draw"
)

// Preserve original dimensions and alpha. A mask must never be JPEG-compressed.
func (s *Service) ToolImage(ref string) (string, error) {
	if IsImageCDN(ref) {
		return ref, nil
	}
	defer holdBuffer(inputBuffers)()
	data, _, err := s.ReadBytes(ref)
	if err != nil {
		return "", err
	}
	mime := http.DetectContentType(data)
	if len(data) > 20<<20 || (mime != "image/png" && mime != "image/jpeg" && mime != "image/webp") {
		return "", errors.New("请使用不超过 20 MB 的 PNG、JPEG 或 WebP")
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

func (s *Service) ToolMask(ref string) (string, error) {
	defer holdBuffer(inputBuffers)()
	m, w, h, err := s.LoadMask(ref, 0, 0)
	if err != nil {
		return "", err
	}
	img := image.NewGray(image.Rect(0, 0, w, h))
	active := 0
	for i, a := range m {
		if a >= 0.5 {
			img.Pix[i] = 255
			active++
		}
	}
	if active == 0 || active == len(m) {
		return "", errors.New("请使用黑底白色选区，选区不能为空或覆盖整张图")
	}
	var b bytes.Buffer
	if err = png.Encode(&b, img); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(b.Bytes()), nil
}

func (s *Service) FinishTool(op, original, generated, mask, hex string, side, pad int) (*StoredFile, error) {
	return s.FinishToolFrame(op, original, generated, mask, hex, side, pad, image.Point{})
}

func (s *Service) FinishToolFrame(op, original, generated, mask, hex string, side, pad int, ratio image.Point) (*StoredFile, error) {
	var out image.Image
	var bg color.Color = color.White
	if mask != "" {
		base, err := s.LoadImage(original)
		if err != nil {
			return nil, err
		}
		w, h := base.Rect.Dx(), base.Rect.Dy()
		overlay, err := s.loadNRGBA(generated, w, h)
		if err != nil {
			return nil, err
		}
		pixels, _, _, err := s.LoadMask(mask, w, h)
		if err != nil {
			return nil, err
		}
		for i, v := range pixels {
			if v >= 0.5 {
				copy(base.Pix[4*i:4*i+4], overlay.Pix[4*i:4*i+4])
			}
		}
		out = base
	} else {
		img, err := s.LoadImage(generated)
		if err != nil {
			return nil, err
		}
		if op != "cutout" && op != "color" && op != "white" && op != "standard" {
			out = img
		} else {
			if img.Opaque() {
				return nil, errors.New("抠图未返回透明通道")
			}
			bounds := image.Rectangle{}
			for y := 0; y < img.Rect.Dy(); y++ {
				for x := 0; x < img.Rect.Dx(); x++ {
					if img.NRGBAAt(x, y).A > 8 {
						bounds = bounds.Union(image.Rect(x, y, x+1, y+1))
					}
				}
			}
			if bounds.Empty() {
				return nil, errors.New("未检测到前景")
			}
			if op == "cutout" {
				out = img
				bg = color.Transparent
			} else {
				if op == "white" {
					hex = "#ffffff"
				}
				if len(hex) != 7 {
					return nil, errors.New("背景颜色无效")
				}
				rgb, err := strconv.ParseUint(hex[1:], 16, 32)
				if err != nil {
					return nil, err
				}
				size, dest := img.Rect, img.Rect
				if op == "standard" {
					side = min(4096, max(256, side))
					pad = min(40, max(0, pad))
					if ratio.X == 0 {
						ratio = image.Pt(1, 1)
					}
					size = image.Rectangle{Max: frameSize(side, ratio)}
					dest = contain(bounds.Size(), size.Size(), pad)
				} else {
					bounds = img.Rect
				}
				canvas := image.NewRGBA(size)
				bg = color.RGBA{uint8(rgb >> 16), uint8(rgb >> 8), uint8(rgb), 255}
				draw.Draw(canvas, size, image.NewUniform(bg), image.Point{}, draw.Src)
				draw.CatmullRom.Scale(canvas, dest, img, bounds, draw.Over, nil)
				out = canvas
			}
		}
	}
	if ratio.X > 0 && ratio.Y > 0 && op != "standard" {
		out = fitToolImage(out, ratio, bg)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "png", "image/png", "result.png", "generated")
}
