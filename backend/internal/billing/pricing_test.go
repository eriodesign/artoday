package billing

import (
	"creator-backend/internal/rustai"
	"math"
	"testing"
)

func TestPricingPrecedence(t *testing.T) {
	p := Pricing{Base: 7, Overrides: map[string]float64{"type:image": 8, "model:line": 9.25, "route:cutout": 5}}
	m := rustai.ModelInfo{Code: "line", ID: "model-a", Modality: "image", IsDefault: true, Pricing: rustai.Pricing{PerImage: map[string]float64{"2k": .01}, PerRef: .001}}
	p.Index([]rustai.ModelInfo{m})
	for _, tc := range []struct {
		role, model, route string
		want               float64
	}{
		{"text", "auto", "", 7}, {"image", "other", "", 8}, {"image", "line", "", 9.25}, {"image", "model-a", "", 9.25}, {"image", "image/default", "", 9.25}, {"image", "line", "cutout", 5},
	} {
		if got := p.Factor(tc.role, tc.model, tc.route); got != tc.want {
			t.Fatalf("factor %+v got %v", tc, got)
		}
	}
	marked := p.RetailModel(m)
	if math.Abs(marked.Quote("2k", 0)-.0925) > 1e-8 || m.Quote("2k", 0) != .01 || m.Pricing.PerRef != .001 {
		t.Fatal("retail and procurement rates must remain separate")
	}
}
func TestPricingBounds(t *testing.T) {
	for _, n := range []float64{0, -1, 100.1, math.NaN(), math.Inf(1), .0001, 1.0009} {
		if ValidFactor(n) {
			t.Fatal(n)
		}
	}
	for _, n := range []float64{0.01, 7, 1.234, 100} {
		if !ValidFactor(n) {
			t.Fatal(n)
		}
	}
}
