package flowrun

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/rustai"
	"creator-backend/internal/videoanalysis"
)

func automaticRelay() CreateRequest {
	r := previewRequest()
	join := r.Graph.node("join")
	delete(join.Args, previewFirst)
	join.Args[directorKey] = true
	join.Args[continuousAt] = []float64{6}
	return r
}

func TestDirectorSkipsBlankPoseGuide(t *testing.T) {
	frame := image.NewGray(image.Rect(0, 0, 80, 80))
	for _, area := range []int{0, 2, 40} {
		for y := 0; y < 80; y++ {
			for x := 0; x < area; x++ {
				frame.SetGray(x, y, color.Gray{Y: 235})
			}
		}
		var data bytes.Buffer
		if err := jpeg.Encode(&data, frame, nil); err != nil {
			t.Fatal(err)
		}
		if usablePoseFrame(data.Bytes()) != (area == 40) {
			t.Fatalf("unexpected guide acceptance for area %d", area)
		}
	}
}

func TestDirectorLinkOrderAndResume(t *testing.T) {
	req := automaticRelay()
	g := &req.Graph
	g.Nodes[2], g.Nodes[4] = g.Nodes[4], g.Nodes[2]
	if err := req.checkViralPreview(1); err != nil {
		t.Fatal(err)
	}
	run := Runner{Tool: func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		in, linked := ctx.Value(continuationContext{}).(continuationInput)
		if tool == "generate_video" && numArg(args["reference_start"]) > 0 {
			if !linked || in.at != -1 || in.previous != "video0" || in.frames != 6*in.fps || in.url != "/storage/clip0.mp4" || in.source != "/storage/source.mp4" {
				t.Errorf("lost auto handoff: %+v", in)
			}
		} else if linked {
			t.Error("handoff leaked to another step")
		}
		return previewTool(ctx, tool, args, refs, progress)
	}}
	res := run.RunItem(t.Context(), g, req.Bindings, nil, nil, Hooks{})
	if res.Status != "done" || len(res.Final) != 1 || res.QA != nil {
		t.Fatalf("unnecessary checkpoint %+v", res)
	}
	delete(res.Steps, "join")
	delete(res.Steps, "video1")
	resumed := run.RunItem(t.Context(), g, req.Bindings, res.Steps, nil, Hooks{Before: func(ctx context.Context, n *Node) error {
		if n.Ref != "video1" && n.Ref != "join" {
			t.Fatalf("repeated %s", n.Ref)
		}
		return nil
	}})
	if resumed.Status != "done" {
		t.Fatal(resumed)
	}
	// The price covers the same two renders; serialization changes only time.
	serial := EstimateGraph(g, 1, 1)
	g.node("join").Args[continuousAt] = []float64{}
	parallel := EstimateGraph(g, 1, 1)
	if serial.Minutes <= parallel.Minutes || serial.TotalUSD != parallel.TotalUSD {
		t.Fatalf("quotes %+v %+v", serial, parallel)
	}
}

func TestDirectorRejectsChangedSourceOrBudget(t *testing.T) {
	req := automaticRelay()
	g := &req.Graph
	catalog := []rustai.ModelInfo{{Code: "test-r2v", Modality: "video", MaxRefs: 3, MaxReferenceVideos: 1}}
	if CanJoinVideo() {
		if err := g.checkVideoSources(catalog, nil); err != nil {
			t.Fatal(err)
		}
		catalog[0].MaxRefs = 2
		if err := g.checkVideoSources(catalog, nil); err == nil {
			t.Fatal("did not reserve a slot for a generated pose")
		}
		catalog[0].MaxRefs = 3
		catalog[0].MaxRefsUnknown = true
		if err := g.checkVideoSources(catalog, nil); err == nil {
			t.Fatal("did not reject unknown maximum")
		}
		catalog[0].MaxRefsUnknown = false
	}
	for _, key := range []string{directorKey, continuousAt, retakeOnceKey, previewFirst, approveFirst, continuationKey, "fps", "viral_durations", "reference_roles", "reference_start"} {
		if _, err := g.directorLinks(map[string]map[string]any{"join": {key: nil}}); err == nil {
			t.Errorf("accepted forged %s", key)
		}
	}
	for _, val := range []any{nil, []string{"6"}, []float64{0}, []float64{6.1}, []float64{6, 6}, []float64{12}, map[string]string{"video1": "tail"}} {
		g.node("join").Args[continuousAt] = val
		if _, err := g.directorLinks(nil); err == nil {
			t.Errorf("accepted non-edge %v", val)
		}
	}
	g.node("join").Args[continuousAt] = []float64{6}
	g.node("join").Args[previewFirst] = true
	if req.checkViralPreview(1) == nil {
		t.Error("manual preview bypass")
	}
	g.node("join").Args[previewFirst] = false
	g.node("video1").Inputs[2].From = "slot:product"
	if _, err := g.directorLinks(nil); !errors.Is(err, agent.ErrVideoSourceOrder) {
		t.Fatalf("substituted guide: %v", err)
	}
	cast := normalSpeedGraph([]float64{4, 4}, true)
	join := cast.node("join")
	join.Args[directorKey], join.Args[continuousAt] = true, []float64{}
	if links, err := cast.directorLinks(nil); err != nil || len(links) != 0 {
		t.Fatalf("bad independent takes %v %v", links, err)
	}
	join.Args[continuousAt] = []float64{4}
	if _, err := cast.directorLinks(nil); err == nil {
		t.Fatal("handoff without shared guide")
	}
	join.Args[continuousAt] = []float64{}
	for _, name := range []string{"plan1", "video1"} {
		cast.node(name).Inputs[3].From = "node:talent"
	}
	if _, err := cast.directorLinks(nil); err == nil {
		t.Fatal("supporting identity changed")
	}
}

func TestDirectorSourceJump(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	path := filepath.Join(t.TempDir(), "source.mp4")
	if b, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=90x160:r=24:d=4", "-f", "lavfi", "-i", "color=blue:s=90x160:r=24:d=3", "-filter_complex", "concat=n=2:v=1:a=0", "-c:v", "libx264", path).CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
	for at, want := range map[float64]string{2: "", 4: "source_cut", 4.1: "source_cut", 7: "unmeasured"} {
		if got := sourceHandoff(t.Context(), path, at); got != want {
			t.Errorf("t=%.2f got %q, want %q", at, got, want)
		}
	}
	track := &videoanalysis.FrameTrack{FPS: 24, HistDist: make([]float64, 20), PixDiff: make([]float64, 20)}
	track.PixDiff[10] = .15
	if sustainedMovement(track, 10) {
		t.Fatal("isolated spike")
	}
	for i := 11; i < 16; i++ {
		track.PixDiff[i] = .1
	}
	if !sustainedMovement(track, 10) {
		t.Fatal("missed fast pan")
	}
	track.HistDist[10] = .5
	if sustainedMovement(track, 10) {
		t.Fatal("accepted new palette")
	}
}

func TestDirectorCompositionIsLookOnly(t *testing.T) {
	r := automaticRelay()
	g := &r.Graph
	for _, ref := range []string{"plan0", "plan1", "video0", "video1"} {
		g.node(ref).Args["reference_roles"] = "product,continuity"
	}
	look := g.node("look")
	look.Args["reference_roles"] = "product,composition"
	look.Inputs = append(look.Inputs, Input{Arg: "reference_images", From: "slot:director_frame", Multi: true})
	if _, err := g.directorLinks(nil); err != nil {
		t.Fatal(err)
	}
	look.Inputs[1].From = "slot:product"
	if _, err := g.directorLinks(nil); err == nil {
		t.Fatal("substituted original still")
	}
	look.Inputs[1].From = "slot:director_frame"
	look.Args["reference_roles"] = "product"
	if _, err := g.directorLinks(nil); err == nil {
		t.Fatal("missing composition label")
	}
}

func TestDirectorChaptersFollowClipWires(t *testing.T) {
	req := automaticRelay()
	g := &req.Graph
	links, err := g.directorLinks(nil)
	if err != nil {
		t.Fatal(err)
	}
	g.Nodes[1], g.Nodes[3] = g.Nodes[3], g.Nodes[1]
	chapters := g.directorChapters(links)
	if chapters["plan0"].position != 1 || chapters["plan1"] != (directorChapter{position: 2, count: 2, start: 6, end: 12, total: 12, previous: "plan0"}) {
		t.Fatal(chapters)
	}
	// Without a handoff the new chapter prompt still scopes the brief, but
	// disjoint plans retain their parallelism.
	if g.directorChapters(nil)["plan1"].previous != "" {
		t.Fatal("independent scene waits for dialogue")
	}
	var order []string
	run := Runner{Tool: previewTool}
	res := run.RunItem(t.Context(), g, req.Bindings, nil, nil, Hooks{Before: func(_ context.Context, n *Node) error {
		order = append(order, n.Ref)
		return nil
	}})
	if res.Status != "done" || len(order) != 6 || order[1] != "plan0" || order[2] != "plan1" || order[3] != "video0" {
		t.Fatal(res.Status, order)
	}
	exact := estimateGraph(g, 1, 1, func(*Node) (float64, float64) { return 1, 60 })
	if exact.TotalUSD != 6 || exact.Minutes != 6 {
		t.Fatal("wrong serial estimate", exact)
	}
	g.node("join").Args[continuousAt] = []float64{}
	parallel := estimateGraph(g, 1, 1, func(*Node) (float64, float64) { return 1, 60 })
	if parallel.TotalUSD != exact.TotalUSD || parallel.Minutes != 4 {
		t.Fatal("wrong parallel estimate", parallel)
	}
}

func TestDirectorDuetStillRequiresSameGuest(t *testing.T) {
	g := normalSpeedGraph([]float64{9.167}, true)
	for _, ref := range []string{"plan0", "video0"} {
		n := g.node(ref)
		n.Args["reference_roles"] = "product,continuity,presenter,supporting"
		n.Inputs = append(n.Inputs[:2], append([]Input{{Arg: "reference_images", From: "node:look", Multi: true}}, n.Inputs[2:]...)...)
	}
	g.Nodes = append(g.Nodes, Node{Ref: "look", Tool: "generate_image", Args: map[string]any{"count": 1, "reference_roles": "product,presenter,composition,supporting"}})
	look := g.node("look")
	for _, from := range []string{"slot:product", "node:talent", "slot:director_frame", "node:supporting"} {
		look.Inputs = append(look.Inputs, Input{Arg: "reference_images", From: from, Multi: true})
	}
	if err := agent.CheckVideoSources("generate_image", look.Args, 4, nil); err != nil {
		t.Fatal(err)
	}
	if err := agent.CheckVideoSources("generate_video", look.Args, 4, nil); err == nil {
		t.Fatal("composition reached renderer")
	}
	if err := g.checkDirectorCast(g.node("join"), 1, false); err != nil {
		t.Fatal(err)
	}
	look.Inputs[3].From = "node:talent"
	if err := g.checkDirectorCast(g.node("join"), 1, false); err == nil {
		t.Fatal("substituted supporting actor")
	}
}

func TestDirectorBeforeAfterRevealGraphAndTransitions(t *testing.T) {
	g := Graph{
		Version: 1,
		Slots: []Slot{
			{Key: "ref_video", Kind: "video"},
			{Key: "product", Kind: "image"},
			{Key: "presenter", Kind: "image"},
			{Key: "director_frame", Kind: "image"},
			{Key: "director_frame_before", Kind: "image"},
		},
		Nodes: []Node{
			{
				Ref: "look", Tool: "generate_image",
				Args: map[string]any{"count": 1, "resolution": "2K", "reference_roles": "product,presenter,composition", "prompt": "After glam look."},
				Inputs: []Input{
					{Arg: "reference_images", From: "slot:product", Multi: true},
					{Arg: "reference_images", From: "slot:presenter", Multi: true},
					{Arg: "reference_images", From: "slot:director_frame", Multi: true},
				},
			},
			{
				Ref: "look_before", Tool: "generate_image",
				Args: map[string]any{"count": 1, "resolution": "2K", "product_state": "before", "reference_roles": "presenter,scene,composition", "prompt": "Bare-faced casual setup."},
				Inputs: []Input{
					{Arg: "reference_images", From: "slot:presenter", Multi: true},
					{Arg: "reference_images", From: "node:look", Multi: true},
					{Arg: "reference_images", From: "slot:director_frame_before", Multi: true},
				},
			},
			{
				Ref: "analyze1", Tool: "analyze_video",
				Args: map[string]any{"mode": "r2v", "reference_intent": "shots", "product_state": "before", "reference_roles": "continuity,presenter", "reference_start": 0.0, "reference_end": 4.867, "duration": "6"},
				Inputs: []Input{
					{Arg: "video", From: "slot:ref_video"},
					{Arg: "reference_images", From: "node:look_before", Multi: true},
					{Arg: "reference_images", From: "slot:presenter", Multi: true},
				},
			},
			{
				Ref: "video1", Tool: "generate_video",
				Args: map[string]any{"model": "sx-minimax-h3-v2", "product_state": "before", "reference_roles": "continuity,presenter", "reference_start": 0.0, "reference_end": 4.867, "duration": 6},
				Inputs: []Input{
					{Arg: "reference_videos", From: "slot:ref_video", Multi: true},
					{Arg: "reference_images", From: "node:look_before", Multi: true},
					{Arg: "reference_images", From: "slot:presenter", Multi: true},
					{Arg: "prompt_in", From: "node:analyze1"},
				},
			},
			{
				Ref: "analyze2", Tool: "analyze_video",
				Args: map[string]any{"mode": "r2v", "reference_intent": "shots", "reference_roles": "product,continuity,presenter", "reference_start": 4.867, "reference_end": 11.1, "duration": "7"},
				Inputs: []Input{
					{Arg: "video", From: "slot:ref_video"},
					{Arg: "reference_images", From: "slot:product", Multi: true},
					{Arg: "reference_images", From: "node:look", Multi: true},
					{Arg: "reference_images", From: "slot:presenter", Multi: true},
				},
			},
			{
				Ref: "video2", Tool: "generate_video",
				Args: map[string]any{"model": "sx-minimax-h3-v2", "reference_roles": "product,continuity,presenter", "reference_start": 4.867, "reference_end": 11.1, "duration": 7},
				Inputs: []Input{
					{Arg: "reference_videos", From: "slot:ref_video", Multi: true},
					{Arg: "reference_images", From: "slot:product", Multi: true},
					{Arg: "reference_images", From: "node:look", Multi: true},
					{Arg: "reference_images", From: "slot:presenter", Multi: true},
					{Arg: "prompt_in", From: "node:analyze2"},
				},
			},
			{
				Ref: "join", Tool: "concat_video",
				Args: map[string]any{
					"fps": 30, "viral_director": true, "viral_durations": []float64{4.867, 6.233},
					"viral_continuous_at": []float64{}, "viral_transitions": []string{"fade_white"}, "audio_mode": "source",
				},
				Inputs: []Input{
					{Arg: "clips", From: "node:video1", Multi: true},
					{Arg: "clips", From: "node:video2", Multi: true},
					{Arg: "audio_source", From: "slot:ref_video"},
				},
			},
		},
		Outputs: map[string]string{"final": "node:join", "blueprint": "node:analyze1"},
	}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	if _, err := g.directorLinks(nil); err != nil {
		t.Fatalf("directorLinks failed on before/after reveal graph: %v", err)
	}
	if err := g.checkViralJoin(g.node("join"), func(n *Node) map[string]any { return n.Args }); err != nil {
		t.Fatalf("checkViralJoin failed: %v", err)
	}
	// Verify FFmpeg filter emits zero-frame-drift white fade across the seam.
	clips := []clipInfo{{path: "a.mp4", w: 576, h: 1024, seconds: 6, audio: true}, {path: "b.mp4", w: 576, h: 1024, seconds: 7, audio: true}}
	cuts := []timedCut{
		{frames: 146, keep: 4.867, fadeOutColor: "white", fadeOutSec: 0.18},
		{frames: 187, keep: 6.233, fadeInColor: "white", fadeInSec: 0.22},
	}
	args, _, _ := renderJoinArgs(clips, "out.mp4", cuts, 30, nil, nil)
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "fade=t=out:st=4.687:d=0.180:color=white") || !strings.Contains(joined, "fade=t=in:st=0:d=0.220:color=white") {
		t.Fatalf("missing white flash seam filters in ffmpeg args:\n%s", joined)
	}
}

func TestDirectEditContinuationOrderAndGuards(t *testing.T) {
	req := CreateRequest{
		AppID: "viral-video",
		Meta:  map[string]any{"viral_stage": "direct_edit"},
		Bindings: map[string][]Value{
			"ref_video": {{Kind: "video", URL: "/storage/source.mp4"}},
			"product":   {{Kind: "image", URL: "/storage/product.jpg"}},
		},
		Graph: Graph{
			Version: 1,
			Slots: []Slot{
				{Key: "ref_video", Kind: "video"},
				{Key: "product", Kind: "image"},
			},
			Nodes: []Node{
				{
					Ref: "edit1", Tool: "generate_video",
					Args: map[string]any{
						"prompt": "Directly edit @Video 1.", "model": "sx-wan-3", "duration": 12,
						"raw": true, "reference_start": 0.0, "reference_end": 11.0,
					},
					Inputs: []Input{
						{Arg: "reference_videos", From: "slot:ref_video", Multi: true},
						{Arg: "reference_images", From: "slot:product", Multi: true},
					},
				},
				{
					Ref: "edit2", Tool: "generate_video",
					Args: map[string]any{
						"prompt": "Directly edit @Video 1.", "model": "sx-wan-3", "duration": 12,
						"raw": true, "reference_start": 11.0, "reference_end": 22.0,
					},
					Inputs: []Input{
						{Arg: "reference_videos", From: "slot:ref_video", Multi: true},
						{Arg: "reference_images", From: "slot:product", Multi: true},
					},
				},
				{
					Ref: "join", Tool: "concat_video",
					Args: map[string]any{
						"fps": 30, "viral_shot_durations": []float64{11.0, 11.0},
						"viral_continuous_at": []float64{11.0}, "audio_mode": "source",
					},
					Inputs: []Input{
						{Arg: "clips", From: "node:edit1", Multi: true},
						{Arg: "clips", From: "node:edit2", Multi: true},
						{Arg: "audio_source", From: "slot:ref_video"},
					},
				},
			},
			Outputs: map[string]string{"final": "node:join"},
		},
	}
	g := &req.Graph
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	if err := req.checkViralPreview(1); err != nil {
		t.Fatalf("checkViralPreview rejected direct edit handoff: %v", err)
	}
	catalog := []rustai.ModelInfo{{Code: "sx-wan-3", Modality: "video", MaxRefs: 2, MaxReferenceVideos: 5}}
	if CanJoinVideo() {
		if err := g.checkVideoSources(catalog, nil); err != nil {
			t.Fatalf("checkVideoSources failed: %v", err)
		}
		catalog[0].MaxRefs = 1
		if err := g.checkVideoSources(catalog, nil); err == nil {
			t.Fatal("did not reserve continuation slot for raw direct edit")
		}
		catalog[0].MaxRefs = 2
		catalog[0].MaxRefsUnknown = true
		if err := g.checkVideoSources(catalog, nil); err == nil {
			t.Fatal("did not reject unknown ref limit on raw direct edit")
		}
		catalog[0].MaxRefsUnknown = false
	}

	var order []string
	runner := Runner{Tool: func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		in, linked := ctx.Value(continuationContext{}).(continuationInput)
		switch tool {
		case "generate_video":
			start := numArg(args["reference_start"])
			if start == 0 {
				order = append(order, "edit1")
				if linked {
					t.Error("edit1 should not receive continuation")
				}
				return map[string]any{"kind": "video", "url": "/storage/edit1.mp4"}, nil
			}
			order = append(order, "edit2")
			if !linked || in.previous != "edit1" || in.url != "/storage/edit1.mp4" || in.source != "/storage/source.mp4" || !in.exact || in.frames != 11*30 {
				t.Errorf("unexpected direct edit handoff: linked=%t %+v", linked, in)
			}
			return map[string]any{"kind": "video", "url": "/storage/edit2.mp4"}, nil
		default:
			return map[string]any{"kind": "video", "url": "/storage/final.mp4"}, nil
		}
	}}
	res := runner.RunItem(t.Context(), g, req.Bindings, nil, nil, Hooks{})
	if res.Status != "done" || strings.Join(order, ",") != "edit1,edit2" {
		t.Fatalf("expected serialized direct edit handoff, got status=%s order=%v err=%s", res.Status, order, res.Error)
	}

	// Resetting edit1 must expand to edit2.
	reset := map[string]bool{"edit1": true}
	if expanded, err := g.expandDirectorReset(reset); err != nil || !expanded || !reset["edit2"] {
		t.Fatalf("reset did not propagate to edit2: expanded=%t err=%v reset=%v", expanded, err, reset)
	}

	// Serial ETA should exceed parallel ETA while total USD remains unchanged.
	serial := EstimateGraph(g, 1, 1)
	delete(g.node("join").Args, continuousAt)
	parallel := EstimateGraph(g, 1, 1)
	if serial.Minutes <= parallel.Minutes || serial.TotalUSD != parallel.TotalUSD {
		t.Fatalf("unexpected ETA comparison: serial=%+v parallel=%+v", serial, parallel)
	}
	g.node("join").Args[continuousAt] = []float64{11.0}

	// Reject forged overrides and mismatched boundary timestamps.
	for _, key := range []string{continuousAt, "raw", "viral_shot_durations", "reference_start"} {
		if _, err := g.directorLinks(map[string]map[string]any{"join": {key: nil}}); err == nil {
			t.Errorf("accepted forged override key %s", key)
		}
	}
	g.node("join").Args[continuousAt] = []float64{9.5}
	if _, err := g.directorLinks(nil); err == nil {
		t.Fatal("accepted mismatched direct edit handoff timestamp")
	}
}
