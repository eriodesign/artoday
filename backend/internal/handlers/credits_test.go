package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Cover balances, ledger entries, admin grants, run billing fields and HTTP 402 in enforce mode.
// Keep tool calls in demo mode with a mock provider and a KeyFunc returning an empty string.
func TestCreditsEndpointsDemoMode(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	cfg.AuthMode = "mock"
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}
	r, err := sqlDB.Exec(`INSERT INTO users (email, password_hash, credits_balance) VALUES (?, '', 20)`, fmt.Sprintf("credits-api-%d@example.test", time.Now().UnixNano()))
	if err != nil {
		t.Fatal(err)
	}
	uid, _ := r.LastInsertId()
	const adminID = 960001
	cfg.NodeAdminUserIDs = map[int64]bool{adminID: true}
	defer func() {
		for _, q := range []string{
			`DELETE FROM ai_credit_transactions WHERE user_id=?`, `DELETE FROM ai_credit_holds WHERE user_id=?`, `DELETE FROM ai_usage_records WHERE user_id=?`,
			`DELETE s FROM ai_flow_run_steps s JOIN ai_flow_runs r ON r.id=s.run_id WHERE r.user_id=?`,
			`DELETE i FROM ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id WHERE r.user_id=?`,
			`DELETE FROM ai_flow_runs WHERE user_id=?`, `DELETE FROM ai_assets WHERE user_id=?`, `DELETE FROM users WHERE id=?`,
		} {
			_, _ = sqlDB.Exec(q, uid)
		}
	}()

	store := storage.New(t.TempDir(), 20<<20)
	bill := billing.New(sqlDB)
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, DB: sqlDB, Storage: store, RustAI: rustai.NewClient("", ""), Credits: bill}
	flows := flowrun.NewService(sqlDB, eng, store)
	flows.KeyFunc = func(context.Context, int64) string { return "" }
	flows.Instance = fmt.Sprintf("test-credits-%d", time.Now().UnixNano())
	flows.Credits = bill
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	flows.Start(ctx)
	defer flows.Shutdown()
	cfg.AIRateLimitMin, cfg.AIRateLimitHour = 0, 0 // In-process fixture without a Redis client.
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store, Billing: bill, Agent: eng, Flows: flows}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	call := func(as int64, method, path string, body any) (int, string, map[string]any) {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(b))
		req.Header.Set("X-User-Id", pubid.Encode(as)) // Use a public ID here and a legacy numeric admin ID below.
		resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var env struct {
			Message string          `json:"message"`
			Data    json.RawMessage `json:"data"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&env)
		var m map[string]any
		if json.Unmarshal(env.Data, &m) != nil {
			var list []map[string]any
			if json.Unmarshal(env.Data, &list) == nil {
				m = map[string]any{"list": list}
			}
		}
		return resp.StatusCode, env.Message, m
	}

	code, _, m := call(uid, "GET", "/api/me/credits", nil)
	if code != 200 || m["balance"] != 20.0 || m["reserved"] != 0.0 || m["available"] != 20.0 || m["mode"] != "track" || m["credits_per_usd"] != 100.0 {
		t.Fatalf("credits %d %v", code, m)
	}
	if code, _, _ := call(uid, "POST", "/api/admin/credits/grant", map[string]any{"user_id": uid, "credits": 1000}); code != 403 {
		t.Fatalf("non-admin grant: %d", code)
	}
	if code, _, m := call(adminID, "POST", "/api/admin/credits/grant", map[string]any{"user_id": pubid.Encode(uid), "credits": 100, "note": "测试"}); code != 200 || m["balance"] != 120.0 || m["user_id"] != pubid.Encode(uid) {
		t.Fatalf("admin grant: %d %v", code, m)
	}
	// Without online payments, ordinary users cannot grant themselves credits through checkout.
	var planID int64
	if err := sqlDB.QueryRow(`SELECT id FROM ai_billing_plans ORDER BY id LIMIT 1`).Scan(&planID); err == nil {
		if code, msg, _ := call(uid, "POST", "/api/billing/checkout", map[string]any{"plan_id": pubid.Encode(planID)}); code != 403 || msg != "checkout_unavailable" {
			t.Fatalf("non-admin checkout: %d %s", code, msg)
		}
		if code, _, m := call(uid, "GET", "/api/me/credits", nil); code != 200 || m["balance"] != 120.0 {
			t.Fatalf("balance changed after refused checkout: %v", m)
		}
	}

	// Reserve a single image at the current rate. The zero-cost demo run releases the full amount.
	prices, err := bill.Prices(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	expected := billing.WholeCredits(bill.ToCredits(.045 * prices.Factor("image", "auto", "")))
	img := image.NewNRGBA(image.Rect(0, 0, 60, 80))
	for i := range img.Pix {
		img.Pix[i] = 180
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	sf, err := store.SaveBytes(buf.Bytes(), "png", "image/png", "p.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = sqlDB.Exec(`INSERT INTO ai_assets (user_id, type, source, filename, mime_type, file_size, width, height, url) VALUES (?, 'image', 'upload', 'p.png', 'image/png', 1, 60, 80, ?)`, uid, sf.URL)
	body := map[string]any{
		"app_id": "test", "title": "换背景",
		"graph": flowrun.Graph{Version: 1, Slots: []flowrun.Slot{{Key: "photo", Kind: "image", List: true}}, Fanout: []string{"photo"},
			Nodes: []flowrun.Node{{Ref: "n1", Tool: "edit_image", Name: "换背景", Args: map[string]any{"mode": "edit", "instruction": "white background"},
				Inputs: []flowrun.Input{{Arg: "image", From: "slot:photo"}}}},
			Outputs: map[string]string{"final": "node:n1"}},
		"bindings": map[string]any{"photo": []any{map[string]any{"kind": "image", "url": sf.URL, "width": 60, "height": 80}}},
	}
	body["item_overrides"] = []map[string]any{{"n1": map[string]any{"instruction": "blue background"}}}
	body["dry_run"] = true
	if code, _, m := call(uid, "POST", "/api/flow-runs", body); code != 200 || m["estimate"].(map[string]any)["credits"] != expected {
		t.Fatalf("dry run: %d %v", code, m)
	}
	body["dry_run"] = false
	code, msg, m := call(uid, "POST", "/api/flow-runs", body)
	if code != 201 {
		t.Fatalf("create: %d %s %v", code, msg, m)
	}
	runHash, _ := m["id"].(string)
	runID, ok := pubid.Decode(runHash)
	if !ok {
		t.Fatalf("run id is not a public id: %v", m["id"])
	}
	if !flows.Wait(runID, 20*time.Second) {
		t.Fatal("run did not finish")
	}
	// The poll handlers must close each cursor before acquiring another connection.
	originalLimit := sqlDB.Stats().MaxOpenConnections
	sqlDB.SetMaxOpenConns(1)
	_, _, m = call(uid, "GET", "/api/flow-runs/"+runHash, nil)
	if c, _ := m["credits"].(map[string]any); m["status"] != "done" || c["reserved"] != expected || c["charged"] != 0.0 || c["refunded"] != expected || c["held"] != 0.0 {
		t.Fatalf("run json: %v %v", m["status"], m["credits"])
	}
	items, _ := m["items"].([]any)
	if len(items) != 1 {
		t.Fatalf("run items: %v", items)
	}
	item, _ := items[0].(map[string]any)
	if steps, _ := item["steps"].([]any); len(steps) != 1 {
		t.Fatalf("expected one persisted step, got %v", item["steps"])
	}
	patches, _ := item["overrides"].(map[string]any)
	patch, _ := patches["n1"].(map[string]any)
	if patch["instruction"] != "blue background" {
		t.Fatalf("missing editable row override: %v", patches)
	}
	_, _, m = call(uid, "GET", "/api/flow-runs?app_id=test", nil)
	list, _ := m["list"].([]map[string]any)
	if len(list) != 1 || list[0]["credits"].(map[string]any)["reserved"] != expected {
		t.Fatalf("run list: %v", m)
	}

	if preview, _ := list[0]["preview"].([]any); len(preview) != 1 {
		t.Fatalf("expected one preview, got %v", m)
	}
	if code, _, older := call(uid, "GET", "/api/flow-runs?app_id=test&before="+runHash, nil); code != 200 || len(older["list"].([]map[string]any)) != 0 {
		t.Fatalf("history cursor included the boundary run: %v", older)
	}
	if code, _, next := call(uid, "GET", "/api/flow-runs?app_id=test&limit=1&before="+pubid.Encode(runID+1), nil); code != 200 || len(next["list"].([]map[string]any)) != 1 {
		t.Fatalf("history cursor lost an older run: %v", next)
	}
	if previews := app.flowPreviews(httptest.NewRequest("GET", "/", nil), []int64{runID, 0}); len(previews[runID]) != 1 || len(previews[0]) != 0 {
		t.Fatalf("unexpected batch previews %v", previews)
	}
	sqlDB.SetMaxOpenConns(originalLimit)

	// Page through entries newest first, from refund to hold to grant.
	_, _, m = call(uid, "GET", "/api/me/credit-ledger?limit=2", nil)
	rows, _ := m["rows"].([]any)
	if len(rows) != 2 || m["next_before_id"] == nil || m["available"] != 120.0 {
		t.Fatalf("ledger page: %v", m)
	}
	first := rows[0].(map[string]any)
	if first["kind"] != "refund" || first["credits"] != expected || first["label"] != "换背景 · 退回" || first["ref_type"] != "flow_run" || first["ref_id"] != runHash {
		t.Fatalf("ledger row %v", first)
	}
	if id, _ := first["id"].(string); len(id) != pubid.Len || m["next_before_id"] != rows[1].(map[string]any)["id"] {
		t.Fatalf("ledger row ids must be public ids: %v / next %v", first["id"], m["next_before_id"])
	}
	_, _, m = call(uid, "GET", fmt.Sprintf("/api/me/credit-ledger?before_id=%v", m["next_before_id"]), nil)
	if rows, _ := m["rows"].([]any); len(rows) != 1 || rows[0].(map[string]any)["label"] != "发放积分 · 测试" {
		t.Fatalf("ledger older: %v", m)
	}

	// Expect HTTP 402 insufficient_credits if an enforced reservation would exceed available funds.
	bill.Mode = billing.ModeEnforce
	if _, err := bill.Grant(context.Background(), uid, -116, "测试"); err != nil {
		t.Fatal(err)
	}
	code, msg, m = call(uid, "POST", "/api/flow-runs", body)
	if code != 402 || msg != billing.ErrCodeInsufficient || m["message"] != fmt.Sprintf("积分不足：这次运行预计 %.0f 积分，可用 4 积分", expected) || m["need"] != expected {
		t.Fatalf("enforce: %d %s %v", code, msg, m)
	}
	_, _, m = call(uid, "GET", "/api/me/credits", nil)
	if m["mode"] != "enforce" || m["available"] != 4.0 {
		t.Fatalf("credits after: %v", m)
	}
}
