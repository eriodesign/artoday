package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/workflow"
)

// TestSkillsEndpointsAndRuntime verifies:
// 1. Platform system skills CRUD is admin-only (403 for normal users, 200/201 for admins)
// 2. Account-level user skills CRUD + strict owner isolation
// 3. Per-user preference overrides on system skills (user A disables without affecting user B)
// 4. Forking a system skill into an editable user skill
// 5. SKILL.md import/export roundtrip
// 6. Live AG-UI /api/agent/stream activates explicit & /slug skills and emits CUSTOM "skills" event
func TestSkillsEndpointsAndRuntime(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	cfg.AuthMode = "mock"
	cfg.AIProvider = "mock"
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}

	base := 975000000 + time.Now().UnixNano()%1000000*10
	adminUID, userA, userB := base+1, base+2, base+3
	cfg.NodeAdminUserIDs = map[int64]bool{adminUID: true}

	var createdSysIDs []int64
	defer func() {
		_, _ = sqlDB.Exec(`DELETE FROM ai_user_skill_prefs WHERE user_id IN (?, ?, ?)`, adminUID, userA, userB)
		_, _ = sqlDB.Exec(`DELETE FROM ai_skills WHERE scope = 'user' AND user_id IN (?, ?, ?)`, adminUID, userA, userB)
		for _, id := range createdSysIDs {
			_, _ = sqlDB.Exec(`DELETE FROM ai_user_skill_prefs WHERE skill_id = ?`, id)
			_, _ = sqlDB.Exec(`DELETE FROM ai_skills WHERE id = ?`, id)
		}
	}()

	store := storage.New(t.TempDir(), 1<<20)
	// Mock mode alone can still resolve the real BM key in a seeded database.
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Authorization") != "" {
			t.Error("mock skill used the gateway credential")
			http.Error(w, "unexpected request", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"data":[]}`))
	}))
	defer gateway.Close()
	cfg.RustAIBaseURL = gateway.URL
	cfg.AppKey, cfg.RustAIAPIKey, cfg.RustAICatalogKey = "", "", ""
	rustClient := rustai.NewClient(cfg.RustAIBaseURL, cfg.RustAIAPIKey)
	exec := workflow.NewExecutor(cfg, sqlDB, nil, nil, store, nil, rustClient)
	eng := agent.NewEngine(cfg, sqlDB, store, rustClient, exec)
	cfg.AIRateLimitMin, cfg.AIRateLimitHour = 0, 0 // In-process fixture without a Redis client.
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store, RustAI: rustClient, Executor: exec, Agent: eng}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	call := func(as int64, method, path string, body any) (int, string, json.RawMessage) {
		t.Helper()
		var rd io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rd)
		req.Header.Set("X-User-Id", pubid.Encode(as))
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var env struct {
			Message string          `json:"message"`
			Data    json.RawMessage `json:"data"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&env)
		return resp.StatusCode, env.Message, env.Data
	}

	type skillResp struct {
		ID            string   `json:"id"`
		Scope         string   `json:"scope"`
		Slug          string   `json:"slug"`
		Name          string   `json:"name"`
		Description   string   `json:"description"`
		Category      string   `json:"category"`
		Instructions  string   `json:"instructions"`
		TriggerMode   string   `json:"trigger_mode"`
		Triggers      []string `json:"triggers"`
		Enabled       bool     `json:"enabled"`
		GlobalEnabled bool     `json:"global_enabled"`
		Pinned        bool     `json:"pinned"`
		Version       int      `json:"version"`
		Editable      bool     `json:"editable"`
	}
	decodeSkill := func(raw json.RawMessage) skillResp {
		t.Helper()
		var s skillResp
		if err := json.Unmarshal(raw, &s); err != nil {
			t.Fatalf("decode skill: %v %s", err, raw)
		}
		return s
	}

	// 1. Seeded system skills visible to normal user, with is_admin=false
	code, _, raw := call(userA, "GET", "/api/skills", nil)
	if code != 200 {
		t.Fatalf("GET /api/skills status=%d", code)
	}
	var listRes struct {
		Items   []skillResp `json:"items"`
		IsAdmin bool        `json:"is_admin"`
	}
	_ = json.Unmarshal(raw, &listRes)
	if listRes.IsAdmin {
		t.Fatalf("expected userA is_admin=false")
	}
	if len(listRes.Items) < 5 {
		t.Fatalf("expected seeded system skills, got %d", len(listRes.Items))
	}

	// 2. Non-admin cannot create system skill or import system skill
	code, _, _ = call(userA, "POST", "/api/admin/skills", map[string]any{
		"name": "非法系统技能", "slug": "illegal-sys", "instructions": "nope",
	})
	if code != 403 {
		t.Fatalf("non-admin POST /api/admin/skills expected 403, got %d", code)
	}
	code, _, _ = call(userA, "POST", "/api/skills/import", map[string]any{
		"scope": "system", "markdown": "# Test\nBody",
	})
	if code != 403 {
		t.Fatalf("non-admin system import expected 403, got %d", code)
	}

	// 3. Admin creates & updates a system skill
	sysSlug := "test-sys-skill-" + pubid.Encode(base)
	code, _, raw = call(adminUID, "POST", "/api/admin/skills", map[string]any{
		"name":         "平台测试摄影规范",
		"slug":         sysSlug,
		"description":  "测试平台级系统 Skill",
		"category":     "photography",
		"trigger_mode": "auto",
		"triggers":     []string{"棚拍测试", "布光规范"},
		"instructions": "# 系统规范\n使用柔和箱主光。",
	})
	if code != 201 {
		t.Fatalf("admin create system skill expected 201, got %d (%s)", code, raw)
	}
	sysSkill := decodeSkill(raw)
	if id, ok := pubid.Parse(sysSkill.ID); ok {
		createdSysIDs = append(createdSysIDs, id)
	}
	if sysSkill.Scope != "system" || !sysSkill.Editable || sysSkill.Version != 1 {
		t.Fatalf("unexpected created system skill: %+v", sysSkill)
	}

	// Update bumps version
	code, _, raw = call(adminUID, "PUT", "/api/admin/skills/"+sysSkill.ID, map[string]any{
		"name":         "平台测试摄影规范 V2",
		"slug":         sysSlug,
		"instructions": "# 系统规范 V2\n主光 45 度 + 轮廓光。",
		"trigger_mode": "auto",
		"enabled":      true,
	})
	if code != 200 {
		t.Fatalf("admin update system skill expected 200, got %d", code)
	}
	sysSkill = decodeSkill(raw)
	if sysSkill.Version != 2 || sysSkill.Name != "平台测试摄影规范 V2" {
		t.Fatalf("expected version 2, got %+v", sysSkill)
	}

	// 4. Per-user preference override: userA disables system skill; userB still sees it enabled
	code, _, raw = call(userA, "PUT", "/api/skills/"+sysSkill.ID+"/preference", map[string]any{
		"enabled": false, "pinned": true,
	})
	if code != 200 {
		t.Fatalf("userA preference update expected 200, got %d", code)
	}
	prefA := decodeSkill(raw)
	if prefA.Enabled || !prefA.Pinned || !prefA.GlobalEnabled {
		t.Fatalf("expected userA enabled=false pinned=true global_enabled=true, got %+v", prefA)
	}
	code, _, raw = call(userB, "GET", "/api/skills/"+sysSkill.ID, nil)
	if code != 200 {
		t.Fatalf("userB get system skill expected 200, got %d", code)
	}
	if !decodeSkill(raw).Enabled {
		t.Fatalf("userB should still have system skill enabled=true")
	}

	// 5. Fork system skill -> editable user skill for userA
	code, _, raw = call(userA, "POST", "/api/skills/"+sysSkill.ID+"/fork", nil)
	if code != 201 {
		t.Fatalf("fork expected 201, got %d (%s)", code, raw)
	}
	forked := decodeSkill(raw)
	if forked.Scope != "user" || !forked.Editable {
		t.Fatalf("forked skill should be editable user skill: %+v", forked)
	}

	// 6. Account-level ownership isolation: userB cannot view/edit/delete userA's skill
	code, _, _ = call(userB, "GET", "/api/skills/"+forked.ID, nil)
	if code != 404 {
		t.Fatalf("userB GET userA skill expected 404, got %d", code)
	}
	code, _, _ = call(userB, "PUT", "/api/skills/"+forked.ID, map[string]any{
		"name": "劫持", "slug": forked.Slug, "instructions": "bad",
	})
	if code != 404 {
		t.Fatalf("userB PUT userA skill expected 404, got %d", code)
	}
	code, _, _ = call(userB, "DELETE", "/api/skills/"+forked.ID, nil)
	if code != 404 {
		t.Fatalf("userB DELETE userA skill expected 404, got %d", code)
	}

	// 7. Export & Import SKILL.md roundtrip
	code, _, raw = call(userA, "GET", "/api/skills/"+forked.ID+"/export", nil)
	if code != 200 {
		t.Fatalf("export expected 200, got %d", code)
	}
	var exp struct {
		Filename string `json:"filename"`
		Markdown string `json:"markdown"`
	}
	_ = json.Unmarshal(raw, &exp)
	if !strings.Contains(exp.Markdown, "---") || !strings.Contains(exp.Markdown, "主光 45 度") {
		t.Fatalf("unexpected exported markdown: %s", exp.Markdown)
	}

	code, _, raw = call(userB, "POST", "/api/skills/import", map[string]any{
		"markdown": exp.Markdown,
		"slug":     "imported-photo-skill",
	})
	if code != 201 {
		t.Fatalf("import expected 201, got %d (%s)", code, raw)
	}
	imported := decodeSkill(raw)
	if imported.Slug != "imported-photo-skill" || imported.Scope != "user" {
		t.Fatalf("unexpected imported skill: %+v", imported)
	}

	// 8. Live AG-UI /api/agent/stream activates explicit skill & emits CUSTOM "skills" event
	streamBody, _ := json.Marshal(map[string]any{
		"thread_id": "test_skill_thread",
		"surface":   "board",
		"mode_hint": "text",
		"skill_ids": []string{imported.ID},
		"messages":  []map[string]string{{"role": "user", "content": "给我写一段极简静物摄影文案"}},
	})
	req, _ := http.NewRequest("POST", ts.URL+"/api/agent/stream", bytes.NewReader(streamBody))
	req.Header.Set("X-User-Id", pubid.Encode(userB))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	sseBytes, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	sseText := string(sseBytes)
	if resp.StatusCode != 200 {
		t.Fatalf("agent stream status=%d body=%s", resp.StatusCode, sseText)
	}
	if !strings.Contains(sseText, `"type":"CUSTOM"`) || !strings.Contains(sseText, `"name":"skills"`) || !strings.Contains(sseText, `"imported-photo-skill"`) {
		t.Fatalf("expected AG-UI CUSTOM skills event with imported-photo-skill, got:\n%s", sseText)
	}
}
