package flowrun

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestDirectorLipSyncNoSoftSuccess(t *testing.T) {
	dir := t.TempDir()
	video, output := filepath.Join(dir, "input.mp4"), filepath.Join(dir, "output.mp4")
	if err := os.WriteFile(video, []byte("source"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ARTODAY_ENABLE_LOCAL_DIALOGUE", "")
	if directorLipSync(t.Context(), video, video, output, 30) {
		t.Fatal("disabled worker reported success")
	}
	t.Setenv("ARTODAY_ENABLE_LOCAL_DIALOGUE", "1")
	t.Setenv("ARTODAY_DIALOGUE_DIR", dir)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if directorLipSync(ctx, video, video, output, 30) || directorLipSync(t.Context(), video, video, output, 30) {
		t.Fatal("cancelled or unavailable worker reported success")
	}
	if _, err := os.Stat(output); !os.IsNotExist(err) {
		t.Fatal("published incomplete result")
	}
}

func TestDirectorLipSyncRejectsMissingSpeaker(t *testing.T) {
	if !DialogueAvailable() {
		t.Skip("requires explicitly enabled offline dialogue worker")
	}
	dir := t.TempDir()
	original, output := filepath.Join(dir, "original.mp4"), filepath.Join(dir, "output.mp4")
	if err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
		"color=black:size=240x320:rate=30:duration=1", "-f", "lavfi", "-i", "sine=duration=1",
		"-c:v", "libx264", "-c:a", "aac", original).Run(); err != nil {
		t.Fatal(err)
	}
	if directorLipSync(t.Context(), original, original, output, 30) {
		t.Fatal("a missing face must not be marked synchronized")
	}
	if _, err := os.Stat(output); !os.IsNotExist(err) {
		t.Fatal("published a skipped render")
	}
}
