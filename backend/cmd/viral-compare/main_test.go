package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"creator-backend/internal/videoanalysis"
)

func TestGuideThreshold(t *testing.T) {
	// Exactly five of 50 windows have amplitude 25. P90 is at index 45,
	// making the integer power threshold floor(625/126) == 4.
	var pcm []byte
	for _, run := range []struct {
		n     int
		value int16
	}{{12, 1}, {10, 2}, {11, 0}, {5, -25}, {12, 0}} {
		for range run.n * 160 {
			pcm = binary.LittleEndian.AppendUint16(pcm, uint16(run.value))
		}
	}
	// Ignore an incomplete 20 ms frame even if it would shift the percentile.
	got := measureTrack(append(pcm, 0, 0))
	want := []videoanalysis.QuietInterval{{Start: 0, End: .24}, {Start: .76, End: 1}}
	if got.QuietSeconds == nil || *got.QuietSeconds != .48 || !slices.Equal(got.Quiet, want) {
		t.Fatalf("expected 240 ms leading and trailing intervals, got %+v", got)
	}
}

func TestNoUsableLevel(t *testing.T) {
	for _, c := range []struct {
		pcm    []byte
		status string
	}{
		{nil, "insufficient"},
		{make([]byte, 16000), "silent"},
		{bytes.Repeat([]byte{10, 0}, 8000), "insufficient"},
	} {
		got := measureTrack(c.pcm)
		if got.Audio != c.status || got.QuietSeconds != nil || len(got.Quiet) != 0 {
			t.Fatalf("expected null measurement, got %+v", got)
		}
	}
}

func TestUseReferenceCutTimes(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("requires ffmpeg and ffprobe")
	}
	dir := t.TempDir()
	makeClip := func(name string, args ...string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		cmd := exec.Command("ffmpeg", append(append([]string{"-nostdin", "-v", "error"}, args...), "-c:v", "libx264", "-pix_fmt", "yuv420p", path)...)
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, output)
		}
		return path
	}
	ref := makeClip("source.mp4", "-f", "lavfi", "-i", "color=red:s=96x96:r=20:d=1[a];color=blue:s=96x96:r=20:d=1[b];[a][b]concat")
	candidate := makeClip("candidate.mp4", "-f", "lavfi", "-i", "color=yellow:s=96x96:r=24:d=1.5", "-f", "lavfi", "-i", "sine=frequency=220:d=1.5", "-c:a", "aac")
	var out bytes.Buffer
	if err := run(&out, []string{ref, candidate}); err != nil {
		t.Fatal(err)
	}
	var source, generated report
	dec := json.NewDecoder(&out)
	for _, v := range []*report{&source, &generated} {
		if err := dec.Decode(v); err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(source.DetectedCuts, []float64{0, 1}) || source.FullTrack.Audio != "none" || source.FullTrack.QuietSeconds != nil || source.PlaybackTrack != nil {
		t.Fatalf("unexpected reference %+v", source)
	}
	if !slices.Equal(generated.DetectedCuts, []float64{0}) || len(generated.Windows) != 2 || generated.Windows[1].Start != 1 || generated.Windows[1].End != 1.5 || generated.FullTrack.QuietSeconds == nil || *generated.FullTrack.QuietSeconds != 0 {
		t.Fatalf("expected clipped reference windows for a shorter uncut video, got %+v", generated)
	}
}

func TestPlaybackTrackOffsets(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("requires ffmpeg and ffprobe")
	}
	const clipDuration = 2.4
	for _, tc := range []struct {
		name, offset, length string
		want                 []videoanalysis.QuietInterval
	}{
		{"audio starts late and ends early", "0.4", "1.6", []videoanalysis.QuietInterval{{Start: 0, End: .4}, {Start: 2, End: 2.4}}},
		{"late audio with equal raw duration", "0.4", "2.4", []videoanalysis.QuietInterval{{Start: 0, End: .4}}},
		{"audio ends early", "0", "2", []videoanalysis.QuietInterval{{Start: 2, End: 2.4}}},
		{"short codec tail", "0", "2.37", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "offset.mov")
			cmd := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=red:s=96x96:r=30:d=2.4",
				"-itsoffset", tc.offset, "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=8000:d="+tc.length,
				"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", path)
			if output, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("%v: %s", err, output)
			}
			got, _, err := inspect(t.Context(), path, nil)
			if err != nil {
				t.Fatal(err)
			}
			if got.FullTrack.QuietSeconds == nil || *got.FullTrack.QuietSeconds != 0 {
				t.Fatalf("raw measurement changed: %+v", got.FullTrack)
			}
			if tc.want == nil {
				if got.PlaybackTrack != nil {
					t.Fatalf("minor padding should not produce a second series: %+v", got.PlaybackTrack)
				}
				return
			}
			if p := got.PlaybackTrack; p == nil || p.Duration != clipDuration || !slices.Equal(p.Quiet, tc.want) || p.QuietSeconds == nil || *p.QuietSeconds != float64(len(tc.want))*.4 {
				t.Fatalf("playback %+v, expected %+v", p, tc.want)
			}
			if len(got.Windows) != 1 || !slices.Equal(got.Windows[0].Signals.Quiet, tc.want) {
				t.Fatalf("playback and shot clocks diverged: %+v", got.Windows)
			}
		})
	}
}
