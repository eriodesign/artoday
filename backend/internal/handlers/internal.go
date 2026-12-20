package handlers

import (
	"net/http"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// nullID is a nullable id column value (0 → NULL).
func nullID(id pubid.ID) any {
	if id <= 0 {
		return nil
	}
	return id.Int64()
}

func (a *App) checkWorkerToken(r *http.Request) bool {
	if a.Cfg.WorkerCallbackToken == "" && a.Cfg.AppDebug {
		return true
	}
	return r.Header.Get("X-Worker-Token") == a.Cfg.WorkerCallbackToken
}

func (a *App) InternalNodeDone(w http.ResponseWriter, r *http.Request) {
	if !a.checkWorkerToken(r) {
		httpx.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	var body struct {
		RunID     pubid.ID       `json:"run_id"`
		NodeKey   string         `json:"node_key"`
		Status    string         `json:"status"`
		Output    map[string]any `json:"output"`
		ErrorText string         `json:"error_text"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	_ = a.Executor.OnNodeDone(r.Context(), body.RunID.Int64(), body.NodeKey, body.Status, body.Output, body.ErrorText)
	httpx.OK(w, map[string]any{"ok": true})
}

func (a *App) InternalNodeProgress(w http.ResponseWriter, r *http.Request) {
	if !a.checkWorkerToken(r) {
		httpx.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	var body struct {
		RunID       pubid.ID `json:"run_id"`
		NodeKey     string   `json:"node_key"`
		PartialText string   `json:"partial_text"`
	}
	_ = httpx.ReadJSON(r, &body)
	a.Executor.OnNodeProgress(body.RunID.Int64(), body.NodeKey, body.PartialText)
	httpx.OK(w, map[string]any{"ok": true})
}

func (a *App) InternalUploadB64(w http.ResponseWriter, r *http.Request) {
	if !a.checkWorkerToken(r) {
		httpx.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	var body struct {
		Base64    string   `json:"base64"`
		Ext       string   `json:"ext"`
		UserID    pubid.ID `json:"user_id"`
		ProjectID pubid.ID `json:"project_id"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil || body.Base64 == "" {
		httpx.Error(w, "missing_base64", http.StatusBadRequest)
		return
	}
	sf, err := a.Storage.SaveBase64(body.Base64, body.Ext, "generated")
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	var pid any
	if body.ProjectID > 0 {
		pid = body.ProjectID.Int64()
	}
	uid := body.UserID.Int64()
	if uid <= 0 {
		uid = 1
	}
	res, _ := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_assets (user_id, project_id, type, source, filename, mime_type, file_size, width, height, url)
		 VALUES (?, ?, ?, 'ai_generated', ?, ?, ?, ?, ?, ?)`,
		uid, pid, sf.AssetType, sf.Filename, sf.MimeType, sf.FileSize, sf.Width, sf.Height, sf.URL,
	)
	aid, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"asset_id": pubid.Of(aid), "url": sf.URL, "width": sf.Width, "height": sf.Height})
}

func (a *App) InternalProviderCall(w http.ResponseWriter, r *http.Request) {
	if !a.checkWorkerToken(r) {
		httpx.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	var body struct {
		UserID      pubid.ID `json:"user_id"`
		RunID       pubid.ID `json:"run_id"`
		NodeRunID   pubid.ID `json:"node_run_id"`
		Provider    string   `json:"provider"`
		Model       string   `json:"model"`
		Capability  string   `json:"capability"`
		Status      string   `json:"status"`
		LatencyMS   int      `json:"latency_ms"`
		CreditsUsed *float64 `json:"credits_used"`
		ErrorText   *string  `json:"error_text"`
	}
	_ = httpx.ReadJSON(r, &body)
	if body.Status != "failed" {
		body.Status = "success"
	}
	_, _ = a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_provider_calls (user_id, run_id, node_run_id, provider, model, capability, status, latency_ms, credits_used, error_text)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		nullID(body.UserID), nullID(body.RunID), nullID(body.NodeRunID), body.Provider, body.Model, body.Capability, body.Status, body.LatencyMS, body.CreditsUsed, body.ErrorText,
	)
	httpx.OK(w, map[string]any{"ok": true})
}
