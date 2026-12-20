package workflow

import (
	"testing"
)

func TestResolveInputsAcrossDynamicAndLegacyNodes(t *testing.T) {
	edges := []EdgeRow{
		{SourceNodeKey: "brief_1", TargetNodeKey: "img_1", SourceHandle: "text", TargetHandle: "prompt"},
		{SourceNodeKey: "upload_1", TargetNodeKey: "img_1", SourceHandle: "image", TargetHandle: "image"},
		{SourceNodeKey: "mask_1", TargetNodeKey: "img_1", SourceHandle: "mask", TargetHandle: "mask"},
		{SourceNodeKey: "brand_1", TargetNodeKey: "img_1", SourceHandle: "brand_kit", TargetHandle: "brand"},
	}
	outputs := map[string]map[string]any{
		"brief_1":  {"text": "luxury skincare bottle on marble"},
		"upload_1": {"url": "/storage/uploads/bottle.png", "images": []string{"/storage/uploads/bottle.png"}},
		"mask_1":   {"image_url": "/storage/uploads/mask.png"},
		"brand_1":  {"brand_kit": map[string]any{"name": "Aura", "primary_color": "#6366f1"}},
	}

	in := ResolveInputs("img_1", edges, outputs)
	if in.FirstImage() != "/storage/uploads/bottle.png" {
		t.Fatalf("expected first image, got %q", in.FirstImage())
	}
	if in.FirstMask() != "/storage/uploads/mask.png" {
		t.Fatalf("expected first mask, got %q", in.FirstMask())
	}
	combined := in.CombinedPrompt("cinematic lighting")
	if combined == "" || len(in.Texts) == 0 {
		t.Fatalf("expected combined prompt, got %q", combined)
	}
}

func TestCycleDetectionAndAncestors(t *testing.T) {
	selected := map[string]bool{"a": true, "b": true, "c": true}
	acyclic := []EdgeRow{
		{SourceNodeKey: "a", TargetNodeKey: "b"},
		{SourceNodeKey: "b", TargetNodeKey: "c"},
	}
	if err := checkAcyclic(selected, acyclic); err != nil {
		t.Fatalf("expected acyclic graph to pass: %v", err)
	}
	anc := collectAncestors("c", acyclic)
	if !anc["a"] || !anc["b"] || anc["c"] {
		t.Fatalf("unexpected ancestors: %+v", anc)
	}

	cyclic := append(acyclic, EdgeRow{SourceNodeKey: "c", TargetNodeKey: "a"})
	if err := checkAcyclic(selected, cyclic); err == nil {
		t.Fatalf("expected cycle error")
	}
}
