package flowrun

import (
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestJoinGraph(t *testing.T) {
	node := Node{Ref: "join", Tool: "concat_video", Inputs: []Input{{Arg: "clips", From: "slot:clips", Multi: true}}}
	g := Graph{Version: 1, Slots: []Slot{{Key: "clips", Kind: "video", List: true}}, Nodes: []Node{node}, Outputs: map[string]string{"final": "node:join"}}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	rows, err := g.Items(map[string][]Value{"clips": {{Kind: "video", URL: "b"}, {Kind: "video", URL: "a"}}})
	if err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	_, refs, _, err := buildArgs(&node, rows[0], nil, nil)
	if err != nil || len(refs) != 2 || refs[0].URL != "b" || refs[1].URL != "a" {
		t.Fatal(refs, err)
	}
	if usd, _ := toolCost(&node); usd != 0 {
		t.Fatal(usd)
	}
	args, w, h := joinArgs([]clipInfo{{"b", 360, 640, 1, true}, {"a", 640, 360, 2, false}}, "out.mp4")
	cmd := strings.Join(args, " ")
	if w != 720 || h != 1280 || !strings.Contains(cmd, "[0:a:0]aresample") || !strings.Contains(cmd, "anullsrc") || !strings.Contains(cmd, "[v0][a0][v1][a1]concat=n=2") {
		t.Fatal(cmd)
	}
}

func TestJoinMedia(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("requires FFmpeg with libx264, AAC and ffprobe")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	dir := t.TempDir()
	run := func(args ...string) []byte {
		t.Helper()
		b, err := exec.CommandContext(ctx, "ffmpeg", append([]string{"-v", "error"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatal(err, string(b))
		}
		return b
	}
	var clips []clipInfo
	for i, color := range []string{"red:s=160x90", "blue:s=90x160"} {
		path := filepath.Join(dir, color[:3]+".mp4")
		args := []string{"-f", "lavfi", "-i", "color=" + color + ":d=1"}
		if i == 0 {
			args = append(args, "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "aac")
		}
		run(append(args, "-c:v", "libx264", path)...)
		c, err := probeClip(ctx, path)
		if err != nil || c.audio != (i == 0) {
			t.Fatal(c, err)
		}
		clips = append(clips, c)
	}
	out := filepath.Join(dir, "out.mp4")
	args, _, _ := joinArgs(clips, out)
	run(args...)
	c, err := probeClip(ctx, out)
	if err != nil || c.w != 1280 || c.h != 720 || !c.audio || c.seconds < 1.95 || c.seconds > 2.05 {
		t.Fatal(c, err)
	}
	for i, at := range []string{"0.5", "1.5"} {
		b := run("-ss", at, "-i", out, "-frames:v", "1", "-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		if len(b) != 12 || b[i*2] < 200 {
			t.Fatal(at, b)
		}
	}
}

func TestJoinedVideoWithoutPoster(t *testing.T) {
	outputs, _, _ := extract(map[string]any{"kind": "video", "url": "/storage/film.mp4", "width": 1280, "height": 720})
	if len(outputs) != 1 || outputs[0].Kind != "video" || outputs[0].Width != 1280 || outputs[0].Height != 720 || outputs[0].Poster != "" {
		t.Fatalf("unexpected film metadata: %+v", outputs)
	}
}
