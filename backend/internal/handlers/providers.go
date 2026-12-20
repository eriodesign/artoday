package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/security"
)

func (a *App) ListProviders(w http.ResponseWriter, r *http.Request) {
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, name, kind, display_name, priority, status, manifest_json
		 FROM ai_providers WHERE status != 'disabled' ORDER BY priority ASC, id ASC`)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var id int64
		var name, kind, dname, status string
		var prio int
		var manifest sql.NullString
		if rows.Scan(&id, &name, &kind, &dname, &prio, &status, &manifest) == nil {
			var mj any
			if manifest.Valid {
				_ = json.Unmarshal([]byte(manifest.String), &mj)
			}
			// Keep upstream service addresses out of client responses.
			if m, ok := mj.(map[string]any); ok && name == "ifashop_rust_ai" {
				delete(m, "base_url")
			}
			list = append(list, map[string]any{
				"id":            pubid.Of(id),
				"name":          name,
				"kind":          kind,
				"display_name":  a.providerDisplayName(name, dname),
				"priority":      prio,
				"status":        status,
				"manifest_json": mj,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) ListMyCredentials(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT c.id, c.provider_id, p.name, p.display_name, c.label, c.kind, c.status, c.last_used_at, c.created_at
		 FROM ai_provider_credentials c
		 JOIN ai_providers p ON p.id = c.provider_id
		 WHERE c.owner_id = ? AND p.name <> 'ifashop_rust_ai'
		 ORDER BY p.priority ASC, c.id DESC`, uid)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var id, pid int64
		var pname, dname, kind, status, ca string
		var label, lastUsed sql.NullString
		if rows.Scan(&id, &pid, &pname, &dname, &label, &kind, &status, &lastUsed, &ca) == nil {
			list = append(list, map[string]any{
				"id":            pubid.Of(id),
				"provider_id":   pubid.Of(pid),
				"provider_name": pname,
				"display_name":  a.providerDisplayName(pname, dname),
				"label":         db.NullStr(label),
				"kind":          kind,
				"status":        status,
				"last_used_at":  db.NullStr(lastUsed),
				"created_at":    ca,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) StoreMyCredential(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	body := httpx.ReadJSONMap(r)

	providerID := pubid.FromAny(body["provider_id"])
	if providerID <= 0 {
		if pname := strAny(body["provider_name"]); pname != "" {
			_ = a.DB.QueryRowContext(r.Context(), "SELECT id FROM ai_providers WHERE name = ?", pname).Scan(&providerID)
		}
	}
	if providerID <= 0 {
		httpx.Error(w, "invalid_provider_id", http.StatusBadRequest)
		return
	}

	var providerName string
	if err := a.DB.QueryRowContext(r.Context(), "SELECT name FROM ai_providers WHERE id=?", providerID).Scan(&providerName); err != nil {
		httpx.Error(w, "invalid_provider_id", 422)
		return
	}
	if providerName == "ifashop_rust_ai" {
		httpx.Error(w, "platform_managed_engine", http.StatusForbidden)
		return
	}
	kind := strAny(body["kind"])
	if kind == "" {
		kind = "api_key"
	}
	label := strAny(body["label"])

	var credPlain string
	switch v := body["cred"].(type) {
	case string:
		b, _ := json.Marshal(map[string]string{"api_key": strings.TrimSpace(v)})
		credPlain = string(b)
	case map[string]any:
		b, _ := json.Marshal(v)
		credPlain = string(b)
	default:
		if k := strAny(body["api_key"]); k != "" {
			b, _ := json.Marshal(map[string]string{"api_key": k})
			credPlain = string(b)
		}
	}
	if credPlain == "" {
		httpx.Error(w, "missing_credential", http.StatusBadRequest)
		return
	}

	enc, err := security.Encrypt(a.Cfg.AppKey, credPlain)
	if err != nil {
		httpx.Error(w, "encrypt_failed: "+err.Error(), http.StatusInternalServerError)
		return
	}

	res, err := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_provider_credentials (provider_id, owner_id, label, kind, cred_json_encrypted, status)
		 VALUES (?, ?, ?, ?, ?, 'active')`,
		providerID, uid, nullEmpty(label), kind, enc,
	)
	if err != nil {
		httpx.Error(w, "store_cred_failed", http.StatusInternalServerError)
		return
	}
	id, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(id)}, http.StatusCreated)
}

func (a *App) DeleteMyCredential(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	res, err := a.DB.ExecContext(r.Context(), "DELETE c FROM ai_provider_credentials c JOIN ai_providers p ON p.id=c.provider_id WHERE c.id=? AND c.owner_id=? AND p.name <> 'ifashop_rust_ai'", id, uid)
	if err != nil {
		httpx.Error(w, "delete_failed", http.StatusInternalServerError)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpx.Error(w, "credential_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, map[string]any{"deleted": true})
}

// RustAIStatus returns live connectivity, API version, model count, and platform key/balance
// state for the AI compute engine. Never exposes the engine's base URL.
func (a *App) RustAIStatus(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	uid, loggedIn := httpx.AuthedUserID(r)
	var apiKey string
	if loggedIn {
		apiKey = a.Executor.ResolveRustAIKey(ctx, uid)
	}
	hasKey := apiKey != ""

	health, hErr := a.RustAI.Health(ctx)
	var models []rustai.ModelInfo
	if loggedIn {
		models, _ = a.RustAI.ListModels(ctx, apiKey, false)
	} else {
		models, _ = a.RustAI.PublicModels(ctx)
	}

	counts := map[string]int{"text": 0, "vision": 0, "image": 0, "video": 0}
	blocks, err := a.modelBlocks(ctx)
	if err != nil {
		bmFail(w)
		return
	}
	total := 0
	for _, m := range models {
		if m.MediaTool != "" || blocks[m.Modality+":"+m.ID] {
			continue
		}
		total++
		counts[m.Modality]++
	}

	var balance *float64
	if hasKey && a.isSuperAdmin(ctx, uid) {
		if bal, err := a.RustAI.AccountBalance(ctx, apiKey); err == nil {
			v := bal.BalanceUSD
			balance = &v
		}
	}

	var providerID int64
	_ = a.DB.QueryRowContext(ctx, "SELECT id FROM ai_providers WHERE name = 'ifashop_rust_ai' LIMIT 1").Scan(&providerID)

	resp := map[string]any{
		"engine_name":     a.Cfg.EngineDisplayName,
		"provider_id":     pubid.Of(providerID),
		"online":          hErr == nil && health != nil,
		"has_api_key":     hasKey,
		"balance_usd":     balance,
		"total_models":    total,
		"modality_counts": counts,
	}
	if health != nil {
		resp["service"] = health.Service
		resp["api_version"] = health.APIVersion
		resp["latency_ms"] = health.LatencyMS
	}
	if hErr != nil {
		resp["error"] = a.RustAI.FriendlyError(hErr)
	}
	httpx.OK(w, resp)
}

// RustAIModels returns the live model catalog, optionally filtered by
// `?modality=text|vision|image|video`.
func (a *App) RustAIModels(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	uid, loggedIn := httpx.AuthedUserID(r)
	var apiKey string
	if loggedIn {
		apiKey = a.Executor.ResolveRustAIKey(ctx, uid)
	}
	refresh := r.URL.Query().Get("refresh") == "1" || r.URL.Query().Get("refresh") == "true"
	modFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("modality")))

	var models []rustai.ModelInfo
	var err error
	if loggedIn {
		models, err = a.RustAI.ListModels(ctx, apiKey, refresh)
	} else {
		models, err = a.RustAI.PublicModels(ctx)
	}
	if err != nil {
		httpx.Error(w, "engine_models_failed", http.StatusBadGateway)
		return
	}

	blocks, err := a.modelBlocks(ctx)
	if err != nil {
		bmFail(w)
		return
	}
	prices, err := a.Billing.Prices(ctx, 0)
	if err != nil {
		bmFail(w)
		return
	}
	filtered := make([]any, 0, len(models))
	for _, m := range models {
		if m.MediaTool != "" || blocks[m.Modality+":"+m.ID] {
			continue
		}
		if modFilter != "" && m.Modality != modFilter {
			continue
		}
		filtered = append(filtered, prices.RetailModel(m))
	}
	pickCap := func(capName, fallback string) string {
		for _, m := range models {
			if blocks[m.Modality+":"+m.ID] || m.Deprecated {
				continue
			}
			for _, c := range m.Capabilities {
				if c == capName {
					if m.IsDefault || m.ID == fallback {
						return m.Code
					}
				}
			}
		}
		for _, m := range models {
			if blocks[m.Modality+":"+m.ID] || m.Deprecated {
				continue
			}
			for _, c := range m.Capabilities {
				if c == capName {
					return m.Code
				}
			}
		}
		return ""
	}
	httpx.OK(w, map[string]any{
		"defaults": map[string]string{
			"agent":        agent.DefaultPlanner(models, a.Cfg.RustAITextModel),
			"image":        a.Cfg.RustAIImageModel,
			"video":        a.Cfg.RustAIVideoModel,
			"text":         a.Cfg.RustAITextModel,
			"vision":       a.Cfg.RustAIVisionModel,
			"speech":       pickCap("speech", "minimax/speech-2.8-turbo"),
			"lipsync":      pickCap("lipsync", "sync/lipsync-3"),
			"voice_clone":  pickCap("voice_clone", "minimax/voice-clone"),
			"voice_design": pickCap("voice_design", "minimax/voice-design"),
			"dubbing":      pickCap("audio_dubbing", "elevenlabs/dubbing-audio"),
		},
		"engine_name": a.Cfg.EngineDisplayName,
		"total":       len(filtered),
		"models":      filtered,
	})
}

// providerDisplayName hides the upstream vendor name of the built-in engine provider.
func (a *App) providerDisplayName(name, dbName string) string {
	if name == "ifashop_rust_ai" && a.Cfg.EngineDisplayName != "" {
		return a.Cfg.EngineDisplayName
	}
	return dbName
}

// PlatformEngineKey manages only the global engine credential. Neither the
// secret nor its ciphertext is returned to the browser.
func (a *App) PlatformEngineKey(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	uid, ok := httpx.AuthedUserID(r)
	if !ok || !a.isSuperAdmin(ctx, uid) {
		httpx.Error(w, "forbidden", 403)
		return
	}
	var enc string
	if r.Method == http.MethodPut {
		var input struct {
			Key string `json:"api_key"`
		}
		if httpx.ReadJSON(r, &input) != nil {
			httpx.Error(w, "invalid_key", 422)
			return
		}
		key := strings.TrimSpace(input.Key)
		if len(key) < 8 || len(key) > 4096 || strings.ContainsAny(key, " \n\r\t") {
			httpx.Error(w, "invalid_key", 422)
			return
		}
		// A catalog-only or expired key must not replace the working generation key.
		probe, cancel := context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
		if _, err := a.RustAI.AccountBalance(probe, key); err != nil {
			httpx.Error(w, "invalid_platform_key", 422)
			return
		}
		plain, _ := json.Marshal(map[string]string{"api_key": key})
		var err error
		enc, err = security.Encrypt(a.Cfg.AppKey, string(plain))
		if err != nil {
			httpx.Error(w, "encrypt_failed", 500)
			return
		}
	}
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		httpx.Error(w, "database_error", 500)
		return
	}
	defer tx.Rollback()
	var pid int64
	if tx.QueryRowContext(ctx, "SELECT id FROM ai_providers WHERE name='ifashop_rust_ai' FOR UPDATE").Scan(&pid) != nil {
		httpx.Error(w, "provider_not_found", 404)
		return
	}
	const where = " WHERE provider_id=? AND owner_id IS NULL AND team_id IS NULL AND kind='api_key' AND status='active'"
	var current int64
	if err = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(id),0) FROM ai_provider_credentials"+where, pid).Scan(&current); err != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	if r.Method != http.MethodGet {
		if r.Header.Get("If-Match") != engineKeyVersion(current) {
			httpx.Error(w, "credential_changed", 409)
			return
		}
		if current > 0 {
			if _, err = tx.ExecContext(ctx, "DELETE FROM ai_provider_credentials"+where, pid); err != nil {
				httpx.Error(w, "remove_failed", 500)
				return
			}
			current = 0
		}
		if enc != "" {
			res, e := tx.ExecContext(ctx, "INSERT INTO ai_provider_credentials(provider_id,label,kind,cred_json_encrypted,status) VALUES(?,'平台引擎','api_key',?,'active')", pid, enc)
			if e != nil {
				httpx.Error(w, "store_failed", 500)
				return
			}
			current, _ = res.LastInsertId()
		}
	}
	if r.Method != http.MethodGet {
		action := "设置平台密钥"
		if r.Method == http.MethodDelete {
			action = "移除平台密钥"
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO ai_bm_operations(actor_id,action,target,detail) VALUES(?,?,'SuanXi','平台引擎')", uid, action); err != nil {
			bmFail(w)
			return
		}
	}
	if tx.Commit() != nil {
		httpx.Error(w, "commit_failed", 500)
		return
	}
	if r.Method != http.MethodGet && a.Executor != nil {
		a.Executor.InvalidateRustAIKey()
	}
	httpx.OK(w, map[string]any{"configured": current > 0, "version": engineKeyVersion(current), "environment": a.Cfg.RustAIAPIKey != ""})
}

func engineKeyVersion(id int64) string {
	if id == 0 {
		return "none"
	}
	return pubid.Encode(id)
}
