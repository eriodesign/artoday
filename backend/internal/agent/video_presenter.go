package agent

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"io"
	"math"
	"os"
	"os/exec"
	"slices"

	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

// Keep the item, including the fringe and temples, but avoid a second set
// of facial features competing with the assigned presenter. The returned
// image is sent directly to the renderer, never saved over the user's item.
func (e *Engine) productGuide(ctx context.Context, roles videoSources, index int, ref resolvedRef, prompt string) string {
	if e.Storage == nil || index >= len(roles) || roles[index] != "product" ||
		!slices.Contains(roles, "presenter") {
		return ""
	}
	if wearsVideoGarment(prompt) {
		return e.Storage.GarmentReference(ctx, ref.URL)
	}
	if wigProduct.MatchString(prompt) {
		return e.Storage.WigReference(ctx, ref.URL)
	}
	return ""
}

// Ten samples per second, up to one renderer take. The callback receives
// a reused buffer. Only the planner sees the unsoftened source.
func scanMotionFrames(ctx context.Context, path string, info videoanalysis.VideoInfo, start float64, visit func(*image.Gray)) error {
	w, h := info.Width, info.Height
	if w <= 0 || h <= 0 || info.Duration <= 0 || info.Duration > 15 {
		return nil
	}
	long := max(w, h)
	w, h = w*480/long, h*480/long
	if min(w, h) < 80 {
		return nil
	}
	filter := fmt.Sprintf("fps=10:start_time=0:round=up,scale=%d:%d,format=gray", w, h)
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-threads", "2", "-protocol_whitelist", "file",
		"-ss", fmt.Sprintf("%.6f", start), "-t", fmt.Sprintf("%.6f", info.Duration), "-i", path,
		"-an", "-vf", filter, "-frames:v", "150", "-f", "rawvideo", "pipe:1")
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	frame := image.NewGray(image.Rect(0, 0, w, h))
	frames := 0
	var readErr error
	for {
		if _, readErr = io.ReadFull(pipe, frame.Pix); readErr != nil {
			break
		}
		frames++
		visit(frame)
	}
	if err := cmd.Wait(); err != nil {
		return err
	}
	if readErr != io.EOF || frames == 0 {
		return errVideoIntervalCut
	}
	return nil
}

func presenterMasks(ctx context.Context, path string, info videoanalysis.VideoInfo) ([]byte, error) {
	var boxes []image.Rectangle
	var size image.Point
	err := scanMotionFrames(ctx, path, info, 0, func(frame *image.Gray) {
		size = frame.Rect.Size()
		boxes = append(boxes, storage.PresenterBox(frame))
	})
	if err != nil {
		return nil, err
	}
	return motionMasks(boxes, size.X, size.Y, int(math.Round(info.Duration*30))), nil
}

// Only bridge brief losses of detection (e.g. turning away) between nearby
// boxes. Do not drag a mask across a hard cut or a different person.
func motionMasks(boxes []image.Rectangle, w, h, frames int) []byte {
	if len(boxes) == 0 || frames <= 0 {
		return nil
	}
	near := func(a, b image.Rectangle) bool {
		r := min(a.Dx(), b.Dx())
		d := a.Min.Add(a.Max).Sub(b.Min.Add(b.Max)).Div(2)
		return r > 0 && d.X*d.X+d.Y*d.Y < r*r/2 && max(a.Dx(), b.Dx())*2 < 3*r
	}
	// An isolated detection on an arm, a prop or scenery should not
	// interrupt a track while the presenter is in profile.
	for i, b := range boxes {
		supported := false
		for j := max(i-3, 0); j <= min(i+3, len(boxes)-1); j++ {
			if i != j && near(b, boxes[j]) {
				supported = true
				break
			}
		}
		if !supported {
			boxes[i] = image.Rectangle{}
		}
	}
	prev := -1
	for i, b := range boxes {
		if b.Empty() {
			continue
		}
		if prev >= 0 && i-prev <= 12 && near(boxes[prev], b) {
			a := boxes[prev]
			for j := prev + 1; j < i; j++ {
				boxes[j] = image.Rectangle{
					Min: a.Min.Add(b.Min.Sub(a.Min).Mul(j - prev).Div(i - prev)),
					Max: a.Max.Add(b.Max.Sub(a.Max).Mul(j - prev).Div(i - prev)),
				}
			}
		}
		prev = i
	}
	if prev < 0 {
		return nil
	}
	masks := make([]byte, frames*maskSide*maskSide)
	for n := range frames {
		b := boxes[min(n/3, len(boxes)-1)]
		if b.Empty() {
			continue
		}
		center := b.Min.Add(b.Max).Div(2)
		center.Y += b.Dy() * 15 / 100
		for y := range maskSide {
			dy := (float64((y*2+1)*h)/(2*maskSide) - float64(center.Y)) / (.63 * float64(b.Dy()))
			if math.Abs(dy) >= 1 {
				continue
			}
			for x := range maskSide {
				dx := (float64((x*2+1)*w)/(2*maskSide) - float64(center.X)) / (.43 * float64(b.Dx()))
				masks[(n*maskSide+y)*maskSide+x] = byte(255 * min(1, max(0, (1-dx*dx-dy*dy)*3)))
			}
		}
	}
	return masks
}

const maskSide = 96

// Only the renderer gets a motion guide. The planner, alignment checks and
// the source interval cache always use the original full-colour footage.
type motionGuide struct {
	assigned, replaceFace, replaceGarment bool
	report                                *directorReferences
}

// Counts describe the request actually sent, after role expansion and
// continuation injection. Keep URLs, biographies and user IDs out of it.
type directorReferences struct {
	Images       int          `json:"images"`
	Videos       int          `json:"videos"`
	Roles        videoSources `json:"roles"`
	FullColor    bool         `json:"full_color"`
	FaceSoftened bool         `json:"face_softened"`
}

func (roles videoSources) renderGuide(ctx context.Context, prompt string) motionGuide {
	guide := roles.motionGuide(prompt)
	if videoDirector(ctx) && guide.assigned {
		// A shared production still supplies the correct wardrobe. Keep
		// fine movement and color in the source, including fingers and hair.
		if slices.Contains(roles, "continuity") {
			guide.replaceGarment = false
		}
		guide.report = &directorReferences{Roles: roles, FullColor: !guide.replaceGarment}
	}
	return guide
}

func (roles videoSources) motionGuide(prompt string) motionGuide {
	if len(roles) == 0 {
		return motionGuide{}
	}
	return motionGuide{
		assigned:       true,
		replaceFace:    (slices.Contains(roles, "presenter") || slices.Contains(roles, "look") || slices.Contains(roles, "continuity")) && !slices.Contains(roles, "supporting"),
		replaceGarment: wearsVideoGarment(prompt),
	}
}

func (g motionGuide) prepare(ctx context.Context, path string, info videoanalysis.VideoInfo) (string, error) {
	var masks []byte
	if g.replaceFace {
		var err error
		if masks, err = presenterMasks(ctx, path, info); err != nil {
			return "", err
		}
	}
	if len(masks) == 0 && !g.replaceGarment {
		return path, nil
	}
	if g.report != nil && len(masks) > 0 {
		g.report.FaceSoftened = true
	}
	return renderMotionGuide(ctx, path, info, masks, g.replaceGarment)
}

func renderMotionGuide(ctx context.Context, path string, info videoanalysis.VideoInfo, masks []byte, garment bool) (string, error) {
	f, err := os.CreateTemp("", "artoday-motion-*.mp4")
	if err != nil {
		return "", err
	}
	dest := f.Name()
	f.Close()
	size := fmt.Sprintf("%d:%d", info.Width, info.Height)
	args := []string{"-nostdin", "-v", "error", "-y", "-threads", "2", "-protocol_whitelist", "file", "-i", path}
	input, filter := "[0:v]", ""
	if len(masks) > 0 {
		args = append(args, "-f", "rawvideo", "-pix_fmt", "gray", "-s", fmt.Sprintf("%dx%d", maskSide, maskSide), "-framerate", "30", "-i", "pipe:0")
		filter = "[0:v]split[base][face];[face]scale=20:20:flags=area,scale=" + size + ":flags=bilinear,format=yuva420p[soft];[1:v]scale=" + size + ",format=gray[mask];[soft][mask]alphamerge[overlay];[base][overlay]overlay=shortest=1[masked];"
		input = "[masked]"
	}
	if garment {
		// Downscaling alone leaves the old garment's trim and print visible
		// even in monochrome. Suppress fine texture, flatten similar tones
		// and isolated details, then restore contrast around broad edges
		// (hands, props, room). No face detection or cross-frame blending:
		// a phone can hide the face, and each cut must stay on its frame.
		filter += input + "scale=144:144:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=area," +
			"gblur=sigma=1.1:planes=1,bilateral=sigmaS=4:sigmaR=0.16,median=radius=2:planes=1," +
			"unsharp=13:13:1.6,eq=saturation=0:contrast=0.95,scale=" + size + ":flags=bilinear,setsar=1[out]"
	} else {
		filter += input + "null[out]"
	}
	args = append(args, "-filter_complex_threads", "2", "-filter_complex", filter, "-map", "[out]", "-map", "0:a:0?", "-c:a", "copy",
		"-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", dest)
	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	cmd.Stdin = bytes.NewReader(masks)
	if err := cmd.Run(); err != nil {
		os.Remove(dest)
		return "", err
	}
	out, err := videoanalysis.Probe(ctx, dest)
	if err != nil || out.HasAudio != info.HasAudio || out.Width != info.Width || out.Height != info.Height || math.Abs(out.Duration-info.Duration) > .001 || !isStandardFaststartMP4(dest) {
		os.Remove(dest)
		return "", errVideoIntervalCut
	}
	return dest, nil
}
