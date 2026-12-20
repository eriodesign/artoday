package storage

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"math"
	"os"
	"strings"
	"sync"

	pigo "github.com/esimov/pigo/core"
)

// Pigo v1.4.6, cascade/facefinder (MIT, see pigo/LICENSE).
//
//go:embed pigo/facefinder
var faceCascade []byte

var garmentDetector = sync.OnceValues(func() (*pigo.Pigo, error) {
	return pigo.NewPigo().Unpack(faceCascade)
})

// GarmentCrop creates an engine-only reference. Keep the source URL and pixels
// unchanged so a new waistline or swapped garments can always be tried again.
func (s *Service) GarmentCrop(ref string, keep int, bottom bool) (string, error) {
	defer holdBuffer(inputBuffers)()
	if keep < 10 || keep > 100 {
		return "", errors.New("服装取用范围应为 10% 至 100%")
	}
	img, err := s.garmentSource(ref)
	if err != nil {
		return "", err
	}
	r := img.Bounds()
	height := max(1, (r.Dy()*keep+50)/100)
	if bottom {
		r.Min.Y = r.Max.Y - height
	} else {
		r.Max.Y = r.Min.Y + height
	}
	return garmentDataURL(scaledImage(img.SubImage(r), r.Dx(), r.Dy(), true))
}

// A neck-to-shoes mannequin reference often fills a taller frame than the
// requested portrait. Reserve room for the head and floor in the engine input.
// The original asset and direct CDN result remain untouched.
func (s *Service) FrameOutfit(ref string, ratio image.Point) (string, error) {
	defer holdBuffer(inputBuffers)()
	if ratio.X < 1 || ratio.Y < 1 {
		return "", errors.New("请选择试穿比例")
	}
	img, err := s.garmentSource(ref)
	if err != nil {
		return "", err
	}
	src := img.Bounds().Size()
	size := frameSize(min(engineMaxSide, max(src.X, src.Y)*4/3), ratio)
	r := contain(src, size, 12).Add(image.Pt(0, size.Y*4/100))
	dst := image.NewNRGBA(image.Rectangle{Max: size})
	draw.Draw(dst, r, scaledImage(img, r.Dx(), r.Dy(), true), image.Point{}, draw.Src)
	extendFrameMargins(dst, r, false)
	return garmentDataURL(dst)
}

func (s *Service) garmentSource(ref string) (*image.NRGBA, error) {
	if !strings.HasPrefix(ref, "/storage/") && !IsImageCDN(ref) && !strings.HasPrefix(ref, "data:image/") {
		return nil, errors.New("请将服装图上传到素材库后选取范围")
	}
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return nil, err
	}
	src, err := decodeFrame(raw)
	if err != nil {
		return nil, err
	}
	size := src.Bounds().Size()
	size = frameSize(min(engineMaxSide, max(size.X, size.Y)), size)
	return applyOrientation(toNRGBA(src, size.X, size.Y), jpegOrientation(raw)), nil
}

func garmentDataURL(img image.Image) (string, error) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 95}); err != nil {
		return "", err
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

// GarmentReference isolates a worn garment when a separate model was chosen.
// Operates in memory on local uploads or first-party R2 CDN uploads. A flat lay,
// unsupported format or low confidence detection keeps the original engine input.
func (s *Service) GarmentReference(ctx context.Context, ref string) string {
	return s.maskedReference(ctx, ref, "garment", hideGarmentFaces)
}

// Keep masks for different product types separate even for the same upload.
func (s *Service) maskedReference(ctx context.Context, ref, role string, mask func(*image.NRGBA) bool) string {
	key := previewKey{width: engineMaxSide}
	var read func() ([]byte, error)
	switch {
	case IsImageCDN(ref):
		key.name = role + ":" + ref
		read = func() ([]byte, error) {
			data, _, err := s.fetchCDN(ctx, ref)
			return data, err
		}
	case strings.HasPrefix(ref, "/storage/"):
		path, err := s.DiskPathFromURL(ref)
		if err != nil {
			return ""
		}
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() > s.MaxSize {
			return ""
		}
		key = previewKey{role + ":" + path, info.ModTime(), info.Size(), engineMaxSide}
		read = func() ([]byte, error) { return os.ReadFile(path) }
	default:
		return ""
	}
	// A fourteen-screen set reuses the same uploads. Bound concurrent decodes
	// separately from the public preview pool, including flat lays (empty data).
	data, err := s.garments.render(ctx, key, func() ([]byte, error) {
		raw, err := read()
		if err != nil {
			return nil, err
		}
		return maskedJPEG(raw, mask)
	})
	if err != nil || len(data) == 0 {
		return ""
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(data)
}

func maskedJPEG(raw []byte, mask func(*image.NRGBA) bool) ([]byte, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 40_000_000/cfg.Height {
		return nil, image.ErrFormat
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	w, h := cfg.Width, cfg.Height
	if side := max(w, h); side > engineMaxSide {
		w, h = max(1, w*engineMaxSide/side), max(1, h*engineMaxSide/side)
	}
	im := toNRGBA(src, w, h)
	if format == "jpeg" {
		im = applyOrientation(im, jpegOrientation(raw))
	}
	if !mask(im) {
		return []byte{}, nil
	}
	var buf bytes.Buffer
	err = jpeg.Encode(&buf, scaledImage(im, im.Rect.Dx(), im.Rect.Dy(), true), &jpeg.Options{Quality: 94})
	return buf.Bytes(), err
}

func detectReferenceFaces(im *image.NRGBA) []pigo.Detection {
	gray := image.NewGray(im.Rect)
	draw.Draw(gray, gray.Rect, im, image.Point{}, draw.Src)
	return detectGrayFaces(gray)
}

func detectGrayFaces(gray *image.Gray) []pigo.Detection {
	detector, err := garmentDetector()
	if err != nil {
		return nil
	}
	w, h := gray.Rect.Dx(), gray.Rect.Dy()
	hits := detector.RunCascade(pigo.CascadeParams{
		MinSize: max(40, min(w, h)/16), MaxSize: min(w, h), ShiftFactor: .08, ScaleFactor: 1.1,
		ImageParams: pigo.ImageParams{Pixels: gray.Pix, Rows: h, Cols: w, Dim: gray.Stride},
	}, 0)
	return detector.ClusterDetections(hits, .2)
}

// PresenterBox finds a single prominent face on a small motion-guide frame.
// Overlapping hits often describe the same head. Leave ambiguous groups alone.
func PresenterBox(gray *image.Gray) image.Rectangle {
	hits := detectGrayFaces(gray)
	var best image.Rectangle
	var score float32
	for _, hit := range hits {
		if hit.Q < 12 || hit.Scale < min(gray.Rect.Dx(), gray.Rect.Dy())/6 {
			continue
		}
		r := hit.Scale / 2
		box := image.Rect(hit.Col-r, hit.Row-r, hit.Col+r, hit.Row+r)
		if !best.Empty() && !image.Pt(hit.Col, hit.Row).In(best) {
			return image.Rectangle{}
		}
		if hit.Q > score {
			best, score = box, hit.Q
		}
	}
	return best
}

func hideGarmentFaces(im *image.NRGBA) bool {
	w, h := im.Rect.Dx(), im.Rect.Dy()
	changed := false
	for _, hit := range detectReferenceFaces(im) {
		if hit.Q < 10 || hit.Row > h/2 {
			continue
		}
		// Keep the collar and neckline below the chin.
		ry, rx := float64(hit.Scale)*.86, float64(hit.Scale)*.72
		cy := hit.Row - hit.Scale/4
		for y := max(0, cy-int(ry)); y <= min(h-1, cy+int(ry)); y++ {
			dy := float64(y-cy) / ry
			dx := int(rx * math.Sqrt(1-dy*dy))
			for x := max(0, hit.Col-dx); x <= min(w-1, hit.Col+dx); x++ {
				im.SetNRGBA(x, y, color.NRGBA{232, 232, 232, 255})
			}
		}
		changed = true
	}
	return changed
}
