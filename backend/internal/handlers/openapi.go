package handlers

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/linkimport"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// Public API
//   - Personal keys use the ck_ prefix and 40 hex digits. Only the SHA-256 digest is stored. The secret is shown once and can be revoked.
//   - Keys are scoped to /api/v1/*. JwtAuth delegates ck_ validation to apiAuth. Browser JWTs can also call v1 for interactive testing.
//   - Enabling the API saves the graph compiled from the same form in ai_app_specs. Callers can override only the listed settings.
//   - Each terminal state sends JSON with X-Creator-Signature set to sha256=HMAC(callback secret, body). Use the SSRF-safe client and retry three times.

var webhookPolicy = linkimport.Policy{} // Tests allow loopback addresses.

const apiKeyPrefix = "ck_"

func hashAPIKey(k string) string {
	sum := sha256.Sum256([]byte(k))
	return hex.EncodeToString(sum[:])
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// Key management for signed-in users.

// ListAPIKeys: GET /api/me/api-keys
func (a *App) ListAPIKeys(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT id, name, prefix, last_used_at, revoked_at, created_at FROM ai_api_keys WHERE user_id = ? ORDER BY id DESC LIMIT 50`, uid)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id int64
		var name, prefix, ca string
		var used, revoked sql.NullString
		if rows.Scan(&id, &name, &prefix, &used, &revoked, &ca) == nil {
			out = append(out, map[string]any{"id": pubid.Of(id), "name": name, "prefix": prefix, "last_used_at": nullStrAny(used), "revoked": revoked.Valid, "created_at": ca})
		}
	}
	httpx.OK(w, out)
}

func nullStrAny(s sql.NullString) any {
	if s.Valid {
		return s.String
	}
	return nil
}

// CreateAPIKey handles POST /api/me/api-keys {name}. This is the only response containing the plaintext key.
func (a *App) CreateAPIKey(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	body := httpx.ReadJSONMap(r)
	name := truncateRunes(strings.TrimSpace(strAny(body["name"])), 80)
	if name == "" {
		name = "API 密钥"
	}
	var active int
	_ = a.DB.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM ai_api_keys WHERE user_id = ? AND revoked_at IS NULL`, uid).Scan(&active)
	if active >= 10 {
		httpx.Error(w, "最多同时有 10 个有效密钥，先作废不用的", http.StatusUnprocessableEntity, map[string]any{"error": "too_many_keys"})
		return
	}
	key := apiKeyPrefix + randomHex(20)
	prefix := key[:9]
	res, err := a.DB.ExecContext(r.Context(), `INSERT INTO ai_api_keys (user_id, name, prefix, key_hash) VALUES (?,?,?,?)`, uid, name, prefix, hashAPIKey(key))
	if err != nil {
		httpx.Error(w, "create_failed", http.StatusInternalServerError)
		return
	}
	id, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "name": name, "prefix": prefix, "key": key}, http.StatusCreated)
}

// RevokeAPIKey: DELETE /api/me/api-keys/{id}
func (a *App) RevokeAPIKey(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	res, err := a.DB.ExecContext(r.Context(), `UPDATE ai_api_keys SET revoked_at = NOW() WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, id, uid)
	if err != nil {
		httpx.Error(w, "revoke_failed", http.StatusInternalServerError)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpx.Error(w, "key_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "revoked": true})
}

func (a *App) webhookSecret(ctx context.Context, uid int64, rotate bool) (string, error) {
	var s sql.NullString
	if err := a.DB.QueryRowContext(ctx, `SELECT webhook_secret FROM users WHERE id = ?`, uid).Scan(&s); err != nil {
		return "", err
	}
	if s.Valid && s.String != "" && !rotate {
		return s.String, nil
	}
	sec := "whsec_" + randomHex(24)
	_, err := a.DB.ExecContext(ctx, `UPDATE users SET webhook_secret = ? WHERE id = ?`, sec, uid)
	return sec, err
}

// GetWebhookSecret handles GET /api/me/webhook-secret and creates a missing secret. POST /api/me/webhook-secret/rotate replaces it.
func (a *App) GetWebhookSecret(w http.ResponseWriter, r *http.Request) {
	sec, err := a.webhookSecret(r.Context(), httpx.UserID(r), false)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"secret": sec})
}

func (a *App) RotateWebhookSecret(w http.ResponseWriter, r *http.Request) {
	sec, err := a.webhookSecret(r.Context(), httpx.UserID(r), true)
	if err != nil {
		httpx.Error(w, "rotate_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"secret": sec})
}

// Application API specifications.

type specField struct {
	Name    string `json:"name"`
	Label   string `json:"label"`
	Ref     string `json:"ref"`
	Key     string `json:"key"`
	Type    string `json:"type"`
	Options []any  `json:"options,omitempty"`
}

type specSlot struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Kind     string `json:"kind"`
	Mode     string `json:"mode"`
	Required bool   `json:"required"`
	Max      int    `json:"max"`
}

type appSpec struct {
	AppID  string        `json:"app_id"`
	Title  string        `json:"title"`
	Graph  flowrun.Graph `json:"graph"`
	Fields []specField   `json:"fields"`
	Slots  []specSlot    `json:"slots"`
}

// PutAppSpec handles PUT /api/apps/{appId}/spec {title, graph, fields, slots} when the user enables API access.
func (a *App) PutAppSpec(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	appID := strings.TrimSpace(r.PathValue("appId"))
	var sp appSpec
	if err := json.NewDecoder(io.LimitReader(r.Body, 2<<20)).Decode(&sp); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	if appID == "" || len(appID) > 64 {
		httpx.Error(w, "应用标识无效或长度超限", http.StatusUnprocessableEntity)
		return
	}
	if strings.HasPrefix(appID, "tpl:shared_") || strings.HasPrefix(appID, "shared_") {
		httpx.Error(w, "他人分享的应用不支持启用开放 API", http.StatusForbidden)
		return
	}
	if key, ok := strings.CutPrefix(appID, "tpl:tpl_"); ok {
		tplID := pubid.FromAny(key)
		var one int
		if a.DB.QueryRowContext(r.Context(), `SELECT 1 FROM ai_templates WHERE id=? AND (author_id=? OR is_public=1)`, tplID, uid).Scan(&one) != nil {
			httpx.Error(w, "模板不存在或无权启用开放 API", http.StatusForbidden)
			return
		}
	}
	if err := sp.Graph.Validate(flowrun.AllowedTool); err != nil {
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity, map[string]any{"error": "invalid_graph"})
		return
	}
	refs := map[string]bool{}
	for _, n := range sp.Graph.Nodes {
		refs[n.Ref] = true
	}
	for _, f := range sp.Fields {
		if f.Name == "" || !refs[f.Ref] || f.Key == "" {
			httpx.Error(w, "参数 "+f.Name+" 指向不存在的步骤", http.StatusUnprocessableEntity, map[string]any{"error": "invalid_field"})
			return
		}
	}
	graphJSON, _ := json.Marshal(sp.Graph)
	fieldsJSON, _ := json.Marshal(sp.Fields)
	slotsJSON, _ := json.Marshal(sp.Slots)
	title := truncateRunes(strings.TrimSpace(sp.Title), 180)
	if title == "" {
		title = appID
	}
	_, err := a.DB.ExecContext(r.Context(), `INSERT INTO ai_app_specs (user_id, app_id, title, graph_json, fields_json, slots_json) VALUES (?,?,?,?,?,?)
		ON DUPLICATE KEY UPDATE title = VALUES(title), graph_json = VALUES(graph_json), fields_json = VALUES(fields_json), slots_json = VALUES(slots_json)`,
		uid, appID, title, string(graphJSON), string(fieldsJSON), string(slotsJSON))
	if err != nil {
		httpx.Error(w, "save_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"app_id": appID, "title": title, "fields": sp.Fields, "slots": sp.Slots})
}

func (a *App) loadSpec(ctx context.Context, uid int64, appID string) (*appSpec, error) {
	var title, gj string
	var fj, sj sql.NullString
	if err := a.DB.QueryRowContext(ctx, `SELECT title, graph_json, fields_json, slots_json FROM ai_app_specs WHERE user_id = ? AND app_id = ?`, uid, appID).Scan(&title, &gj, &fj, &sj); err != nil {
		return nil, err
	}
	sp := &appSpec{AppID: appID, Title: title}
	if err := json.Unmarshal([]byte(gj), &sp.Graph); err != nil {
		return nil, err
	}
	if fj.Valid {
		_ = json.Unmarshal([]byte(fj.String), &sp.Fields)
	}
	if sj.Valid {
		_ = json.Unmarshal([]byte(sj.String), &sp.Slots)
	}
	return sp, nil
}

// GetAppSpec handles GET /api/apps/{appId}/spec and returns 404 if API access is disabled.
func (a *App) GetAppSpec(w http.ResponseWriter, r *http.Request) {
	sp, err := a.loadSpec(r.Context(), httpx.UserID(r), r.PathValue("appId"))
	if err != nil {
		httpx.Error(w, "spec_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, map[string]any{"app_id": sp.AppID, "title": sp.Title, "fields": sp.Fields, "slots": sp.Slots})
}

// DeleteAppSpec handles DELETE /api/apps/{appId}/spec to disable API access.
func (a *App) DeleteAppSpec(w http.ResponseWriter, r *http.Request) {
	_, _ = a.DB.ExecContext(r.Context(), `DELETE FROM ai_app_specs WHERE user_id = ? AND app_id = ?`, httpx.UserID(r), r.PathValue("appId"))
	httpx.OK(w, map[string]any{"app_id": r.PathValue("appId"), "enabled": false})
}

// ── /api/v1 ─────────────────────────────

// apiAuth accepts a browser JWT or validates an active ck_ key and sets the user ID in context.
func (a *App) apiAuth(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if uid, ok := httpx.AuthedUserID(r); ok {
			h(w, r.WithContext(httpx.WithUserID(r.Context(), uid)))
			return
		}
		auth := strings.TrimSpace(r.Header.Get("Authorization"))
		tok := ""
		if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
			tok = strings.TrimSpace(auth[7:])
		}
		if !strings.HasPrefix(tok, apiKeyPrefix) {
			httpx.Error(w, "缺少 API 密钥：请求头带 Authorization: Bearer ck_…", http.StatusUnauthorized, map[string]any{"error": "unauthenticated"})
			return
		}
		var id, uid int64
		if err := a.DB.QueryRowContext(r.Context(), `SELECT id, user_id FROM ai_api_keys WHERE key_hash = ? AND revoked_at IS NULL`, hashAPIKey(tok)).Scan(&id, &uid); err != nil {
			httpx.Error(w, "API 密钥无效或已作废", http.StatusUnauthorized, map[string]any{"error": "invalid_api_key"})
			return
		}
		if !a.accountEnabled(r.Context(), uid) {
			httpx.Error(w, "account_disabled", 403)
			return
		}
		_, _ = a.DB.ExecContext(r.Context(), `UPDATE ai_api_keys SET last_used_at = NOW() WHERE id = ?`, id)
		h(w, r.WithContext(httpx.WithUserID(r.Context(), uid)))
	}
}

// V1ListApps handles GET /api/v1/apps and lists enabled apps with their inputs and editable parameters.
func (a *App) V1ListApps(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT app_id FROM ai_app_specs WHERE user_id = ? ORDER BY updated_at DESC`, uid)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	out := []map[string]any{}
	for _, id := range ids {
		if sp, err := a.loadSpec(r.Context(), uid, id); err == nil {
			out = append(out, map[string]any{"app_id": publicAppID(sp.AppID), "title": sp.Title, "inputs": sp.Slots, "settings": sp.Fields})
		}
	}
	httpx.OK(w, out)
}

// publicAppID omits the tpl: prefix to match the app page URL.
func publicAppID(id string) string { return strings.TrimPrefix(id, "tpl:") }

func specAppID(id string) []string {
	if strings.Contains(id, ":") {
		return []string{id}
	}
	return []string{"tpl:" + id, id}
}

type v1RunBody struct {
	Inputs   map[string]json.RawMessage `json:"inputs"`
	Settings map[string]any             `json:"settings"`
	Webhook  string                     `json:"webhook"`
	Title    string                     `json:"title"`
	MaxCost  float64                    `json:"max_cost_usd"`
}

// inputStrings accepts "url", ["url", …], [{"url": …}] or [{"text": …}].
func inputStrings(raw json.RawMessage) ([]string, error) {
	var one string
	if json.Unmarshal(raw, &one) == nil {
		return []string{one}, nil
	}
	var list []json.RawMessage
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, fmt.Errorf("要么是字符串，要么是数组")
	}
	out := make([]string, 0, len(list))
	for _, it := range list {
		var s string
		if json.Unmarshal(it, &s) == nil {
			out = append(out, s)
			continue
		}
		var o struct {
			URL  string `json:"url"`
			Text string `json:"text"`
			ID   string `json:"asset_id"`
		}
		if err := json.Unmarshal(it, &o); err != nil {
			return nil, fmt.Errorf("数组里的每一项要么是字符串，要么是 {url} / {asset_id} / {text}")
		}
		out = append(out, firstNonEmptyStr(o.URL, o.ID, o.Text))
	}
	return out, nil
}

// resolveImageInput imports HTTP(S) URLs with SSRF protection and a 300 px minimum, resolves owned assets by ID and defers /storage/ validation to run creation.
func (a *App) resolveImageInputs(ctx context.Context, uid int64, vals []string) ([]flowrun.Value, error) {
	out := make([]flowrun.Value, 0, len(vals))
	var remote []string
	idx := []int{}
	for _, v := range vals {
		v = strings.TrimSpace(v)
		switch {
		case storage.IsImageCDN(v):
			// As for /storage/ references, Create verifies exact ownership.
			out = append(out, flowrun.Value{Kind: "image", URL: v})
		case strings.HasPrefix(v, "http://") || strings.HasPrefix(v, "https://"):
			remote = append(remote, v)
			idx = append(idx, len(out))
			out = append(out, flowrun.Value{Kind: "image"})
		case strings.HasPrefix(v, "/storage/"):
			out = append(out, flowrun.Value{Kind: "image", URL: v})
		default:
			id, ok := pubid.Parse(v)
			if !ok {
				return nil, fmt.Errorf("图片要么是 http(s) 链接，要么是素材 id：%q", v)
			}
			var u string
			var w, h sql.NullInt64
			if err := a.DB.QueryRowContext(ctx, `SELECT url, width, height FROM ai_assets WHERE id = ? AND user_id = ?`, id, uid).Scan(&u, &w, &h); err != nil {
				return nil, fmt.Errorf("找不到素材 %s", v)
			}
			out = append(out, flowrun.Value{Kind: "image", URL: u, Width: int(w.Int64), Height: int(h.Int64)})
		}
	}
	for i, u := range remote {
		res, err := linkImporter.ImportImages(ctx, u, "", "", []string{u})
		if err != nil {
			return nil, fmt.Errorf("下载图片失败（%s）：%v", u, err)
		}
		saved := a.storeImported(ctx, uid, 0, res)
		if len(saved) == 0 {
			return nil, fmt.Errorf("图片保存失败：%s", u)
		}
		out[idx[i]] = flowrun.Value{Kind: "image", URL: saved[0].URL, Width: saved[0].Width, Height: saved[0].Height}
	}
	return out, nil
}

// V1CreateRun: POST /api/v1/apps/{appId}/runs
func (a *App) V1CreateRun(w http.ResponseWriter, r *http.Request) {
	if !a.flowsReady(w) {
		return
	}
	uid := httpx.UserID(r)
	ctx := r.Context()
	appID := r.PathValue("appId")
	var sp *appSpec
	var err error
	for _, id := range specAppID(appID) {
		if sp, err = a.loadSpec(ctx, uid, id); err == nil {
			break
		}
	}
	if sp == nil {
		httpx.Error(w, "这个应用还没启用 API：先在它的介绍页点「启用 API」", http.StatusNotFound, map[string]any{"error": "app_not_enabled"})
		return
	}
	var body v1RunBody
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		httpx.Error(w, "请求体不是合法的 JSON", http.StatusBadRequest, map[string]any{"error": "invalid_json"})
		return
	}
	if body.Webhook != "" {
		u, err := url.Parse(body.Webhook)
		if err != nil || webhookPolicy.CheckURL(u) != nil {
			httpx.Error(w, "回调地址只能是公网的 http(s) 地址", http.StatusUnprocessableEntity, map[string]any{"error": "invalid_webhook"})
			return
		}
	}
	bindings := map[string][]flowrun.Value{}
	for _, slot := range sp.Slots {
		raw, ok := body.Inputs[slot.Key]
		if !ok {
			if slot.Required {
				httpx.Error(w, fmt.Sprintf("缺少输入 %s（%s）", slot.Key, slot.Label), http.StatusUnprocessableEntity, map[string]any{"error": "missing_input", "input": slot.Key})
				return
			}
			continue
		}
		vals, err := inputStrings(raw)
		if err != nil {
			httpx.Error(w, "输入 "+slot.Key+" "+err.Error(), http.StatusUnprocessableEntity, map[string]any{"error": "invalid_input", "input": slot.Key})
			return
		}
		if slot.Max > 0 && len(vals) > slot.Max {
			httpx.Error(w, fmt.Sprintf("输入 %s 最多 %d 项", slot.Key, slot.Max), http.StatusUnprocessableEntity, map[string]any{"error": "too_many_inputs", "input": slot.Key})
			return
		}
		if slot.Kind == "text" {
			for _, v := range vals {
				bindings[slot.Key] = append(bindings[slot.Key], flowrun.Value{Kind: "text", Text: v})
			}
			continue
		}
		imgs, err := a.resolveImageInputs(ctx, uid, vals)
		if err != nil {
			httpx.Error(w, err.Error(), http.StatusUnprocessableEntity, map[string]any{"error": "invalid_input", "input": slot.Key})
			return
		}
		bindings[slot.Key] = imgs
	}
	for k := range body.Inputs {
		known := false
		for _, s := range sp.Slots {
			known = known || s.Key == k
		}
		if !known {
			httpx.Error(w, "没有叫 "+k+" 的输入", http.StatusUnprocessableEntity, map[string]any{"error": "unknown_input", "input": k})
			return
		}
	}
	g := sp.Graph
	for name, val := range body.Settings {
		var f *specField
		for i := range sp.Fields {
			if sp.Fields[i].Name == name {
				f = &sp.Fields[i]
			}
		}
		if f == nil {
			httpx.Error(w, "不能改参数 "+name+"（只能改 GET /api/v1/apps 里列出的 settings）", http.StatusUnprocessableEntity, map[string]any{"error": "unknown_setting", "setting": name})
			return
		}
		if len(f.Options) > 0 && !optionAllowed(f.Options, val) {
			httpx.Error(w, fmt.Sprintf("参数 %s 的值只能是 %v", name, f.Options), http.StatusUnprocessableEntity, map[string]any{"error": "invalid_setting", "setting": name})
			return
		}
		for i := range g.Nodes {
			if g.Nodes[i].Ref == f.Ref {
				if g.Nodes[i].Args == nil {
					g.Nodes[i].Args = map[string]any{}
				}
				g.Nodes[i].Args[f.Key] = val
			}
		}
	}
	title := truncateRunes(strings.TrimSpace(body.Title), 120)
	if title == "" {
		title = sp.Title
	}
	meta := map[string]any{"source": "api", "recipe_name": sp.Title}
	if strings.HasPrefix(sp.AppID, "tpl:") {
		meta["recipe_id"] = strings.TrimPrefix(sp.AppID, "tpl:")
	}
	if body.Webhook != "" {
		meta["webhook"] = body.Webhook
	}
	runID, est, err := a.Flows.Create(ctx, uid, &flowrun.CreateRequest{AppID: sp.AppID, Title: title, Graph: g, Bindings: bindings, Meta: meta, MaxCost: body.MaxCost})
	if err != nil {
		if creditErr(w, err, map[string]any{"estimate": est}) {
			return
		}
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity, map[string]any{"error": "run_rejected", "estimate": est})
		return
	}
	httpx.OK(w, map[string]any{
		"run_id": pubid.Of(runID), "status": "queued", "credits": est.Credits,
		"queue_position": a.Flows.QueuePosition(ctx, uid, runID),
		"status_url":     strings.TrimRight(a.Cfg.AppURL, "/") + "/api/v1/runs/" + pubid.Encode(runID),
	}, http.StatusCreated)
}

func optionAllowed(opts []any, v any) bool {
	for _, o := range opts {
		if fmt.Sprint(o) == fmt.Sprint(v) {
			return true
		}
	}
	return false
}

// runPublic builds the API and webhook view of a run with absolute output URLs.
func (a *App) runPublic(ctx context.Context, uid, runID int64) (map[string]any, error) {
	var app, title, status string
	var total, done, failed int
	var cost float64
	var errText sql.NullString
	var created string
	var finished sql.NullString
	if err := a.DB.QueryRowContext(ctx, `SELECT app_id, title, status, total, done_count, failed_count, cost_usd, error, created_at, finished_at FROM ai_flow_runs WHERE id = ? AND user_id = ? AND team_id IS NULL`, runID, uid).
		Scan(&app, &title, &status, &total, &done, &failed, &cost, &errText, &created, &finished); err != nil {
		return nil, err
	}
	base := strings.TrimRight(a.Cfg.AppURL, "/")
	rows, err := a.DB.QueryContext(ctx, `SELECT item_index, status, final_json, error FROM ai_flow_run_items WHERE run_id = ? ORDER BY item_index`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []map[string]any{}
	outputs := []map[string]any{}
	for rows.Next() {
		var idx int
		var st string
		var fj, ie sql.NullString
		if rows.Scan(&idx, &st, &fj, &ie) != nil {
			continue
		}
		var finals []flowrun.Value
		if fj.Valid {
			_ = json.Unmarshal([]byte(fj.String), &finals)
		}
		outs := []map[string]any{}
		for _, v := range finals {
			o := map[string]any{"kind": v.Kind}
			if v.URL != "" {
				u := v.URL
				if strings.HasPrefix(u, "/") {
					u = base + u
				}
				o["url"] = u
			}
			if v.Text != "" {
				o["text"] = v.Text
			}
			if v.Width > 0 {
				o["width"], o["height"] = v.Width, v.Height
			}
			outs = append(outs, o)
			outputs = append(outputs, map[string]any{"item": idx, "kind": o["kind"], "url": o["url"], "text": o["text"], "width": o["width"], "height": o["height"]})
		}
		items = append(items, map[string]any{"index": idx, "status": st, "outputs": outs, "error": nullStrAny(ie)})
	}
	return map[string]any{
		"run_id": pubid.Of(runID), "app_id": publicAppID(app), "title": title, "status": status,
		"total": total, "done": done, "failed": failed, "credits": roundCredits(cost * a.creditsPerUSD()),
		"error": nullStrAny(errText), "created_at": created, "finished_at": nullStrAny(finished),
		"items": items, "outputs": outputs,
	}, nil
}

func roundCredits(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }

func (a *App) creditsPerUSD() float64 {
	if a.Billing != nil && a.Billing.CreditsPerUSD() > 0 {
		return a.Billing.CreditsPerUSD()
	}
	return 100
}

// V1GetRun: GET /api/v1/runs/{id}
func (a *App) V1GetRun(w http.ResponseWriter, r *http.Request) {
	out, err := a.runPublic(r.Context(), httpx.UserID(r), httpx.PathInt64(r, "id"))
	if err != nil {
		httpx.Error(w, "not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, out)
}

// DeliverRunWebhook handles flowrun.OnRunFinished if meta contains a webhook. Store the result in meta.webhook_status.
func (a *App) DeliverRunWebhook(runID int64, status string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	var uid int64
	var meta sql.NullString
	if err := a.DB.QueryRowContext(ctx, `SELECT user_id, meta_json FROM ai_flow_runs WHERE id = ?`, runID).Scan(&uid, &meta); err != nil || !meta.Valid {
		return
	}
	var m map[string]any
	if json.Unmarshal([]byte(meta.String), &m) != nil {
		return
	}
	hook, _ := m["webhook"].(string)
	if hook == "" {
		return
	}
	payload, err := a.runPublic(ctx, uid, runID)
	if err != nil {
		return
	}
	payload["event"] = "run.finished"
	body, _ := json.Marshal(payload)
	secret, err := a.webhookSecret(ctx, uid, false)
	if err != nil {
		return
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	sig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	client := webhookPolicy.SafeClient(15 * time.Second)
	result := "failed"
	for attempt, wait := range []time.Duration{0, 2 * time.Second, 10 * time.Second} {
		if wait > 0 {
			select {
			case <-ctx.Done():
				attempt = 3
			case <-time.After(wait):
			}
		}
		if attempt >= 3 {
			break
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, hook, bytes.NewReader(body))
		if err != nil {
			break
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "Creator-Webhook/1")
		req.Header.Set("X-Creator-Event", "run.finished")
		req.Header.Set("X-Creator-Signature", sig)
		resp, err := client.Do(req)
		if err == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
			resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				result = "delivered"
				break
			}
			result = fmt.Sprintf("http_%d", resp.StatusCode)
		} else {
			result = "error"
			log.Printf("[webhook] run %d attempt %d: %v", runID, attempt+1, err)
		}
	}
	m["webhook_status"] = result
	m["webhook_at"] = time.Now().Format("2006-01-02 15:04:05")
	nb, _ := json.Marshal(m)
	_, _ = a.DB.ExecContext(context.Background(), `UPDATE ai_flow_runs SET meta_json = ? WHERE id = ?`, string(nb), runID)
	_ = status
}

// ImportURLs handles POST /api/import/urls {urls[], group?} for spreadsheets. Download each image into the asset library.
// Return one result per input in order, including failure reasons. Use the same SSRF-safe downloader as link imports.
func (a *App) ImportURLs(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		URLs  []string `json:"urls"`
		Group string   `json:"group"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.URLs) == 0 {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	if len(body.URLs) > 60 {
		httpx.Error(w, "too_many_urls", http.StatusUnprocessableEntity, map[string]any{"message": "一次最多 60 个链接"})
		return
	}
	group := truncateRunes(strings.TrimSpace(body.Group), 120)
	out := make([]map[string]any, len(body.URLs))
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	for i, raw := range body.URLs {
		u := strings.TrimSpace(raw)
		if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
			out[i] = map[string]any{"url": raw, "ok": false, "error": "不是 http(s) 链接"}
			continue
		}
		wg.Add(1)
		go func(i int, u string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			res, err := linkImporter.ImportImages(r.Context(), u, "", "", []string{u})
			if err != nil {
				out[i] = map[string]any{"url": u, "ok": false, "error": importErrText(err)}
				return
			}
			saved := a.storeImported(r.Context(), uid, 0, res)
			if len(saved) == 0 {
				out[i] = map[string]any{"url": u, "ok": false, "error": "保存失败"}
				return
			}
			if group != "" {
				_, _ = a.DB.ExecContext(r.Context(), `UPDATE ai_assets SET group_name = ? WHERE user_id = ? AND url = ?`, group, uid, saved[0].URL)
			}
			out[i] = map[string]any{"url": u, "ok": true, "asset": map[string]any{"url": saved[0].URL, "width": saved[0].Width, "height": saved[0].Height}}
		}(i, u)
	}
	wg.Wait()
	httpx.OK(w, out)
}

func importErrText(err error) string {
	var le *linkimport.Error
	if errors.As(err, &le) && le.Message != "" {
		return le.Message
	}
	return "下载失败"
}
