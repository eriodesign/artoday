package agent

import (
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
)

func TestAppModelOrderAndEligibility(t *testing.T) {
	engine := &Engine{Cfg: &config.Config{RustAIImageModel: "img-default"}}
	var catalog []rustai.ModelInfo
	for _, code := range []string{"mine", "my-image", "node", "platform", "img-default"} {
		catalog = append(catalog, rustai.ModelInfo{ID: code, Code: code, Modality: "image"})
	}
	personal := modelSettings{Nodes: map[string]map[string]any{"generate_image": {"model": "mine"}}, Models: map[string]string{"image": "my-image"}}
	platform := modelSettings{Nodes: map[string]map[string]any{"generate_image": {"model": "node"}}, Models: map[string]string{"image": "platform"}}
	blocked := map[string]bool{}
	check := func(model, source string) {
		t.Helper()
		calls := engine.resolveCalls(catalog, blocked, personal, platform)
		for _, c := range calls {
			if c.Tool == "generate_image" {
				if c.Model != model || c.Source != source || c.Unavailable {
					t.Fatalf("wanted %q (%s), got %#v", model, source, c)
				}
				return
			}
		}
		t.Fatal("generate_image missing")
	}
	check("mine", "personal_node")
	blocked["image:mine"] = true
	check("my-image", "personal")
	catalog[1].PriceSource = "public"
	check("node", "node")
	catalog[2].Deprecated = true
	check("platform", "platform")
	catalog[3].MediaTool = "cutout"
	check("img-default", "engine")
}

func TestModelSelectionPreservesExplicitAndDynamicCalls(t *testing.T) {
	calls := []ModelCall{
		{Tool: "edit_image", Field: "model", Model: "selected", Source: "node"},
		{Tool: "reference_transfer", Field: "model", Model: "selected", Source: "node"},
		{Tool: "generate_video", Field: "model", Model: "engine-video", Source: "engine"},
		{Tool: "generate_image", Field: "model", Model: "offline", Source: "platform", Unavailable: true},
	}
	for _, tc := range []struct {
		tool string
		args map[string]any
		want string
	}{
		{"edit_image", map[string]any{"market_app": "product_retouch", "model": "auto"}, "selected"},
		{"edit_image", map[string]any{"model": "explicit"}, "explicit"},
		{"edit_image", map[string]any{"media_tool": "erase"}, ""},
		{"reference_transfer", map[string]any{"models": []string{"explicit"}}, ""},
		{"reference_transfer", map[string]any{"models": []string{}}, ""},
		{"reference_transfer", map[string]any{}, "selected"},
		{"generate_video", map[string]any{}, ""},
		{"generate_image", map[string]any{}, ""},
	} {
		ApplyNodeModels(calls, tc.tool, tc.args, false)
		if got := strArg(tc.args, "model"); got != tc.want {
			t.Errorf("%s %v, wanted %q", tc.tool, tc.args, tc.want)
		}
	}
}

func TestPlanDefaultsFollowWiredInputs(t *testing.T) {
	catalog := []rustai.ModelInfo{
		{Modality: "text", ID: "abc", Code: "words"},
		{Modality: "text", ID: "def", Code: "seeing", SupportsVision: true},
	}
	calls := (&Engine{}).resolveCalls(catalog, nil, modelSettings{}, modelSettings{Models: map[string]string{"text": "abc", "vision": "seeing"}})
	for _, tool := range []string{"compose_document", "detail_page"} {
		for _, tc := range []struct {
			args  map[string]any
			wired bool
			want  string
		}{
			{map[string]any{}, false, "words"},
			{map[string]any{}, true, "seeing"},
			{map[string]any{"reference_images": []string{"photo"}}, false, "seeing"},
			{map[string]any{"text_model": "custom"}, true, "custom"},
		} {
			ApplyNodeModels(calls, tool, tc.args, tc.wired)
			if tc.args["text_model"] != tc.want {
				t.Errorf("%s %v, wanted %q", tool, tc.args, tc.want)
			}
		}
	}
}

func TestAppVisionPlanningQuote(t *testing.T) {
	e := &Engine{Cfg: &config.Config{}}
	catalog := []rustai.ModelInfo{
		{Code: "image", Modality: "image", IsDefault: true, EstimatedUSD: 0.10},
		{Code: "text", Modality: "text", IsDefault: true, EstimatedUSD: 0.02},
		{Code: "vl", Modality: "text", SupportsVision: true, EstimatedUSD: 0.04},
		{Code: "vision", Modality: "vision", IsDefault: true, EstimatedUSD: 0.05},
	}
	for _, tc := range []struct {
		tool string
		args map[string]any
		want float64
	}{
		{"analyze_image", map[string]any{"model": "vl"}, 0.04},
		{"detail_page", map[string]any{"screens": 3, "reference_images": []string{"photo"}}, 0.35},
		{"compose_document", map[string]any{"with_images": false, "reference_images": []string{"photo"}}, 0.05},
		{"compose_document", map[string]any{"with_images": false}, 0.02},
	} {
		got := e.EstimateWithCatalog(nil, tc.tool, tc.args, catalog)
		if got-tc.want > 1e-8 || tc.want-got > 1e-8 {
			t.Errorf("%s %v quote %g, wanted %g", tc.tool, tc.args, got, tc.want)
		}
	}
}
