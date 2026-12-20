package flowrun

import (
	"bytes"
	"context"
	"creator-backend/internal/agent"
	"creator-backend/internal/rustai"
	"image/jpeg"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestContinuationOrderedAndBoundToApproval(t *testing.T) {
	req := previewRequest()
	g := &req.Graph
	// First in the join, not the first video listed in the graph.
	g.Nodes[2], g.Nodes[4] = g.Nodes[4], g.Nodes[2]
	r := Runner{Tool: previewTool}
	preview := r.RunItem(t.Context(), g, req.Bindings, nil, nil, Hooks{})
	token := preview.QA["viral_preview"].(map[string]any)["token"]
	patch := map[string]any{approveFirst: token, continuationKey: map[string]any{"video1": 0.0}}
	overrides := map[string]map[string]any{"join": patch}
	r.Tool = func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		in, linked := ctx.Value(continuationContext{}).(continuationInput)
		if tool == "generate_video" {
			if !linked || in.previous != "video0" || in.at != 0 || in.url != "/storage/clip0.mp4" || in.frames != 6*in.fps {
				t.Errorf("wrong continuation: %+v", in)
			}
		} else if linked {
			t.Error("leaked to unrelated step")
		}
		return previewTool(ctx, tool, args, refs, progress)
	}
	done := r.RunItem(t.Context(), g, req.Bindings, preview.Steps, overrides, Hooks{})
	if done.Status != "done" || len(done.Final) != 1 {
		t.Fatalf("resume failed %+v", done)
	}
	// The frame can't be injected into the initial graph or redirected.
	for _, bad := range []any{map[string]any{"video0": "tail"}, map[string]any{"video1": "https://example.com"}, map[string]any{"video1": -1.0}, map[string]any{"video1": 20.0}, nil} {
		patch[continuationKey] = bad
		if _, err := continuations(g.node("join"), patch); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
	g.node("join").Args[continuationKey] = map[string]any{"video1": "tail"}
	if req.checkViralPreview(1) == nil {
		t.Fatal("allowed a creation-time override")
	}
}

func TestContinuationCapacityBeforeCharging(t *testing.T) {
	req := previewRequest()
	g := &req.Graph
	model := "sx-minimax-h3-v2"
	for _, ref := range []string{"video0", "video1"} {
		g.node(ref).Args["model"] = model
	}
	overrides := map[string]map[string]any{"join": {approveFirst: "token", continuationKey: map[string]any{"video1": "tail"}}}
	catalog := []rustai.ModelInfo{{Code: model, Modality: "video", MaxRefs: 2, MaxReferenceVideos: 1}}
	if g.checkVideoSources(catalog, nil) != nil || g.checkVideoSources(catalog, overrides) == nil {
		t.Fatal("missing continuation slot was not detected")
	}
	catalog[0].MaxRefs = 3
	if err := g.checkVideoSources(catalog, overrides); err != nil {
		t.Fatal(err)
	}
	catalog[0].MaxRefsUnknown = true
	if g.checkVideoSources(catalog, overrides) == nil {
		t.Fatal("unknown limit accepted")
	}
}

func TestContinuationUsesRetainedPictureAndExplicitFrame(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	path := filepath.Join(t.TempDir(), "color.mp4")
	// The discarded last second must never turn into the pose guide.
	if out, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=144x256:r=24:d=1", "-f", "lavfi", "-i", "color=green:s=144x256:r=24:d=1", "-f", "lavfi", "-i", "color=blue:s=144x256:r=24:d=1", "-filter_complex", "concat=n=3:v=1:a=0", "-c:v", "libx264", path).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	c, err := probeClip(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		at      float64
		channel int
	}{{0, 0}, {.98, 0}, {1, 1}, {-1, 1}, {2.99, 2}, {3, -1}} {
		data, _, err := continuationJPEG(t.Context(), c, takeContinuation{previous: "video0", frames: 48, fps: 24, at: tc.at})
		if tc.channel == -1 {
			if err == nil {
				t.Error("accepted past end")
			}
			continue
		}
		if err != nil {
			t.Fatal(tc.at, err)
		}
		im, err := jpeg.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		r, g, b, _ := im.At(5, 5).RGBA()
		if []uint32{r, g, b}[tc.channel] < 25000 {
			t.Errorf("at %.3f got %v %v %v", tc.at, r, g, b)
		}
	}
}
