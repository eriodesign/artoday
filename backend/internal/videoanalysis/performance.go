package videoanalysis

import (
	"cmp"
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"os/exec"
	"slices"
)

// ShotPerformance contains signal measurements in absolute source seconds.
// Audio describes the mixed track. Music can dominate both pitch and energy,
// so none of these cues imply a speaker, a particular accent or even speech.
type ShotPerformance struct {
	Audio       string          `json:"audio"` // none | silent | mixed | unavailable
	Quiet       []QuietInterval `json:"quiet,omitempty"`
	PitchHz     *PitchRange     `json:"pitch_hz,omitempty"`
	EnergyPeaks []float64       `json:"energy_peaks,omitempty"`
	MotionPeaks []float64       `json:"motion_peaks,omitempty"`
}

type QuietInterval struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
}

// Low and high are the 10th and 90th percentiles of periodic windows.
// Each third of the shot has its own median, or zero for insufficient data.
type PitchRange struct {
	Low     int    `json:"low"`
	Median  int    `json:"median"`
	High    int    `json:"high"`
	Contour [3]int `json:"contour"`
}

const (
	signalRate  = 8000
	stepSamples = signalRate / 50 // 20 ms
)

// One bounded audio decode per video. Preserve a delayed audio start and use
// the same timeline as the already decoded thumbnail track.
func measurePerformance(ctx context.Context, path string, info VideoInfo, track *FrameTrack, shots []ShotReport) error {
	var pcm []byte
	if info.HasAudio {
		args := append([]string{"-nostdin", "-v", "error", "-threads", "2"}, localInputArgs(path)...)
		args = append(args, "-i", path, "-t", fmt.Sprintf("%.4f", info.Duration), "-map", "0:a:0",
			"-ac", "1", "-af", "aresample=8000:async=1:first_pts=0", "-f", "s16le", "pipe:1")
		if data, err := exec.CommandContext(ctx, "ffmpeg", args...).Output(); err == nil {
			pcm = data
			// The player is quiet between audio EOF and video EOF. Retain
			// that part of the last shot just like a delayed audio start.
			if missing := 2*int(math.Round(info.Duration*signalRate)) - len(data); len(data) > 0 && missing > 0 {
				pcm = append(pcm, make([]byte, missing)...)
			}
		}
	}
	for i := range shots {
		if err := ctx.Err(); err != nil {
			return err
		}
		sh := &shots[i]
		p := &ShotPerformance{Audio: "none"}
		if info.HasAudio {
			p = MeasureAudio(pcm, sh.Start, sh.End)
		}
		// The first difference crosses the cut and must never count as action.
		from := sh.StartFrame + 1
		if from < sh.EndFrame {
			p.MotionPeaks = peakTimes(track.PixDiff[from:sh.EndFrame], float64(from)/track.FPS, track.FPS, 0.008)
		}
		sh.Performance = p
	}
	return nil
}

// MeasureAudio reads [start, end) from a mono, 8 kHz, signed PCM16 LE track.
// Empty data indicates a failed decode or a shot outside the recorded audio.
func MeasureAudio(pcm []byte, start, end float64) *ShotPerformance {
	p := &ShotPerformance{Audio: "unavailable"}
	start = max(0, start)
	first := int(math.Round(start * signalRate))
	last := min(len(pcm)/2, int(math.Round(end*signalRate)))
	n := (last - first) / stepSamples
	if n <= 0 {
		return p
	}

	energy := make([]float64, n)
	sample := func(i int) float64 {
		return float64(int16(binary.LittleEndian.Uint16(pcm[2*(first+i):]))) / 32768
	}
	for i := range energy {
		power := 0.0
		for j := range stepSamples {
			x := sample(i*stepSamples + j)
			power += x * x
		}
		energy[i] = power / stepSamples
	}
	if slices.Max(energy) < 1e-6 { // below -60 dBFS throughout
		p.Audio = "silent"
		return p
	}
	p.Audio = "mixed"
	// Relative to active parts of this shot, not the loudest transient.
	active := percentileFloat(energy, 90)
	quiet := max(1e-6, active/100)
	for i := 0; i < n; {
		if energy[i] >= quiet {
			i++
			continue
		}
		a := i
		for i < n && energy[i] < quiet {
			i++
		}
		if i-a >= 6 {
			p.Quiet = append(p.Quiet, QuietInterval{roundN(start+float64(a)/50, 3), roundN(start+float64(i)/50, 3)})
		}
	}
	p.EnergyPeaks = peakTimes(energy, start+0.01, 50, max(1e-6, active*0.45))
	// Reject quiet windows before measuring pitch. A soft tonal background
	// should not determine the contour during a break in the foreground.
	var pitch []float64
	var thirds [3][]float64
	for i := 1; i < n; i++ {
		if energy[i] < quiet || energy[i-1] < quiet {
			continue
		}
		var window [2 * stepSamples]float64
		for j := range window {
			window[j] = sample((i-1)*stepSamples + j)
		}
		if hz := periodicHz(window); hz > 0 {
			pitch = append(pitch, hz)
			third := 3 * i / n
			thirds[third] = append(thirds[third], hz)
		}
	}
	if len(pitch) >= max(5, n/8) {
		hz := func(pct float64) int { return int(math.Round(percentileFloat(pitch, pct))) }
		p.PitchHz = &PitchRange{Low: hz(10), Median: hz(50), High: hz(90)}
		for i, v := range thirds {
			if len(v) >= 3 {
				p.PitchHz.Contour[i] = int(math.Round(medianFloat(v)))
			}
		}
	}
	return p
}

// Compare 40 ms windows at candidate periods around 75–500 Hz.
// Prefer the earliest strong local correlation peak to octave subharmonics.
func periodicHz(x [2 * stepSamples]float64) float64 {
	const shortest, longest = signalRate / 500, signalRate / 75
	var mean float64
	for _, v := range x {
		mean += v
	}
	mean /= float64(len(x))
	for i := range x {
		x[i] -= mean
	}
	var corr [longest + 2]float64
	threshold := 0.72
	for lag := shortest - 1; lag <= longest+1; lag++ {
		var product, power float64
		for i, a := range x[lag:] {
			b := x[i]
			product += a * b
			power += a*a + b*b
		}
		if power > 0 {
			corr[lag] = 2 * product / power
			threshold = max(threshold, corr[lag]*0.9)
		}
	}
	for lag := shortest; lag <= longest; lag++ {
		left, mid, right := corr[lag-1], corr[lag], corr[lag+1]
		if mid >= threshold && mid > left && mid >= right {
			offset := 0.5 * (left - right) / (left - 2*mid + right)
			return signalRate / (float64(lag) + offset)
		}
	}
	return 0
}

// Smooth over about 100 ms and retain only separated, prominent local maxima.
// The absolute floor excludes compression noise on still shots.
func peakTimes(values []float64, start, fps, floor float64) []float64 {
	r := max(1, int(math.Round(0.04*fps)))
	if len(values) < 2*r+3 {
		return nil
	}
	smooth := make([]float64, len(values)-2*r)
	for i := range smooth {
		for _, v := range values[i : i+2*r+1] {
			smooth[i] += v
		}
		smooth[i] /= float64(2*r + 1)
	}
	threshold := max(floor, 1.25*medianFloat(smooth), percentileFloat(smooth, 75))
	var peaks []int
	for i := 1; i < len(smooth)-1; i++ {
		v := smooth[i]
		if v < threshold || v <= smooth[i-1] {
			continue
		}
		// An isolated change produces a flat maximum as wide as the
		// smoothing window. Its left edge is one frame early at 10 fps.
		first := i
		for i+1 < len(smooth) && smooth[i+1] == v {
			i++
		}
		if i+1 < len(smooth) && v > smooth[i+1] {
			peaks = append(peaks, (first+i)/2)
		}
	}
	slices.SortStableFunc(peaks, func(a, b int) int { return cmp.Compare(smooth[b], smooth[a]) })
	var times []float64
	maxPeaks := min(12, int(math.Ceil(float64(len(values))/fps)))
	for _, i := range peaks {
		t := roundN(start+float64(i+r)/fps, 3)
		if slices.ContainsFunc(times, func(other float64) bool { return math.Abs(other-t) < 0.5-1e-6 }) {
			continue
		}
		times = append(times, t)
		if len(times) == maxPeaks {
			break
		}
	}
	slices.Sort(times)
	return times
}

// MeasureWindows samples the target at a reference video's cut times, without
// reusing reference frames or assuming both videos have the same frame rate.
// Non-overlapping windows are skipped and a partial last window is clipped.
func MeasureWindows(ctx context.Context, path string, info VideoInfo, track *FrameTrack, windows []Shot) ([]ShotReport, error) {
	var reports []ShotReport
	for _, window := range windows {
		start := max(0, window.Start)
		end := min(window.End, info.Duration)
		if start >= end {
			continue
		}
		sh := Shot{
			Index: window.Index, Start: start, End: end, Duration: roundN(end-start, 3), FPS: track.FPS,
			StartFrame: int(math.Round(start * track.FPS)),
			EndFrame:   min(int(math.Round(end*track.FPS)), len(track.PixDiff)),
		}
		reports = append(reports, ShotReport{Shot: sh})
	}
	return reports, measurePerformance(ctx, path, info, track, reports)
}
