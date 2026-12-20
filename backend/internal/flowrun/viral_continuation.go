package flowrun

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/jpeg"
	"math"
	"os/exec"
	"slices"
	"time"

	"creator-backend/internal/agent"
)

const continuationKey = "viral_continuations"

var errContinuation = errors.New("无法接续上一段，请重新选择画面或取消接续")

// Only the approved join may select boundaries. The caller never supplies
// media, predecessor IDs or frame URLs. Resolve in edit order, not DAG order.
type takeContinuation struct {
	previous    string
	frames, fps int
	at          float64 // -1 uses the fitted tail
	exact       bool    // trim directly at frames/fps without speech-tail fitting (direct-edit source/mute audio)
}
type continuationContext struct{}
type continuationInput struct {
	takeContinuation
	url    string
	source string // original clip for automatic cut detection; empty for explicit approval
}

func continuations(join *Node, patch map[string]any) (map[string]takeContinuation, error) {
	raw, exists := patch[continuationKey]
	if !exists {
		return nil, nil
	}
	requested, ok := raw.(map[string]any)
	if !ok || len(requested) == 0 || join == nil || join.Args[previewFirst] != true || patch[approveFirst] == nil {
		return nil, errContinuation
	}
	return resolveContinuations(join, requested)
}

func resolveContinuations(join *Node, requested map[string]any) (map[string]takeContinuation, error) {
	lengths, err := viralDurations(join.Args["viral_durations"], joinClipCount(join))
	if err != nil {
		return nil, err
	}
	return resolveContinuationsForLengths(join, requested, lengths, false)
}

func resolveContinuationsForLengths(join *Node, requested map[string]any, lengths []float64, exact bool) (map[string]takeContinuation, error) {
	var order []string
	for _, in := range join.Inputs {
		if in.Arg != "clips" {
			continue
		}
		k, ref := parseFrom(in.From)
		if k != "node" || ref == "" {
			return nil, errContinuation
		}
		order = append(order, ref)
	}
	if len(lengths) != len(order) {
		return nil, errContinuation
	}
	links := map[string]takeContinuation{}
	fps := viralFPS(join.Args)
	var total float64
	start := 0
	for i := 1; i < len(order); i++ {
		total += lengths[i-1]
		end := int(math.Round(total * float64(fps)))
		if value, selected := requested[order[i]]; selected {
			link := takeContinuation{previous: order[i-1], frames: end - start, fps: fps, at: -1, exact: exact}
			if value != "tail" {
				at, ok := value.(float64)
				if !ok || i != 1 || at < 0 || at >= 20 || math.IsNaN(at) {
					return nil, errContinuation
				}
				link.at = at
			}
			links[order[i]] = link
		}
		start = end
	}
	if len(links) != len(requested) {
		return nil, errContinuation
	}
	return links, nil
}

// Select the last frame at or before the requested clock. Seeking to the
// first frame AFTER the target can miss the last decoded frame of a take.
func continuationJPEG(ctx context.Context, c clipInfo, link takeContinuation) ([]byte, float64, error) {
	at := link.at
	if at < 0 {
		if link.exact {
			target := float64(link.frames) / float64(link.fps)
			at = max(0, min(c.seconds, target)-.5/float64(link.fps))
		} else {
			cut, _, err := fitGeneratedCut(ctx, c, link.frames, link.fps)
			if err != nil {
				return nil, 0, err
			}
			at = max(0, min(c.seconds, cut.start+cut.keep)-.5/float64(link.fps))
		}
	}
	if at >= c.seconds || c.seconds > 20 || at < 0 {
		return nil, 0, errContinuation
	}
	args := append([]string{"-nostdin", "-v", "error"}, localMedia(c.path)...)
	// Decode a short range ending at the requested timestamp. Keep one JPEG
	// in memory and never publish the intermediate frame as an asset.
	args = append(args, "-ss", fmt.Sprintf("%.6f", max(0, at-.5)), "-t", "0.6", "-i", c.path,
		"-map", "0:v:0", "-an", "-vf", fmt.Sprintf("select='lte(t,%.6f)',scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,reverse", min(.5, at)+.0001),
		"-frames:v", "1", "-q:v", "2", "-f", "image2pipe", "-vcodec", "mjpeg", "-")
	jpeg, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil || len(jpeg) < 4 || len(jpeg) > 5<<20 {
		return nil, 0, errContinuation
	}
	return jpeg, at, nil
}

func (s *Service) continuationFrame(ctx context.Context, uid int64, input continuationInput) (context.Context, float64, error) {
	bounded, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	path, _, err := s.videoPath(bounded, uid, agent.Reference{Kind: "video", URL: input.url}, true)
	if err != nil {
		return ctx, 0, err
	}
	c, err := probeClip(bounded, path)
	if err != nil {
		return ctx, 0, errContinuation
	}
	jpeg, at, err := continuationJPEG(bounded, c, input.takeContinuation)
	if err != nil {
		return ctx, 0, err
	}
	if input.source != "" && !usablePoseFrame(jpeg) {
		return ctx, 0, errContinuation
	}
	return agent.WithVideoContinuation(ctx, jpeg), at, nil
}

// A nearly blank last frame (e.g. a fade or flash) carries no useful pose.
// Fall back to the shared still. Do not alter a manually selected frame.
func usablePoseFrame(data []byte) bool {
	frame, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		return false
	}
	var luma [32 * 32]uint8
	area := frame.Bounds()
	for y := 0; y < 32; y++ {
		for x := 0; x < 32; x++ {
			r, g, b, _ := frame.At(area.Min.X+(2*x+1)*area.Dx()/64, area.Min.Y+(2*y+1)*area.Dy()/64).RGBA()
			luma[y*32+x] = uint8((r*299 + g*587 + b*114) / 1000 >> 8)
		}
	}
	// Ignore the darkest and brightest 5% of samples (bars or logos).
	slices.Sort(luma[:])
	return luma[len(luma)*95/100]-luma[len(luma)*5/100] >= 12
}
