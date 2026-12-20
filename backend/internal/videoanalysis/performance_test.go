package videoanalysis

import (
	"context"
	"encoding/binary"
	"math"
	"math/rand/v2"
	"path/filepath"
	"testing"
)

func signalPCM(seconds float64, sample func(float64) float64) []byte {
	buf := make([]byte, int(seconds*signalRate)*2)
	for i := range len(buf) / 2 {
		x := sample(float64(i) / signalRate)
		binary.LittleEndian.PutUint16(buf[i*2:], uint16(int16(32767*x)))
	}
	return buf
}

func TestMeasureAudioShotTiming(t *testing.T) {
	// An unrelated, louder first shot must not dominate the quiet threshold.
	for _, gain := range []float64{0.07, 0.7} {
		pcm := signalPCM(4, func(s float64) float64 {
			hz := 300.
			level := gain
			switch {
			case s < 1:
				level = 1
				hz = 330
			case s < 2:
				hz = 125
			case s >= 2.20 && s < 2.46:
				return 0
			case s >= 2.80 && s < 2.90:
				return 0 // a 100 ms dip, below the duration threshold
			case s < 3:
				hz = 200
			case s >= 3.20 && s < 3.30:
				level = gain * 1.4
			}
			return level * math.Sin(2*math.Pi*hz*s)
		})
		p := MeasureAudio(pcm, 1, 4)
		if p.Audio != "mixed" || len(p.Quiet) != 1 || p.Quiet[0] != (QuietInterval{2.2, 2.46}) {
			t.Fatalf("expected one absolute interval irrespective of gain: %+v", p)
		}
		if p.PitchHz == nil || p.PitchHz.Contour != [3]int{125, 200, 300} || p.PitchHz.Low != 125 || p.PitchHz.High != 300 || p.PitchHz.Median != 200 {
			t.Fatalf("pitch contour or range wrong: %+v", p.PitchHz)
		}
		if len(p.EnergyPeaks) != 1 || math.Abs(p.EnergyPeaks[0]-3.25) > 0.021 {
			t.Fatalf("expected loudest event at 3.25s: %v", p.EnergyPeaks)
		}
	}
}

func TestMeasureAudioQuietBedDoesNotSetPitch(t *testing.T) {
	pcm := signalPCM(3, func(s float64) float64 {
		if s >= 1 && s < 2 {
			return .005 * math.Sin(2*math.Pi*120*s)
		}
		return .1 * math.Sin(2*math.Pi*240*s)
	})
	p := MeasureAudio(pcm, 0, 3)
	if p.PitchHz == nil || p.PitchHz.Contour != [3]int{240, 0, 240} || len(p.Quiet) != 1 || p.Quiet[0] != (QuietInterval{1, 2}) {
		t.Fatalf("quiet bed should have an unknown pitch contour: %+v", p)
	}
}

func TestMeasureAudioUnpitched(t *testing.T) {
	rng := rand.New(rand.NewPCG(23, 47))
	for _, tc := range []struct {
		name  string
		pcm   []byte
		state string
	}{
		{"decode failed", nil, "unavailable"},
		{"truncated", make([]byte, 10), "unavailable"},
		{"silence", make([]byte, signalRate*2), "silent"},
		{"steady noise", signalPCM(1, func(float64) float64 { return (rng.Float64() - .5) * .5 }), "mixed"},
		{"steady DC", signalPCM(1, func(float64) float64 { return .1 }), "mixed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := MeasureAudio(tc.pcm, 0, 1)
			if p.Audio != tc.state || p.PitchHz != nil || len(p.Quiet) != 0 || len(p.EnergyPeaks) != 0 {
				t.Fatalf("unexpected inference: %+v", p)
			}
		})
	}
}

func TestMeasurePerformanceExcludesCut(t *testing.T) {
	track := &FrameTrack{FPS: 20, PixDiff: make([]float64, 60)}
	track.PixDiff[20] = 1 // incoming cut is not motion
	track.PixDiff[32] = 0.5
	track.PixDiff[35] = 0.3 // same movement
	track.PixDiff[51] = 0.4
	reports := []ShotReport{
		{Shot: Shot{StartFrame: 0, EndFrame: 20}},
		{Shot: Shot{StartFrame: 20, EndFrame: 60}},
	}
	if err := measurePerformance(context.Background(), "", VideoInfo{}, track, reports); err != nil {
		t.Fatal(err)
	}
	if p := reports[0].Performance; p.Audio != "none" || len(p.MotionPeaks) != 0 {
		t.Fatalf("expected no music or motion: %+v", p)
	}
	if peaks := reports[1].Performance.MotionPeaks; len(peaks) != 2 || math.Abs(peaks[0]-1.6) > .06 || math.Abs(peaks[1]-2.55) > .06 {
		t.Fatalf("expected 2 separated peaks inside shot: %v", peaks)
	}
}

func TestPerformanceOptInWithDelayedAudio(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	path := filepath.Join(t.TempDir(), "sample.mp4")
	runFFmpeg(t, "-f", "lavfi", "-i", "color=c=navy:s=120x180:d=2:r=24",
		"-itsoffset", "0.4", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=1.6",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path)
	for _, enabled := range []bool{false, true} {
		result, err := AnalyzeVideo(context.Background(), path, AnalyzeOptions{IncludePerformance: enabled})
		if err != nil {
			t.Fatal(err)
		}
		if len(result.Shots) != 1 {
			t.Fatalf("unexpected shot count %d", len(result.Shots))
		}
		p := result.Shots[0].Performance
		if !enabled {
			if p != nil {
				t.Fatal("did not opt in")
			}
			continue
		}
		if p == nil || p.Audio != "mixed" || len(p.Quiet) != 1 || p.Quiet[0].Start != 0 || math.Abs(p.Quiet[0].End-0.4) > .05 || p.PitchHz == nil || absInt(p.PitchHz.Median-220) > 2 {
			t.Fatalf("expected delayed 220 Hz tone from FFmpeg: %+v", p)
		}
	}
}
