package agent

import (
	"context"
	"creator-backend/internal/mediatools"
	"creator-backend/internal/rustai"
	"testing"
)

func TestPresetRoutesBeforeGenericDefaults(t *testing.T) {
	for _, tc := range []struct{ app, mode, id, option, value string }{
		{"remove_watermark", "remove_object", "watermark", "position", "auto"},
		{"batch_upscale", "upscale", "upscale", "strength", "natural"},
		{"batch_cutout", "remove_bg", "cutout", "edge", "natural"},
	} {
		args := map[string]any{"market_app": tc.app, "mode": tc.mode, "model": "", "resolution": "2K", "market_fields": map[string]any{tc.option: tc.value}}
		calls := []ModelCall{{Tool: "edit_image", Field: "model", Source: "platform", Model: "generic"}}
		ApplyNodeModels(calls, "edit_image", args, false)
		if got := mediaID("edit_image", args); got != tc.id {
			t.Fatalf("%s routed to %s", tc.app, got)
		}
		m := rustai.ModelInfo{ID: "special", Code: "tool-" + tc.id, Modality: "image", MediaTool: tc.id, EstimatedUSD: .015}
		for _, r := range mediatools.Defaults() {
			if r.ID == tc.id {
				m.ID = r.Primary
			}
		}
		e := &Engine{}
		p, err := e.MediaPlan(context.Background(), "edit_image", args, []rustai.ModelInfo{m})
		if err != nil || p == nil || p.Candidates[0].Code != m.Code || p.USD != .015 {
			t.Fatal(tc, p, err)
		}
		args["_media_quote_micro"] = float64(10000)
		if _, err = e.MediaPlan(context.Background(), "edit_image", args, []rustai.ModelInfo{m}); err == nil {
			t.Fatal("accepted price above quote")
		}
		delete(args, "_media_quote_micro")
		args["model"] = "manual"
		if UsesMediaRoute("edit_image", args) {
			t.Fatal("explicit model overridden")
		}
		args["model"] = ""
		args["market_fields"] = map[string]any{tc.option: "custom"}
		ApplyNodeModels(calls, "edit_image", args, false)
		if args["model"] != "generic" {
			t.Fatal("ignoring advanced instructions")
		}
	}
}
