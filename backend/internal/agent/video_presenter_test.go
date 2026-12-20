package agent

import (
	"bytes"
	"image"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"creator-backend/internal/videoanalysis"
)

func TestMotionMasksFollowPresenterOnly(t *testing.T) {
	face := image.Rect(8, 28, 36, 56)
	right := face.Add(image.Pt(50, 0))
	// Ignore an isolated hit, bridge the turn, and keep the gap at the cut clear.
	if mask := motionMasks([]image.Rectangle{{}, face, {}, {}}, 96, 96, 12); mask != nil {
		t.Fatal("masked an isolated hit")
	}
	boxes := []image.Rectangle{face, face, {}, right, {}, face, face, {}, right, right}
	mask := motionMasks(boxes, 96, 96, 29)
	if len(mask) != 29*maskSide*maskSide {
		t.Fatal("wrong guide duration")
	}
	for i := range 29 {
		row := mask[(i*maskSide+43)*maskSide:][:maskSide]
		if (row[22] > 0) != (i < 21) || (row[72] > 0) != (i >= 24) || row[48] != 0 || row[0] != 0 {
			t.Fatalf("wrong face or background changed at %d", i)
		}
	}
	gap := append([]image.Rectangle{face, face}, make([]image.Rectangle, 12)...)
	gap = append(gap, face, face)
	mask = motionMasks(gap, 96, 96, len(gap)*3)
	if mask[(12*maskSide+43)*maskSide+22] != 0 {
		t.Fatal("masked absent presenter")
	}
}

func TestMotionGuideRetainsTimingAndSound(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("needs ffmpeg")
	}
	source := filepath.Join(t.TempDir(), "source.mp4")
	err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x288:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=480:duration=2", "-c:v", "libx264", "-c:a", "aac", source).Run()
	if err != nil {
		t.Fatal(err)
	}
	info, err := videoanalysis.Probe(t.Context(), source)
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	boxes := make([]image.Rectangle, 20)
	for i := range boxes {
		boxes[i] = image.Rect(38, 57, 122, 141)
	}
	guide, err := renderMotionGuide(t.Context(), source, info, motionMasks(boxes, 160, 288, 60), false)
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(guide)
	after, err := os.ReadFile(source)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("changed source")
	}
	audio := func(p string) []byte {
		b, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", p, "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-").Output()
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	if !bytes.Equal(audio(source), audio(guide)) {
		t.Fatal("changed reference audio")
	}
	frames, _, _, _, err := videoanalysis.DecodeRGBFrames(t.Context(), guide, info, videoanalysis.DecodeOptions{MaxFrames: 90})
	if err != nil || len(frames) != 60 {
		t.Fatalf("got %d frames, %v", len(frames), err)
	}
}

func TestFirstFrameMotionTimesPreserveCutsAndPeaks(t *testing.T) {
	shots := []videoanalysis.ShotReport{
		{Shot: videoanalysis.Shot{Start: 0, End: 5.533}, Performance: &videoanalysis.ShotPerformance{MotionPeaks: []float64{.13, 1.23, 2.7}}},
		{Shot: videoanalysis.Shot{Start: 5.533, End: 6.533}, Performance: &videoanalysis.ShotPerformance{MotionPeaks: []float64{6.07}}},
		{Shot: videoanalysis.Shot{Start: 6.533, End: 8}, Performance: &videoanalysis.ShotPerformance{MotionPeaks: []float64{7.15}}},
	}
	before := viralFrameTimes(8, shots)
	got := firstFrameMotionTimes(slices.Clone(before), shots)
	if got[0] != 0 || len(got) != 12 || !slices.IsSorted(got) {
		t.Fatalf("wrong contact sheet %v", got)
	}
	for _, ts := range append(slices.Clone(before[1:]), .13, 6.07, 7.15) {
		if !slices.Contains(got, ts) {
			t.Errorf("missing %.2f in %v", ts, got)
		}
	}
}

func TestGarmentMotionOnlyForAssignedClothing(t *testing.T) {
	item := videoSources{"product"}
	wear := garmentDirection("Presenter: Use an original presenter if needed for the demonstration.", "Sky blue dress with a pink bow.")
	raw := item.bind(wear, "sx-minimax-h3-v2", true)
	if g := item.motionGuide(raw); !g.assigned || !g.replaceGarment || g.replaceFace {
		t.Fatal(g)
	}
	if g := (videoSources{"product", "presenter"}).motionGuide(raw); !g.replaceGarment || !g.replaceFace {
		t.Fatal(g)
	}
	if g := (videoSources{}).motionGuide(wear); g.assigned || g.replaceGarment {
		t.Fatal(g)
	}
	for _, p := range []string{"", "Product notes: dress, garment", "Shot 1 [0-4s]: " + wear, wigRule, garmentDirection("Presenter: Show hands only", "shirt"), garmentDirection("Presenter: Show the product alone", "jacket")} {
		if item.motionGuide(item.bind(p, "minimax", true)).replaceGarment {
			t.Errorf("unexpected guide: %s", p)
		}
	}
}

func TestGarmentMotionKeepsFramesOrientationAndAudio(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("needs ffmpeg")
	}
	source := filepath.Join(t.TempDir(), "source.mp4")
	err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
		"color=black:size=160x288:rate=30:duration=2,drawbox=x=0:y=0:w=80:h=288:c=yellow:t=fill:enable='lt(n,30)',drawbox=x=80:y=0:w=80:h=288:c=lime:t=fill:enable='gte(n,30)'",
		"-f", "lavfi", "-i", "sine=frequency=660:duration=2", "-c:v", "libx264", "-c:a", "aac", source).Run()
	if err != nil {
		t.Fatal(err)
	}
	info, err := videoanalysis.Probe(t.Context(), source)
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	plain := videoSources{"product"}.motionGuide(wigRule)
	if path, err := plain.prepare(t.Context(), source, info); err != nil || path != source {
		t.Fatal("rewrote ordinary input")
	}
	g := videoSources{"product"}.motionGuide(garmentDirection("", "blue dress"))
	guide, err := g.prepare(t.Context(), source, info)
	if err != nil || guide == source {
		t.Fatal("missing garment guide", err)
	}
	defer os.Remove(guide)
	rgb, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", guide, "-vf", "scale=2:1:flags=area,format=rgb24", "-f", "rawvideo", "-").Output()
	if err != nil || len(rgb) != 60*6 {
		t.Fatalf("expected 60 frames, bytes=%d err=%v", len(rgb), err)
	}
	for f := range 60 {
		frame := rgb[f*6 : f*6+6]
		for i := 0; i <= 3; i += 3 {
			if v := frame[i : i+3]; slices.Max(v)-slices.Min(v) > 8 {
				t.Fatalf("frame %d retained source color %v", f, v)
			}
		}
		if (f < 30 && int(frame[0])-int(frame[3]) < 50) || (f >= 30 && int(frame[3])-int(frame[0]) < 50) {
			t.Fatalf("wrong orientation or timing at frame %d: %v", f, frame)
		}
	}
	audio := func(path string) []byte {
		data, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-").Output()
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	after, err := os.ReadFile(source)
	if err != nil || !bytes.Equal(after, before) || !bytes.Equal(audio(source), audio(guide)) {
		t.Fatal("changed input or audio")
	}
}

func TestGarmentMotionSuppressesPrintButKeepsOutline(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("needs ffmpeg")
	}
	// The printed panel has a fine repeating pattern flanked by two strong
	// edges. Lowering contrast everywhere would also wash out the outline.
	src := filepath.Join(t.TempDir(), "pattern.mp4")
	input := "color=0x909090:size=192x192:rate=30:duration=2," +
		"drawgrid=w=8:h=8:t=2:c=0xc0c0c0," +
		"drawbox=x=0:y=0:w=40:h=192:c=black:t=fill,drawbox=x=152:y=0:w=40:h=192:c=white:t=fill"
	if err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", input, "-c:v", "libx264", "-crf", "14", src).Run(); err != nil {
		t.Fatal(err)
	}
	info, err := videoanalysis.Probe(t.Context(), src)
	if err != nil {
		t.Fatal(err)
	}
	guide, err := renderMotionGuide(t.Context(), src, info, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(guide)
	frame, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", guide, "-frames:v", "1", "-vf", "format=gray", "-f", "rawvideo", "-").Output()
	if err != nil || len(frame) != 192*192 {
		t.Fatalf("unexpected guide: %d bytes, %v", len(frame), err)
	}
	lo, hi := byte(255), byte(0)
	for y := 32; y < 160; y++ {
		panel := frame[y*192+56 : y*192+136]
		lo, hi = min(lo, slices.Min(panel)), max(hi, slices.Max(panel))
	}
	if hi-lo > 22 {
		t.Errorf("retained the print: range %d–%d", lo, hi)
	}
	if edge := int(frame[96*192+42]) - int(frame[96*192+37]); edge < 120 {
		t.Errorf("lost the outline: contrast %d", edge)
	}
}
