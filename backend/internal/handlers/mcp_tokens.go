package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"creator-backend/internal/collab"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/security"
)

const (
	mcpLifetime    = 365 * 24 * time.Hour
	mcpClockSkew   = 5 * time.Minute
	mcpMaxAgents   = 50
	mcpDevPrefix   = "atm_dev_"
	mcpProdPrefix  = "atm_prod_"
	mcpPortMin     = 20000
	mcpPortSpan    = 24000
	mcpDateTimeFmt = "2006-01-02 15:04:05"
)

var (
	mcpPairingCodeRe = regexp.MustCompile(`^AT3-(\d{5})-(\d{13})-[a-f0-9]{32}$`)
	mcpAgentTokenRe  = regexp.MustCompile(`^atm_(dev|prod)_[a-f0-9]{48}$`)
	mcpClientRe      = regexp.MustCompile(`^[\w.-]{1,48}$`)
	mcpUUIDRe        = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	mcpHostRe        = regexp.MustCompile(`^[a-zA-Z0-9._-]+$|^\[[a-fA-F0-9:]+\]$`)
)

func isLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "localhost" || h == "127.0.0.1" || h == "::1"
}

// classifyMCPOrigin validates a browser site origin and tags it strictly as "dev" (loopback) or "prod" (HTTPS).
func classifyMCPOrigin(raw string) (origin, env string, ok bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 255 {
		return "", "", false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", "", false
	}
	scheme := strings.ToLower(u.Scheme)
	host := u.Host
	hostname := u.Hostname()
	if host == "" || hostname == "" || !mcpHostRe.MatchString(hostname) {
		return "", "", false
	}
	canonical := scheme + "://" + strings.ToLower(host)
	if raw != canonical && strings.TrimSuffix(raw, "/") != canonical {
		// Preserve exact canonical origin (lowercase scheme/host, no trailing slash).
		if !strings.EqualFold(strings.TrimSuffix(raw, "/"), canonical) {
			return "", "", false
		}
	}
	if isLoopbackHost(hostname) {
		if scheme != "http" && scheme != "https" {
			return "", "", false
		}
		return canonical, "dev", true
	}
	if scheme != "https" {
		return "", "", false
	}
	return canonical, "prod", true
}

func parseMCPPairingCode(code string, now time.Time) (port int, expiresMs int64, ok bool) {
	m := mcpPairingCodeRe.FindStringSubmatch(strings.TrimSpace(code))
	if m == nil {
		return 0, 0, false
	}
	p, err1 := strconv.Atoi(m[1])
	exp, err2 := strconv.ParseInt(m[2], 10, 64)
	if err1 != nil || err2 != nil || p < mcpPortMin || p >= mcpPortMin+mcpPortSpan {
		return 0, 0, false
	}
	nowMs := now.UnixMilli()
	maxMs := now.Add(mcpLifetime + mcpClockSkew).UnixMilli()
	if exp <= nowMs || exp > maxMs {
		return 0, 0, false
	}
	return p, exp, true
}

func generateMCPPairingCode(now time.Time) (code string, port int, expiresMs int64) {
	var b [2]byte
	_, _ = rand.Read(b[:])
	port = mcpPortMin + int(binary.BigEndian.Uint16(b[:]))%mcpPortSpan
	expiresMs = now.Add(mcpLifetime).UnixMilli()
	code = fmt.Sprintf("AT3-%05d-%013d-%s", port, expiresMs, randomHex(16))
	return code, port, expiresMs
}

func generateUUIDv4() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		binary.BigEndian.Uint32(b[0:4]),
		binary.BigEndian.Uint16(b[4:6]),
		binary.BigEndian.Uint16(b[6:8]),
		binary.BigEndian.Uint16(b[8:10]),
		b[10:16],
	)
}

func generateMCPAgentToken(env string) (token, prefix, tokenHash string) {
	head := mcpProdPrefix
	if env == "dev" {
		head = mcpDevPrefix
	}
	token = head + randomHex(24)
	prefix = token[:len(head)+8]
	tokenHash = hashAPIKey(token)
	return token, prefix, tokenHash
}

func mcpRelayKey(origin, code string) string {
	sum := sha256.Sum256([]byte(origin + "|" + code))
	return hex.EncodeToString(sum[:])
}

func validMCPAgentName(name string) bool {
	if name == "" || utf8.RuneCountInString(name) > 64 || len(name) > 192 {
		return false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func formatTimeISO(raw sql.NullString) any {
	if !raw.Valid || raw.String == "" {
		return nil
	}
	if t, err := time.ParseInLocation(mcpDateTimeFmt, raw.String, time.Local); err == nil {
		return t.UTC().Format(time.RFC3339)
	}
	return raw.String
}

func formatDateTimeISO(raw string) string {
	if t, err := time.ParseInLocation(mcpDateTimeFmt, raw, time.Local); err == nil {
		return t.UTC().Format(time.RFC3339)
	}
	return raw
}

func (a *App) mcpEditableWorkspace(w http.ResponseWriter, r *http.Request) (int64, bool) {
	uid := httpx.UserID(r)
	raw := strings.TrimSpace(r.Header.Get("X-Workspace-ID"))
	if raw == "" {
		return 0, true
	}
	id, ok := pubid.Parse(raw)
	if !ok {
		httpx.Error(w, "工作空间不存在或无权访问", http.StatusNotFound)
		return 0, false
	}
	if !a.canEditMCPWorkspace(r.Context(), uid, id) {
		httpx.Error(w, "当前账号没有此工作空间的编辑权限", http.StatusForbidden)
		return 0, false
	}
	return id, true
}

func (a *App) canEditMCPWorkspace(ctx context.Context, uid, workspaceID int64) bool {
	if workspaceID == 0 {
		return true
	}
	var allowed int
	err := a.DB.QueryRowContext(ctx, `
		SELECT 1 FROM ai_teams t
		LEFT JOIN ai_team_members m ON m.team_id = t.id AND m.user_id = ?
		WHERE t.id = ? AND (t.owner_id = ? OR (m.role = 'editor' AND (`+collab.NotManagerHome+`
            OR NOT EXISTS (SELECT 1 FROM ai_enterprise_accounts me WHERE me.user_id=m.user_id AND me.enterprise_id=t.enterprise_id AND me.role='manager' AND me.removed_at IS NULL))))
	`, uid, workspaceID, uid).Scan(&allowed)
	return err == nil && allowed == 1
}

func (a *App) mcpAppKey() string {
	if a.Cfg == nil {
		return ""
	}
	return a.Cfg.AppKey
}

type mcpGrantRow struct {
	ID          int64
	WorkspaceID int64
	Env         string
	Origin      string
	Port        int
	Code        string
	ExpiresMs   int64
	CreatedAt   string
}

func (g *mcpGrantRow) toJSON() map[string]any {
	var wsID any
	if g.WorkspaceID > 0 {
		wsID = pubid.Of(g.WorkspaceID)
	}
	return map[string]any{
		"id":          pubid.Of(g.ID),
		"scope":       "workspace",
		"workspaceId": wsID,
		"env":         g.Env,
		"origin":      g.Origin,
		"code":        g.Code,
		"port":        g.Port,
		"expires":     g.ExpiresMs,
		"expiresAt":   time.UnixMilli(g.ExpiresMs).UTC().Format(time.RFC3339),
		"createdAt":   formatDateTimeISO(g.CreatedAt),
	}
}

func (a *App) findActiveMCPGrant(ctx context.Context, uid, workspaceID int64, origin string) (*mcpGrantRow, error) {
	var row mcpGrantRow
	var codeEnc string
	err := a.DB.QueryRowContext(ctx, `
		SELECT id, workspace_id, env, origin, port, pairing_code_enc, expires_ms, created_at
		FROM ai_mcp_grants
		WHERE user_id = ? AND workspace_id = ? AND origin = ? AND revoked_at IS NULL AND expires_ms > ?
		ORDER BY id DESC LIMIT 1
	`, uid, workspaceID, origin, time.Now().UnixMilli()).Scan(
		&row.ID, &row.WorkspaceID, &row.Env, &row.Origin, &row.Port, &codeEnc, &row.ExpiresMs, &row.CreatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	plain, err := security.Decrypt(a.mcpAppKey(), codeEnc)
	if err != nil {
		return nil, err
	}
	row.Code = plain
	return &row, nil
}

func (a *App) listMCPGrantAgents(ctx context.Context, grantID int64) ([]map[string]any, error) {
	rows, err := a.DB.QueryContext(ctx, `
		SELECT id, agent_uid, env, origin, client, name, token_prefix, expires_ms, last_seen_at, created_at
		FROM ai_mcp_agents
		WHERE grant_id = ? AND revoked_at IS NULL AND expires_ms > ?
		ORDER BY COALESCE(last_seen_at, created_at) DESC, id DESC
		LIMIT 100
	`, grantID, time.Now().UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, expiresMs int64
		var agentUID, env, origin, client, name, prefix, createdAt string
		var lastSeen sql.NullString
		if err := rows.Scan(&id, &agentUID, &env, &origin, &client, &name, &prefix, &expiresMs, &lastSeen, &createdAt); err != nil {
			continue
		}
		out = append(out, map[string]any{
			"id":          agentUID,
			"recordId":    pubid.Of(id),
			"client":      client,
			"name":        name,
			"tokenPrefix": prefix,
			"env":         env,
			"origin":      origin,
			"expires":     expiresMs,
			"expiresAt":   time.UnixMilli(expiresMs).UTC().Format(time.RFC3339),
			"lastSeenAt":  formatTimeISO(lastSeen),
			"createdAt":   formatDateTimeISO(createdAt),
		})
	}
	return out, rows.Err()
}

func (a *App) insertMCPGrant(ctx context.Context, uid, workspaceID int64, env, origin, suppliedCode string, revokePrevious bool) (*mcpGrantRow, error) {
	now := time.Now()
	var code string
	var port int
	var expiresMs int64
	if suppliedCode != "" {
		var ok bool
		port, expiresMs, ok = parseMCPPairingCode(suppliedCode, now)
		if !ok {
			return nil, fmt.Errorf("invalid_pairing_code")
		}
		code = strings.TrimSpace(suppliedCode)
	} else {
		code, port, expiresMs = generateMCPPairingCode(now)
	}
	codeEnc, err := security.Encrypt(a.mcpAppKey(), code)
	if err != nil {
		return nil, err
	}
	relayKeyHash := hashAPIKey(mcpRelayKey(origin, code))
	if revokePrevious {
		if _, err := a.DB.ExecContext(ctx, `UPDATE ai_mcp_agents SET revoked_at = NOW() WHERE user_id = ? AND workspace_id = ? AND origin = ? AND revoked_at IS NULL`, uid, workspaceID, origin); err != nil {
			return nil, err
		}
		if _, err := a.DB.ExecContext(ctx, `UPDATE ai_mcp_grants SET revoked_at = NOW() WHERE user_id = ? AND workspace_id = ? AND origin = ? AND revoked_at IS NULL`, uid, workspaceID, origin); err != nil {
			return nil, err
		}
	}
	expStr := time.UnixMilli(expiresMs).In(time.Local).Format(mcpDateTimeFmt)
	res, err := a.DB.ExecContext(ctx, `
		INSERT INTO ai_mcp_grants (user_id, workspace_id, env, origin, port, pairing_code_enc, relay_key_hash, expires_ms, expires_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, uid, workspaceID, env, origin, port, codeEnc, relayKeyHash, expiresMs, expStr)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return &mcpGrantRow{
		ID:          id,
		WorkspaceID: workspaceID,
		Env:         env,
		Origin:      origin,
		Port:        port,
		Code:        code,
		ExpiresMs:   expiresMs,
		CreatedAt:   now.Format(mcpDateTimeFmt),
	}, nil
}

// GetMCPState: GET /api/mcp/state?origin=https://artoday.app
func (a *App) GetMCPState(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	if uid <= 0 {
		httpx.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	origin, env, ok := classifyMCPOrigin(r.URL.Query().Get("origin"))
	if !ok {
		httpx.Error(w, "无效的站点来源", http.StatusBadRequest)
		return
	}
	workspaceID, ok := a.mcpEditableWorkspace(w, r)
	if !ok {
		return
	}
	grant, err := a.findActiveMCPGrant(r.Context(), uid, workspaceID, origin)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	if grant == nil {
		httpx.OK(w, map[string]any{
			"env":    env,
			"origin": origin,
			"grant":  nil,
			"agents": []map[string]any{},
		})
		return
	}
	agents, err := a.listMCPGrantAgents(r.Context(), grant.ID)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{
		"env":    env,
		"origin": origin,
		"grant":  grant.toJSON(),
		"agents": agents,
	})
}

// CreateMCPGrant: POST /api/mcp/grants { origin, code?, rotate? }
func (a *App) CreateMCPGrant(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	if uid <= 0 {
		httpx.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	body := httpx.ReadJSONMap(r)
	origin, env, ok := classifyMCPOrigin(strAny(body["origin"]))
	if !ok {
		httpx.Error(w, "无效的站点来源", http.StatusBadRequest)
		return
	}
	workspaceID, ok := a.mcpEditableWorkspace(w, r)
	if !ok {
		return
	}
	rotate, _ := body["rotate"].(bool)
	suppliedCode := strings.TrimSpace(strAny(body["code"]))
	if !rotate {
		existing, err := a.findActiveMCPGrant(r.Context(), uid, workspaceID, origin)
		if err != nil {
			httpx.Error(w, "query_failed", http.StatusInternalServerError)
			return
		}
		if existing != nil {
			agents, err := a.listMCPGrantAgents(r.Context(), existing.ID)
			if err != nil {
				httpx.Error(w, "query_failed", http.StatusInternalServerError)
				return
			}
			httpx.OK(w, map[string]any{
				"env":    env,
				"origin": origin,
				"grant":  existing.toJSON(),
				"agents": agents,
			})
			return
		}
	}
	grant, err := a.insertMCPGrant(r.Context(), uid, workspaceID, env, origin, suppliedCode, true)
	if err != nil {
		if err.Error() == "invalid_pairing_code" {
			httpx.Error(w, "无效的配对号格式", http.StatusUnprocessableEntity)
			return
		}
		httpx.Error(w, "grant_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{
		"env":    env,
		"origin": origin,
		"grant":  grant.toJSON(),
		"agents": []map[string]any{},
	}, http.StatusCreated)
}

// RevokeMCPGrant: DELETE /api/mcp/grants/current?origin=...
func (a *App) RevokeMCPGrant(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	if uid <= 0 {
		httpx.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	origin, _, ok := classifyMCPOrigin(r.URL.Query().Get("origin"))
	if !ok {
		httpx.Error(w, "无效的站点来源", http.StatusBadRequest)
		return
	}
	workspaceID, ok := a.mcpEditableWorkspace(w, r)
	if !ok {
		return
	}
	if _, err := a.DB.ExecContext(r.Context(), `UPDATE ai_mcp_agents SET revoked_at = NOW() WHERE user_id = ? AND workspace_id = ? AND origin = ? AND revoked_at IS NULL`, uid, workspaceID, origin); err != nil {
		httpx.Error(w, "revoke_failed", http.StatusInternalServerError)
		return
	}
	if _, err := a.DB.ExecContext(r.Context(), `UPDATE ai_mcp_grants SET revoked_at = NOW() WHERE user_id = ? AND workspace_id = ? AND origin = ? AND revoked_at IS NULL`, uid, workspaceID, origin); err != nil {
		httpx.Error(w, "revoke_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"revoked": true})
}

// CreateMCPAgent: POST /api/mcp/agents { origin, client, name, agentUid? }
// Mints a dedicated 1-year agent_token (atm_dev_... or atm_prod_...) bound to the exact environment and origin.
func (a *App) CreateMCPAgent(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	if uid <= 0 {
		httpx.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	body := httpx.ReadJSONMap(r)
	origin, env, ok := classifyMCPOrigin(strAny(body["origin"]))
	if !ok {
		httpx.Error(w, "无效的站点来源", http.StatusBadRequest)
		return
	}
	workspaceID, ok := a.mcpEditableWorkspace(w, r)
	if !ok {
		return
	}
	client := strings.TrimSpace(strAny(body["client"]))
	if client == "" {
		client = "mcp"
	}
	if !mcpClientRe.MatchString(client) {
		httpx.Error(w, "客户端标识仅支持字母、数字、点、下划线和短横线（最多 48 字符）", http.StatusUnprocessableEntity)
		return
	}
	name := strings.TrimSpace(strAny(body["name"]))
	if !validMCPAgentName(name) {
		httpx.Error(w, "助手名称须为 1 至 64 个可见字符", http.StatusUnprocessableEntity)
		return
	}
	grant, err := a.findActiveMCPGrant(r.Context(), uid, workspaceID, origin)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	if grant == nil {
		grant, err = a.insertMCPGrant(r.Context(), uid, workspaceID, env, origin, "", false)
		if err != nil {
			httpx.Error(w, "grant_failed", http.StatusInternalServerError)
			return
		}
	}
	var activeCount int
	_ = a.DB.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM ai_mcp_agents WHERE grant_id = ? AND revoked_at IS NULL AND expires_ms > ?`, grant.ID, time.Now().UnixMilli()).Scan(&activeCount)
	if activeCount >= mcpMaxAgents {
		httpx.Error(w, fmt.Sprintf("当前工作空间最多同时存在 %d 个有效助手令牌，请先撤销不用的助手", mcpMaxAgents), http.StatusUnprocessableEntity)
		return
	}

	agentUID := strings.ToLower(strings.TrimSpace(strAny(body["agentUid"])))
	if !mcpUUIDRe.MatchString(agentUID) {
		agentUID = generateUUIDv4()
	} else {
		var exists int
		_ = a.DB.QueryRowContext(r.Context(), `SELECT 1 FROM ai_mcp_agents WHERE agent_uid = ? LIMIT 1`, agentUID).Scan(&exists)
		if exists == 1 {
			agentUID = generateUUIDv4()
		}
	}

	now := time.Now()
	expiresMs := now.Add(mcpLifetime).UnixMilli()
	if grant.ExpiresMs < expiresMs {
		expiresMs = grant.ExpiresMs
	}
	expStr := time.UnixMilli(expiresMs).In(time.Local).Format(mcpDateTimeFmt)
	token, prefix, tokenHash := generateMCPAgentToken(env)

	res, err := a.DB.ExecContext(r.Context(), `
		INSERT INTO ai_mcp_agents (grant_id, user_id, workspace_id, agent_uid, env, origin, client, name, token_prefix, token_hash, expires_ms, expires_at, last_seen_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
	`, grant.ID, uid, workspaceID, agentUID, env, origin, client, name, prefix, tokenHash, expiresMs, expStr)
	if err != nil {
		httpx.Error(w, "create_failed", http.StatusInternalServerError)
		return
	}
	recordID, _ := res.LastInsertId()
	nowISO := now.UTC().Format(time.RFC3339)
	httpx.OK(w, map[string]any{
		"env":        env,
		"origin":     origin,
		"agentToken": token,
		"grant":      grant.toJSON(),
		"agent": map[string]any{
			"id":          agentUID,
			"recordId":    pubid.Of(recordID),
			"client":      client,
			"name":        name,
			"tokenPrefix": prefix,
			"env":         env,
			"origin":      origin,
			"expires":     expiresMs,
			"expiresAt":   time.UnixMilli(expiresMs).UTC().Format(time.RFC3339),
			"lastSeenAt":  nowISO,
			"createdAt":   nowISO,
		},
	}, http.StatusCreated)
}

func (a *App) lookupOwnedMCPAgent(ctx context.Context, uid int64, rawID string) (id int64, grantID int64, agentUID, env, origin, client, name string, grantExpiresMs int64, ok bool) {
	rawID = strings.TrimSpace(rawID)
	var err error
	if mcpUUIDRe.MatchString(strings.ToLower(rawID)) {
		err = a.DB.QueryRowContext(ctx, `
			SELECT a.id, a.grant_id, a.agent_uid, a.env, a.origin, a.client, a.name, g.expires_ms
			FROM ai_mcp_agents a
			JOIN ai_mcp_grants g ON g.id = a.grant_id
			WHERE a.agent_uid = ? AND a.user_id = ? AND a.revoked_at IS NULL
		`, strings.ToLower(rawID), uid).Scan(&id, &grantID, &agentUID, &env, &origin, &client, &name, &grantExpiresMs)
	} else if parsed, valid := pubid.Parse(rawID); valid {
		err = a.DB.QueryRowContext(ctx, `
			SELECT a.id, a.grant_id, a.agent_uid, a.env, a.origin, a.client, a.name, g.expires_ms
			FROM ai_mcp_agents a
			JOIN ai_mcp_grants g ON g.id = a.grant_id
			WHERE a.id = ? AND a.user_id = ? AND a.revoked_at IS NULL
		`, parsed, uid).Scan(&id, &grantID, &agentUID, &env, &origin, &client, &name, &grantExpiresMs)
	} else {
		return 0, 0, "", "", "", "", "", 0, false
	}
	return id, grantID, agentUID, env, origin, client, name, grantExpiresMs, err == nil
}

// RevokeMCPAgent: DELETE /api/mcp/agents/{id}
func (a *App) RevokeMCPAgent(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	if uid <= 0 {
		httpx.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	id, _, agentUID, _, _, _, _, _, ok := a.lookupOwnedMCPAgent(r.Context(), uid, r.PathValue("id"))
	if !ok {
		httpx.Error(w, "agent_not_found", http.StatusNotFound)
		return
	}
	if _, err := a.DB.ExecContext(r.Context(), `UPDATE ai_mcp_agents SET revoked_at = NOW() WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, id, uid); err != nil {
		httpx.Error(w, "revoke_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"id": agentUID, "revoked": true})
}

// RotateMCPAgent: POST /api/mcp/agents/{id}/rotate
// Rotates only this agent's token while preserving its stable agent_uid and display identity.
func (a *App) RotateMCPAgent(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	if uid <= 0 {
		httpx.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	id, _, agentUID, env, origin, client, name, grantExpiresMs, ok := a.lookupOwnedMCPAgent(r.Context(), uid, r.PathValue("id"))
	if !ok {
		httpx.Error(w, "agent_not_found", http.StatusNotFound)
		return
	}
	now := time.Now()
	expiresMs := now.Add(mcpLifetime).UnixMilli()
	if grantExpiresMs < expiresMs {
		expiresMs = grantExpiresMs
	}
	if expiresMs <= now.UnixMilli() {
		httpx.Error(w, "所属工作空间授权已过期，请重新生成", http.StatusUnprocessableEntity)
		return
	}
	expStr := time.UnixMilli(expiresMs).In(time.Local).Format(mcpDateTimeFmt)
	token, prefix, tokenHash := generateMCPAgentToken(env)
	if _, err := a.DB.ExecContext(r.Context(), `
		UPDATE ai_mcp_agents
		SET token_prefix = ?, token_hash = ?, expires_ms = ?, expires_at = ?, updated_at = NOW()
		WHERE id = ? AND user_id = ? AND revoked_at IS NULL
	`, prefix, tokenHash, expiresMs, expStr, id, uid); err != nil {
		httpx.Error(w, "rotate_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{
		"env":        env,
		"origin":     origin,
		"agentToken": token,
		"agent": map[string]any{
			"id":          agentUID,
			"recordId":    pubid.Of(id),
			"client":      client,
			"name":        name,
			"tokenPrefix": prefix,
			"env":         env,
			"origin":      origin,
			"expires":     expiresMs,
			"expiresAt":   time.UnixMilli(expiresMs).UTC().Format(time.RFC3339),
		},
	})
}

// ResolveMCPAgent: POST /api/mcp/resolve
// Authenticated solely by Authorization: Bearer atm_dev_... | atm_prod_...
// Returns the agent's permanent identity plus the active loopback relay rendezvous info.
func (a *App) ResolveMCPAgent(w http.ResponseWriter, r *http.Request) {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	tok := ""
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		tok = strings.TrimSpace(auth[7:])
	}
	m := mcpAgentTokenRe.FindStringSubmatch(tok)
	if m == nil {
		httpx.Error(w, "缺少或无效的助手令牌（须为 atm_dev_ 或 atm_prod_ 开头）", http.StatusUnauthorized, map[string]any{"error": "invalid_agent_token"})
		return
	}
	tokenEnv := m[1]
	body := httpx.ReadJSONMap(r)
	reqOriginRaw := strings.TrimSpace(strAny(body["origin"]))
	reqOrigin, reqEnv, ok := classifyMCPOrigin(reqOriginRaw)
	if !ok {
		httpx.Error(w, "无效的站点来源", http.StatusBadRequest)
		return
	}
	if reqEnv != tokenEnv {
		msg := "令牌环境不匹配：此令牌属于线上环境 (prod)，不能用于本机开发环境。"
		if tokenEnv == "dev" {
			msg = "令牌环境不匹配：此令牌属于本机开发环境 (dev)，不能用于线上环境。"
		}
		httpx.Error(w, msg, http.StatusForbidden, map[string]any{"error": "agent_token_env_mismatch", "tokenEnv": tokenEnv, "originEnv": reqEnv})
		return
	}

	var (
		agentID, grantID, userID, workspaceID int64
		agentUID, agentEnv, agentOrigin       string
		client, name, tokenPrefix             string
		agentExpiresMs, grantExpiresMs        int64
		agentRevoked, grantRevoked            sql.NullString
		lastSeen, createdAt                   sql.NullString
		port                                  int
		codeEnc                               string
	)
	err := a.DB.QueryRowContext(r.Context(), `
		SELECT a.id, a.grant_id, a.user_id, a.workspace_id, a.agent_uid, a.env, a.origin,
		       a.client, a.name, a.token_prefix, a.expires_ms, a.revoked_at, a.last_seen_at, a.created_at,
		       g.port, g.pairing_code_enc, g.expires_ms, g.revoked_at
		FROM ai_mcp_agents a
		JOIN ai_mcp_grants g ON g.id = a.grant_id
		WHERE a.token_hash = ?
		LIMIT 1
	`, hashAPIKey(tok)).Scan(
		&agentID, &grantID, &userID, &workspaceID, &agentUID, &agentEnv, &agentOrigin,
		&client, &name, &tokenPrefix, &agentExpiresMs, &agentRevoked, &lastSeen, &createdAt,
		&port, &codeEnc, &grantExpiresMs, &grantRevoked,
	)
	if err == sql.ErrNoRows {
		httpx.Error(w, "助手令牌无效或不存在", http.StatusUnauthorized, map[string]any{"error": "invalid_agent_token"})
		return
	}
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	if agentRevoked.Valid || grantRevoked.Valid {
		httpx.Error(w, "此助手令牌已被撤销，请在 Artoday MCP 面板重新生成。", http.StatusUnauthorized, map[string]any{"error": "agent_token_revoked"})
		return
	}
	nowMs := time.Now().UnixMilli()
	effectiveExpires := agentExpiresMs
	if grantExpiresMs < effectiveExpires {
		effectiveExpires = grantExpiresMs
	}
	if effectiveExpires <= nowMs {
		httpx.Error(w, "此助手令牌已过期，请在 Artoday MCP 面板重新生成。", http.StatusUnauthorized, map[string]any{"error": "agent_token_expired"})
		return
	}
	if agentEnv != tokenEnv || agentOrigin != reqOrigin {
		httpx.Error(w, "助手令牌与当前站点地址不匹配（请核对开发环境与线上环境地址）。", http.StatusForbidden, map[string]any{"error": "agent_token_origin_mismatch", "expectedOrigin": agentOrigin})
		return
	}
	// Verify account is active (not disabled/suspended) and workspace edit role still holds.
	if !a.accountEnabled(r.Context(), userID) {
		httpx.Error(w, "账号已被停用，请联系管理员", http.StatusForbidden, map[string]any{"error": "account_disabled"})
		return
	}
	if !a.canEditMCPWorkspace(r.Context(), userID, workspaceID) {
		httpx.Error(w, "当前账号已失去该工作空间的编辑权限", http.StatusForbidden, map[string]any{"error": "workspace_forbidden"})
		return
	}
	code, err := security.Decrypt(a.mcpAppKey(), codeEnc)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	_, _ = a.DB.ExecContext(r.Context(), `UPDATE ai_mcp_agents SET last_seen_at = NOW() WHERE id = ?`, agentID)

	var wsID any
	if workspaceID > 0 {
		wsID = pubid.Of(workspaceID)
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	httpx.OK(w, map[string]any{
		"env":    agentEnv,
		"origin": agentOrigin,
		"agent": map[string]any{
			"id":          agentUID,
			"recordId":    pubid.Of(agentID),
			"client":      client,
			"name":        name,
			"tokenPrefix": tokenPrefix,
			"env":         agentEnv,
			"origin":      agentOrigin,
			"expires":     effectiveExpires,
			"expiresAt":   time.UnixMilli(effectiveExpires).UTC().Format(time.RFC3339),
			"createdAt":   formatTimeISO(createdAt),
			"lastSeenAt":  nowISO,
		},
		"grant": map[string]any{
			"id":          pubid.Of(grantID),
			"scope":       "workspace",
			"workspaceId": wsID,
			"env":         agentEnv,
			"origin":      agentOrigin,
			"port":        port,
			"relayKey":    mcpRelayKey(agentOrigin, code),
			"expires":     effectiveExpires,
			"expiresAt":   time.UnixMilli(effectiveExpires).UTC().Format(time.RFC3339),
		},
	})
}
