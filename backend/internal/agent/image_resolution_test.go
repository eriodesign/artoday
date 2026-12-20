package agent

import (
	"strings"
	"testing"

	"creator-backend/internal/rustai"
)

func TestFixedImageTierForFormAndCanvas(t *testing.T) {
	const code = "sx-gpt-image-2.6-economy"
	catalog := []rustai.ModelInfo{
		{Modality: "image", Code: "other-line", ID: "gpt-image-2.6-economy", Pricing: rustai.Pricing{PerImage: map[string]float64{"2k": .02}}},
		{Modality: "image", Code: code, ID: "gpt-image-2.6-economy", Pricing: rustai.Pricing{PerImage: map[string]float64{"1k": .006286, "2k": 0}}},
		{Modality: "image", Code: "standard", IsDefault: true, MaxRefs: 2, Pricing: rustai.Pricing{PerImage: map[string]float64{"2k": .015, "4k": .02}}},
	}
	for _, tool := range []string{"edit_image", "generate_image"} {
		args := map[string]any{"model": code, "resolution": "2K"}
		if err := FitImageNode(catalog, tool, args, false, 1); err == nil || !strings.Contains(err.Error(), "1K") || args["model"] != code {
			t.Fatalf("manual selection must be rejected before billing: %v %v", args, err)
		}
		if err := FitImageNode(catalog, tool, args, true, 3); err == nil {
			t.Fatal("too many references for alternate")
		}
		if err := FitImageNode(catalog, tool, args, true, 1); err != nil || args["model"] != "standard" || args["resolution"] != "2K" {
			t.Fatalf("automatic selection must preserve the tier: %v %v", args, err)
		}
		args["model"], args["resolution"] = code, "1k"
		if err := FitImageNode(catalog, tool, args, false, 1); err != nil {
			t.Fatal(err)
		}
	}
	if v, err := renderSize(catalog, code, code, "2K", false); err != nil || v != "1K" {
		t.Fatal(v, err)
	}
	if _, err := renderSize(catalog, code, code, "2K", true); err == nil {
		t.Fatal("silently downgraded explicit resolution")
	}
	if v, err := renderSize(nil, "unknown", "unknown", "2K", true); err != nil || v != "2K" {
		t.Fatal(v, err)
	}
}

func TestAutomaticImageTier(t *testing.T) {
	for _, code := range []string{"sx-muse-image", "anima-v1"} {
		args := map[string]any{"model": code, "resolution": "2K", "aspect_ratio": "3:4"}
		if err := FitImageNode(nil, "edit_image", args, false, 0); err != nil || args["resolution"] != "auto" || args["aspect_ratio"] != "3:4" {
			t.Fatalf("old graph: %v, %v", args, err)
		}
		if size, err := renderSize(nil, code, code, "2K", false); err != nil || size != "auto" {
			t.Fatalf("preference reapplied: %s %v", size, err)
		}
	}
}
