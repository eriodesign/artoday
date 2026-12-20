package mock

import (
	"bytes"
	"context"
	"embed"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"strconv"
	"strings"

	_ "image/jpeg"

	"golang.org/x/image/draw"
	"golang.org/x/image/font"
	"golang.org/x/image/font/basicfont"
	"golang.org/x/image/math/fixed"
	_ "golang.org/x/image/webp"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/wire"
)

//go:embed assets/*.mp4
var clips embed.FS

func (p *Provider) Submit(_ context.Context, m catalog.Model, req *wire.MediaRequest) (*provider.Handle, *wire.MediaResult, error) {
	switch req.Kind {
	case "image":
		data, err := p.image(req)
		if err != nil {
			return nil, nil, err
		}
		return nil, &wire.MediaResult{Assets: []wire.Asset{{Data: data, MIME: "image/png"}}, Model: m.Code}, nil
	case "video":
		name := "square"
		if w, h := ratio(req.AspectRatio, 16, 9); w > h {
			name = "landscape"
		} else if h > w {
			name = "portrait"
		}
		data, err := clips.ReadFile("assets/" + name + ".mp4")
		if err != nil {
			return nil, nil, err
		}
		return nil, &wire.MediaResult{Assets: []wire.Asset{{Data: data, MIME: "video/mp4"}}, Model: m.Code}, nil
	case "audio":
		seconds := min(30, max(1, len([]rune(req.Text))/5))
		res := &wire.MediaResult{Assets: []wire.Asset{{Data: silentWAV(seconds), MIME: "audio/wav"}}, Model: m.Code}
		if req.Audio != "" || strings.Contains(strings.ToLower(req.Model), "voice") {
			res.VoiceID = "mock-voice-1"
		}
		return nil, res, nil
	}
	return nil, nil, wire.Unsupported(req.Kind + " generation")
}

// Prompt markers of Artoday's pixel-locking chains; the demo honours them so
// those chains can run end to end.
func editKind(prompt string) string {
	switch {
	case strings.Contains(prompt, "chroma-key backdrop"), strings.Contains(prompt, "Keep ONLY") && strings.Contains(prompt, "#00FF00"):
		return "cut"
	case strings.Contains(prompt, "background plate"):
		return "plate"
	case strings.Contains(prompt, "Repaint ALL the green areas"):
		return "fill"
	case strings.Contains(prompt, "re-shoot it as a high-end studio"):
		return "relight"
	}
	return ""
}

func (p *Provider) image(req *wire.MediaRequest) ([]byte, error) {
	rw, rh := ratio(req.AspectRatio, 1, 1)
	w, h := 1024, 1024
	if rw >= rh {
		h = max(64, 1024*rh/rw)
	} else {
		w = max(64, 1024*rw/rh)
	}
	kind := editKind(req.Prompt)
	var src image.Image
	for _, ref := range req.ReferenceImages {
		if img := decodeDataURL(ref); img != nil {
			src = img
			break
		}
	}
	var out *image.RGBA
	switch {
	case src != nil && kind != "plate":
		out = derived(src, w, h, kind)
	case kind == "cut":
		out = fill(w, h, color.RGBA{0, 255, 0, 255})
		ellipse(out, 0.3, 0.2, 0.7, 0.9, func(int, int, color.RGBA) color.RGBA { return color.RGBA{210, 60, 40, 255} })
	case kind == "plate":
		out = fill(w, h, color.RGBA{30, 90, 140, 255})
		for y := 0; y < h; y += 8 {
			for x := 0; x < w; x++ {
				out.SetRGBA(x, y, color.RGBA{30, uint8(90 + y*60/h), 140, 255})
			}
		}
	default:
		palette := []color.RGBA{{40, 120, 200, 255}, {200, 90, 60, 255}, {60, 160, 90, 255}, {150, 150, 40, 255}}
		n := p.seq.Add(1)
		out = fill(w, h, palette[n%4])
		frame(out, 6)
		label(out, "Artoday demo #"+strconv.FormatInt(n, 10))
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func ratio(s string, defW, defH int) (int, int) {
	a, b, ok := strings.Cut(strings.TrimSpace(s), ":")
	if !ok {
		return defW, defH
	}
	w, err1 := strconv.Atoi(a)
	h, err2 := strconv.Atoi(b)
	if err1 != nil || err2 != nil || w <= 0 || h <= 0 {
		return defW, defH
	}
	return w, h
}

func decodeDataURL(s string) image.Image {
	head, payload, ok := strings.Cut(s, ",")
	if !ok || !strings.HasPrefix(head, "data:image/") || !strings.HasSuffix(head, ";base64") {
		return nil
	}
	raw, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		return nil
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil
	}
	return img
}

func fill(w, h int, c color.RGBA) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, img.Bounds(), &image.Uniform{c}, image.Point{}, draw.Src)
	return img
}

// derived keeps the input's structure so pixel-locking chains (cutout,
// composite, alignment checks) behave as they would with a real model.
func derived(src image.Image, w, h int, kind string) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.ApproxBiLinear.Scale(out, out.Bounds(), src, src.Bounds(), draw.Src, nil)
	switch kind {
	case "cut":
		keep := image.NewRGBA(out.Bounds())
		draw.Draw(keep, keep.Bounds(), out, image.Point{}, draw.Src)
		draw.Draw(out, out.Bounds(), &image.Uniform{color.RGBA{0, 255, 0, 255}}, image.Point{}, draw.Src)
		ellipse(out, 0.25, 0.1, 0.75, 0.95, func(x, y int, _ color.RGBA) color.RGBA { return keep.RGBAAt(x, y) })
	case "fill":
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				c := out.RGBAAt(x, y)
				if c.G > 200 && c.R < 60 && c.B < 60 {
					out.SetRGBA(x, y, color.RGBA{uint8(120 + (x+y)%40), 110, 100, 255})
				}
			}
		}
	case "relight":
		for i := 0; i < len(out.Pix); i += 4 {
			for k := 0; k < 3; k++ {
				out.Pix[i+k] = uint8(min(255, float64(out.Pix[i+k])*1.08+6))
			}
		}
	default:
		// Warm duotone: obviously "edited" while the structure stays put.
		dark, light := [3]float64{0x2b, 0x21, 0x18}, [3]float64{0xf3, 0xe3, 0xc8}
		for i := 0; i < len(out.Pix); i += 4 {
			l := (0.299*float64(out.Pix[i]) + 0.587*float64(out.Pix[i+1]) + 0.114*float64(out.Pix[i+2])) / 255
			for k := 0; k < 3; k++ {
				out.Pix[i+k] = uint8(dark[k] + (light[k]-dark[k])*l)
			}
		}
	}
	return out
}

func ellipse(img *image.RGBA, x0, y0, x1, y1 float64, paint func(x, y int, c color.RGBA) color.RGBA) {
	b := img.Bounds()
	w, h := float64(b.Dx()), float64(b.Dy())
	cx, cy := (x0+x1)/2*w, (y0+y1)/2*h
	rx, ry := (x1-x0)/2*w, (y1-y0)/2*h
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			dx, dy := (float64(x)-cx)/rx, (float64(y)-cy)/ry
			if dx*dx+dy*dy <= 1 {
				img.SetRGBA(x, y, paint(x, y, img.RGBAAt(x, y)))
			}
		}
	}
}

func frame(img *image.RGBA, width int) {
	b := img.Bounds()
	x0, y0, x1, y1 := b.Dx()/5, b.Dy()/5, b.Dx()*4/5, b.Dy()*4/5
	white := color.RGBA{255, 255, 255, 255}
	for t := 0; t < width; t++ {
		for x := x0; x < x1; x++ {
			img.SetRGBA(x, y0+t, white)
			img.SetRGBA(x, y1-1-t, white)
		}
		for y := y0; y < y1; y++ {
			img.SetRGBA(x0+t, y, white)
			img.SetRGBA(x1-1-t, y, white)
		}
	}
}

// label writes text near the top-left, scaled up from the 7×13 bitmap font.
func label(img *image.RGBA, text string) {
	face := basicfont.Face7x13
	small := image.NewRGBA(image.Rect(0, 0, 7*len(text)+4, 16))
	d := font.Drawer{Dst: small, Src: image.White, Face: face, Dot: fixed.P(2, 12)}
	d.DrawString(text)
	scale := max(2, img.Bounds().Dx()/320)
	dst := image.Rect(24, 24, 24+small.Bounds().Dx()*scale, 24+small.Bounds().Dy()*scale)
	draw.NearestNeighbor.Scale(img, dst, small, small.Bounds(), draw.Over, nil)
}

// silentWAV is 16 kHz mono 16-bit silence.
func silentWAV(seconds int) []byte {
	const rate = 16000
	samples := rate * seconds
	var b bytes.Buffer
	write := func(v any) { _ = binary.Write(&b, binary.LittleEndian, v) }
	b.WriteString("RIFF")
	write(uint32(36 + samples*2))
	b.WriteString("WAVEfmt ")
	write(uint32(16))
	write(uint16(1))
	write(uint16(1))
	write(uint32(rate))
	write(uint32(rate * 2))
	write(uint16(2))
	write(uint16(16))
	b.WriteString("data")
	write(uint32(samples * 2))
	b.Write(make([]byte, samples*2))
	return b.Bytes()
}
