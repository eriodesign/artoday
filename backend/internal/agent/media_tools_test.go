package agent

import (
	"context"
	"creator-backend/internal/rustai"
	"testing"
)

func TestMarketAutoAndExplicitSettings(t *testing.T) {
	e := &Engine{}
	args := map[string]any{"market_app": "batch_upscale", "resolution": "4K", "market_fields": map[string]any{"focusArea": "auto", "strength": "natural"}}
	m := rustai.ModelInfo{ID: "wavespeed-ai/image-upscaler", Code: "tool-upscale", MediaTool: "upscale", Modality: "image", EstimatedUSD: .01}
	for _, app := range []string{"product_main", "garment_detail", "batch_upscale", "remove_watermark", "batch_cutout"} {
		for _, tool := range []string{"generate_image", "edit_image"} {
			if got := mediaID(tool, map[string]any{"market_app": app}); got != "" {
				t.Fatalf("%s hijacked %s with %s", app, tool, got)
			}
		}
	}
	if p, err := e.MediaPlan(context.Background(), "edit_image", args, []rustai.ModelInfo{m}); p != nil || err != nil {
		t.Fatal(p, err)
	}
	args["media_tool"] = "upscale"
	p, err := e.MediaPlan(context.Background(), "edit_image", args, []rustai.ModelInfo{m})
	if err != nil || p == nil || p.Resolution != "4k" || makeBudget(p, "edit_image", args).perCall != 10000 {
		t.Fatal(p, err)
	}
	delete(args, "media_tool")
	args["model"] = "manual"
	if mediaID("edit_image", args) != "" {
		t.Fatal("explicit selection replaced")
	}
	delete(args, "model")
	args["market_fields"] = map[string]any{"strength": "soft"}
	if mediaID("edit_image", args) != "" {
		t.Fatal("custom options ignored")
	}
	args["media_tool"] = "video_upscale"
	if _, err = e.MediaPlan(context.Background(), "edit_image", args, []rustai.ModelInfo{m}); err == nil {
		t.Fatal("wrong endpoint")
	}
}

func TestMediaFallbackRequiresKnownFailure(t *testing.T) {
	ctx := context.Background()
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	for _, tc := range []struct {
		err error
		ok  bool
	}{
		{&rustai.GatewayError{Status: 404, Code: "model_not_found"}, true},
		{&rustai.GatewayError{Status: 502, Code: "generation_failed", Terminal: true}, true},
		{&rustai.GatewayError{Status: 502, Code: "generation_failed"}, false},
		{&rustai.GatewayError{Status: 502, Code: "upstream_error", Message: "content_policy_violation", Terminal: true}, false},
		{&rustai.GatewayError{Status: 502, Code: "insufficient_quota", Terminal: true}, false},
		{&rustai.GatewayError{Status: 403, Code: "permission_denied"}, false},
		{&rustai.GatewayError{Status: 502, Code: "ai_provider_error", Terminal: true}, true},
		{&rustai.GatewayError{Status: 502, Code: "ai_timeout", Terminal: true}, false},
		{&rustai.GatewayError{Status: 502, Code: "ai_provider_auth_error", Terminal: true}, false},
		{context.DeadlineExceeded, false},
	} {
		if mediaCanSwitch(ctx, tc.err) != tc.ok || mediaCanSwitch(canceled, tc.err) {
			t.Errorf("unexpected retry decision for %v", tc.err)
		}
	}
}

func TestMediaQueueCannotRaiseConfirmedPrice(t *testing.T) {
	args := map[string]any{"media_tool": "cutout", "_media_quote_micro": float64(6000)}
	m := rustai.ModelInfo{ID: "wavespeed-ai/image-background-remover", Code: "tool-cutout", MediaTool: "cutout", Modality: "image", EstimatedUSD: .006001}
	e := &Engine{}
	if _, err := e.MediaPlan(context.Background(), "edit_image", args, []rustai.ModelInfo{m}); err == nil {
		t.Fatal("accepted a higher price than confirmed")
	}
	m.EstimatedUSD = .006
	if _, err := e.MediaPlan(context.Background(), "edit_image", args, []rustai.ModelInfo{m}); err != nil {
		t.Fatal(err)
	}
}
