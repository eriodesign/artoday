package handlers

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/redisx"
	"github.com/redis/go-redis/v9"
)

func TestNodeJobSurvivesDisconnect(t *testing.T) {
	bin, err := exec.LookPath("redis-server")
	if err != nil {
		t.Skip("requires redis-server")
	}
	socket := filepath.Join(t.TempDir(), "r.sock")
	cmd := exec.Command(bin, "--port", "0", "--unixsocket", socket, "--appendonly", "no", "--save", "")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	db := redis.NewClient(&redis.Options{Network: "unix", Addr: socket})
	defer db.Close()
	ctx := context.Background()
	for i := 0; i < 20 && db.Ping(ctx).Err() != nil; i++ {
		time.Sleep(30 * time.Millisecond)
	}
	a := &App{RDB: &redisx.Client{RDB: db}}
	if code, _ := a.RDB.AllowEstimateRateLimit(ctx, 1, 1, 1); code != "" {
		t.Fatal(code)
	}
	if code, _ := a.RDB.AllowAIRateLimit(ctx, 1, 1, 1); code != "" {
		t.Fatal("estimate consumed execution budget")
	}
	if code, _ := a.RDB.AllowEstimateRateLimit(ctx, 1, 1, 1); code == "" {
		t.Fatal("missing estimate limit")
	}
	var count atomic.Int32
	calls := []agent.DirectToolRequest{{ToolName: "edit_image", ToolCallID: "tc_test12345"}}
	started, release := make(chan struct{}), make(chan struct{})
	run := func(job context.Context, s *agent.AGUIStream, _ int64, c *agent.DirectToolRequest) {
		if count.Add(1) == 1 {
			close(started)
		}
		<-release
		if job.Err() != nil {
			return
		}
		s.ToolCallStart(c.ToolCallID, c.ToolName, "改图")
		s.ToolCallResult(c.ToolCallID, c.ToolName, map[string]any{"summary": "完成"}, "")
	}
	parent, disconnect := context.WithCancel(ctx)
	defer disconnect()
	if err := a.startNodeJob(parent, "job", 1, calls, run); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("not started")
	}
	disconnect()
	if err := a.startNodeJob(ctx, "job", 1, calls, run); err != nil {
		t.Fatal(err)
	}
	drained := make(chan struct{})
	go func() { a.WaitJobs(); close(drained) }()
	select {
	case <-drained:
		t.Fatal("drained a running canvas job")
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	select {
	case <-drained:
	case <-time.After(3 * time.Second):
		t.Fatal("job drain did not finish")
	}
	for i := 0; i < 100 && db.LLen(ctx, "job").Val() < 4; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	events := db.LRange(ctx, "job", 1, -1).Val()
	if count.Load() != 1 || len(events) != 3 || db.TTL(ctx, "job").Val() < 6*24*time.Hour {
		t.Fatalf("calls=%d events=%v", count.Load(), events)
	}
	for i, kind := range []string{"TOOL_CALL_START", "TOOL_CALL_RESULT", "RUN_FINISHED"} {
		var ev map[string]any
		if json.Unmarshal([]byte(events[i]), &ev) != nil || ev["type"] != kind {
			t.Fatal(events)
		}
	}
}
