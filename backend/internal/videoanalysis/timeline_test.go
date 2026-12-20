package videoanalysis

import (
	"context"
	"encoding/base64"
	"image/jpeg"
	"math"
	"path/filepath"
	"strings"
	"testing"
)

// The two characteristically different frames make it possible to check which
// shot is actually sent for listening, independently of the detector's index.
func assertRedBlueAnchors(t *testing.T, path string, a, b float64) {
	t.Helper()
	data, err := ContactSheet(context.Background(), path, []float64{a, b}, 2)
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(base64.NewDecoder(base64.StdEncoding, strings.NewReader(strings.TrimPrefix(data, "data:image/jpeg;base64,"))))
	if err != nil {
		t.Fatal(err)
	}
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	r1, _, b1, _ := img.At(w/4, h/2).RGBA()
	r2, _, b2, _ := img.At(w*3/4, h/2).RGBA()
	if r1 <= b1 || b2 <= r2 {
		t.Fatalf("expected red at %.3f and blue at %.3f, got (r=%d b=%d) (r=%d b=%d)", a, b, r1, b1, r2, b2)
	}
}

func TestVFRPlaybackClockNoAudio(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	path := filepath.Join(t.TempDir(), "vfr.mp4")
	// 10 fps, then 30 fps. The frame at 1.4s is displayed until 1.5s.
	runFFmpeg(t, "-f", "lavfi", "-i", "color=red:s=120x90:r=30:d=3",
		"-vf", "drawbox=w=iw:h=ih:t=fill:c=blue:enable='gte(t,1.5)',select='gte(t,1.5)+not(mod(n,3))'",
		"-fps_mode", "vfr", "-c:v", "libx264", path)
	result, err := AnalyzeVideo(context.Background(), path, AnalyzeOptions{IncludePerformance: true})
	if err != nil {
		t.Fatal(err)
	}
	if result.Video.HasAudio || len(result.Shots) != 2 || math.Abs(result.Shots[1].Start-1.5) > .035 || result.Shots[1].End != 3 {
		t.Fatalf("bad VFR timing: %+v %+v", result.Video, result.Shots)
	}
	for _, sh := range result.Shots {
		if p := sh.Performance; p.Audio != "none" || p.PitchHz != nil || len(p.Quiet)+len(p.EnergyPeaks)+len(p.MotionPeaks) > 0 {
			t.Fatalf("expected a static, soundless shot: %+v", p)
		}
	}
	assertRedBlueAnchors(t, path, 1.47, 1.52)
}

func TestAudioLeadInPlaybackClock(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	path := filepath.Join(t.TempDir(), "lead.mp4")
	runFFmpeg(t, "-itsoffset", "0.4", "-f", "lavfi", "-i", "color=red:s=120x90:r=30:d=2",
		"-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:d=2.4",
		"-vf", "drawbox=w=iw:h=ih:t=fill:c=blue:enable='gte(t,1.4)'",
		"-af", "volume=enable='between(t,1.4,1.8)':volume=0",
		"-fps_mode", "passthrough", "-c:v", "libx264", "-c:a", "aac", path)
	result, err := AnalyzeVideo(context.Background(), path, AnalyzeOptions{IncludePerformance: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Shots) != 2 || result.Shots[1].Start != 1.4 || result.Shots[1].End != 2.4 {
		t.Fatalf("expected full timeline including 400ms audio lead-in: %+v %+v", result.Video, result.Shots)
	}
	q := result.Shots[1].Performance.Quiet
	if len(q) != 1 || math.Abs(q[0].Start-1.4) > .05 || math.Abs(q[0].End-1.8) > .05 {
		t.Fatalf("audio no longer aligned with cut: %+v", q)
	}
	assertRedBlueAnchors(t, path, 1.2, 1.5)
}

func TestShortAudioTrackPlaybackEnd(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	path := filepath.Join(t.TempDir(), "late.mp4")
	runFFmpeg(t, "-f", "lavfi", "-i", "color=red:s=120x90:r=30:d=2.4",
		"-itsoffset", "0.4", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:d=1.6",
		"-c:v", "libx264", "-c:a", "aac", path)
	result, err := AnalyzeVideo(context.Background(), path, AnalyzeOptions{IncludePerformance: true})
	if err != nil {
		t.Fatal(err)
	}
	q := result.Shots[0].Performance.Quiet
	if len(q) != 2 || q[0].Start != 0 || math.Abs(q[0].End-.4) > .05 || math.Abs(q[1].Start-2) > .05 || q[1].End != 2.4 {
		t.Fatalf("expected quiet lead and tail: %+v", q)
	}
}

func TestMotionPeakOnFrameChange(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	path := filepath.Join(t.TempDir(), "gesture.mp4")
	runFFmpeg(t, "-f", "lavfi", "-i", "color=red:s=120x90:r=10:d=3",
		"-vf", "drawbox=x=0:y=0:w=40:h=36:t=fill:c=white:enable='gte(t,1.5)'",
		"-c:v", "libx264", path)
	result, err := AnalyzeVideo(context.Background(), path, AnalyzeOptions{IncludePerformance: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Shots) != 1 {
		t.Fatalf("unexpected cut: %+v", result.Shots)
	}
	if peaks := result.Shots[0].Performance.MotionPeaks; len(peaks) != 1 || peaks[0] != 1.5 {
		t.Fatalf("expected motion at 1.5s, got %v", peaks)
	}
}

func TestThumbnailBudgetPreservesTail(t *testing.T) {
	if !Available() {
		t.Skip("ffmpeg/ffprobe not installed")
	}
	path := filepath.Join(t.TempDir(), "long.mp4")
	runFFmpeg(t, "-f", "lavfi", "-i", "color=red:s=48x36:r=30:d=420",
		"-vf", "drawbox=w=iw:h=ih:t=fill:c=blue:enable='gte(t,410)'",
		"-c:v", "libx264", "-preset", "ultrafast", path)
	result, err := AnalyzeVideo(context.Background(), path, AnalyzeOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Shots) != 2 || math.Abs(result.Shots[1].Start-410) > .04 ||
		result.Shots[1].End != 420 || result.Shots[1].EndFrame > MaxThumbFrames {
		t.Fatalf("expected the closing shot within the sample budget: %+v", result.Shots)
	}
}
