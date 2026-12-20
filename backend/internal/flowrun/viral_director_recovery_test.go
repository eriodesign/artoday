package flowrun

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/agent"
)

func TestDirectorRecovery(t *testing.T) {
	e := newEnv(t) // guarded disposable MySQL only
	s, ctx := e.svc, t.Context()
	s.KeyFunc = func(context.Context, int64) string { return "offline" }
	var calls atomic.Int32
	s.Runner.Tool = func(context.Context, string, map[string]any, []agent.Reference, func(string, int)) (map[string]any, error) {
		calls.Add(1)
		return nil, errors.New("unexpected call")
	}
	insert := func(query string, args ...any) int64 {
		t.Helper()
		r, err := e.db.Exec(query, args...)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := r.LastInsertId()
		return id
	}
	req := automaticRelay()
	graph, _ := json.Marshal(req.Graph)
	inputs, _ := json.Marshal(req.Bindings)
	id := insert(`INSERT INTO ai_flow_runs(user_id,runner,app_id,title,graph_json,inputs_json,status,total,started_at,max_cost_usd)
		VALUES (?,?,'viral-video','offline',?,?,'running',1,NOW(),200)`, e.uid, s.Instance, graph, inputs)
	item := insert(`INSERT INTO ai_flow_run_items(run_id,item_index,inputs_json,status,attempts)
		VALUES (?,0,?,'running',1)`, id, inputs)
	hold := insert(`INSERT INTO ai_credit_holds(user_id,ref_type,ref_key,status,closed_at)
		VALUES (?,'flow_run',?,'closed',NOW())`, e.uid, strconv.FormatInt(id, 10))
	t.Cleanup(func() {
		for _, table := range []string{"ai_gateway_receipts", "ai_gateway_usage"} {
			_, _ = e.db.Exec("DELETE FROM "+table+" WHERE hold_id=?", hold)
		}
		_, _ = e.db.Exec("DELETE FROM ai_credit_holds WHERE id=?", hold)
	})
	insert(`INSERT INTO ai_gateway_receipts(request_ref,user_id,hold_id,http_status,next_check)
		VALUES (REPLACE(UUID(),'-',''),?,?,202,NOW())`, e.uid, hold)
	s.Start(e.root)
	if !s.Wait(id, 5*time.Second) {
		t.Fatal("recovery did not stop")
	}
	var status, msg string
	if err := e.db.QueryRow("SELECT status,error FROM ai_flow_runs WHERE id=?", id).Scan(&status, &msg); err != nil ||
		status != "interrupted" || msg != errDirectorUnsettled.Error() {
		t.Fatal(status, msg, err)
	}
	check := func(want bool) {
		t.Helper()
		err := s.guardDirectorRecovery(ctx, e.uid, id, &req.Graph, nil)
		if want && !errors.Is(err, errDirectorUnsettled) || !want && err != nil {
			t.Fatalf("expected blocked=%v, got %v", want, err)
		}
	}
	for _, state := range []string{"review", "settled"} {
		insert("UPDATE ai_gateway_receipts SET state=?, amount_micro=10000 WHERE hold_id=?", state, hold)
		check(true)
		if err := s.Resume(ctx, e.uid, id, 200); !errors.Is(err, errDirectorUnsettled) {
			t.Fatal("resume escaped guard", err)
		}
		for _, estimate := range []bool{true, false} {
			if _, err := s.RerunWithEstimate(ctx, e.uid, id, 0, RerunRequest{}, estimate); !errors.Is(err, errDirectorUnsettled) {
				t.Fatal("rerun escaped guard", err)
			}
		}
	}
	if calls.Load() != 0 {
		t.Fatal("interrupted work was resubmitted")
	}
	if err := s.guardDirectorRecovery(ctx, e.uid, id, &req.Graph, map[string]bool{"join": true}); err != nil {
		t.Fatal("local edit blocked", err)
	}
	old := previewRequest()
	if err := s.guardDirectorRecovery(ctx, e.uid, id, &old.Graph, nil); err != nil {
		t.Fatal("ordinary graph blocked", err)
	}
	for _, state := range []string{"refunded", "rejected"} {
		insert("UPDATE ai_gateway_receipts SET state=?,amount_micro=0 WHERE hold_id=?", state, hold)
		check(false)
	}
	usage := insert("INSERT INTO ai_usage_records(user_id,kind,credits) VALUES (?,'video_gen',2)", e.uid)
	t.Cleanup(func() { _, _ = e.db.Exec("DELETE FROM ai_usage_records WHERE id=?", usage) })
	insert("INSERT INTO ai_gateway_usage(usage_id,user_id,hold_id,procurement_micro,credits) VALUES (?,?,?,10000,2)", usage, e.uid, hold)
	for _, state := range []string{"pending", "settled"} {
		insert("UPDATE ai_gateway_receipts SET state=?,amount_micro=10000 WHERE hold_id=?", state, hold)
		check(false)
	}
	// A completed synchronous image cannot cover the next accepted video.
	insert("UPDATE ai_gateway_receipts SET http_status=200 WHERE hold_id=?", hold)
	insert(`INSERT INTO ai_gateway_receipts(request_ref,user_id,hold_id,http_status,next_check)
		VALUES (REPLACE(UUID(),'-',''),?,?,202,NOW())`, e.uid, hold)
	check(true)
	insert("UPDATE ai_gateway_receipts SET http_status=200 WHERE hold_id=?", hold)
	check(false)
	insert("UPDATE ai_gateway_receipts SET amount_micro=10001 WHERE hold_id=?", hold)
	check(true)
	for _, n := range req.Graph.Nodes {
		if n.Tool != "concat_video" {
			insert("INSERT INTO ai_flow_run_steps(run_id,item_id,ref,tool,status) VALUES (?,?,?,?,'done')", id, item, n.Ref, n.Tool)
		}
	}
	check(false)
}
