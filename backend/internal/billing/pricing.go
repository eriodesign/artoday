package billing

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"

	"creator-backend/internal/rustai"
)

// Pricing is immutable once published. A more specific rule replaces its parent.
type Pricing struct {
	Revision  int64              `json:"revision"`
	FX        float64            `json:"fx"`
	Base      float64            `json:"base"`
	Overrides map[string]float64 `json:"overrides"`
	Aliases   map[string]string  `json:"aliases,omitempty"`
}

func ValidFactor(f float64) bool {
	return f >= 0.01 && f <= 100 && math.Abs(f*1000-math.Round(f*1000)) < 1e-7
}

func (s *Service) Prices(ctx context.Context, revision int64) (Pricing, error) {
	if !s.Enabled() || s.DB == nil {
		return Pricing{Base: 1}, nil
	}
	q := "SELECT revision,settings FROM ai_credit_pricing WHERE (?=0 OR revision=?) ORDER BY revision DESC LIMIT 1"
	var raw []byte
	var p Pricing
	var id int64
	err := s.DB.QueryRowContext(ctx, q, revision, revision).Scan(&id, &raw)
	if err != nil || json.Unmarshal(raw, &p) != nil || !ValidFactor(p.Base) {
		return Pricing{}, errors.New("积分定价暂不可用，请稍后重试")
	}
	if p.FX == 0 {
		p.FX = 7
	}
	p.Revision = id
	return p, nil
}

// Resolve both exact channel codes and the model ID / automatic aliases used by old clients.
func (p *Pricing) Index(models []rustai.ModelInfo) {
	p.Aliases = map[string]string{}
	for _, m := range models {
		if m.Code == "" {
			continue
		}
		p.Aliases[m.Modality+":"+m.Code] = m.Code
		id := m.Modality + ":" + m.ID
		if _, ok := p.Aliases[id]; !ok {
			p.Aliases[id] = m.Code
		}
		if m.IsDefault {
			p.Aliases[m.Modality+":auto"] = m.Code
		}
	}
}
func (p Pricing) Factor(role, model, route string) float64 {
	if route != "" {
		if v := p.Overrides["route:"+route]; v > 0 {
			return v
		}
	}
	model = strings.TrimSpace(model)
	if model == "" || strings.HasSuffix(model, "/default") {
		model = "auto"
	}
	if code := p.Aliases[role+":"+model]; code != "" {
		model = code
	}
	if v := p.Overrides["model:"+model]; v > 0 {
		return v
	}
	if v := p.Overrides["type:"+role]; v > 0 {
		return v
	}
	if p.Base > 0 {
		return p.Base
	}
	return 1
}

// RetailModel copies the tier maps to preserve cost prices in the admin view and the shared SuanXi catalog.
func (p Pricing) RetailModel(m rustai.ModelInfo) rustai.ModelInfo {
	f := p.Factor(m.Modality, m.Code, "")
	scale := func(src map[string]float64) map[string]float64 {
		if src == nil {
			return nil
		}
		dst := make(map[string]float64, len(src))
		for k, v := range src {
			dst[k] = v * f
		}
		return dst
	}
	if m.EstimatedUSD <= 0 && len(m.Pricing.PerImage) == 0 && len(m.Pricing.PerSecond) == 0 {
		// Use the same fallback as the tool reservation when a token model
		// has no per-request estimate.
		m.EstimatedUSD = map[string]float64{"text": .01, "vision": .01, "video": .98, "image": .045, "audio": .09}[m.Modality]
	}
	m.EstimatedUSD *= f
	m.Pricing.Input *= f
	m.Pricing.Output *= f
	m.Pricing.PerRef *= f
	m.Pricing.Per1KChars *= f
	m.Pricing.PerSecondFlat *= f
	m.Pricing.PerImage = scale(m.Pricing.PerImage)
	m.Pricing.PerSecond = scale(m.Pricing.PerSecond)
	m.Pricing.ReferenceSecond = scale(m.Pricing.ReferenceSecond)
	return m
}
