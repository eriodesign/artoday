package flowrun

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func hybridFixture(tone, chroma byte) hybridFrame {
	y := bytes.Repeat([]byte{tone, tone + 50}, matchArea/2)
	return hybridFrame{y: y, uv: bytes.Repeat([]byte{chroma}, matchArea/2)}
}

func TestHybridRequiresSustainedMatchedForeground(t *testing.T) {
	current := make([]hybridFrame, 120)
	alt := make([]hybridFrame, 120)
	for i := range current {
		current[i] = hybridFixture(50, 120)
		alt[i] = hybridFixture(130, 120)
	}
	alt[85] = current[85]
	if _, ok := findHybridJoin(current, alt, 24, 2); ok {
		t.Fatal("used one coincidentally similar frame")
	}
	for i := range alt {
		alt[i] = hybridFixture(50, 150)
	}
	if _, ok := findHybridJoin(current, alt, 24, 2); ok {
		t.Fatal("different colour at the same brightness")
	}
	for i := range alt {
		alt[i] = hybridFixture(50, 120)
		for y := 15; y < 39; y++ {
			for x := 15; x < 33; x++ {
				alt[i].y[y*matchW+x] = 210
			}
		}
	}
	if _, ok := findHybridJoin(current, alt, 24, 2); ok {
		t.Fatal("accepted a matching background with an unrelated subject")
	}
	for i := range alt {
		alt[i] = current[i]
	}
	if j, ok := findHybridJoin(current, alt, 24, 2); !ok || j.from < 80 || j.take != j.from {
		t.Fatalf("failed to protect the already matched lead-in: %+v", j)
	}
}

func TestHybridRejectsBlankFramesAndCuts(t *testing.T) {
	frames := make([]hybridFrame, 30)
	for i := range frames {
		frames[i] = hybridFixture(80, 128)
	}
	frames[20].flat = true
	if stableHybrid(frames, 2) {
		t.Fatal("blank tail")
	}
	for i := 20; i < len(frames); i++ {
		frames[i] = hybridFixture(96, 128)
	}
	if stableHybrid(frames, 2) {
		t.Fatal("new internal jump")
	}
}

func TestHybridPreservesAudioClockAndSurroundingPicture(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	dir := t.TempDir()
	ctx := t.Context()
	run := func(args ...string) []byte {
		t.Helper()
		b, err := exec.CommandContext(ctx, "ffmpeg", append([]string{"-nostdin", "-v", "error"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v", b, err)
		}
		return b
	}
	current, alt, dest := filepath.Join(dir, "movie.mp4"), filepath.Join(dir, "other.mp4"), filepath.Join(dir, "out.mp4")
	run("-f", "lavfi", "-i", "smptebars=s=144x256:r=24:d=7", "-f", "lavfi", "-i", "sine=frequency=423:duration=7",
		"-c:v", "libx264", "-g", "48", "-c:a", "aac", current)
	run("-f", "lavfi", "-i", "smptebars=s=144x256:r=30:d=5", "-f", "lavfi", "-i", "sine=frequency=700:duration=5",
		"-vf", "drawbox=x=50:y=60:w=48:h=42:color=white:t=fill:enable='between(t,3.8,4.6)'", "-c:v", "libx264", "-c:a", "aac", alt)
	input := clipInfo{path: alt}
	if !directorHybrid(ctx, current, input, 24, 144, 24, dest) {
		t.Fatal("did not produce the safe candidate")
	}
	hash := func(path string) []byte {
		return run("-i", path, "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-")
	}
	if !bytes.Equal(hash(current), hash(dest)) {
		t.Fatal("changed original audio")
	}
	prefix := func(path string) []byte {
		return run("-i", path, "-map", "0:v:0", "-frames:v", "96", "-f", "hash", "-")
	}
	if hybridPrefix(ctx, current, 102, 24) != 96 || !bytes.Equal(prefix(current), prefix(dest)) {
		t.Fatal("changed the previously accepted prefix")
	}
	before, after := hybridFrames(ctx, current, 0, 168, 24), hybridFrames(ctx, dest, 0, 168, 24)
	if len(before) != 168 || len(after) != 168 {
		t.Fatal("changed duration or dropped frames")
	}
	for i, v := range after {
		d := hybridMAD(v.y, before[i].y)
		if (i < 104 || i >= 144) && d > 1 || i == 125 && d < 3 {
			t.Fatalf("wrong picture at frame %d, difference %.2f", i, d)
		}
	}
	if directorHybrid(ctx, current, input, 24, 144, 24, dest) {
		t.Fatal("overwrote an existing movie")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	refused := filepath.Join(dir, "refused.mp4")
	if directorHybrid(cancelled, current, input, 24, 144, 24, refused) ||
		directorHybrid(ctx, current, input, 24, 144, 30, refused) ||
		directorHybrid(ctx, current, input, -1, 140, 24, refused) {
		t.Fatal("accepted a cancelled or invalid edit")
	}
	if _, err := os.Stat(refused); !os.IsNotExist(err) {
		t.Fatal("published a rejected edit")
	}
}
