package flowrun

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
)

// ReviewEdit is a local edit decision list for testing model takes against
// a reference. It never replaces the provider output or the original run.
type ReviewEdit struct {
	FPS   int `json:"fps"`
	Shots []struct {
		File    string  `json:"file"`
		In      float64 `json:"in"`
		Out     float64 `json:"out"`
		Frames  int     `json:"frames"`
		CropTop int     `json:"crop_top,omitempty"`
	} `json:"shots"`
}

// Render uses the same pitch-preserving conform and encoder as concat_video.
// This command accepts trusted local files only. Never expose it as an HTTP handler.
func (e ReviewEdit) Render(ctx context.Context, dest string) error {
	if (e.FPS != 24 && e.FPS != 25 && e.FPS != 30) || len(e.Shots) < 1 || len(e.Shots) > 24 || filepath.Ext(dest) != ".mp4" {
		return errors.New("expected 1–24 shots at 24, 25 or 30 fps and a new MP4 path")
	}
	var clips []clipInfo
	var cuts []timedCut
	var total int
	for i, s := range e.Shots {
		input, err := filepath.Abs(s.File)
		if err != nil {
			return err
		}
		clip, err := probeClip(ctx, input)
		if err != nil {
			return fmt.Errorf("shot %d: %w", i+1, err)
		}
		keep := s.Out - s.In
		rate := keep * float64(e.FPS) / float64(s.Frames)
		if s.In < 0 || s.Out > clip.seconds+.001 || s.Frames < 1 || !(rate >= .75 && rate <= 1.35) || s.CropTop < 0 || s.CropTop%2 != 0 || s.CropTop > clip.h/4 {
			return fmt.Errorf("shot %d: check time range, retiming or top crop", i+1)
		}
		total += s.Frames
		if total > 120*e.FPS {
			return errors.New("review exceeds 120 seconds")
		}
		clip.seconds = keep
		clips = append(clips, clip)
		cuts = append(cuts, timedCut{start: s.In, keep: keep, frames: s.Frames, cropTop: s.CropTop})
	}
	dir, err := os.MkdirTemp(filepath.Dir(dest), ".artoday-review-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	out := filepath.Join(dir, "render.mp4")
	args, _, _ := timedJoinArgs(clips, out, cuts, e.FPS)
	if err = exec.CommandContext(ctx, "ffmpeg", append([]string{"-n"}, args...)...).Run(); err != nil {
		return fmt.Errorf("cannot render review to new file: %w", err)
	}
	info, err := probeVideo(ctx, out, 121)
	if err != nil || !info.audio || math.Abs(info.seconds*float64(e.FPS)-float64(total)) > .5 {
		return errors.New("review failed frame or audio check")
	}
	// Publish only a complete file, without ever clobbering the original.
	return os.Link(out, dest)
}
