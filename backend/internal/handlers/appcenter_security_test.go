package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/security"
	"creator-backend/internal/storage"
)

func TestAppCenterTemplateAndOpenAPISecurity(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	cfg.AuthMode = "jwt"
	if cfg.AppKey == "" {
		cfg.AppKey = "security-test-key"
	}
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}
	pubid.SetKey(cfg.AppKey)
	store := storage.New(t.TempDir(), 20<<20)
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, DB: sqlDB, Storage: store, RustAI: rustai.NewClient("", "")}
	flows := flowrun.NewService(sqlDB, eng, store)
	flows.Instance = fmt.Sprintf("test-sec-%d", time.Now().UnixNano())
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store, Agent: eng, Flows: flows}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	uid := 970000 + rand.Int63n(9999)
	if _, err := sqlDB.Exec(`INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, 'x', 'regular user')`, uid, fmt.Sprintf("user%d@test.local", uid)); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	defer func() {
		_, _ = sqlDB.Exec(`DELETE FROM ai_template_versions WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_templates WHERE author_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_app_specs WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM users WHERE id=?`, uid)
	}()
	jwt, err := security.SignJWT(cfg.AppKey, map[string]any{"sub": pubid.Encode(uid)}, 3600)
	if err != nil {
		t.Fatal(err)
	}

	doJSON := func(method, path string, body any) (int, map[string]any) {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+jwt)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	// 1. Non-admin cannot publish a public template and javascript: cover_url is stripped.
	code, resp := doJSON("POST", "/api/templates", map[string]any{
		"name":      "attempt public",
		"category":  "基础创作",
		"cover_url": "javascript:alert(1)",
		"is_public": true,
		"workflow_json": map[string]any{
			"kind": "board_recipe",
			"recipe": map[string]any{
				"inputs": []any{},
				"nodes":  []any{},
			},
		},
	})
	if code != 201 {
		t.Fatalf("expected 201 creating personal template, got %d: %v", code, resp)
	}
	var isPublic int
	var coverURL string
	if err := sqlDB.QueryRow(`SELECT is_public, COALESCE(cover_url, '') FROM ai_templates WHERE author_id=? ORDER BY id DESC LIMIT 1`, uid).Scan(&isPublic, &coverURL); err != nil {
		t.Fatal(err)
	}
	if isPublic != 0 {
		t.Fatalf("non-admin template must not be public, got is_public=%d", isPublic)
	}
	if coverURL != "" {
		t.Fatalf("unsafe cover_url must be stripped, got %q", coverURL)
	}

	// 2. OpenAPI PutAppSpec must reject shared app IDs and oversized app IDs.
	graphBody := map[string]any{
		"enabled": true,
		"graph": map[string]any{
			"version": 1,
			"nodes":   []any{map[string]any{"ref": "n1", "tool": "generate_image", "args": map[string]any{"prompt": "hi"}}},
			"outputs": map[string]any{"final": "node:n1"},
		},
	}
	if code, _ := doJSON("PUT", "/api/apps/tpl:shared_123/spec", graphBody); code != 403 {
		t.Fatalf("expected 403 for tpl:shared_123, got %d", code)
	}
	longID := strings.Repeat("a", 65)
	if code, _ := doJSON("PUT", "/api/apps/"+longID+"/spec", graphBody); code != 422 {
		t.Fatalf("expected 422 for >64 char app_id, got %d", code)
	}

	// 3. Default storage.ReadBytes must block SSRF to loopback server.
	internalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("secret"))
	}))
	defer internalSrv.Close()
	if _, _, err := store.ReadBytes(internalSrv.URL + "/secret.png"); err == nil {
		t.Fatal("storage.ReadBytes must block loopback HTTP URL by default")
	}
}
