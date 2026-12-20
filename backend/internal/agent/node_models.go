package agent

import (
	"context"
	"encoding/json"
	"slices"

	"creator-backend/internal/rustai"
)

// A tool may make more than one model call. Keep the actual argument name
// so the same selection is used when preparing a graph and inspecting BM.
type ModelCall struct {
	Tool        string `json:"tool"`
	Field       string `json:"field"`
	Role        string `json:"role"`
	Model       string `json:"model"`
	Source      string `json:"source"`
	Unavailable bool   `json:"unavailable,omitempty"`
}

type modelSettings struct {
	Models map[string]string         `json:"models"`
	Nodes  map[string]map[string]any `json:"nodes"`
}

func (e *Engine) ModelCalls(ctx context.Context, uid int64, catalog []rustai.ModelInfo, blocked map[string]bool) ([]ModelCall, error) {
	var personal, platform modelSettings
	if e.DB != nil {
		rows, err := e.DB.QueryContext(ctx, "SELECT scope_user_id, config_json FROM ai_creation_defaults WHERE scope_user_id IN (0,?)", uid)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var scope int64
			var raw []byte
			if err := rows.Scan(&scope, &raw); err != nil {
				return nil, err
			}
			to := &personal
			if scope == 0 {
				to = &platform
			}
			if err := json.Unmarshal(raw, to); err != nil {
				return nil, err
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return e.resolveCalls(catalog, blocked, personal, platform), nil
}

func supportsModelRole(m rustai.ModelInfo, role string) bool {
	switch role {
	case "agent":
		return m.Modality == "text" && slices.Contains(m.Capabilities, "tools")
	case "vision":
		return m.Modality == "vision" || (m.Modality == "text" && (m.SupportsVision || slices.Contains(m.Capabilities, "vision")))
	default:
		return m.Modality == role
	}
}

func (e *Engine) resolveCalls(catalog []rustai.ModelInfo, blocked map[string]bool, personal, platform modelSettings) []ModelCall {
	var calls []ModelCall
	add := func(tool, field, role string, prefer []string) {
		match := func(model string) (string, bool) {
			for _, m := range catalog {
				if m.Deprecated || m.MediaTool != "" || m.PriceSource == "public" {
					continue
				}
				if !supportsModelRole(m, role) {
					continue
				}
				if (isConcreteModel(model) && (model == m.Code || model == m.ID)) || (!isConcreteModel(model) && m.IsDefault && m.Modality == role) {
					return m.Code, !blocked[m.Modality+":"+m.ID]
				}
			}
			return model, false
		}
		call := ModelCall{Tool: tool, Field: field, Role: role}
		for _, s := range []struct{ value, source string }{
			{strArg(personal.Nodes[tool], field), "personal_node"}, {personal.Models[role], "personal"},
			{strArg(platform.Nodes[tool], field), "node"}, {platform.Models[role], "platform"},
		} {
			if !isConcreteModel(s.value) {
				continue
			}
			if code, ok := match(s.value); ok {
				call.Model, call.Source = code, s.source
				calls = append(calls, call)
				return
			}
		}
		key := e.cfgModel(role)
		if role == "agent" {
			key = DefaultPlanner(catalog, e.cfgModel("text"))
		}
		call.Source = "engine"
		if role == "image" && e.RustAI.HasImagePolicy() {
			prefer = nil
		}
		for _, candidate := range prefer {
			if _, ok := match(candidate); ok {
				key = candidate
				call.Source = "preferred"
				break
			}
		}
		code, ok := match(key)
		call.Model = code
		if !isConcreteModel(code) {
			call.Model = ""
			call.Source = "dynamic"
		} else {
			call.Unavailable = !ok
		}
		calls = append(calls, call)
	}
	add("agent", "agent_model", "agent", nil)
	add("generate_image", "model", "image", nil)
	add("edit_image", "model", "image", liveEditLines(catalog))
	add("reference_transfer", "model", "image", rustai.RoleCodes(catalog, "transfer", "image"))
	add("split_layers", "model", "image", liveEditLines(catalog))
	add("generate_video", "model", "video", nil)
	add("analyze_image", "model", "vision", nil)
	add("generate_text", "model", "text", nil)
	add("enhance_prompt", "model", "text", nil)
	for _, tool := range []string{"storyboard", "detail_page", "compose_document"} {
		add(tool, "model", "image", nil)
		add(tool, "text_model", "text", nil)
		if tool != "storyboard" {
			add(tool, "text_model", "vision", nil)
		}
	}
	for _, tool := range []string{"rank_candidates", "talent_pack", "qa_check", "reference_transfer", "split_layers", "edit_image"} {
		add(tool, "qa_model", "vision", rustai.RoleCodes(catalog, "qa", ""))
	}
	return calls
}

// UsesMediaRoute is shared by the flow quote, persisted price cap and execution.
func UsesMediaRoute(tool string, args map[string]any) bool { return mediaID(tool, args) != "" }

// Only pin a user's or administrator's concrete choice. Dynamic engines keep
// their original fallback and retry semantics. Explicit choices always win.
// Wired image inputs do not exist in args until the graph is running.
func ApplyNodeModels(calls []ModelCall, tool string, args map[string]any, wiredImages bool) {
	if args == nil || mediaID(tool, args) != "" {
		return
	}
	for _, c := range calls {
		if c.Tool != tool || c.Unavailable || isConcreteModel(strArg(args, c.Field)) {
			continue
		}
		switch c.Source {
		case "personal_node", "personal", "node", "platform":
		default:
			continue
		}
		if c.Field == "text_model" && (tool == "detail_page" || tool == "compose_document") && (c.Role == "vision") != (wiredImages || hasPlanRefs(args)) {
			continue
		}
		// Even an empty models list explicitly requests the engine recommendation.
		if _, explicit := args["models"]; tool == "reference_transfer" && c.Field == "model" && explicit {
			continue
		}
		args[c.Field] = c.Model
	}
}
