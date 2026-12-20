package agent

import (
	"creator-backend/internal/billing"
	"creator-backend/internal/mediatools"
)

// A composite tool is sold as one operation at its primary model's rate.
// A routed operation keeps its advertised factor even if it switches provider.
func (e *Engine) ToolFactor(p billing.Pricing, req *StreamRequest, tool string, args map[string]any, plan *mediatools.Plan) float64 {
	if plan != nil && len(plan.Candidates) > 0 {
		m := plan.Candidates[0]
		return p.Factor(m.Modality, m.Code, plan.Route.ID)
	}
	if req == nil {
		req = &StreamRequest{}
	}
	prefs := req.Preferences
	role, model := "image", strArg(args, "model")
	if e == nil {
		e = &Engine{}
	}
	switch tool {
	case "generate_video":
		role = "video"
		model = pickModel(model, prefs.VideoModel, e.cfgModel(role), "video/default")
	case "analyze_image", "analyze_video", "qa_check", "rank_candidates", "talent_pack":
		role = "vision"
		if tool != "analyze_image" && tool != "analyze_video" {
			model = strArg(args, "qa_model")
			if e.Cfg != nil && e.RustAI != nil {
				model = e.qaModel(req, args)
			}
		}
		model = pickModel(model, prefs.VisionModel, e.cfgModel(role), "vision/default")
	case "generate_text", "enhance_prompt":
		role = "text"
		model = pickModel(model, strArg(args, "text_model"), prefs.TextModel, prefs.AgentModel, e.cfgModel(role), "auto")
	case "edit_image", "reference_transfer", "split_layers":
		if e.Cfg != nil && e.RustAI != nil {
			model = e.editModel(req, args)
		}
	default:
		if (tool == "detail_page" || tool == "compose_document") && (boolArg(args, "plan_only", false) || tool == "compose_document" && !boolArg(args, "with_images", true)) {
			role = "text"
			if hasPlanRefs(args) {
				role = "vision"
			}
			model = pickModel(strArg(args, "text_model"), e.cfgModel(role), "auto")
		} else {
			model = pickModel(model, prefs.ImageModel, e.cfgModel(role), "image/default")
		}
	}
	return p.Factor(role, model, "")
}
