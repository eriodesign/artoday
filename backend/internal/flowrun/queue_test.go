package flowrun

import (
	"context"
	"testing"
	"time"
)

// Queue overflow runs in order with visible positions. Reject submissions when the queue is full.
func TestQueueBeyondActiveLimit(t *testing.T) {
	env := newEnv(t)
	env.svc.MaxActivePerUser = 1
	env.svc.MaxQueuedPerUser = 2
	env.slow = 300 * time.Millisecond
	status := func(id int64) string {
		var s string
		_ = env.db.QueryRow(`SELECT status FROM ai_flow_runs WHERE id=?`, id).Scan(&s)
		return s
	}
	a := env.create(1, 0)
	b := env.create(1, 0)
	c := env.create(1, 0)
	ctx := context.Background()
	if pa, pb, pc := env.svc.QueuePosition(ctx, env.uid, a), env.svc.QueuePosition(ctx, env.uid, b), env.svc.QueuePosition(ctx, env.uid, c); pa != 0 || pb != 1 || pc != 2 {
		t.Fatalf("queue positions a=%d b=%d c=%d, want 0 1 2", pa, pb, pc)
	}
	// One running and two waiting fill the queue.
	bind := map[string][]Value{"photo": {env.photo(9)}}
	if _, _, err := env.svc.Create(ctx, env.uid, &CreateRequest{AppID: "test", Title: "t", Graph: lockGraph(), Bindings: bind}); err == nil {
		t.Fatal("queue should be full")
	}
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		if status(a) == "done" && status(b) == "done" && status(c) == "done" {
			break
		}
		// Allow at most one active run at a time.
		env.svc.mu.Lock()
		n := 0
		for _, u := range env.svc.activeUser {
			if u == env.uid {
				n++
			}
		}
		env.svc.mu.Unlock()
		if n > 1 {
			t.Fatalf("%d runs active, limit 1", n)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if status(a) != "done" || status(b) != "done" || status(c) != "done" {
		t.Fatalf("statuses a=%s b=%s c=%s", status(a), status(b), status(c))
	}
	var sa, sb, sc string // With parseTime=false, fixed-format timestamps sort chronologically as strings.
	_ = env.db.QueryRow(`SELECT started_at FROM ai_flow_runs WHERE id=?`, a).Scan(&sa)
	_ = env.db.QueryRow(`SELECT started_at FROM ai_flow_runs WHERE id=?`, b).Scan(&sb)
	_ = env.db.QueryRow(`SELECT started_at FROM ai_flow_runs WHERE id=?`, c).Scan(&sc)
	if sa == "" || sb == "" || sc == "" || sa > sb || sb > sc {
		t.Fatalf("runs did not start in order: %q %q %q", sa, sb, sc)
	}
	var fa string
	_ = env.db.QueryRow(`SELECT finished_at FROM ai_flow_runs WHERE id=?`, a).Scan(&fa)
	if fa > sb {
		t.Fatalf("b started (%s) before a finished (%s)", sb, fa)
	}
}
