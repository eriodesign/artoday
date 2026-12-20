package agent

import (
	"slices"

	"creator-backend/internal/rustai"
)

// textVideoModel picks a model that can render without a first frame. Image-to-video
// endpoints (the WaveSpeed lines, and the engine default that maps to one) fail at once
// when asked without a first frame. Seen 2026-12-15 with wavespeed-video-wan26-flash.
// models is the catalog for the request's key (the shared cache holds only the env key's).
func (e *Engine) textVideoModel(models []rustai.ModelInfo, model string) string {
	var current *rustai.ModelInfo
	for i := range models {
		m := &models[i]
		if m.Modality == "video" && (m.Code == model || m.ID == model || !isConcreteModel(model) && m.IsDefault) {
			current = m
			break
		}
	}
	if current == nil || slices.Contains(current.Capabilities, "t2v") {
		return model
	}
	// Same family first (wan → wan), then any model that renders from text.
	family, fallback := current.Family, ""
	for _, m := range models {
		if m.Modality != "video" || m.Deprecated || !slices.Contains(m.Capabilities, "t2v") {
			continue
		}
		if family != "" && m.Family == family {
			return m.Code
		}
		if fallback == "" {
			fallback = m.Code
		}
	}
	if fallback != "" {
		return fallback
	}
	return model
}
