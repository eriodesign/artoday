package handlers

import (
	"testing"

	"creator-backend/internal/billing"
	"creator-backend/internal/mediatools"
	"creator-backend/internal/rustai"
)

func TestMediaToolUnitPrices(t *testing.T) {
	ledger := billing.New(nil)
	prices := billing.Pricing{Base: 1, Overrides: map[string]float64{"route:translate": 2}}
	route := mediatools.Route{ID: "translate", Primary: "a", Fallback: "b", Enabled: true, Resolution: "2k"}
	models := []rustai.ModelInfo{
		{Code: "a", Modality: "image", Pricing: rustai.Pricing{PerImage: map[string]float64{"2k": .02}}},
		{Code: "b", Modality: "image", Pricing: rustai.Pricing{PerImage: map[string]float64{"2k": .041}, PerRef: .01}},
	}
	u := mediaPrices(route, models, "2k", ledger, prices)
	if len(u) != 1 || u[0].Credits != 11 || u[0].USD != .11 {
		t.Fatal(u)
	}
	route.ID = "try_on"
	u = mediaPrices(route, models, "2k", ledger, prices)
	if len(u) != 3 || u[0].Credits != 7 || u[2].Credits != 9 {
		t.Fatal(u)
	}
	route = mediatools.Route{ID: "video_upscale", Native: "video_upscale", Primary: "v", Enabled: true, Resolution: "1080p"}
	models = []rustai.ModelInfo{{Code: "v", Modality: "video", MediaTool: "video_upscale", Pricing: rustai.Pricing{PerSecond: map[string]float64{"1080p": .03}, PerRef: .01}}}
	u = mediaPrices(route, models, "1080p", ledger, prices)
	if len(u) != 1 || u[0].Credits != 9 {
		t.Fatal(u)
	}
}
