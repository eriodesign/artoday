package flowrun

import (
	"context"
	"testing"
	"time"

	"creator-backend/internal/agent"
)

func TestRollingSlotsKeepRunningAndQueuedJobs(t *testing.T) {
	env := newEnv(t)
	old := env.svc
	next := NewService(env.db, env.eng, old.Storage)
	next.Instance = old.Instance + "-next"
	next.Peer = old.Instance
	old.Peer = next.Instance
	next.MaxActivePerUser = 1
	old.MaxActivePerUser = 1
	start, release := make(chan struct{}, 1), make(chan struct{})
	tool := old.Runner.Tool
	old.Runner.Tool = func(ctx context.Context, name string, args map[string]any, refs []agent.Reference, p func(string, int)) (map[string]any, error) {
		select {
		case start <- struct{}{}:
		default:
		}
		select {
		case <-release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		return tool(ctx, name, args, refs, p)
	}
	oldDone := make(chan int64, 4)
	old.OnRunFinished = func(id int64, status string) { oldDone <- id }
	id1 := env.create(1, 0)
	select {
	case <-start:
	case <-time.After(5 * time.Second):
		t.Fatal("first job did not start")
	}
	id2 := env.create(1, 0)
	// A new instance must not recover or relaunch the other instance's items.
	next.Start(env.root)
	next.Runner.Tool = tool
	env.svc = next
	id3 := env.create(1, 0)
	done := make(chan struct{})
	go func() { old.Drain(); old.WaitHooks(); close(done) }()
	select {
	case <-done:
		t.Fatal("old instance retired while paid work was active")
	case <-time.After(100 * time.Millisecond):
	}
	for id, want := range map[int64]string{id1: "running", id2: "queued", id3: "queued"} {
		if status, _ := env.status(id); status != want {
			t.Fatalf("%d got %s, want %s", id, status, want)
		}
	}
	close(release)
	select {
	case <-done:
	case <-time.After(12 * time.Second):
		t.Fatal("old slot did not finish queue")
	}
	if len(oldDone) != 2 {
		t.Fatal("lost or duplicated completion callback")
	}
	if err := next.dispatchPending(env.root); err != nil {
		t.Fatal(err)
	}
	if !next.Wait(id3, 10*time.Second) {
		t.Fatal("new instance did not resume its own queue")
	}
	for _, id := range []int64{id1, id2, id3} {
		var attempts int
		if err := env.db.QueryRow("SELECT attempts FROM ai_flow_run_items WHERE run_id=?", id).Scan(&attempts); err != nil {
			t.Fatal(err)
		}
		if status, _ := env.status(id); status != "done" || attempts != 1 {
			t.Fatalf("run %d: %s, %d attempts", id, status, attempts)
		}
	}
}
