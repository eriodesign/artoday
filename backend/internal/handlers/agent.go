package handlers

import (
	"net/http"

	"creator-backend/internal/agent"
	"creator-backend/internal/httpx"
)

// AgentStream streams an AG-UI 1.0 SSE session for multi-modal creative chat,
// reasoning, tool calls, human-in-the-loop approvals, and live canvas mutations.
func (a *App) AgentStream(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var req agent.StreamRequest
	if err := httpx.ReadJSON(r, &req); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	if len(req.Messages) == 0 {
		httpx.Error(w, "messages_required", http.StatusBadRequest)
		return
	}

	stream := agent.NewAGUIStream(w)
	defer stream.Close()

	a.Agent.StreamRun(r.Context(), stream, uid, &req)
}

// AgentExecuteTool executes a single tool directly over AG-UI 1.0 SSE
// (powers 1-click magic edit pills, Human-in-the-Loop approval, and param tweaks).
func (a *App) AgentExecuteTool(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var req agent.DirectToolRequest
	if err := httpx.ReadJSON(r, &req); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	if req.ToolName == "" {
		httpx.Error(w, "tool_name_required", http.StatusBadRequest)
		return
	}

	stream := agent.NewAGUIStream(w)
	defer stream.Close()

	a.Agent.StreamDirectTool(r.Context(), stream, uid, &req)
}

// AgentDetectText lists the text blocks in an image (for the 改文字 dialog).
func (a *App) AgentDetectText(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ImageURL  string `json:"image_url"`
		RemoteURL string `json:"remote_url"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil || body.ImageURL == "" {
		httpx.Error(w, "image_required", http.StatusBadRequest)
		return
	}
	items, cost, err := a.Agent.DetectText(r.Context(), httpx.UserID(r), body.ImageURL, body.RemoteURL)
	if err != nil {
		if creditErr(w, err, nil) {
			return
		}
		httpx.Error(w, err.Error(), http.StatusBadGateway)
		return
	}

	httpx.OK(w, map[string]any{"items": items, "cost_usd": cost})
}
