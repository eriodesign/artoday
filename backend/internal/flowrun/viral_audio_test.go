package flowrun

import (
	"encoding/binary"
	"math"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestActiveWindow(t *testing.T) {
	base := timedCut{frames: 74, keep: 74.0 / 24 * maxSpokenRate}
	for _, tc := range []struct {
		name        string
		from, to    int
		seek, check bool
	}{
		{"short lead-in", 24, 190, true, false}, {"no padding", 0, 200, false, true},
		{"tail still too long", 0, 190, false, true}, {"early finish", 0, 114, false, false},
		{"silent", 0, 0, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pcm := make([]byte, 4*16000)
			for i := tc.from * 320; i < tc.to*320; i += 2 {
				binary.LittleEndian.PutUint16(pcm[i:], 4000)
			}
			cut, review := fitActiveWindow(pcm, 4, base, 24)
			if (cut.start > 0) != tc.seek || cut.frames != base.frames || cut.keep > 74.0/24*rescueRate+.00001 || review != tc.check {
				t.Fatalf("cut=%+v review=%v", cut, review)
			}
			if tc.seek && (math.Abs(cut.start+cut.keep-4) > .00001 || cut.start > .35) {
				t.Fatal("lost attack or final consonant")
			}
			if tc.name == "no padding" && cut != base {
				t.Fatal("continuous sound cannot justify rescue rate")
			}
		})
	}
}

func TestGeneratedCutProtectsDelayedLastWordAfterPause(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	// The original 3–3.36s tail window is silent. The actor resumes after a
	// pause at 3.4s. Retain the delayed ending, without changing the 90 frames.
	path := filepath.Join(t.TempDir(), "pause.mp4")
	args := []string{"-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=3.6",
		"-f", "lavfi", "-i", "sine=frequency=620:duration=3.6", "-af", "volume=0:enable='between(t,2.6,3.4)'",
		"-c:v", "libx264", "-c:a", "aac", path}
	if out, err := exec.CommandContext(t.Context(), "ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("fixture: %s %v", out, err)
	}
	clip, err := probeClip(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	cut, check, err := fitGeneratedCut(t.Context(), clip, 90, 30)
	if err != nil || check || cut.frames != 90 || cut.start != 0 || math.Abs(cut.keep-3.6) > .001 {
		t.Fatalf("delayed ending lost: %+v check=%v err=%v", cut, check, err)
	}
}

func TestRawImageQuoteCountsAnchorAndTalent(t *testing.T) {
	n := &Node{Ref: "frame2", Tool: "generate_image", Args: map[string]any{"raw": true}, Inputs: []Input{{From: "slot:product", Arg: "reference_images"}, {From: "node:frame1", Arg: "reference_images"}, {From: "node:talent", Arg: "reference_images"}}}
	q := rowQuoteNode(n, map[string][]Value{"product": {{URL: "/storage/p.jpg"}}}, nil)
	if len(q.Args["reference_images"].([]string)) != 3 || n.Args["reference_images"] != nil {
		t.Fatal(q.Args)
	}
}
