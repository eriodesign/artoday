package rustai

import "strings"

// Older hosted-gateway catalogs (算汐) publish neither roles nor families.
// These tables keep the preferences tested against them; catalogs that
// publish roles (the built-in gateway, newer hosted versions) ignore them.
var legacyRoles = map[string][]string{
	// Tool-calling planner (its driver passes `tools` through).
	"agent": {"argolink-text-claude-sonnet-55"},
	// In-place edits: the line that keeps unedited pixels most reliably first.
	"edit": {"wavespeed-image-nano-banana-3", "argolink-image-nano-banana-3", "argolink-image-nano-banana-pro", "wavespeed-image-nano-banana-pro"},
	// Reference transfer: best edit fidelity first.
	"transfer": {"argolink-image-nano-banana-pro", "argolink-image-gpt26-sunburst", "argolink-image-seedream-55", "argolink-image-nano-banana-3"},
	// Video understanding: tested with MP4 attachments carrying both tracks.
	"video_understanding": {"argolink-vision-gemini-38-flash"},
	// QA and analysis need reliable vision and coordinates.
	"qa": {"argolink-vision-gemini-4-neon", "argolink-vision-gemini-38-flash", "openai-vision-gpt5", "argolink-vision-gpt61-terra"},
}

var legacyLines = []string{"argolink", "wavespeed", "zhenzhen"}

// applyLegacyRoles fills roles and families for a catalog that has none.
func applyLegacyRoles(models []ModelInfo) {
	for _, m := range models {
		if len(m.Roles) > 0 || m.Family != "" {
			return
		}
	}
	for i := range models {
		m := &models[i]
		for role, codes := range legacyRoles {
			for _, c := range codes {
				if c == m.Code {
					m.Roles = append(m.Roles, role)
				}
			}
		}
		m.Family = legacyFamily(m.Code)
	}
}

func legacyRank(role, code string) int {
	for i, c := range legacyRoles[role] {
		if c == code {
			return i
		}
	}
	return len(legacyRoles[role])
}

// legacyFamily: "nano-banana-3" for wavespeed-image-nano-banana-3 and
// argolink-image-nano-banana-3; "wan" for wavespeed-video-wan26-flash and
// argolink-video-wan-3 (video lines name versions differently).
func legacyFamily(code string) string {
	for _, line := range legacyLines {
		rest, ok := strings.CutPrefix(code, line+"-")
		if !ok {
			continue
		}
		modality, name, ok := strings.Cut(rest, "-")
		if !ok {
			return ""
		}
		if modality != "video" {
			return name
		}
		end := strings.IndexFunc(name, func(r rune) bool { return r < 'a' || r > 'z' })
		if end < 0 {
			return name
		}
		return name[:end]
	}
	return ""
}

// LegacySibling guesses the other line of a legacy image route before the
// catalog has loaded.
func LegacySibling(code string) string {
	switch {
	case strings.HasPrefix(code, "wavespeed-image-"):
		return "argolink-image-" + strings.TrimPrefix(code, "wavespeed-image-")
	case strings.HasPrefix(code, "argolink-image-"):
		return "wavespeed-image-" + strings.TrimPrefix(code, "argolink-image-")
	}
	return ""
}

func inferCapabilities(modality, id, code string, maxRefs int) []string {
	lc := strings.ToLower(code)
	lid := strings.ToLower(id + " " + code)
	toolCapable := strings.HasPrefix(lc, "deepseek-official-") || strings.HasPrefix(lc, "argolink-") || strings.HasPrefix(lc, "openai-") || strings.HasPrefix(lc, "gpt-") || strings.HasPrefix(lc, "claude-")
	switch modality {
	case "audio":
		switch {
		case strings.Contains(lid, "voice-clone"):
			return []string{"audio_gen", "voice_clone"}
		case strings.Contains(lid, "voice-design"):
			return []string{"audio_gen", "voice_design"}
		case strings.Contains(lid, "dubbing"):
			return []string{"audio_gen", "audio_dubbing"}
		default:
			return []string{"audio_gen", "tts", "speech"}
		}
	case "video":
		if strings.Contains(lid, "-talking-avatar") {
			return []string{"talking_avatar"}
		}
		if SeedanceSource(code) && strings.HasSuffix(code, "-motion-control") {
			return []string{"motion_control"}
		}
		if MuseSourceVideo(code) || MuseSourceVideo(id) || SeedanceSource(code) || SeedanceSource(id) {
			if strings.Contains(lid, "-extend") {
				return []string{"video_extend"}
			}
			return []string{"video_edit"}
		}
		if strings.Contains(lid, "lipsync") {
			if strings.Contains(lid, "avatar") {
				return []string{"lipsync", "lipsync_avatar"}
			}
			return []string{"lipsync"}
		}
		if strings.Contains(lid, "dubbing") {
			return []string{"video_dubbing"}
		}
		caps := []string{"t2v", "i2v", "video_gen"}
		// An image-to-video endpoint (e.g. WaveSpeed's alibaba/wan-2.6/image-to-video-flash)
		// fails at once without a first frame: it cannot render from text.
		if strings.Contains(lid, "image-to-video") && !strings.Contains(lid, "text-to-video") {
			caps = []string{"i2v", "video_gen"}
		}
		if strings.HasPrefix(lc, "argolink-video-") || Seedance26(code) || Seedance26(id) {
			caps = append(caps, "first_last_frame")
		}
		return caps
	case "image":
		caps := []string{"t2i", "i2i", "edit", "image_gen"}
		if maxRefs == 0 || maxRefs > 1 {
			caps = append(caps, "multi_ref")
		}
		return caps
	case "vision":
		caps := []string{"vision", "llm_chat", "image_describer", "qa"}
		if toolCapable {
			caps = append(caps, "tools")
		}
		return caps
	default:
		caps := []string{"llm_chat", "llm_structured", "prompt_expand"}
		if toolCapable {
			caps = append(caps, "tools")
		}
		return caps
	}
}

// inferVideoRefCaps provides known upstream reference-video defaults when the
// gateway catalog predates explicit capability fields.
func inferVideoRefCaps(id, code string) (maxVideos, maxAudios, maxSeconds int, billRefVideo bool) {
	lid := strings.ToLower(strings.TrimSpace(id))
	lc := strings.ToLower(strings.TrimSpace(code))
	if strings.Contains(lid, "lipsync") || strings.Contains(lid, "dubbing") || strings.Contains(lid, "/") {
		return 0, 0, 0, false
	}
	switch lid {
	case "minimax-h3-v2":
		return 3, 3, 15, false
	case "seedance-2.5":
		return 10, 10, 30, true
	case "seedance-2.5-flash":
		return 5, 3, 30, true
	case "seedance-2.0", "seedance-2.0-fast", "seedance-2.0-mini":
		return 3, 3, 30, true
	case "happywan", "happywan-prime":
		return 10, 0, 30, false
	case "wan-3", "wan-3-prime", "kling-4.0", "kling-4.0-flash", "magi-2":
		return 5, 0, 30, false
	case "minimax-h3", "gemini-omni-1.2-flash":
		return 3, 0, 30, false
	}
	if strings.HasPrefix(lc, "zhenzhen-") && strings.Contains(lc, "minimax-h3") {
		return 3, 3, 15, false
	}
	return 0, 0, 0, false
}

func formatModelName(id string) string {
	parts := strings.Split(id, "/")
	name := parts[len(parts)-1]
	for _, prefix := range []string{
		"argolink-video-", "argolink-image-", "argolink-text-", "argolink-vision-",
		"wavespeed-video-", "wavespeed-image-", "zhenzhen-video-", "zhenzhen-image-", "sx-",
	} {
		if strings.HasPrefix(strings.ToLower(name), prefix) {
			name = name[len(prefix):]
			break
		}
	}
	return strings.ReplaceAll(name, "-", " ")
}

// Some Suanxi catalogs omit the image default. Resolve the same route for quoting and execution.
func ensureImageDefault(models []ModelInfo) {
	index := -1
	for i, m := range models {
		if m.Modality != "image" || m.Deprecated || m.MediaTool != "" {
			continue
		}
		if m.IsDefault {
			return
		}
		if m.Code == "nano-banana-3" {
			index = i
		}
	}
	if index >= 0 {
		models[index].IsDefault = true
	}
}

// Only the anonymous directory omits route codes. Never use an ID to choose
// between two similarly named account entries with different prices.
func publicImageID(code string) string {
	switch code {
	case "argolink-image-gpt26-sunburst":
		return "gpt-image-2.6-sunburst"
	case "argolink-image-nano-banana-3":
		return "nano-banana-3"
	}
	return code
}
