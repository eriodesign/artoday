package billing

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
)

func TestRounding(t *testing.T) {
	cases := []struct{ in, reserve, settle float64 }{
		{0, 0, 0}, {0.3, 1, 1}, {4.5, 5, 5}, {5, 5, 5}, {5.0000000001, 5, 5}, {0.123, 1, 1}, {11.301, 12, 12}, {1e-12, 1, 1}, {2.8, 3, 3}, {10.5, 11, 11}, {7, 7, 7},
	}
	for _, c := range cases {
		if got := ReserveAmount(c.in); got != c.reserve {
			t.Errorf("ReserveAmount(%v) = %v, want %v", c.in, got, c.reserve)
		}
		if got := SettleAmount(c.in); got != c.settle {
			t.Errorf("SettleAmount(%v) = %v, want %v", c.in, got, c.settle)
		}
	}
	s := New(nil)
	if s.ToCredits(0.045) != 4.5 || ReserveAmount(s.ToCredits(0.045)) != 5 {
		t.Fatalf("1 credit = $0.01: %v", s.ToCredits(0.045))
	}
	if ParseMode("ENFORCE") != ModeEnforce || ParseMode("off") != ModeOff || ParseMode("") != ModeTrack || ParseMode("x") != ModeTrack {
		t.Fatal("ParseMode")
	}
	e := &InsufficientError{Need: 12, Available: 5, Scope: "这一步"}
	if e.Error() != "积分不足：这一步预计 12 积分，可用 5 积分" {
		t.Fatalf("message: %s", e.Error())
	}
}

// Skip without a local database. Each test creates a user and cleans up its ledger.
func ledgerEnv(t *testing.T, balance float64) (*Service, int64, *sql.DB) {
	t.Helper()
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	if err := db.Migrate(context.Background(), conn, cfg.MigrationsDir); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	email := fmt.Sprintf("ledger-test-%d-%d@example.test", time.Now().UnixNano(), rand.Intn(1e6))
	r, err := conn.Exec(`INSERT INTO users (email, password_hash, credits_balance) VALUES (?, '', ?)`, email, balance)
	if err != nil {
		t.Fatal(err)
	}
	uid, _ := r.LastInsertId()
	t.Cleanup(func() {
		_, _ = conn.Exec(`DELETE FROM ai_credit_transactions WHERE user_id=?`, uid)
		_, _ = conn.Exec(`DELETE FROM ai_credit_holds WHERE user_id=?`, uid)
		_, _ = conn.Exec(`DELETE FROM ai_usage_records WHERE user_id=?`, uid)
		_, _ = conn.Exec(`DELETE FROM users WHERE id=?`, uid)
		conn.Close()
	})
	return New(conn), uid, conn
}

func kinds(t *testing.T, s *Service, uid int64) []string {
	t.Helper()
	rows, err := s.Entries(context.Background(), uid, 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	out := make([]string, 0, len(rows))
	for i := len(rows) - 1; i >= 0; i-- {
		out = append(out, fmt.Sprintf("%s %s", rows[i].Kind, FormatCredits(rows[i].Credits)))
	}
	return out
}

func TestReserveSettleRefundsDifference(t *testing.T) {
	s, uid, conn := ledgerEnv(t, 100)
	ctx := context.Background()
	ref := Ref{Type: "tool_call", Key: "tc_1", Label: "生成图像"}
	h, err := s.Reserve(ctx, uid, ref, 11.3) // → 12
	if err != nil || h.ID == 0 || h.Reserved != 12 {
		t.Fatalf("reserve: %+v %v", h, err)
	}
	if snap, _ := s.Snapshot(ctx, uid); snap.Balance != 100 || snap.Reserved != 12 || snap.Available != 88 {
		t.Fatalf("after reserve: %+v", snap)
	}
	out, err := s.Finish(ctx, uid, h, 4.561, true, &Usage{Kind: "image_gen"}) // → 5
	if err != nil || out == nil {
		t.Fatalf("finish: %v", err)
	}
	if out.Reserved != 12 || out.Charged != 5 || out.Refunded != 7 || out.Balance != 95 || out.Available != 95 {
		t.Fatalf("outcome %+v", out)
	}
	if got := fmt.Sprint(kinds(t, s, uid)); got != "[reserve -12 settle -5 refund 7]" {
		t.Fatalf("ledger %s", got)
	}
	rows, _ := s.Entries(ctx, uid, 50, 0)
	if rows[0].Label != "生成图像 · 退回" || rows[2].Label != "生成图像 · 预留" || *rows[0].RefID != "tc_1" || rows[1].BalanceAfter != 95 || rows[2].BalanceAfter != 100 || *rows[2].AvailableAfter != 88 {
		t.Fatalf("rows %+v", rows)
	}
	var usage float64
	_ = conn.QueryRow(`SELECT COALESCE(SUM(credits),0) FROM ai_usage_records WHERE user_id=?`, uid).Scan(&usage)
	if usage != 5 {
		t.Fatalf("usage record %v", usage)
	}
	// Charge the excess when settlement exceeds the hold.
	h2, _ := s.Reserve(ctx, uid, ref, 5)
	out, _ = s.Finish(ctx, uid, h2, 7.2, true, nil)
	if out.Charged != 8 || out.Refunded != 0 || out.Balance != 87 || out.Available != 87 {
		t.Fatalf("overrun %+v", out)
	}
	// Settle directly if a free estimate incurs a cost.
	out, _ = s.Finish(ctx, uid, Hold{Ref: ref}, 0.5, true, nil)
	if out == nil || out.Reserved != 0 || out.Charged != 1 || out.Balance != 86 {
		t.Fatalf("direct charge %+v", out)
	}
	// Pagination
	page, _ := s.Entries(ctx, uid, 2, 0)
	older, _ := s.Entries(ctx, uid, 50, page[1].ID.Int64())
	if len(page) != 2 || len(older) != 4 || older[0].ID >= page[1].ID {
		t.Fatalf("paging %d %d", len(page), len(older))
	}
}

func TestFailureRefundsEverything(t *testing.T) {
	s, uid, _ := ledgerEnv(t, 20)
	ctx := context.Background()
	h, _ := s.Reserve(ctx, uid, Ref{Type: "tool_call", Key: "tc_f", Label: "生成视频"}, 196)
	out, err := s.Finish(ctx, uid, h, 3, false, nil)
	if err != nil || out.Charged != 0 || out.Refunded != 196 || out.Balance != 20 || out.Available != 20 {
		t.Fatalf("failure %+v %v", out, err)
	}
	if got := fmt.Sprint(kinds(t, s, uid)); got != "[reserve -196 refund 196]" {
		t.Fatalf("ledger %s", got)
	}
	rows, _ := s.Entries(ctx, uid, 1, 0)
	if rows[0].Label != "生成视频 · 失败退回" {
		t.Fatalf("label %s", rows[0].Label)
	}
}

func TestEnforceBlocksAndTrackAllowsNegative(t *testing.T) {
	s, uid, conn := ledgerEnv(t, 5)
	ctx := context.Background()
	ref := Ref{Type: "tool_call", Key: "tc_e", Label: "换模特"}
	s.Mode = ModeEnforce
	_, err := s.Reserve(ctx, uid, ref, 11.5)
	var ie *InsufficientError
	if !errors.As(err, &ie) || ie.Error() != "积分不足：这一步预计 12 积分，可用 5 积分" {
		t.Fatalf("enforce: %v", err)
	}
	if err := s.Check(ctx, uid, Ref{Type: "flow_run"}, 30); err == nil || err.Error() != "积分不足：这次运行预计 30 积分，可用 5 积分" {
		t.Fatalf("check: %v", err)
	}
	var n int
	_ = conn.QueryRow(`SELECT COUNT(*) FROM ai_credit_holds WHERE user_id=?`, uid).Scan(&n)
	if n != 0 {
		t.Fatal("a refused reservation must not write anything")
	}
	if h, err := s.Reserve(ctx, uid, ref, 5); err != nil || h.ID == 0 {
		t.Fatalf("exactly the available amount is fine: %v", err)
	}
	s.Mode = ModeTrack
	if _, err := s.Reserve(ctx, uid, ref, 12); err != nil {
		t.Fatalf("track never blocks: %v", err)
	}
	if snap, _ := s.Snapshot(ctx, uid); snap.Available != -12 || snap.Reserved != 17 {
		t.Fatalf("track snapshot %+v", snap)
	}
	s.Mode = ModeOff
	if h, err := s.Reserve(ctx, uid, ref, 12); err != nil || h.ID != 0 {
		t.Fatalf("off writes nothing: %+v %v", h, err)
	}
	if out, _ := s.Finish(ctx, uid, Hold{Ref: ref}, 3, true, nil); out != nil {
		t.Fatal("off: no direct charge")
	}
}

func TestRefHoldsAndEnsureHeld(t *testing.T) {
	s, uid, _ := ledgerEnv(t, 10)
	ctx := context.Background()
	ref := Ref{Type: "flow_run", Key: "777001", Label: "组图换模特"}
	if _, err := s.ReserveRef(ctx, uid, ref, 8); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReserveRef(ctx, uid, ref, 1); err != nil { // Extend the existing reservation.
		t.Fatal(err)
	}
	if err := s.SettleRef(ctx, uid, ref, 4.5, &Usage{Kind: "image_gen", Label: "组图换模特 · 补画 · 结算"}); err != nil {
		t.Fatal(err)
	}
	s.Mode = ModeEnforce
	// Charging 4.5 rounds up to 5 and leaves 4 reserved. A second 4.5 estimate needs one more credit.
	if err := s.EnsureHeld(ctx, uid, ref, 4.5); err != nil {
		t.Fatal(err)
	}
	var ie *InsufficientError
	if err := s.EnsureHeld(ctx, uid, ref, 6); !errors.As(err, &ie) || ie.Scope != "这次运行" {
		t.Fatalf("ensure held: %v", err)
	}
	if err := s.ReleaseRef(ctx, uid, ref, "退回"); err != nil {
		t.Fatal(err)
	}
	tot := s.RefTotals(ctx, uid, "flow_run", []string{"777001"})["777001"]
	if tot.Reserved != 10 || tot.Charged != 5 || tot.Refunded != 5 || tot.Held != 0 {
		t.Fatalf("totals %+v", tot)
	}
	// Attribute late settlements to the completed run even after releasing its hold.
	if err := s.SettleRef(ctx, uid, ref, 1, nil); err != nil {
		t.Fatal(err)
	}
	if tot := s.RefTotals(ctx, uid, "flow_run", []string{"777001"})["777001"]; tot.Charged != 6 {
		t.Fatalf("late settle %+v", tot)
	}
	if snap, _ := s.Snapshot(ctx, uid); snap.Balance != 4 || snap.Reserved != 0 {
		t.Fatalf("snapshot %+v", snap)
	}
	if got := fmt.Sprint(kinds(t, s, uid)); got != "[reserve -8 reserve -1 settle -5 reserve -1 refund 5 settle -1]" {
		t.Fatalf("ledger %s", got)
	}
}

func TestSweepStaleReservations(t *testing.T) {
	s, uid, conn := ledgerEnv(t, 50)
	ctx := context.Background()
	stale, _ := s.Reserve(ctx, uid, Ref{Type: "tool_call", Key: "tc_crash", Label: "生成图像"}, 10)
	fresh, _ := s.Reserve(ctx, uid, Ref{Type: "tool_call", Key: "tc_live", Label: "生成图像"}, 5)
	if _, err := conn.Exec(`UPDATE ai_credit_holds SET updated_at = NOW() - INTERVAL 3 HOUR WHERE id=?`, stale.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SweepStale(ctx, 2*time.Hour); err != nil {
		t.Fatal(err)
	}
	var status string
	var refunded float64
	_ = conn.QueryRow(`SELECT status, refunded FROM ai_credit_holds WHERE id=?`, stale.ID).Scan(&status, &refunded)
	if status != "closed" || refunded != 10 {
		t.Fatalf("stale hold: %s %v", status, refunded)
	}
	_ = conn.QueryRow(`SELECT status FROM ai_credit_holds WHERE id=?`, fresh.ID).Scan(&status)
	if status != "open" {
		t.Fatal("a fresh reservation must stay")
	}
	if snap, _ := s.Snapshot(ctx, uid); snap.Reserved != 5 || snap.Available != 45 {
		t.Fatalf("snapshot %+v", snap)
	}
	rows, _ := s.Entries(ctx, uid, 1, 0)
	if rows[0].Kind != "refund" || rows[0].Label != "生成图像 · 超时退回" {
		t.Fatalf("sweep row %+v", rows[0])
	}
	// Charge a tool directly if its hold expired before completion.
	out, _ := s.Finish(ctx, uid, stale, 2, true, nil)
	if out.Charged != 2 || out.Balance != 48 || out.Available != 43 {
		t.Fatalf("late finish %+v", out)
	}
}

func TestGrant(t *testing.T) {
	s, uid, _ := ledgerEnv(t, 0)
	ctx := context.Background()
	s.Mode = ModeOff // Grants apply in all modes.
	snap, err := s.Grant(ctx, uid, 500, "首充赠送")
	if err != nil || snap.Balance != 500 || snap.Available != 500 {
		t.Fatalf("grant %+v %v", snap, err)
	}
	if snap, _ = s.Grant(ctx, uid, -20, "冲正"); snap.Balance != 480 {
		t.Fatalf("deduct %+v", snap)
	}
	rows, _ := s.Entries(ctx, uid, 10, 0)
	if len(rows) != 2 || rows[0].Kind != "adjust" || rows[0].Label != "扣减积分 · 冲正" || rows[1].Label != "发放积分 · 首充赠送" || rows[1].Credits != 500 {
		t.Fatalf("rows %+v", rows)
	}
	if _, err := s.Grant(ctx, 0, 5, ""); err == nil {
		t.Fatal("unknown user")
	}
}

func TestPublicRefID(t *testing.T) {
	key := func(s string) sql.NullString { return sql.NullString{String: s, Valid: true} }
	id := func(n int64) sql.NullInt64 { return sql.NullInt64{Int64: n, Valid: true} }
	cases := []struct {
		typ  string
		key  sql.NullString
		id   sql.NullInt64
		want string
	}{
		{"flow_run", key("42"), id(42), pubid.Encode(42)},
		{"tool_call", key("tc_1"), sql.NullInt64{}, "tc_1"},
		{"tool_call", key("123"), id(123), "123"}, // Tool call IDs are independent of database IDs.
		{"chat", key("chat_9"), sql.NullInt64{}, "chat_9"},
		{"node_run", sql.NullString{}, id(7), pubid.Encode(7)},
		{"admin", sql.NullString{}, sql.NullInt64{}, ""},
	}
	for _, c := range cases {
		if got := PublicRefID(c.typ, c.key, c.id); got != c.want {
			t.Fatalf("PublicRefID(%s, %v, %v) = %q, want %q", c.typ, c.key, c.id, got, c.want)
		}
	}
	b, _ := json.Marshal(Entry{ID: 5, HoldID: 0})
	if s := string(b); !strings.Contains(s, `"id":"`+pubid.Encode(5)+`"`) || !strings.Contains(s, `"hold_id":null`) {
		t.Fatalf("entry json %s", s)
	}
}

func TestTopupReceiptAndOrderAreSingleUse(t *testing.T) {
	svc, uid, conn := ledgerEnv(t, 20)
	ctx := context.Background()
	receipt := fmt.Sprintf("cash-%d-%d", uid, time.Now().UnixNano())
	t.Cleanup(func() {
		_, _ = conn.Exec("DELETE FROM ai_topups WHERE user_id=?", uid)
		_, _ = conn.Exec("DELETE FROM ai_bm_operations WHERE actor_id=? AND receipt IN (?,?)", uid, receipt, receipt+"x")
	})
	r, err := conn.Exec("INSERT INTO ai_topups(user_id,plan_id,plan_name,price_cents,credits) VALUES(?,1,'test',990,500)", uid)
	if err != nil {
		t.Fatal(err)
	}
	order, _ := r.LastInsertId()
	if _, err = svc.Adjust(ctx, uid, uid, 100, "人工充值", receipt, "test", order); !errors.Is(err, ErrTopupClosed) {
		t.Fatal("wrong amount accepted")
	}
	done := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			_, err := svc.Adjust(ctx, uid, uid, 500, "人工充值", receipt, "test", order)
			done <- err
		}()
	}
	a, b := <-done, <-done
	if (a == nil) == (b == nil) {
		t.Fatalf("expected exactly one successful credit: %v %v", a, b)
	}
	if _, err = svc.Adjust(ctx, uid, uid, 500, "人工充值", receipt+"x", "test", order); !errors.Is(err, ErrTopupClosed) {
		t.Fatal("order replay accepted")
	}
	if _, err = svc.Adjust(ctx, uid, uid, 500, "人工充值", receipt, "test", 0); err == nil {
		t.Fatal("receipt replay accepted")
	}
	if _, err = svc.Adjust(ctx, uid, uid, -521, "扣减积分", receipt+"x", "test", 0); err == nil {
		t.Fatal("manual overdraft accepted")
	}
	snapshot, err := svc.Snapshot(ctx, uid)
	if err != nil || snapshot.Available != 520 {
		t.Fatalf("%+v %v", snapshot, err)
	}
}

func TestWholeCreditsSignedAndRetail(t *testing.T) {
	s := New(nil)
	for _, tc := range []struct{ raw, expected float64 }{{0, 0}, {.004, 3}, {.01, 7}, {.015, 11}, {.002, 2}} {
		amount := s.BillableUSD(tc.raw * 7)
		if got := SettleAmount(s.ToCredits(amount)); got != tc.expected {
			t.Errorf("USD %v billed %v want %v", tc.raw, got, tc.expected)
		}
	}
	if FormatCredits(-.1) != "-1" || FormatCredits(-4.5) != "-5" || FormatCredits(2.8) != "3" {
		t.Fatal("signed credits")
	}
}
