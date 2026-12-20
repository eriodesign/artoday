package handlers_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/handlers"
	"creator-backend/internal/pubid"
	"creator-backend/internal/redisx"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/workflow"
	"creator-backend/internal/ws"
	"golang.org/x/crypto/bcrypt"
)

func TestFullStackEndToEndWithMockGateway(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	cfg.StorageDir = t.TempDir()
	// An installed platform key takes priority over mock mode. Never let
	// deterministic workflow and board assertions submit real generations.
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected billable request or platform credential")
			http.Error(w, "unexpected", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/health" {
			fmt.Fprint(w, `{"status":"ok"}`)
			return
		}
		fmt.Fprint(w, `{"data":[{"id":"test-image","code":"test-image","modality":"image"}]}`)
	}))
	defer gateway.Close()
	cfg.RustAIBaseURL = gateway.URL
	cfg.AIProvider = "mock"
	cfg.RustAIAPIKey, cfg.RustAICatalogKey = "", ""
	cfg.AppKey = "test-integration-secret-key-0123456789"

	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("skipping live DB integration test: %v", err)
	}
	defer sqlDB.Close()

	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatalf("migrate failed: %v", err)
	}

	rdb := redisx.New(cfg)
	hub := ws.NewHub(rdb)
	store := storage.New(cfg.StorageDir, cfg.UploadMaxSize)
	bill := billing.New(sqlDB)
	rustClient := rustai.NewClient(cfg.RustAIBaseURL, cfg.RustAIAPIKey)
	rustClient.DisplayName = cfg.EngineDisplayName
	mockCfg := *cfg
	mockCfg.AppKey = "" // disables reading/decrypting BM credentials
	exec := workflow.NewExecutor(&mockCfg, sqlDB, rdb, hub, store, bill, rustClient)
	agentEngine := agent.NewEngine(cfg, sqlDB, store, rustClient, exec)

	app := &handlers.App{
		Cfg: cfg, DB: sqlDB, RDB: rdb, Hub: hub,
		Storage: store, Billing: bill, RustAI: rustClient, Executor: exec, Agent: agentEngine,
	}

	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	// 1. Health check
	resp, err := http.Get(ts.URL + "/api/health")
	if err != nil {
		t.Fatalf("GET /api/health: %v", err)
	}
	var health map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&health)
	_ = resp.Body.Close()
	if resp.StatusCode != 200 || health["ok"] != true {
		t.Fatalf("unexpected health response (%d): %+v", resp.StatusCode, health)
	}
	t.Logf("1. /api/health OK: runtime=%v engine=%v deps=%+v", health["runtime"], health["engine"], health["deps"])

	// 2. Verify gateway status and public catalog without contacting a provider.
	resp, err = http.Get(ts.URL + "/api/rust-ai/status")
	if err != nil {
		t.Fatalf("GET /api/rust-ai/status: %v", err)
	}
	var rustStatusEnv struct {
		Code int            `json:"code"`
		Data map[string]any `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&rustStatusEnv)
	_ = resp.Body.Close()
	if rustStatusEnv.Code != 0 || rustStatusEnv.Data["online"] != true {
		t.Fatalf("Rust AI status failed: %+v", rustStatusEnv)
	}
	t.Logf("2. /api/rust-ai/status OK: base=%v total_models=%v latency_ms=%v modalities=%+v",
		rustStatusEnv.Data["base_url"], rustStatusEnv.Data["total_models"], rustStatusEnv.Data["latency_ms"], rustStatusEnv.Data["modality_counts"])

	// Signup has separate mail integration tests. Seed only the workflow fixture.
	email := fmt.Sprintf("go-e2e-%d@example.test", time.Now().UnixNano())
	hash, err := bcrypt.GenerateFromPassword([]byte("password123"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = sqlDB.Exec("INSERT INTO users(email,password_hash,name,credits_balance) VALUES(?,?,'Go E2E',20)", email, hash); err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Exec("DELETE FROM users WHERE email=?", email)
	token := authToken(t, ts.URL, email, "password123")
	if token == "" {
		t.Fatalf("failed to obtain JWT")
	}
	t.Logf("3. Auth JWT acquired (len=%d)", len(token))

	// 4. Providers list (verify ifashop_rust_ai priority 10)
	var provEnv struct {
		Code int              `json:"code"`
		Data []map[string]any `json:"data"`
	}
	doAuthJSON(t, "GET", ts.URL+"/api/providers", token, nil, &provEnv)
	if len(provEnv.Data) == 0 || provEnv.Data[0]["name"] != "ifashop_rust_ai" {
		t.Fatalf("expected ifashop_rust_ai as top provider, got %+v", provEnv.Data)
	}
	t.Logf("4. Top provider verified: %s (priority=%v)", provEnv.Data[0]["name"], provEnv.Data[0]["priority"])

	// 5. Node catalog + Templates
	var catEnv struct {
		Code int `json:"code"`
		Data struct {
			Nodes []map[string]any `json:"nodes"`
		} `json:"data"`
	}
	doAuthJSON(t, "GET", ts.URL+"/api/node-catalog", token, nil, &catEnv)
	if len(catEnv.Data.Nodes) < 20 {
		t.Fatalf("expected >= 20 catalog nodes, got %d", len(catEnv.Data.Nodes))
	}
	t.Logf("5. Node catalog loaded: %d nodes", len(catEnv.Data.Nodes))

	// 6. Create Project -> Save Multi-Node DAG -> Run -> Poll until success -> Cleanup
	var projEnv struct {
		Code int `json:"code"`
		Data struct {
			ID pubid.ID `json:"id"` // Public ID
		} `json:"data"`
	}
	doAuthJSON(t, "POST", ts.URL+"/api/projects", token, map[string]any{"name": "Go E2E Test"}, &projEnv)
	pid := projEnv.Data.ID
	if pid <= 0 {
		t.Fatalf("project create failed: %+v", projEnv)
	}
	defer func() {
		var delEnv map[string]any
		doAuthJSON(t, "DELETE", fmt.Sprintf("%s/api/projects/%d", ts.URL, pid), token, nil, &delEnv)
	}()

	var saveEnv struct {
		Code int `json:"code"`
		Data struct {
			WorkflowID pubid.ID `json:"workflow_id"`
		} `json:"data"`
	}
	doAuthJSON(t, "POST", fmt.Sprintf("%s/api/projects/%d/workflow/save", ts.URL, pid), token, map[string]any{
		"name": "RustAI DAG E2E",
		"nodes": []map[string]any{
			{"node_key": "p1", "type": "text_prompt", "position_x": 50, "position_y": 50, "config_json": map[string]any{"text": "luxury skincare serum bottle"}},
			{"node_key": "c1", "type": "prompt_concatenator", "position_x": 300, "position_y": 50, "config_json": map[string]any{"suffix": "minimalist studio lighting"}},
			{"node_key": "llm1", "type": "rust_ai_llm", "position_x": 550, "position_y": 50, "config_json": map[string]any{"model": "auto"}},
			{"node_key": "img1", "type": "rust_ai_image", "position_x": 800, "position_y": 50, "config_json": map[string]any{"model": "image/default", "aspect": "1:1", "count": 1}},
		},
		"edges": []map[string]any{
			{"source_node_key": "p1", "target_node_key": "c1", "source_handle": "text", "target_handle": "a"},
			{"source_node_key": "c1", "target_node_key": "llm1", "source_handle": "text", "target_handle": "prompt"},
			{"source_node_key": "llm1", "target_node_key": "img1", "source_handle": "text", "target_handle": "prompt"},
		},
	}, &saveEnv)
	wfID := saveEnv.Data.WorkflowID
	if wfID <= 0 {
		t.Fatalf("workflow save failed: %+v", saveEnv)
	}

	var runEnv struct {
		Code int `json:"code"`
		Data struct {
			RunID pubid.ID `json:"run_id"`
		} `json:"data"`
	}
	doAuthJSON(t, "POST", fmt.Sprintf("%s/api/workflow/%d/run", ts.URL, wfID), token, nil, &runEnv)
	runID := runEnv.Data.RunID
	if runID <= 0 {
		t.Fatalf("workflow run failed: %+v", runEnv)
	}

	deadline := time.Now().Add(5 * time.Second)
	var finalRun map[string]any
	for time.Now().Before(deadline) {
		var getRunEnv struct {
			Code int            `json:"code"`
			Data map[string]any `json:"data"`
		}
		doAuthJSON(t, "GET", fmt.Sprintf("%s/api/workflow/runs/%d", ts.URL, runID), token, nil, &getRunEnv)
		finalRun = getRunEnv.Data
		if st, _ := finalRun["status"].(string); st == "success" || st == "failed" || st == "partial_failed" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if finalRun["status"] != "success" {
		t.Fatalf("expected DAG run success, got %+v", finalRun)
	}
	t.Logf("6. E2E 4-node DAG run #%d completed with status=%v", runID, finalRun["status"])

	// 7. AG-UI 1.0 Streaming Agent SSE verification
	agBody, _ := json.Marshal(map[string]any{
		"project_id": pid,
		"messages": []map[string]string{
			{"role": "user", "content": "帮我写一条小红书精华液种草文案并生成3:4主图"},
		},
		"preferences": map[string]any{"aspect_ratio": "3:4"},
	})
	agReq, _ := http.NewRequest("POST", ts.URL+"/api/agent/stream", bytes.NewReader(agBody))
	agReq.Header.Set("Authorization", "Bearer "+token)
	agReq.Header.Set("Content-Type", "application/json")
	agResp, err := http.DefaultClient.Do(agReq)
	if err != nil {
		t.Fatalf("POST /api/agent/stream: %v", err)
	}
	defer agResp.Body.Close()
	if agResp.Header.Get("X-AG-UI-Protocol") != "1.0" {
		t.Fatalf("expected X-AG-UI-Protocol=1.0, got %q", agResp.Header.Get("X-AG-UI-Protocol"))
	}
	seenEvents := map[string]int{}
	sc := bufio.NewScanner(agResp.Body)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "data: ") {
			var ev map[string]any
			if json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev) == nil {
				if et, ok := ev["type"].(string); ok {
					seenEvents[et]++
				}
			}
		}
	}
	for _, must := range []string{"RUN_STARTED", "REASONING_CONTENT", "TOOL_CALL_START", "STATE_DELTA", "TOOL_CALL_RESULT", "TEXT_MESSAGE_CONTENT", "RUN_FINISHED"} {
		if seenEvents[must] == 0 {
			t.Fatalf("missing required AG-UI event %s; saw: %+v", must, seenEvents)
		}
	}
	t.Logf("7. AG-UI 1.0 SSE verified! events=%+v", seenEvents)

	// 8. Board surface (demo mode): plan CUSTOM event + board result contract, no workflow STATE_DELTA
	boardEvents := collectAGUI(t, ts.URL+"/api/agent/stream", token, map[string]any{
		"project_id": pid,
		"surface":    "board",
		"mode_hint":  "auto",
		"messages": []map[string]string{
			{"role": "user", "content": "帮我写一条小红书精华液种草文案并生成3:4主图，再做一段短视频"},
		},
		"preferences": map[string]any{"aspect_ratio": "3:4"},
	})
	var sawPlan bool
	var firstImage string
	kinds := map[string]int{}
	for _, ev := range boardEvents {
		switch ev["type"] {
		case "STATE_DELTA":
			t.Fatalf("board surface must not emit STATE_DELTA: %+v", ev)
		case "CUSTOM":
			if ev["name"] == "plan" {
				val, _ := ev["value"].(map[string]any)
				if steps, _ := val["steps"].([]any); len(steps) > 0 {
					sawPlan = true
				}
			}
		case "TOOL_CALL_RESULT":
			res, _ := ev["result"].(map[string]any)
			if res == nil {
				t.Fatalf("tool failed on board: %+v", ev)
			}
			kind, _ := res["kind"].(string)
			kinds[kind]++
			if _, ok := res["source_ids"].([]any); !ok {
				t.Fatalf("board result missing source_ids array: %+v", res)
			}
			if kind == "image" {
				imgs, _ := res["images"].([]any)
				remotes, _ := res["remote_urls"].([]any)
				if len(imgs) == 0 || len(remotes) != len(imgs) || res["aspect_ratio"] != "3:4" {
					t.Fatalf("bad image result: %+v", res)
				}
				firstImage, _ = imgs[0].(string)
			}
			if kind == "video" && res["url"] == "" {
				t.Fatalf("bad video result: %+v", res)
			}
		}
	}
	if !sawPlan || kinds["image"] == 0 || kinds["text"] == 0 || kinds["video"] == 0 {
		t.Fatalf("board agent incomplete: plan=%v kinds=%+v", sawPlan, kinds)
	}
	t.Logf("8. Board agent verified: kinds=%+v", kinds)

	// 9. Board direct image mode: multi-model compare with an @-referenced image
	directEvents := collectAGUI(t, ts.URL+"/api/agent/stream", token, map[string]any{
		"project_id": pid,
		"surface":    "board",
		"mode_hint":  "image",
		"messages":   []map[string]string{{"role": "user", "content": "把背景换成大理石"}},
		"references": []map[string]any{{"id": "el_test1", "label": "图1", "kind": "image", "url": firstImage, "width": 768, "height": 1024}},
		"preferences": map[string]any{
			"aspect_ratio": "1:1",
			"models":       []string{"model-a", "model-b"},
		},
	})
	results := 0
	for _, ev := range directEvents {
		if ev["type"] == "TOOL_CALL_RESULT" {
			res, _ := ev["result"].(map[string]any)
			ids, _ := res["source_ids"].([]any)
			if res == nil || len(ids) != 1 || ids[0] != "el_test1" {
				t.Fatalf("direct image result missing reference id: %+v", ev)
			}
			results++
		}
	}
	if results != 2 {
		t.Fatalf("expected 2 compare results, got %d", results)
	}
	t.Logf("9. Board direct compare mode verified")
}

func collectAGUI(t *testing.T, endpoint, token string, body map[string]any) []map[string]any {
	t.Helper()
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", endpoint, bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", endpoint, err)
	}
	defer resp.Body.Close()
	var events []map[string]any
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var ev map[string]any
		if json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev) == nil {
			events = append(events, ev)
		}
	}
	return events
}

func authToken(t *testing.T, baseURL, email, password string) string {
	t.Helper()
	payload, _ := json.Marshal(map[string]string{"email": email, "password": password, "name": "Go E2E"})
	resp, err := http.Post(baseURL+"/api/auth/login", "application/json", bytes.NewReader(payload))
	if err != nil {
		t.Fatalf("login failed: %v", err)
	}
	var out struct {
		Code int `json:"code"`
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	_ = resp.Body.Close()
	return out.Data.Token
}

func doAuthJSON(t *testing.T, method, url, token string, body any, dst any) {
	t.Helper()
	var r *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	} else {
		r = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		t.Fatalf("new req: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	if err := json.NewDecoder(resp.Body).Decode(dst); err != nil {
		t.Fatalf("decode %s %s: %v", method, url, err)
	}
}
