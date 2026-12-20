package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/security"
	"creator-backend/internal/storage"
)

func TestMCPAgentTokensLifecycleAndEnvIsolation(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	cfg.AuthMode = "jwt"
	if cfg.AppKey == "" {
		cfg.AppKey = "test-mcp-app-key-0123456789abcdef"
	}
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer conn.Close()
	if err := db.Migrate(context.Background(), conn, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}
	app := &App{Cfg: cfg, DB: conn, Storage: storage.New(t.TempDir(), 0)}
	handler := app.Handler()

	// Create a temporary user in `users` so checkAccount passes in JWT mode.
	email := "mcp-test-" + randomHex(6) + "@example.test"
	res, err := conn.Exec(`INSERT INTO users (email, password_hash, name) VALUES (?, ?, ?)`, email, "x", "MCP Tester")
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	uid, _ := res.LastInsertId()
	defer func() {
		_, _ = conn.Exec(`DELETE FROM ai_mcp_agents WHERE user_id = ?`, uid)
		_, _ = conn.Exec(`DELETE FROM ai_mcp_grants WHERE user_id = ?`, uid)
		_, _ = conn.Exec(`DELETE FROM users WHERE id = ?`, uid)
	}()

	jwtToken, err := security.SignJWT(cfg.AppKey, map[string]any{"sub": pubid.Encode(uid), "ver": 0}, 3600)
	if err != nil {
		t.Fatal(err)
	}

	req := func(method, path, bearer string, body any) (int, map[string]any) {
		t.Helper()
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		r := httptest.NewRequest(method, path, &buf)
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var env struct {
			Code    int            `json:"code"`
			Message string         `json:"message"`
			Data    map[string]any `json:"data"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &env)
		return w.Code, env.Data
	}

	prodOrigin := "https://artoday.app"
	devOrigin := "http://127.0.0.1:5173"

	// 1. Create a prod agent token (automatically creates persistent 1-year prod grant).
	status, prodCreated := req("POST", "/api/mcp/agents", jwtToken, map[string]any{
		"origin": prodOrigin,
		"client": "codex",
		"name":   "Codex · 分镜",
	})
	if status != http.StatusCreated {
		t.Fatalf("create prod agent: got %d (%v)", status, prodCreated)
	}
	prodToken, _ := prodCreated["agentToken"].(string)
	if !strings.HasPrefix(prodToken, "atm_prod_") || len(prodToken) != len("atm_prod_")+48 {
		t.Fatalf("unexpected prod token format: %q", prodToken)
	}
	prodAgent := prodCreated["agent"].(map[string]any)
	prodAgentID := prodAgent["id"].(string)
	prodGrant := prodCreated["grant"].(map[string]any)
	if prodGrant["env"] != "prod" || prodAgent["env"] != "prod" {
		t.Fatalf("expected prod env, got grant=%v agent=%v", prodGrant["env"], prodAgent["env"])
	}

	// Verify plaintext token is NEVER stored in DB (only SHA-256 hash).
	var storedHash string
	if err := conn.QueryRow(`SELECT token_hash FROM ai_mcp_agents WHERE agent_uid = ?`, prodAgentID).Scan(&storedHash); err != nil {
		t.Fatal(err)
	}
	if storedHash == prodToken || storedHash != hashAPIKey(prodToken) {
		t.Fatalf("expected sha256 hash in db, got %q", storedHash)
	}

	// 2. Create a dev agent token on loopback origin: completely isolated from prod!
	status, devCreated := req("POST", "/api/mcp/agents", jwtToken, map[string]any{
		"origin": devOrigin,
		"client": "codex",
		"name":   "Codex · 本地调试",
	})
	if status != http.StatusCreated {
		t.Fatalf("create dev agent: got %d", status)
	}
	devToken, _ := devCreated["agentToken"].(string)
	if !strings.HasPrefix(devToken, "atm_dev_") {
		t.Fatalf("expected atm_dev_ token, got %q", devToken)
	}
	devAgent := devCreated["agent"].(map[string]any)
	if devAgent["env"] != "dev" {
		t.Fatalf("expected dev env, got %v", devAgent["env"])
	}

	// 3. Resolve prod token (no browser JWT needed!): recognizes exact same agent ID & returns relay info.
	status, resolved := req("POST", "/api/mcp/resolve", prodToken, map[string]any{"origin": prodOrigin})
	if status != http.StatusOK {
		t.Fatalf("resolve prod token: got %d (%v)", status, resolved)
	}
	resolvedAgent := resolved["agent"].(map[string]any)
	resolvedGrant := resolved["grant"].(map[string]any)
	if resolvedAgent["id"] != prodAgentID || resolvedAgent["name"] != "Codex · 分镜" {
		t.Fatalf("resolved identity mismatch: %v", resolvedAgent)
	}
	expectedRelayKey := mcpRelayKey(prodOrigin, prodGrant["code"].(string))
	if resolvedGrant["relayKey"] != expectedRelayKey {
		t.Fatalf("relayKey mismatch: got %v want %v", resolvedGrant["relayKey"], expectedRelayKey)
	}
	if int(resolvedGrant["port"].(float64)) != int(prodGrant["port"].(float64)) {
		t.Fatalf("port mismatch")
	}

	// 4. Strict environment isolation: dev token MUST fail on prod origin and prod token MUST fail on dev origin!
	if s, _ := req("POST", "/api/mcp/resolve", devToken, map[string]any{"origin": prodOrigin}); s != http.StatusForbidden {
		t.Fatalf("expected 403 for dev token on prod origin, got %d", s)
	}
	if s, _ := req("POST", "/api/mcp/resolve", prodToken, map[string]any{"origin": devOrigin}); s != http.StatusForbidden {
		t.Fatalf("expected 403 for prod token on dev origin, got %d", s)
	}
	if s, _ := req("POST", "/api/mcp/resolve", prodToken, map[string]any{"origin": "https://other.example.com"}); s != http.StatusForbidden {
		t.Fatalf("expected 403 for prod token on mismatched https origin, got %d", s)
	}

	// 5. Security check: agent_token MUST NOT authenticate regular REST endpoints!
	if s, _ := req("GET", "/api/projects", prodToken, nil); s != http.StatusUnauthorized {
		t.Fatalf("expected 401 when calling /api/projects with agent token, got %d", s)
	}

	// 6. Fresh browser login state restore (GET /api/mcp/state): restores prod grant + agents independently of dev!
	status, prodState := req("GET", "/api/mcp/state?origin="+prodOrigin, jwtToken, nil)
	if status != http.StatusOK {
		t.Fatalf("get prod state: %d", status)
	}
	if len(prodState["agents"].([]any)) != 1 {
		t.Fatalf("expected 1 prod agent, got %v", prodState["agents"])
	}
	status, devState := req("GET", "/api/mcp/state?origin="+devOrigin, jwtToken, nil)
	if status != http.StatusOK || len(devState["agents"].([]any)) != 1 {
		t.Fatalf("expected 1 isolated dev agent, got status=%d agents=%v", status, devState["agents"])
	}

	// 7. Create a second prod agent, then rotate the first and revoke the second independently.
	status, prodSecond := req("POST", "/api/mcp/agents", jwtToken, map[string]any{
		"origin": prodOrigin,
		"client": "claude-code",
		"name":   "Claude Code · 配音",
	})
	if status != http.StatusCreated {
		t.Fatalf("create second prod agent: %d", status)
	}
	secondToken := prodSecond["agentToken"].(string)
	secondID := prodSecond["agent"].(map[string]any)["id"].(string)

	// Rotate first agent's token: old token rejected, new token resolves to the EXACT same agent ID!
	status, rotated := req("POST", "/api/mcp/agents/"+prodAgentID+"/rotate", jwtToken, nil)
	if status != http.StatusOK {
		t.Fatalf("rotate agent: %d", status)
	}
	rotatedToken := rotated["agentToken"].(string)
	if rotatedToken == prodToken || !strings.HasPrefix(rotatedToken, "atm_prod_") {
		t.Fatalf("unexpected rotated token: %q", rotatedToken)
	}
	if s, _ := req("POST", "/api/mcp/resolve", prodToken, map[string]any{"origin": prodOrigin}); s != http.StatusUnauthorized {
		t.Fatalf("expected 401 for old rotated token, got %d", s)
	}
	if s, res2 := req("POST", "/api/mcp/resolve", rotatedToken, map[string]any{"origin": prodOrigin}); s != http.StatusOK || res2["agent"].(map[string]any)["id"] != prodAgentID {
		t.Fatalf("expected rotated token to keep agent ID %s, got %d %v", prodAgentID, s, res2)
	}

	// Revoke ONLY the second agent: second fails, first (rotated) STILL works!
	if s, _ := req("DELETE", "/api/mcp/agents/"+secondID, jwtToken, nil); s != http.StatusOK {
		t.Fatalf("revoke second agent: %d", s)
	}
	if s, _ := req("POST", "/api/mcp/resolve", secondToken, map[string]any{"origin": prodOrigin}); s != http.StatusUnauthorized {
		t.Fatalf("expected 401 for revoked second agent, got %d", s)
	}
	if s, _ := req("POST", "/api/mcp/resolve", rotatedToken, map[string]any{"origin": prodOrigin}); s != http.StatusOK {
		t.Fatalf("expected first agent to stay valid after revoking sibling, got %d", s)
	}

	// 8. Revoking the whole prod grant invalidates prod agents while leaving dev untouched!
	if s, _ := req("DELETE", "/api/mcp/grants/current?origin="+prodOrigin, jwtToken, nil); s != http.StatusOK {
		t.Fatalf("revoke prod grant: %d", s)
	}
	if s, _ := req("POST", "/api/mcp/resolve", rotatedToken, map[string]any{"origin": prodOrigin}); s != http.StatusUnauthorized {
		t.Fatalf("expected 401 after grant revocation, got %d", s)
	}
	if s, _ := req("POST", "/api/mcp/resolve", devToken, map[string]any{"origin": devOrigin}); s != http.StatusOK {
		t.Fatalf("expected dev token to remain valid after prod grant revocation, got %d", s)
	}

	// Sanity check lifetime (~365 days).
	expMs := int64(devAgent["expires"].(float64))
	if expMs < time.Now().Add(364*24*time.Hour).UnixMilli() {
		t.Fatalf("expected ~365d expiry, got %d", expMs)
	}
}
