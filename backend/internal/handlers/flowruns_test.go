package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

func newViralFlowTestApp(t *testing.T) (*App, int64) {
	t.Helper()
	name := os.Getenv("DB_DATABASE")
	if name != "creator_test" && !strings.HasPrefix(name, "creator_test_") {
		t.Skip("requires an isolated creator_test_* database with the flow migrations")
	}
	cfg := config.Load()
	if cfg.DBDatabase != name {
		t.Fatal("unexpected database")
	}
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no test database: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	conn.SetMaxOpenConns(1)
	if _, err = conn.Exec("SELECT work_id FROM ai_flow_runs LIMIT 0"); err != nil {
		t.Skip("requires the migrated flowrun test schema")
	}
	uid := time.Now().UnixNano()
	t.Cleanup(func() {
		conn.Exec("DELETE FROM ai_flow_run_steps WHERE run_id IN (SELECT id FROM ai_flow_runs WHERE user_id=?)", uid)
		conn.Exec("DELETE FROM ai_flow_run_items WHERE run_id IN (SELECT id FROM ai_flow_runs WHERE user_id=?)", uid)
		conn.Exec("DELETE FROM ai_flow_runs WHERE user_id=?", uid)
	})
	store := storage.New(t.TempDir(), 1<<20)
	return &App{DB: conn, Cfg: cfg, Flows: flowrun.NewService(conn, nil, store), Storage: store}, uid
}

type firstFlushWriter struct {
	*httptest.ResponseRecorder
	ready chan struct{}
}

func (w *firstFlushWriter) Flush() {
	w.ResponseRecorder.Flush()
	if w.ready != nil {
		close(w.ready)
		w.ready = nil
	}
}

func TestViralProgressAuthorizedSnapshotThenDeltas(t *testing.T) {
	a, uid := newViralFlowTestApp(t)
	ctx, stop := context.WithTimeout(t.Context(), 8*time.Second)
	defer stop()
	ready, started := make(chan struct{}), make(chan struct{})
	a.Flows.Engine = &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}}
	a.Flows.KeyFunc = func(context.Context, int64) string { return "" }
	a.Flows.Instance = "test-video-progress"
	a.Flows.Runner.Tool = func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		progress("拆解视频", 20)
		close(started)
		select {
		case <-ready:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		progress("核对分镜", 90)
		return map[string]any{"kind": "text", "text": "done"}, nil
	}
	a.Flows.Start(ctx)
	defer a.Flows.Shutdown()
	id, _, err := a.Flows.Create(ctx, uid, &flowrun.CreateRequest{
		AppID: "viral-video", Title: "test",
		Graph: flowrun.Graph{Version: 1, Outputs: map[string]string{"final": "node:plan"}, Nodes: []flowrun.Node{{Ref: "plan", Tool: "analyze_video"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("runner did not start")
	}
	read := func(actor int64, w http.ResponseWriter, accept string) {
		req := httptest.NewRequestWithContext(httpx.WithUserID(ctx, actor), http.MethodGet, "/api/flow-runs", nil)
		req.SetPathValue("id", pubid.Encode(id))
		req.Header.Set("Accept", accept)
		a.GetFlowRun(w, req)
	}
	other := httptest.NewRecorder()
	read(uid+1, other, "text/event-stream")
	if other.Code == 200 || strings.Contains(other.Body.String(), "拆解视频") {
		t.Fatal("unauthorized progress subscription")
	}
	jsonView := httptest.NewRecorder()
	read(uid, jsonView, "application/json")
	if jsonView.Code != 200 || !strings.Contains(jsonView.Body.String(), `"progress_events"`) {
		t.Fatal("missing polling fallback", jsonView.Body)
	}
	sse := &firstFlushWriter{httptest.NewRecorder(), ready}
	read(uid, sse, "text/event-stream")
	if sse.Header().Get("Content-Type") != "text/event-stream" || !a.Flows.Wait(id, time.Second) {
		t.Fatal("no event stream or runner did not finish", sse.Body)
	}
	body := sse.Body.String()
	for _, want := range []string{`"kind":"snapshot"`, `"estimated_seconds":12`, `"started_at":"`, `"updated_at":"`, "拆解视频", `"kind":"progress"`, "核对分镜", `"kind":"refresh"`} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %s from %s", want, body)
		}
	}
	final := httptest.NewRecorder()
	read(uid, final, "text/event-stream")
	if final.Code != 200 || !strings.Contains(final.Body.String(), `"status":"done"`) || strings.Contains(final.Body.String(), "progress_events") {
		t.Fatal("terminal runs must return a clean durable snapshot", final.Body)
	}
}

func TestViralReviewStateListAndDetail(t *testing.T) {
	a, uid := newViralFlowTestApp(t)
	conn := a.DB
	const (
		qa    = `{"viral_preview":{"token":"pending-secret","ref":"video1","join":"join"}}`
		video = `[{"kind":"video","url":"/storage/film.mp4"}]`
	)
	want := map[string]string{}
	var pendingID string
	for _, tc := range []struct {
		app, run, item string
		total          int
		check, final   any
		state          string
	}{
		{"viral-video", "done", "needs_review", 1, qa, "null", "first_take"},
		{"viral-video", "done", "needs_review", 1, qa, nil, "first_take"},
		{"viral-video", "done", "needs_review", 1, qa, "[]", "first_take"},
		{"viral-video", "done", "needs_review", 1, nil, video, "attention"},
		{"viral-video", "done", "needs_review", 1, qa, video, "attention"},
		{"viral-video", "done", "needs_review", 1, `{"viral_preview":{"token":true}}`, nil, ""},
		{"viral-video", "done", "needs_review", 1, nil, nil, ""},
		{"viral-video", "done", "done", 1, qa, video, ""},
		{"viral-video", "running", "needs_review", 1, qa, nil, ""},
		{"viral-video", "done", "needs_review", 2, qa, nil, ""},
		{"other", "done", "needs_review", 1, nil, video, ""},
	} {
		r, err := conn.Exec("INSERT INTO ai_flow_runs(user_id,app_id,status,total,graph_json,inputs_json) VALUES (?,?,?,?, '{}','{}')", uid, tc.app, tc.run, tc.total)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := r.LastInsertId()
		public := pubid.Encode(id)
		want[public] = tc.state
		if tc.state == "first_take" {
			pendingID = public
		}
		item, err := conn.Exec("INSERT INTO ai_flow_run_items(run_id,item_index,status,inputs_json,qa_json,final_json,overrides_json) VALUES (?,0,?,'{}',?,?,?)", id, tc.item, tc.check, tc.final, `{"join":{"viral_approve_first":"consumed-secret"}}`)
		if err != nil {
			t.Fatal(err)
		}
		if tc.state == "attention" {
			itemID, _ := item.LastInsertId()
			if _, err = conn.Exec("INSERT INTO ai_flow_run_steps(run_id,item_id,ref,tool,status,args_json) VALUES (?,?,'join','concat_video','done',?)", id, itemID, `{"viral_approve_first":"consumed-secret"}`); err != nil {
				t.Fatal(err)
			}
		}
	}
	get := func(user int64, id string) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(httpx.WithUserID(t.Context(), user), http.MethodGet, "/api/flow-runs", nil)
		w := httptest.NewRecorder()
		if id == "" {
			a.ListFlowRuns(w, r)
		} else {
			r.SetPathValue("id", id)
			a.GetFlowRun(w, r)
		}
		return w
	}
	list := get(uid, "")
	var page struct{ Data []map[string]any }
	if list.Code != 200 || json.Unmarshal(list.Body.Bytes(), &page) != nil || len(page.Data) != len(want) || strings.Contains(list.Body.String(), "secret") {
		t.Fatalf("invalid list %s", list.Body)
	}
	for _, row := range page.Data {
		id := row["id"].(string)
		detail := get(uid, id)
		var run struct{ Data map[string]any }
		if detail.Code != 200 || json.Unmarshal(detail.Body.Bytes(), &run) != nil {
			t.Fatalf("invalid detail %s", detail.Body)
		}
		for _, v := range []map[string]any{row, run.Data} {
			state, present := v["viral_review_state"]
			if present != (want[id] != "") || present && state != want[id] {
				t.Fatalf("unexpected state %v for %q", state, want[id])
			}
		}
		if row["app_id"] == "viral-video" && (strings.Contains(detail.Body.String(), "consumed-secret") || strings.Contains(detail.Body.String(), "pending-secret") != (want[id] == "first_take")) {
			t.Fatal("detail exposed a stale token or hid the pending owner's confirmation")
		}
	}
	if other := get(uid+1, pendingID); other.Code == 200 || strings.Contains(other.Body.String(), "pending-secret") {
		t.Fatal("another account read the preview")
	}
	if other := get(uid+1, ""); strings.Contains(other.Body.String(), "viral_review_state") {
		t.Fatal("another account saw a review label")
	}
}
