package handlers

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/linkimport"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/security"
	"creator-backend/internal/storage"
)

// Test assets, app versions, API keys, specifications, v1 runs, signed webhooks and per-item overrides.
// Use a local database and demo mode with an empty KeyFunc to avoid external calls. JWT mode exercises API keys.
func TestLibraryVersionsAndOpenAPI(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	cfg.AuthMode = "jwt"
	if cfg.AppKey == "" {
		cfg.AppKey = "openapi-test-key"
	}
	cfg.AppURL = "https://creator.test"
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}
	pubid.SetKey(cfg.AppKey)
	dir := t.TempDir()
	store := storage.New(dir, 40<<20)
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, DB: sqlDB, Storage: store, RustAI: rustai.NewClient("", "")}
	flows := flowrun.NewService(sqlDB, eng, store)
	flows.KeyFunc = func(context.Context, int64) string { return "" }
	flows.Instance = fmt.Sprintf("test-openapi-%d", time.Now().UnixNano())
	cfg.AIRateLimitMin, cfg.AIRateLimitHour = 0, 0 // In-process fixture without a Redis client.
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store, Agent: eng, Flows: flows}
	flows.OnRunFinished = app.DeliverRunWebhook
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	flows.Start(ctx)
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	uid := 960000 + rand.Int63n(9999)
	if _, err := sqlDB.Exec(`INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, 'x', 'api test')`, uid, fmt.Sprintf("api%d@test.local", uid)); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	defer func() {
		_, _ = sqlDB.Exec(`DELETE s FROM ai_flow_run_steps s JOIN ai_flow_runs r ON r.id=s.run_id WHERE r.user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE i FROM ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id WHERE r.user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_flow_runs WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_assets WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_template_versions WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_templates WHERE author_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_api_keys WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_app_specs WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_credit_holds WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_credit_transactions WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_usage_records WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM users WHERE id=?`, uid)
	}()
	jwt, err := security.SignJWT(cfg.AppKey, map[string]any{"sub": pubid.Encode(uid)}, 3600)
	if err != nil {
		t.Fatal(err)
	}

	call := func(auth, method, path string, body any) (int, string, json.RawMessage) {
		t.Helper()
		var rd io.Reader = bytes.NewReader(nil)
		if s, ok := body.(string); ok {
			rd = strings.NewReader(s)
		} else if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rd)
		if auth != "" {
			req.Header.Set("Authorization", "Bearer "+auth)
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

	// An image owned by this user with both a file and an ai_assets row.
	img := image.NewNRGBA(image.Rect(0, 0, 400, 500))
	for y := 0; y < 500; y++ {
		for x := 0; x < 400; x++ {
			img.Set(x, y, color.NRGBA{200, 120, 80, 255})
		}
	}
	_ = os.MkdirAll(filepath.Join(dir, "uploads"), 0o755)
	f, _ := os.Create(filepath.Join(dir, "uploads", "p.png"))
	_ = png.Encode(f, img)
	f.Close()
	ins := func(source, url, group string, fav int) int64 {
		var g any
		if group != "" {
			g = group
		}
		res, err := sqlDB.Exec(`INSERT INTO ai_assets (user_id, type, source, filename, original_filename, group_name, favorite, width, height, url) VALUES (?, 'image', ?, 'p.png', ?, ?, ?, 400, 500, ?)`,
			uid, source, "商品 "+source+".png", g, fav, url)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := res.LastInsertId()
		return id
	}
	photo := ins("upload", "/storage/uploads/p.png", "GLP007", 0)
	ins("external", "/storage/imports/x.png", "", 0)
	ins("ai_generated", "/storage/generated/mask.png", "", 0)
	gen := ins("ai_generated", "/storage/generated/final.png", "", 0)

	// Asset library.
	type libResp struct {
		Items []struct {
			ID       string `json:"id"`
			Source   string `json:"source"`
			Group    any    `json:"group"`
			Favorite bool   `json:"favorite"`
			Name     string `json:"name"`
		} `json:"items"`
	}
	lib := func(q string) libResp {
		t.Helper()
		code, msg, raw := call(jwt, "GET", "/api/assets"+q, nil)
		if code != 200 {
			t.Fatalf("library %s: %d %s", q, code, msg)
		}
		var l libResp
		_ = json.Unmarshal(raw, &l)
		return l
	}
	if l := lib(""); len(l.Items) != 2 {
		t.Fatalf("photos scope should list upload + import only, got %d", len(l.Items))
	}
	if code, _, _ := call(jwt, "POST", "/api/assets/favorite", map[string]any{"url": "https://creator.test/storage/generated/final.png?sig=x", "group": "GLP007"}); code != 200 {
		t.Fatalf("favorite by url: %d", code)
	}
	if l := lib("?scope=favorites"); len(l.Items) != 1 || l.Items[0].ID != pubid.Encode(gen) {
		t.Fatalf("favorites: %+v", l.Items)
	}
	if l := lib("?scope=all&group=GLP007"); len(l.Items) != 2 {
		t.Fatalf("group GLP007 should have the photo and the favorite: %+v", l.Items)
	}
	if l := lib("?scope=generated"); len(l.Items) != 2 {
		t.Fatalf("generated scope: %d", len(l.Items))
	}
	if code, _, raw := call(jwt, "PUT", "/api/assets/"+pubid.Encode(photo), map[string]any{"hidden": true}); code != 200 || !strings.Contains(string(raw), pubid.Encode(photo)) {
		t.Fatalf("hide: %d", code)
	}
	if l := lib("?q=upload"); len(l.Items) != 0 {
		t.Fatalf("hidden asset still listed")
	}
	_, _ = sqlDB.Exec(`UPDATE ai_assets SET hidden = 0 WHERE id = ?`, photo)

	// File filters are applied before LIMIT, including old image-typed sound
	// effects and PDFs stored alongside plain files.
	for _, f := range []struct{ name, kind, mime string }{
		{"a.MP3", "image", ""}, {"b.mp4", "video", "video/mp4"}, {"c.bin", "other", "application/pdf"},
		{"d.txt", "other", "text/plain"}, {"e.zip", "other", "application/zip"}, {"f.png", "image", "image/png"},
	} {
		if _, err := sqlDB.Exec(`INSERT INTO ai_assets (user_id, type, source, filename, group_name, mime_type, url) VALUES (?, ?, 'upload', ?, 'media', ?, ?)`,
			uid, f.kind, f.name, f.mime, "/storage/uploads/"+f.name); err != nil {
			t.Fatal(err)
		}
	}
	for kind, want := range map[string]string{"audio": "a.MP3", "video": "b.mp4", "pdf": "c.bin", "image": "f.png", "other": "e.zip"} {
		l := lib("?group=media&limit=1&type=" + kind)
		if len(l.Items) != 1 || l.Items[0].Name != want {
			t.Fatalf("filter %s should return %s, got %+v", kind, want, l.Items)
		}
	}
	if l := lib("?group=media&type=other"); len(l.Items) != 2 || l.Items[1].Name != "d.txt" {
		t.Fatalf("other should include TXT and ZIP only: %+v", l.Items)
	}

	// My apps and versions.
	code, msg, raw := call(jwt, "POST", "/api/templates", map[string]any{"name": "我的白底", "category": "board_recipe", "workflow_json": map[string]any{"v": 1}})
	if code != 201 {
		t.Fatalf("create template: %d %s", code, msg)
	}
	var tpl struct {
		ID      string `json:"id"`
		Version int    `json:"version"`
	}
	_ = json.Unmarshal(raw, &tpl)
	if code, _, raw := call(jwt, "PUT", "/api/templates/"+tpl.ID, map[string]any{"workflow_json": map[string]any{"v": 2}, "note": "改了比例"}); code != 200 || !strings.Contains(string(raw), `"version":2`) {
		t.Fatalf("update template: %d %s", code, raw)
	}
	_, _, raw = call(jwt, "GET", "/api/templates/"+tpl.ID+"/versions", nil)
	var vers []struct {
		Version int    `json:"version"`
		Note    string `json:"note"`
	}
	_ = json.Unmarshal(raw, &vers)
	if len(vers) != 2 || vers[0].Version != 2 || vers[0].Note != "改了比例" || vers[1].Version != 1 {
		t.Fatalf("versions: %+v", vers)
	}
	if code, _, raw := call(jwt, "POST", "/api/templates/"+tpl.ID+"/versions/1/restore", nil); code != 200 || !strings.Contains(string(raw), `"v":1`) || !strings.Contains(string(raw), `"version":3`) {
		t.Fatalf("restore: %d %s", code, raw)
	}

	// Public API.
	code, _, raw = call(jwt, "POST", "/api/me/api-keys", map[string]any{"name": "ERP"})
	var key struct {
		ID, Key, Prefix string
	}
	_ = json.Unmarshal(raw, &key)
	if code != 201 || !strings.HasPrefix(key.Key, "ck_") || len(key.Key) != 43 || !strings.HasPrefix(key.Key, key.Prefix) {
		t.Fatalf("create key: %d %+v", code, key)
	}
	if code, _, _ := call(key.Key, "GET", "/api/assets", nil); code != 401 {
		t.Fatalf("api key must not work outside /api/v1: %d", code)
	}
	if code, _, _ := call("ck_nope", "GET", "/api/v1/apps", nil); code != 401 {
		t.Fatalf("bad key: %d", code)
	}
	if code, msg, _ := call(key.Key, "POST", "/api/v1/apps/white_main/runs", map[string]any{}); code != 404 {
		t.Fatalf("app not enabled should 404: %d %s", code, msg)
	}
	graph := map[string]any{
		"version": 1,
		"slots":   []any{map[string]any{"key": "product", "kind": "image", "list": true}},
		"fanout":  []any{"product"},
		"nodes":   []any{map[string]any{"ref": "f1", "tool": "fit_canvas", "args": map[string]any{"width": 600, "height": 600, "fill": 0.8, "background": "#FFFFFF"}, "inputs": []any{map[string]any{"arg": "image", "from": "slot:product"}}}},
		"outputs": map[string]any{"final": "node:f1"},
	}
	spec := map[string]any{
		"title":  "白底主图",
		"graph":  graph,
		"slots":  []any{map[string]any{"key": "product", "label": "商品图", "kind": "image", "mode": "batch", "required": true, "max": 12}},
		"fields": []any{map[string]any{"name": "size", "label": "边长", "ref": "f1", "key": "width", "type": "number", "options": []any{600, 800}}},
	}
	if code, msg, _ := call(jwt, "PUT", "/api/apps/tpl:white_main/spec", spec); code != 200 {
		t.Fatalf("put spec: %d %s", code, msg)
	}
	_, _, raw = call(key.Key, "GET", "/api/v1/apps", nil)
	if !strings.Contains(string(raw), `"app_id":"white_main"`) {
		t.Fatalf("v1 apps: %s", raw)
	}
	if code, _, raw := call(key.Key, "POST", "/api/v1/apps/white_main/runs", map[string]any{"inputs": map[string]any{"product": []any{pubid.Encode(photo)}}, "settings": map[string]any{"size": 700}}); code != 422 || !strings.Contains(string(raw), "invalid_setting") {
		t.Fatalf("setting outside options should be rejected: %d %s", code, raw)
	}
	if code, _, raw := call(key.Key, "POST", "/api/v1/apps/white_main/runs", map[string]any{"inputs": map[string]any{"product": []any{"x"}}, "webhook": "http://127.0.0.1:9/hook"}); code != 422 || !strings.Contains(string(raw), "invalid_webhook") {
		t.Fatalf("private webhook should be rejected by default policy: %d %s", code, raw)
	}

	// Local webhook receiver with loopback enabled for tests.
	got := make(chan *http.Request, 1)
	gotBody := make(chan []byte, 1)
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got <- r
		gotBody <- b
		w.WriteHeader(204)
	}))
	defer hook.Close()
	hu, _ := url.Parse(hook.URL)
	prev := webhookPolicy
	webhookPolicy = linkimport.Policy{AllowIP: func(ip netip.Addr) bool { return ip.IsLoopback() }, AllowPort: func(p string) bool { return p == hu.Port() }}
	defer func() { webhookPolicy = prev }()

	code, msg, raw = call(key.Key, "POST", "/api/v1/apps/white_main/runs", map[string]any{
		"inputs": map[string]any{"product": []any{pubid.Encode(photo)}}, "settings": map[string]any{"size": 800}, "webhook": hook.URL + "/done",
	})
	if code != 201 {
		t.Fatalf("v1 run: %d %s %s", code, msg, raw)
	}
	var run struct {
		RunID     string `json:"run_id"`
		StatusURL string `json:"status_url"`
	}
	_ = json.Unmarshal(raw, &run)
	rid, _ := pubid.Parse(run.RunID)
	if !strings.HasSuffix(run.StatusURL, "/api/v1/runs/"+run.RunID) || !flows.Wait(rid, 30*time.Second) {
		t.Fatalf("run did not finish: %+v", run)
	}
	var gj string
	_ = sqlDB.QueryRow(`SELECT graph_json FROM ai_flow_runs WHERE id = ?`, rid).Scan(&gj)
	if !strings.Contains(strings.ReplaceAll(gj, " ", ""), `"width":800`) {
		t.Fatalf("setting not applied to the graph: %s", gj)
	}
	select {
	case req := <-got:
		body := <-gotBody
		sec, _ := app.webhookSecret(context.Background(), uid, false)
		mac := hmac.New(sha256.New, []byte(sec))
		mac.Write(body)
		if req.Header.Get("X-Creator-Signature") != "sha256="+hex.EncodeToString(mac.Sum(nil)) {
			t.Fatalf("bad signature")
		}
		var p map[string]any
		_ = json.Unmarshal(body, &p)
		outs, _ := p["outputs"].([]any)
		if p["status"] != "done" || len(outs) != 1 || !strings.HasPrefix(fmt.Sprint(outs[0].(map[string]any)["url"]), "https://creator.test/storage/") {
			t.Fatalf("webhook payload: %s", body)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("webhook not delivered")
	}
	code, _, raw = call(key.Key, "GET", "/api/v1/runs/"+run.RunID, nil)
	if code != 200 || !strings.Contains(string(raw), `"status":"done"`) {
		t.Fatalf("v1 get run: %d %s", code, raw)
	}
	// Persist the delivery result in the run metadata.
	time.Sleep(200 * time.Millisecond)
	var meta string
	_ = sqlDB.QueryRow(`SELECT meta_json FROM ai_flow_runs WHERE id = ?`, rid).Scan(&meta)
	if !strings.Contains(strings.ReplaceAll(meta, " ", ""), `"webhook_status":"delivered"`) {
		t.Fatalf("webhook status not recorded: %s", meta)
	}

	// Revoked keys must fail.
	if code, _, _ := call(jwt, "DELETE", "/api/me/api-keys/"+key.ID, nil); code != 200 {
		t.Fatal("revoke failed")
	}
	if code, _, _ := call(key.Key, "GET", "/api/v1/apps", nil); code != 401 {
		t.Fatalf("revoked key still works: %d", code)
	}

	// Spreadsheet batch with a different side length for each item.
	second := ins("upload", "/storage/uploads/p.png", "", 0)
	code, msg, raw = call(jwt, "POST", "/api/flow-runs", map[string]any{
		"app_id": "tpl:white_main", "title": "表格批量", "graph": graph,
		"bindings":       map[string]any{"product": []any{map[string]any{"kind": "image", "url": "/storage/uploads/p.png"}, map[string]any{"kind": "image", "url": "/storage/uploads/p.png"}}},
		"item_overrides": []any{map[string]any{"f1": map[string]any{"width": 300, "height": 300}}, map[string]any{"f1": map[string]any{"width": 500, "height": 500}}},
	})
	if code != 201 {
		t.Fatalf("batch run: %d %s %s", code, msg, raw)
	}
	_ = second
	var br struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(raw, &br)
	bid, _ := pubid.Parse(br.ID)
	if !flows.Wait(bid, 30*time.Second) {
		t.Fatal("batch run did not finish")
	}
	rows, _ := sqlDB.Query(`SELECT final_json FROM ai_flow_run_items WHERE run_id = ? ORDER BY item_index`, bid)
	var widths []int
	for rows.Next() {
		var fj string
		_ = rows.Scan(&fj)
		var vals []flowrun.Value
		_ = json.Unmarshal([]byte(fj), &vals)
		if len(vals) == 1 {
			widths = append(widths, vals[0].Width)
		}
	}
	rows.Close()
	if len(widths) != 2 || widths[0] != 300 || widths[1] != 500 {
		t.Fatalf("per-item overrides not applied: %v", widths)
	}
	if code, _, raw := call(jwt, "POST", "/api/flow-runs", map[string]any{"app_id": "x", "title": "x", "graph": graph,
		"bindings":       map[string]any{"product": []any{map[string]any{"kind": "image", "url": "/storage/uploads/p.png"}}},
		"item_overrides": []any{map[string]any{"nope": map[string]any{"width": 1}}}}); code != 422 || !strings.Contains(string(raw), "") {
		t.Fatalf("override to unknown node should be rejected: %d", code)
	}
}
