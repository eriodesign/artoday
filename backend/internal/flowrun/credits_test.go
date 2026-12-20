package flowrun

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"testing"
	"time"

	"creator-backend/internal/billing"
)

// Simulate per-step costs with env.costs and demo tools to check reservation, settlement and final refund.
func creditsEnv(t *testing.T, balance float64) (*testEnv, *billing.Service) {
	t.Helper()
	env := newEnv(t)
	email := fmt.Sprintf("flow-credits-%d@example.test", time.Now().UnixNano())
	r, err := env.db.Exec(`INSERT INTO users (email, password_hash, credits_balance) VALUES (?, '', ?)`, email, balance)
	if err != nil {
		t.Fatal(err)
	}
	uid, _ := r.LastInsertId()
	env.uid = uid // Both newEnv cleanup and the tool callbacks read env.uid.
	db := env.db
	t.Cleanup(func() {
		for _, q := range []string{
			`DELETE FROM ai_credit_transactions WHERE user_id=?`, `DELETE FROM ai_credit_holds WHERE user_id=?`,
			`DELETE FROM ai_usage_records WHERE user_id=?`, `DELETE FROM users WHERE id=?`,
		} {
			_, _ = db.Exec(q, uid)
		}
	})
	bill := billing.New(env.db)
	env.svc.Credits = bill
	env.eng.Credits = bill // Tool calls within a run must share its hold.
	return env, bill
}

func (e *testEnv) stepCredits(runID int64) float64 {
	var usd float64
	_ = e.db.QueryRow(`SELECT COALESCE(SUM(cost_usd),0) FROM ai_flow_run_steps WHERE run_id=?`, runID).Scan(&usd)
	return math.Round(usd*100*100) / 100
}

func imageReserve(t *testing.T, bill *billing.Service) float64 {
	t.Helper()
	prices, err := bill.Prices(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	return billing.WholeCredits(bill.ToCredits(0.045 * prices.Factor("image", "auto", "")))
}

func TestFlowRunReservesSettlesPerStepAndReleases(t *testing.T) {
	env, bill := creditsEnv(t, 100)
	ctx := context.Background()
	env.costs = 0.004
	unit := imageReserve(t, bill)
	bind := map[string][]Value{"photo": {env.photo(0), env.photo(1)}}
	id, est, err := env.svc.Create(ctx, env.uid, &CreateRequest{AppID: "test", Title: "组图换模特", Graph: lockGraph(), Bindings: bind})
	if err != nil {
		t.Fatal(err)
	}
	if est.Credits != 4*unit {
		t.Fatalf("estimate credits %v (%+v)", est.Credits, est)
	}
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("run did not finish")
	}
	if run, items := env.status(id); run != "done" || items["done"] != 2 {
		t.Fatalf("run %s items %v", run, items)
	}
	key := strconv.FormatInt(id, 10)
	tot := bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key]
	charged := env.stepCredits(id)
	if charged <= 0 || tot.Reserved != 4*unit || tot.Charged != charged || math.Abs(tot.Refunded-(4*unit-tot.Charged)) > 1e-6 || tot.Held != 0 {
		t.Fatalf("totals %+v, steps cost %v credits", tot, charged)
	}
	snap, _ := bill.Snapshot(ctx, env.uid)
	if snap.Reserved != 0 || math.Abs(snap.Balance-(100-tot.Charged)) > 1e-6 {
		t.Fatalf("snapshot %+v", snap)
	}
	var toolHolds, settles, reserves, refunds int
	_ = env.db.QueryRow(`SELECT COUNT(*) FROM ai_credit_holds WHERE user_id=? AND ref_type='tool_call'`, env.uid).Scan(&toolHolds)
	_ = env.db.QueryRow(`SELECT SUM(reason='settle'), SUM(reason='reserve'), SUM(reason='refund') FROM ai_credit_transactions WHERE user_id=?`, env.uid).Scan(&settles, &reserves, &refunds)
	var paidSteps int
	_ = env.db.QueryRow(`SELECT COUNT(*) FROM ai_flow_run_steps WHERE run_id=? AND cost_usd>0`, id).Scan(&paidSteps)
	if toolHolds != 0 || reserves != 1 || refunds != 1 || settles != paidSteps {
		t.Fatalf("tool holds %d, reserves %d, refunds %d, settles %d (paid steps %d)", toolHolds, reserves, refunds, settles, paidSteps)
	}

	// Restart the second image at inpainting. Reserve only repeated steps and refund the remainder.
	if err := env.svc.RerunItem(ctx, env.uid, id, 1, "n4", nil); err != nil {
		t.Fatal(err)
	}
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("rerun did not finish")
	}
	tot = bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key]
	if tot.Reserved != 5*unit || tot.Held != 0 || math.Abs(tot.Reserved-tot.Charged-tot.Refunded) > 1e-6 {
		t.Fatalf("after rerun %+v", tot)
	}
}

func TestFlowRunEnforceAndCancelRelease(t *testing.T) {
	env, bill := creditsEnv(t, 5)
	perItem := 2 * imageReserve(t, bill)
	ctx := context.Background()
	bill.Mode = billing.ModeEnforce
	bind := map[string][]Value{"photo": {env.photo(0)}}
	_, est, err := env.svc.Create(ctx, env.uid, &CreateRequest{AppID: "test", Title: "t", Graph: lockGraph(), Bindings: bind})
	var ie *billing.InsufficientError
	if !errors.As(err, &ie) || err.Error() != fmt.Sprintf("积分不足：这次运行预计 %.0f 积分，可用 5 积分", perItem) || est.Credits != perItem {
		t.Fatalf("enforce create: %v (est %+v)", err, est)
	}
	var runs int
	_ = env.db.QueryRow(`SELECT COUNT(*) FROM ai_flow_runs WHERE user_id=?`, env.uid).Scan(&runs)
	if runs != 0 {
		t.Fatal("a refused run must not be created")
	}

	// With sufficient credit, reserve at creation and release all unused credits on cancellation.
	if _, err := bill.Grant(ctx, env.uid, 50, "测试"); err != nil {
		t.Fatal(err)
	}
	env.slow = 300 * time.Millisecond
	id, _, err := env.svc.Create(ctx, env.uid, &CreateRequest{AppID: "test", Title: "t", Graph: lockGraph(), Bindings: bind})
	if err != nil {
		t.Fatal(err)
	}
	if snap, _ := bill.Snapshot(ctx, env.uid); snap.Reserved != perItem || snap.Available != 55-perItem {
		t.Fatalf("reserved at create: %+v", snap)
	}
	time.Sleep(100 * time.Millisecond)
	if err := env.svc.Cancel(ctx, env.uid, id); err != nil {
		t.Fatal(err)
	}
	env.svc.Wait(id, 5*time.Second)
	if snap, _ := bill.Snapshot(ctx, env.uid); snap.Reserved != 0 || snap.Balance != 55 {
		t.Fatalf("after cancel: %+v", snap)
	}
	rows, _ := bill.Entries(ctx, env.uid, 1, 0)
	if rows[0].Kind != "refund" || rows[0].Label != "t · 取消退回" || rows[0].Credits != perItem {
		t.Fatalf("cancel refund %+v", rows[0])
	}
	// On resume, reserve only the remaining items.
	env.slow = 0
	if err := env.svc.Resume(ctx, env.uid, id, 0); err != nil {
		t.Fatal(err)
	}
	env.svc.Wait(id, 20*time.Second)
	key := strconv.FormatInt(id, 10)
	if tot := bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key]; tot.Reserved != 2*perItem || tot.Held != 0 {
		t.Fatalf("resume totals %+v", tot)
	}
}

func TestRetailPricingByNode(t *testing.T) {
	s := &Service{}
	p := billing.Pricing{Base: 7, Overrides: map[string]float64{"model:custom": 3, "type:video": 4}}
	quote := s.quote(context.Background(), 1, p)
	for _, tc := range []struct {
		tool, model string
		factor      float64
	}{
		{"generate_image", "other", 7}, {"generate_image", "custom", 3}, {"generate_video", "other", 4},
	} {
		n := &Node{Tool: tc.tool, Args: map[string]any{"model": tc.model}}
		actual, _ := quote(n)
		cost, _ := toolCost(n)
		if math.Abs(actual-math.Ceil(cost*tc.factor*100-1e-9)/100) > 1e-8 {
			t.Fatalf("node %+v quote %v", tc, actual)
		}
	}
}

func TestFlowRunCancelBeforeLoadingGraphReleasesReservation(t *testing.T) {
	env, bill := creditsEnv(t, 55)
	bill.Mode = billing.ModeEnforce
	s := env.svc
	s.MaxActivePerUser = 0
	bind := map[string][]Value{"photo": {env.photo(0)}}
	ctx := context.Background()
	id, _, err := s.Create(ctx, env.uid, &CreateRequest{AppID: "test", Title: "early", Graph: lockGraph(), Bindings: bind})
	if err != nil {
		t.Fatal(err)
	}
	before, err := bill.Snapshot(ctx, env.uid)
	if err != nil || before.Reserved <= 0 {
		t.Fatalf("initial reservation: %+v, %v", before, err)
	}
	// Hold the worker between registration in launch and its first query.
	// Cancelling here used to leave the job marked cancelled with a live hold.
	worker, cancel := context.WithCancelCause(ctx)
	s.mu.Lock()
	s.active[id] = cancel
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.active, id); s.mu.Unlock(); cancel(nil) }()
	if err := s.Cancel(ctx, env.uid, id); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(context.Cause(worker), errCancel) {
		t.Fatal("worker did not receive cancellation")
	}
	s.execute(worker, id)
	after, err := bill.Snapshot(ctx, env.uid)
	if err != nil || after.Reserved != 0 || after.Balance != before.Balance {
		t.Fatalf("early cancel: %+v, %v", after, err)
	}
	var items int
	if err := env.db.QueryRow("SELECT COUNT(*) FROM ai_flow_run_items WHERE run_id=? AND status='cancelled'", id).Scan(&items); err != nil || items != 1 {
		t.Fatalf("cancelled items %d, %v", items, err)
	}
}
