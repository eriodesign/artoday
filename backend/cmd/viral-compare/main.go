// Compare local video files against the reference cut grid. No API or billing.
package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"time"

	"creator-backend/internal/videoanalysis"
)

type fullTrack struct {
	Audio        string                        `json:"audio"`
	Duration     float64                       `json:"duration"`
	QuietSeconds *float64                      `json:"quiet_s"`
	Quiet        []videoanalysis.QuietInterval `json:"quiet"`
}

type window struct {
	Start        float64                        `json:"start"`
	End          float64                        `json:"end"`
	QuietSeconds float64                        `json:"quiet_s"`
	Signals      *videoanalysis.ShotPerformance `json:"signals"`
}

type report struct {
	File          string     `json:"file"`
	Duration      float64    `json:"duration"`
	FPS           float64    `json:"fps"`
	DetectedCuts  []float64  `json:"detected_cuts"`
	FullTrack     fullTrack  `json:"full_track"`
	PlaybackTrack *fullTrack `json:"playback_track,omitempty"`
	Windows       []window   `json:"reference_windows"`
}

// Match the model guide's full-track metric exactly. Both divisions truncate
// to integer power, the percentile is an order statistic, and short final
// frames are ignored. This is intentionally distinct from per-shot cues.
func measureTrack(pcm []byte) fullTrack {
	const samples = 160 // 20 ms of 8 kHz PCM16
	result := fullTrack{Audio: "insufficient", Duration: float64(len(pcm)/2) / 8000, Quiet: []videoanalysis.QuietInterval{}}
	power := make([]int64, len(pcm)/(samples*2))
	if len(power) == 0 {
		return result
	}
	for i := range power {
		for j := range samples {
			x := int64(int16(binary.LittleEndian.Uint16(pcm[2*(i*samples+j):])))
			power[i] += x * x
		}
		power[i] /= samples
	}
	ordered := slices.Clone(power)
	slices.Sort(ordered)
	threshold := ordered[len(ordered)*9/10] / 126
	if threshold == 0 {
		if ordered[len(ordered)-1] == 0 {
			result.Audio = "silent"
		}
		return result
	}
	result.Audio = "mixed"
	total := 0
	for i := 0; i < len(power); {
		if power[i] >= threshold {
			i++
			continue
		}
		begin := i
		for i < len(power) && power[i] < threshold {
			i++
		}
		if i-begin >= 12 {
			result.Quiet = append(result.Quiet, videoanalysis.QuietInterval{Start: float64(begin) / 50, End: float64(i) / 50})
			total += i - begin
		}
	}
	seconds := float64(total) / 50
	result.QuietSeconds = &seconds
	return result
}

// Keep the guide's decoded-track statistic reproducible. For material offsets
// add a second series on the same presentation clock as MeasureWindows.
func playbackTrack(ctx context.Context, path string, duration float64, rawBytes int) (*fullTrack, error) {
	const bytesPerSec = 8000 * 2
	const tolerance = bytesPerSec * 40 / 1000 // two analysis frames of codec padding
	// Compare lengths before trimming: a late start may be cancelled by
	// an equally long overrun, even when the raw duration matches exactly.
	pcm, err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", path,
		"-map", "0:a:0", "-ac", "1", "-af", "aresample=8000:async=1:first_pts=0",
		"-t", fmt.Sprint(videoanalysis.MaxAnalyzeDurationSec+1), "-f", "s16le", "pipe:1").Output()
	if err != nil {
		return nil, fmt.Errorf("decode playback audio: %w", err)
	}
	end := 2 * int(math.Round(duration*8000))
	if len(pcm) == 0 || (math.Abs(float64(len(pcm)-rawBytes)) < tolerance && math.Abs(float64(len(pcm)-end)) < tolerance) {
		return nil, nil
	}
	if len(pcm) < end {
		pcm = append(pcm, make([]byte, end-len(pcm))...)
	}
	track := measureTrack(pcm[:end])
	return &track, nil
}

func inspect(ctx context.Context, path string, ref []videoanalysis.Shot) (report, []videoanalysis.Shot, error) {
	var row report
	info, err := videoanalysis.Probe(ctx, path)
	if err != nil {
		return row, nil, err
	}
	track, err := videoanalysis.BuildTrack(ctx, path, info)
	if err != nil {
		return row, nil, err
	}
	if len(track.Thumbs) == 0 || float64(len(track.Thumbs)+1)/track.FPS < info.Duration {
		return row, nil, errors.New("incomplete video decode, trim the clip before comparison")
	}
	cuts := videoanalysis.DetectShots(track, videoanalysis.DetectOptions{Dissolve: true})
	if ref == nil {
		ref = cuts
	}
	row.File = filepath.Base(path)
	row.Duration = info.Duration
	row.FPS = info.FPS
	for _, cut := range cuts {
		row.DetectedCuts = append(row.DetectedCuts, cut.Start)
	}
	row.FullTrack = fullTrack{Audio: "none", Quiet: []videoanalysis.QuietInterval{}}
	if info.HasAudio {
		// Keep the original decoded audio length including codec padding.
		const maxSec = videoanalysis.MaxAnalyzeDurationSec + 1
		pcm, err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", path,
			"-map", "0:a:0", "-ar", "8000", "-ac", "1", "-t", fmt.Sprint(maxSec), "-f", "s16le", "pipe:1").Output()
		if err != nil {
			return row, nil, fmt.Errorf("decode audio: %w", err)
		}
		if len(pcm) >= maxSec*16000 {
			return row, nil, errors.New("audio too long for a complete comparison")
		}
		row.FullTrack = measureTrack(pcm)
		row.PlaybackTrack, err = playbackTrack(ctx, path, info.Duration, len(pcm))
		if err != nil {
			return row, nil, err
		}
	}
	matched, err := videoanalysis.MeasureWindows(ctx, path, info, track, ref)
	if err != nil {
		return row, nil, err
	}
	for _, sh := range matched {
		var quiet float64
		for _, q := range sh.Performance.Quiet {
			quiet += q.End - q.Start
		}
		row.Windows = append(row.Windows, window{sh.Start, sh.End, math.Round(quiet*1000) / 1000, sh.Performance})
	}
	return row, ref, nil
}

func run(out io.Writer, paths []string) error {
	if len(paths) == 0 {
		return errors.New("usage: viral-compare REFERENCE.mp4 [CANDIDATE.mp4 ...]")
	}
	enc := json.NewEncoder(out)
	var ref []videoanalysis.Shot
	for _, path := range paths {
		stat, err := os.Stat(path)
		if err != nil {
			return err
		}
		if !stat.Mode().IsRegular() {
			return fmt.Errorf("%s: expected a local file", path)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		row, windows, err := inspect(ctx, path, ref)
		cancel()
		if err != nil {
			return fmt.Errorf("%s: %w", filepath.Base(path), err)
		}
		ref = windows
		if err := enc.Encode(row); err != nil {
			return err
		}
	}
	return nil
}

func main() {
	if err := run(os.Stdout, os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}
