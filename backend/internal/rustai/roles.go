package rustai

import (
	"slices"
	"sort"
)

// HasRole reports whether a catalog entry is preferred for a role.
func (m ModelInfo) HasRole(role string) bool { return slices.Contains(m.Roles, role) }

// WithRole lists the usable models of a role, best first: catalog order for
// gateways that publish roles, the tested ranking for legacy catalogs.
func WithRole(models []ModelInfo, role string) []ModelInfo {
	var out []ModelInfo
	for _, m := range models {
		if m.HasRole(role) && !m.Deprecated && m.MediaTool == "" {
			out = append(out, m)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return legacyRank(role, out[i].Code) < legacyRank(role, out[j].Code) })
	return out
}

// RoleCodes is WithRole as model codes, optionally limited to one modality.
func RoleCodes(models []ModelInfo, role, modality string) []string {
	var out []string
	for _, m := range WithRole(models, role) {
		if modality == "" || m.Modality == modality {
			out = append(out, m.Code)
		}
	}
	return out
}

// Siblings lists other routes of the same model (same family and modality).
func Siblings(models []ModelInfo, code string) []string {
	var self *ModelInfo
	for i := range models {
		if models[i].Code == code {
			self = &models[i]
			break
		}
	}
	if self == nil || self.Family == "" {
		return nil
	}
	var out []string
	for _, m := range models {
		if m.Code != code && m.Family == self.Family && m.Modality == self.Modality && !m.Deprecated && m.MediaTool == "" {
			out = append(out, m.Code)
		}
	}
	return out
}

func capabilitiesFromList(modality string, list []string, maxRefs int) []string {
	var out []string
	add := func(c ...string) {
		for _, v := range c {
			if !slices.Contains(out, v) {
				out = append(out, v)
			}
		}
	}
	switch modality {
	case "text":
		add("llm_chat", "llm_structured", "prompt_expand")
	case "vision":
		add("vision", "llm_chat", "image_describer", "qa")
	case "image":
		add("image_gen")
		if maxRefs > 1 {
			add("multi_ref")
		}
	case "video":
		add("video_gen")
	case "audio":
		add("audio_gen")
	}
	for _, c := range list {
		switch c {
		case "generate":
			add("t2i")
		case "edit":
			add("i2i", "edit")
		case "reference":
			if modality == "image" {
				add("multi_ref")
			}
		case "vision":
			add("vision", "image_describer", "qa")
		default:
			add(c)
		}
	}
	if modality == "audio" && len(out) == 1 {
		add("tts", "speech")
	}
	return out
}
