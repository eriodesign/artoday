package billing

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestEnforcedGatewayReceipts(t *testing.T) {
	s, uid, db := ledgerEnv(t, 10)
	s.Mode = ModeEnforce
	ctx := context.Background()
	var posts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			if len(r.Header.Get("X-Suanxi-Ref")) != 32 {
				t.Error("no receipt reference")
			}
			posts.Add(1)
			w.WriteHeader(202)
			return
		}
		refs := strings.Split(r.Header.Get("X-Suanxi-Refs"), ",")
		if len(refs) != 2 {
			t.Errorf("refs=%d", len(refs))
			return
		}
		fmt.Fprintf(w, "{\"currency\":\"USD\",\"items\":[{\"ref\":%q,\"job_id\":\"%d\",\"state\":\"settled\",\"amount_micro\":15000},{\"ref\":%q,\"job_id\":\"%d\",\"state\":\"refunded\",\"amount_micro\":0}]}", refs[0], 2*uid, refs[1], 2*uid+1)
	}))
	defer srv.Close()
	client := srv.Client()
	if err := s.InstallGateway(client, srv.URL); err != nil {
		t.Fatal(err)
	}
	send := func(c context.Context) error {
		r, _ := http.NewRequestWithContext(c, "POST", srv.URL+"/v1/images/generations", strings.NewReader("{}"))
		r.Header.Set("Authorization", "Bearer fixture")
		resp, e := client.Do(r)
		if e == nil {
			io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
		}
		return e
	}
	if send(ctx) == nil {
		t.Fatal("unfunded call accepted")
	}
	h, e := s.Reserve(ctx, uid, Ref{"tool_call", "generation", "test"}, 6)
	if e != nil {
		t.Fatal(e)
	}
	funded := WithHold(ctx, h)
	for range 2 {
		if e := send(funded); e != nil {
			t.Fatal(e)
		}
	}
	for range 2 {
		out, e := s.Finish(ctx, uid, h, 6, true, &Usage{Kind: "image_gen", Details: map[string]any{"cost_usd": 0.015}})
		if e != nil || out.Balance != 4 || out.Charged != 6 {
			t.Fatalf("duplicate settlement %+v %v", out, e)
		}
	}
	if send(funded) == nil || posts.Load() != 2 {
		t.Fatal("closed hold allowed")
	}
	if _, e := db.Exec("UPDATE ai_gateway_receipts SET next_check=NOW() WHERE user_id=?", uid); e != nil {
		t.Fatal(e)
	}
	if n, e := s.reconcileBatch(ctx, client, srv.URL, "fixture"); e != nil || n != 2 {
		t.Fatalf("reconcile %d %v", n, e)
	}
	var result string
	var amount int64
	if e := db.QueryRow("SELECT result,billed_micro FROM ai_gateway_reconciliation WHERE hold_id=?", h.ID).Scan(&result, &amount); e != nil || result != "matched" || amount != 15000 {
		t.Fatalf("unexpected match %s %d %v", result, amount, e)
	}
	if n, e := s.reconcileBatch(ctx, client, srv.URL, "fixture"); e != nil || n != 0 {
		t.Fatalf("repeat %d %v", n, e)
	}
	// Variable work may exceed the estimate but may not consume another hold.
	if _, e := s.Reserve(ctx, uid, Ref{"tool_call", "protected", "other"}, 3); e != nil {
		t.Fatal(e)
	}
	final, e := s.Reserve(ctx, uid, Ref{"tool_call", "cap", "cap"}, 1)
	if e != nil {
		t.Fatal(e)
	}
	out, e := s.Finish(ctx, uid, final, 4, true, &Usage{Kind: "llm", Details: map[string]any{"cost_usd": .01}})
	if e != nil || out.Available != 0 || out.Balance != 3 || out.Charged != 1 {
		t.Fatalf("cap %+v %v", out, e)
	}
	if e := db.QueryRow("SELECT result,waived_credits FROM ai_gateway_reconciliation WHERE hold_id=?", final.ID).Scan(&result, &amount); e != nil || result != "credit_shortfall" || amount != 3 {
		t.Fatalf("waiver %s %d %v", result, amount, e)
	}
}

func TestConcurrentEnforcedReserves(t *testing.T) {
	s, uid, _ := ledgerEnv(t, 100)
	s.Mode = ModeEnforce
	ctx := context.Background()
	const attempts = 500
	var ready, group sync.WaitGroup
	var ok, denied atomic.Int32
	ready.Add(attempts)
	group.Add(attempts)
	start := make(chan struct{})
	for i := range attempts {
		go func() {
			defer group.Done()
			ready.Done()
			<-start
			_, err := s.Reserve(ctx, uid, Ref{"tool_call", fmt.Sprint(i), "fixture"}, 1)
			var refusal *InsufficientError
			if err == nil {
				ok.Add(1)
			} else if errors.As(err, &refusal) {
				denied.Add(1)
			} else {
				t.Error(err)
			}
		}()
	}
	ready.Wait()
	close(start)
	group.Wait()
	snap, err := s.Snapshot(ctx, uid)
	if err != nil || ok.Load() != 100 || denied.Load() != 400 || snap.Available != 0 || snap.Reserved != 100 {
		t.Fatalf("ok %d denied %d snapshot %+v %v", ok.Load(), denied.Load(), snap, err)
	}
}

func TestGatewayCountersDetectUnregisteredSpend(t *testing.T) {
	s, _, db := ledgerEnv(t, 1)
	var count, amount int64
	if err := db.QueryRow("SELECT COUNT(gateway_job_id),COALESCE(SUM(IF(state='settled',amount_micro,0)),0) FROM ai_gateway_receipts").Scan(&count, &amount); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"key_id":"123","currency":"USD","total_requests":%d,"total_spent_usd":"%d.%06d"}`, count+1, (amount+1)/1e6, (amount+1)%1e6)
	}))
	defer srv.Close()
	result, err := s.checkGatewayTotals(context.Background(), srv.Client(), srv.URL, "fixture")
	if err != nil || result != "review" {
		t.Fatalf("state=%s, err=%v", result, err)
	}
	var gap int64
	if err = db.QueryRow("SELECT gateway_micro-recorded_micro FROM ai_gateway_checks WHERE key_id='123' ORDER BY id DESC LIMIT 1").Scan(&gap); err != nil || gap != 1 {
		t.Fatalf("difference=%d err=%v", gap, err)
	}
}
