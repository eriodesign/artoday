package flowrun

import (
	"context"
	"encoding/json"
	"slices"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/rustai"
)

// TestViralVideoCompiledGraphsValidateAndRun verifies the exact ServerGraph contracts
// emitted by frontend/src/lib/viralVideo.ts (compileViralVideo) for both R2V (with
// talent_pack + transcript) and non-R2V (with generate_image keyframe) modes.
func TestViralVideoCompiledGraphsValidateAndRun(t *testing.T) {
	r2vJSON := `{
		"version": 1,
		"slots": [
			{"key": "ref_video", "kind": "video", "label": "参考视频"},
			{"key": "product", "kind": "image", "label": "产品图"},
			{"key": "transcript", "kind": "text", "label": "原视频字幕"}
		],
		"nodes": [
			{
				"ref": "talent",
				"tool": "talent_pack",
				"name": "出镜角色",
				"args": {"talent_id": 42, "max_views": 3},
				"inputs": []
			},
			{
				"ref": "analyze",
				"tool": "analyze_video",
				"name": "爆款拆解与脚本",
				"args": {"brief": "突出便携喷雾", "language": "en", "duration": "10", "aspect_ratio": "9:16", "mode": "r2v", "target_model": "minimax-h3-v2"},
				"text_key": "brief",
				"inputs": [
					{"arg": "video", "from": "slot:ref_video"},
					{"arg": "reference_images", "multi": true, "from": "slot:product"},
					{"arg": "reference_images", "multi": true, "from": "node:talent"},
					{"arg": "prompt_in", "from": "slot:transcript", "pick": "text"}
				]
			},
			{
				"ref": "video",
				"tool": "generate_video",
				"name": "复刻同款视频",
				"args": {"prompt": "", "model": "minimax-h3-v2", "duration": 10, "resolution": "480p", "aspect_ratio": "9:16", "language": "en", "generate_audio": true, "reference_video_seconds": 15},
				"text_key": "prompt",
				"inputs": [
					{"arg": "reference_videos", "multi": true, "from": "slot:ref_video"},
					{"arg": "reference_images", "multi": true, "from": "slot:product"},
					{"arg": "reference_images", "multi": true, "from": "node:talent"},
					{"arg": "prompt_in", "from": "node:analyze", "pick": "video_prompt"}
				]
			}
		],
		"outputs": {"final": "node:video", "blueprint": "node:analyze"}
	}`

	var g Graph
	if err := json.Unmarshal([]byte(r2vJSON), &g); err != nil {
		t.Fatalf("unmarshal r2v graph: %v", err)
	}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatalf("r2v graph failed Validate: %v", err)
	}

	var videoArgs map[string]any
	var videoRefs []agent.Reference
	runner := &Runner{
		Tool: func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
			switch tool {
			case "talent_pack":
				return map[string]any{
					"kind":   "image",
					"images": []string{"/storage/private/talents/42/front.png?sig=ok"},
					"views":  []string{"front"},
				}, nil
			case "analyze_video":
				return map[string]any{
					"kind":               "text",
					"text":               "VIDEO_PROMPT_TEXT",
					"video_prompt":       "EXACT_R2V_VIDEO_PROMPT",
					"first_frame_prompt": "EXACT_FIRST_FRAME_PROMPT",
					"script":             "Look how clean this works!",
				}, nil
			case "generate_video":
				videoArgs = args
				videoRefs = refs
				return map[string]any{
					"kind":       "video",
					"url":        "/storage/generated/final_r2v.mp4",
					"poster_url": "/storage/generated/final_r2v.jpg",
					"cost_usd":   0.32,
				}, nil
			default:
				t.Fatalf("unexpected tool: %s", tool)
				return nil, nil
			}
		},
	}

	bindings := map[string][]Value{
		"ref_video":  {{Kind: "video", URL: "/storage/imports/viral.mp4", Label: "viral.mp4"}},
		"product":    {{Kind: "image", URL: "/storage/uploads/prod.png", Label: "prod.png"}},
		"transcript": {{Kind: "text", Text: "Original TikTok hook transcript"}},
	}
	items, err := g.Items(bindings)
	if err != nil || len(items) != 1 {
		t.Fatalf("g.Items: len=%d err=%v", len(items), err)
	}
	res := runner.RunItem(context.Background(), &g, items[0], nil, nil, Hooks{})
	if res.Status != "done" {
		t.Fatalf("r2v RunItem failed: status=%s err=%s", res.Status, res.Error)
	}
	if len(res.Final) != 1 || res.Final[0].Kind != "video" || res.Final[0].URL != "/storage/generated/final_r2v.mp4" {
		t.Fatalf("expected final video output, got %+v", res.Final)
	}
	if got, _ := videoArgs["prompt"].(string); got != "EXACT_R2V_VIDEO_PROMPT" {
		t.Fatalf("expected picked video_prompt, got %q", got)
	}
	if len(videoRefs) != 3 {
		t.Fatalf("expected 3 refs (1 video + 1 product + 1 talent), got %d: %+v", len(videoRefs), videoRefs)
	}

	// Non-R2V graph (analyze_video -> generate_image keyframe -> generate_video first_frame)
	nonR2VJSON := `{
		"version": 1,
		"slots": [
			{"key": "ref_video", "kind": "video"},
			{"key": "product", "kind": "image"}
		],
		"nodes": [
			{
				"ref": "analyze",
				"tool": "analyze_video",
				"args": {"brief": "", "language": "en", "duration": "8", "aspect_ratio": "9:16", "mode": "first_frame"},
				"text_key": "brief",
				"inputs": [
					{"arg": "video", "from": "slot:ref_video"},
					{"arg": "reference_images", "multi": true, "from": "slot:product"}
				]
			},
			{
				"ref": "keyframe",
				"tool": "generate_image",
				"args": {"prompt": "", "aspect_ratio": "9:16", "resolution": "2K", "count": 1},
				"text_key": "prompt",
				"inputs": [
					{"arg": "reference_images", "multi": true, "from": "slot:product"},
					{"arg": "prompt_in", "from": "node:analyze", "pick": "first_frame_prompt"}
				]
			},
			{
				"ref": "video",
				"tool": "generate_video",
				"args": {"prompt": "", "model": "google/veo3.1-fast/image-to-video", "duration": 8, "resolution": "720p", "aspect_ratio": "9:16"},
				"text_key": "prompt",
				"inputs": [
					{"arg": "first_frame", "from": "node:keyframe"},
					{"arg": "prompt_in", "from": "node:analyze", "pick": "video_prompt"}
				]
			}
		],
		"outputs": {"final": "node:video", "blueprint": "node:analyze", "keyframe": "node:keyframe"}
	}`

	var g2 Graph
	if err := json.Unmarshal([]byte(nonR2VJSON), &g2); err != nil {
		t.Fatalf("unmarshal non-r2v graph: %v", err)
	}
	if err := g2.Validate(AllowedTool); err != nil {
		t.Fatalf("non-r2v graph failed Validate: %v", err)
	}
	var keyframePrompt, nonR2VPrompt string
	runner2 := &Runner{
		Tool: func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
			switch tool {
			case "analyze_video":
				return map[string]any{
					"kind":               "text",
					"text":               "OPENING_FRAME_TEXT",
					"first_frame_prompt": "PICKED_FIRST_FRAME",
					"video_prompt":       "PICKED_VIDEO_PROMPT",
				}, nil
			case "generate_image":
				keyframePrompt, _ = args["prompt"].(string)
				return map[string]any{"kind": "image", "images": []string{"/storage/generated/kf.png"}}, nil
			case "generate_video":
				nonR2VPrompt, _ = args["prompt"].(string)
				return map[string]any{"kind": "video", "url": "/storage/generated/final_veo.mp4"}, nil
			default:
				t.Fatalf("unexpected tool: %s", tool)
				return nil, nil
			}
		},
	}
	items2, err := g2.Items(bindings)
	if err != nil {
		t.Fatalf("g2.Items: %v", err)
	}
	res2 := runner2.RunItem(context.Background(), &g2, items2[0], nil, nil, Hooks{})
	if res2.Status != "done" {
		t.Fatalf("non-r2v RunItem failed: status=%s err=%s", res2.Status, res2.Error)
	}
	if keyframePrompt != "PICKED_FIRST_FRAME" || nonR2VPrompt != "PICKED_VIDEO_PROMPT" {
		t.Fatalf("unexpected prompts: keyframe=%q video=%q", keyframePrompt, nonR2VPrompt)
	}
	if len(res2.Final) != 1 || res2.Final[0].URL != "/storage/generated/final_veo.mp4" {
		t.Fatalf("expected non-r2v final video, got %+v", res2.Final)
	}
}

func TestViralVideoSourceGraph(t *testing.T) {
	const roles = "product,scene,outfit,presenter"
	imageInputs := []Input{
		{Arg: "reference_images", From: "slot:product", Multi: true},
		{Arg: "reference_images", From: "slot:scene", Multi: true},
		{Arg: "reference_images", From: "slot:outfit", Multi: true},
		{Arg: "reference_images", From: "node:talent", Multi: true},
	}
	g := Graph{
		Version: 1,
		Slots:   []Slot{{Key: "clip", Kind: "video"}, {Key: "product", Kind: "image"}, {Key: "scene", Kind: "image"}, {Key: "outfit", Kind: "image"}, {Key: "transcript", Kind: "text"}},
		Nodes: []Node{
			{Ref: "talent", Tool: "talent_pack", Args: map[string]any{"talent_id": 42, "max_views": 1}},
			{Ref: "analyze", Tool: "analyze_video", TextKey: "brief", Args: map[string]any{
				"reference_roles": roles, "mode": "r2v", "brief": "user notes", "direction": "handheld",
			}, Inputs: append([]Input{{Arg: "video", From: "slot:clip"}, {Arg: "source_text", From: "slot:transcript", Pick: "text"}}, imageInputs...)},
			{Ref: "video", Tool: "generate_video", TextKey: "prompt", Args: map[string]any{
				"reference_roles": roles, "model": "video-four",
			}, Inputs: append([]Input{{Arg: "reference_videos", From: "slot:clip", Multi: true}, {Arg: "prompt_in", From: "node:analyze", Pick: "video_prompt"}}, imageInputs...)},
		},
		Outputs: map[string]string{"final": "node:video"},
	}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	catalog := []rustai.ModelInfo{{Modality: "video", Code: "video-four", MaxReferenceVideos: 1, MaxRefs: 4}}
	if err := g.checkVideoSources(catalog, nil); err != nil {
		t.Fatal(err)
	}
	bindings := map[string][]Value{
		"clip":       {{Kind: "video", URL: "/storage/clip.mp4"}},
		"product":    {{Kind: "image", URL: "/storage/bottle.png"}},
		"scene":      {{Kind: "image", URL: "/storage/room.png"}},
		"outfit":     {{Kind: "image", URL: "/storage/outfit.png"}},
		"transcript": {{Kind: "text", Text: "source words"}},
	}
	done := map[string]*Step{
		"talent":  {Outputs: []Value{{Kind: "image", URL: "/storage/talent.png"}}},
		"analyze": {Result: map[string]any{"video_prompt": "motion instructions"}},
	}
	for _, n := range g.Nodes[1:] {
		args, refs, _, err := buildArgs(&n, bindings, done, nil)
		if err != nil {
			t.Fatal(err)
		}
		if n.Tool == "analyze_video" && (args["brief"] != "user notes" || args["source_text"] != "source words" || args["direction"] != "handheld") {
			t.Fatalf("transcript mixed with instructions: %v", args)
		}
		if n.Tool == "generate_video" && args["prompt"] != "motion instructions" {
			t.Fatalf("missing motion prompt: %v", args)
		}
		if len(refs) != 5 || args["reference_roles"] != roles || !slices.Equal(args["reference_images"].([]string), []string{refs[1].ID, refs[2].ID, refs[3].ID, refs[4].ID}) {
			t.Fatalf("wrong source order: %v %v", args, refs)
		}
	}
	still := &Node{Tool: "generate_image", Inputs: imageInputs, Args: map[string]any{"reference_roles": roles}}
	quote := rowQuoteNode(still, bindings, nil)
	if got := quote.Args["reference_images"].([]string); len(got) != 4 || got[3] != "/storage/quote/video-talent" || still.Args["reference_images"] != nil {
		t.Fatalf("quote must include future talent image without mutating inputs: %v", got)
	}
	if err := g.checkVideoSources(catalog, map[string]map[string]any{"video": {"reference_roles": "product,outfit,scene,presenter"}}); err != agent.ErrVideoSourceOrder {
		t.Fatalf("overrides changed planned roles: %v", err)
	}
	if err := g.checkVideoSources(catalog, map[string]map[string]any{"analyze": {"mode": "first_frame"}}); err != agent.ErrVideoSourceOrder {
		t.Fatalf("a first-frame plan should not receive a reference clip at generation: %v", err)
	}
	g.Nodes[1].Args["duration"], g.Nodes[2].Args["duration"] = "15", 15
	if err := g.checkVideoSources(catalog, map[string]map[string]any{"video": {"duration": 5}}); err == nil {
		t.Fatal("accepted a 15s plan wired to a 5s render")
	}
	if err := g.checkVideoSources(catalog, map[string]map[string]any{"video": {"duration": 5}, "analyze": {"duration": "5"}}); err != nil {
		t.Fatalf("matching target duration overrides rejected: %v", err)
	}
	previous := g.Nodes[2].Inputs
	for _, clips := range [][]Input{
		nil,
		{{Arg: "reference_videos", From: "slot:other"}},
		{previous[0], previous[0]},
		{previous[0], {Arg: "last_frame", From: "slot:product"}},
	} {
		g.Nodes[2].Inputs = append(slices.Clone(clips), previous[1:]...)
		if err := g.checkVideoSources(catalog, nil); err != agent.ErrVideoSourceOrder {
			t.Fatalf("accepted mismatched source %v: %v", clips, err)
		}
	}
	g.Nodes[2].Inputs = previous
	catalog[0].MaxRefs = 3
	if err := g.checkVideoSources(catalog, nil); err == nil {
		t.Fatal("accepted too many images")
	}
	catalog[0].MaxRefs = 4
	wires := g.Nodes[2].Inputs
	wires[3], wires[4] = wires[4], wires[3]
	if err := g.checkVideoSources(catalog, nil); err != agent.ErrVideoSourceOrder {
		t.Fatalf("reordered wires should fail preflight: %v", err)
	}
}

func TestViralPackBindsActualViewsAndPreflightsMaximum(t *testing.T) {
	spec := Node{Ref: "video", Tool: "generate_video", Args: map[string]any{"model": "test", "reference_roles": "product,product,presenter,supporting"},
		Inputs: []Input{
			{Arg: "reference_images", From: "slot:front", Multi: true},
			{Arg: "reference_images", From: "slot:back", Multi: true},
			{Arg: "reference_images", From: "node:lead", Multi: true},
			{Arg: "reference_images", From: "node:guest", Multi: true},
		}}
	g := Graph{Nodes: []Node{
		{Ref: "lead", Tool: "talent_pack", Args: map[string]any{"max_views": 3}},
		{Ref: "guest", Tool: "talent_pack", Args: map[string]any{"max_views": 1}}, spec,
	}}
	catalog := []rustai.ModelInfo{{Code: "test", Modality: "video", MaxReferenceVideos: 1, MaxRefs: 5}}
	if g.checkVideoSources(catalog, nil) == nil {
		t.Fatal("underestimated worst-case talent pack")
	}
	if err := g.checkVideoSources(catalog, map[string]map[string]any{
		"lead": {"max_views": " 2 "}, "guest": {"max_views": "1"},
	}); err != nil {
		t.Fatalf("five references including a two-view lead should fit: %v", err)
	}
	if err := g.checkVideoSources(catalog, map[string]map[string]any{
		"lead": {"max_views": "1"}, "guest": {"max_views": "2"},
	}); err != agent.ErrVideoSourceOrder {
		t.Fatalf("supporting actor must stay single-view: %v", err)
	}
	catalog[0].MaxRefs = 6
	if err := g.checkVideoSources(catalog, nil); err != nil {
		t.Fatal(err)
	}
	bindings := map[string][]Value{"front": {{URL: "a"}}, "back": {{URL: "b"}}}
	done := map[string]*Step{
		"lead":  {Tool: "talent_pack", Outputs: []Value{{URL: "face"}, {URL: "source"}}},
		"guest": {Tool: "talent_pack", Outputs: []Value{{URL: "guest"}}},
	}
	args, refs, _, err := buildArgs(&spec, bindings, done, nil)
	if err != nil || len(refs) != 5 || args["reference_roles"] != "product,product,presenter,presenter,supporting" || refs[4].URL != "guest" {
		t.Fatalf("unexpected binding %+v %+v %v", args, refs, err)
	}
	done["lead"].Outputs = done["lead"].Outputs[:1]
	args, _, _, err = buildArgs(&spec, bindings, done, nil)
	if err != nil || args["reference_roles"] != "product,product,presenter,supporting" {
		t.Fatalf("unexpected single-view binding %+v %v", args, err)
	}
}

func TestViralBlankRolesKeepUnlabelledTalentPack(t *testing.T) {
	spec := Node{Ref: "video", Tool: "generate_video", Args: map[string]any{"reference_roles": " \t "},
		Inputs: []Input{
			{Arg: "reference_images", From: "slot:item", Multi: true},
			{Arg: "reference_images", From: "node:lead", Multi: true},
		}}
	g := Graph{Nodes: []Node{{Ref: "lead", Tool: "talent_pack"}, spec}}
	if err := g.checkVideoSources(nil, nil); err != nil {
		t.Fatalf("preflight rejected a blank role list: %v", err)
	}
	bindings := map[string][]Value{"item": {{URL: "product"}}}
	done := map[string]*Step{"lead": {Tool: "talent_pack", Outputs: []Value{{URL: "front"}, {URL: "side"}}}}
	args, refs, _, err := buildArgs(&spec, bindings, done, nil)
	if err != nil || len(refs) != 3 || len(args["reference_images"].([]string)) != 3 {
		t.Fatalf("blank roles should preserve the legacy multi-view binding: %v %v %v", args, refs, err)
	}
}
