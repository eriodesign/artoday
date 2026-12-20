package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/db"
	"creator-backend/internal/redisx"
	"creator-backend/internal/rustai"
	"github.com/go-sql-driver/mysql"
	"github.com/redis/go-redis/v9"
)

func nodeTestDB(t *testing.T) *App {
	t.Helper()
	dsn := os.Getenv("CREATOR_NODE_TEST_DSN")
	if dsn == "" {
		t.Skip("set CREATOR_NODE_TEST_DSN to an isolated *_test database")
	}
	cfg, err := mysql.ParseDSN(dsn)
	if err != nil || !strings.HasSuffix(cfg.DBName, "_test") {
		t.Fatal("test schema must end in _test")
	}
	conn, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	name := "2026_12_14_000050_canvas_jobs.sql"
	raw, err := os.ReadFile(filepath.Join("../../database/migrations", name))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err = os.WriteFile(filepath.Join(dir, name), raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err = db.Migrate(context.Background(), conn, dir); err != nil {
		t.Fatal(err)
	}
	return &App{DB: conn, RDB: &redisx.Client{RDB: nodeTestRedis(t)}}
}

func nodeTestRedis(t *testing.T) *redis.Client {
	t.Helper()
	bin, err := exec.LookPath("redis-server")
	if err != nil {
		t.Skip("requires redis-server")
	}
	socket := filepath.Join(t.TempDir(), "r.sock")
	cmd := exec.Command(bin, "--port", "0", "--unixsocket", socket, "--appendonly", "no", "--save", "")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	r := redis.NewClient(&redis.Options{Network: "unix", Addr: socket})
	t.Cleanup(func() { r.Close() })
	for i := 0; i < 30 && r.Ping(context.Background()).Err() != nil; i++ {
		time.Sleep(30 * time.Millisecond)
	}
	if err = r.Ping(context.Background()).Err(); err != nil {
		t.Fatal(err)
	}
	return r
}

func TestNodeLeaseDoesNotShortenReplay(t *testing.T) {
	db := nodeTestRedis(t)
	ctx := context.Background()
	for _, tc := range []struct{ before, min time.Duration }{{5 * time.Second, 119 * time.Second}, {nodeRetention, 6 * 24 * time.Hour}} {
		if err := db.Set(ctx, "key", "data", tc.before).Err(); err != nil {
			t.Fatal(err)
		}
		if err := renewNodeLease.Run(ctx, db, []string{"key"}, 120).Err(); err != nil {
			t.Fatal(err)
		}
		if db.TTL(ctx, "key").Val() < tc.min {
			t.Fatal("invalid TTL")
		}
	}
}

func TestNodeDurableReplay(t *testing.T) {
	a := nodeTestDB(t)
	ctx := context.Background()
	key := fmt.Sprintf("creator:node:7:6:%d", time.Now().UnixNano())
	calls := []agent.DirectToolRequest{{ToolName: "edit_image", ToolCallID: "tc_test12345"}}
	delay := 30 * time.Millisecond
	if os.Getenv("CREATOR_NODE_SLOW_TEST") == "1" {
		delay = 185 * time.Second
	}
	var posted, ran atomic.Int32
	submitted := make(chan struct{})
	start := time.Now()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			var in struct {
				Async bool `json:"async"`
			}
			if err := json.NewDecoder(r.Body).Decode(&in); err != nil || !in.Async {
				t.Errorf("not async: %v", err)
			}
			if posted.Add(1) == 1 {
				close(submitted)
			}
			w.WriteHeader(202)
			fmt.Fprint(w, `{"job_id":"390874471004500713","status":"queued"}`)
		} else if r.Method != "GET" || r.URL.Path != "/v1/jobs/390874471004500713" {
			t.Error("unexpected request", r.Method, r.URL.Path)
			w.WriteHeader(400)
		} else if time.Since(start) < delay {
			fmt.Fprint(w, `{"status":"running","progress":60}`)
		} else {
			fmt.Fprint(w, `{"status":"succeeded","result_media_url":"https://example.org/test.png","cost_usd":0.045}`)
		}
	}))
	defer server.Close()
	client := rustai.NewClient(server.URL, "test")
	run := func(job context.Context, s *agent.AGUIStream, _ int64, c *agent.DirectToolRequest) {
		ran.Add(1)
		s.ToolCallStart(c.ToolCallID, c.ToolName, "改图")
		res, err := client.GenerateImage(job, "", rustai.ImageRequest{Model: "test-image"}, func(text string) { s.ToolCallProgress(c.ToolCallID, text, 10) })
		if err != nil || len(res.URLs) != 1 || res.CostUSD != 0.045 {
			s.ToolCallResult(c.ToolCallID, c.ToolName, nil, fmt.Sprint("invalid result ", err))
			return
		}
		s.ToolCallResult(c.ToolCallID, c.ToolName, map[string]any{"url": res.URLs[0]}, "")
	}
	parent, disconnect := context.WithCancel(ctx)
	defer disconnect()
	if err := a.startNodeJob(parent, key, 7, calls, run); err != nil {
		t.Fatal(err)
	}
	select {
	case <-submitted:
	case <-time.After(3 * time.Second):
		t.Fatal("no submission")
	}
	disconnect()
	if err := a.RDB.RDB.FlushDB(ctx).Err(); err != nil {
		t.Fatal(err)
	}
	again := &App{DB: a.DB, RDB: a.RDB}
	if err := again.startNodeJob(ctx, key, 7, calls, run); err != nil {
		t.Fatal(err)
	}
	if _, found, err := again.readNode(ctx, "creator:node:8:6:"+strings.Split(key, ":")[4], 0); err != nil || found {
		t.Fatal("cross-account replay")
	}
	var events []string
	var thresholds = []time.Duration{121 * time.Second, 181 * time.Second}
	for time.Since(start) < delay+10*time.Second {
		list, found, err := again.readNode(ctx, key, int64(len(events)))
		if err != nil || !found {
			t.Fatalf("lost job: %v", err)
		}
		events = append(events, list...)
		if len(events) > 0 && strings.Contains(events[len(events)-1], "RUN_FINISHED") {
			break
		}
		if len(thresholds) > 0 && time.Since(start) > thresholds[0] {
			t.Logf("reconnected after %s with %d events, posts=%d", time.Since(start), len(events), posted.Load())
			thresholds = thresholds[1:]
			if err := again.startNodeJob(ctx, key, 7, calls, run); err != nil {
				t.Fatal(err)
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	var status, gw string
	if err := a.DB.QueryRow("SELECT status,gateway_jobs FROM ai_canvas_jobs WHERE job_key=?", key).Scan(&status, &gw); err != nil {
		t.Fatal(err)
	}
	if status != "succeeded" || !strings.Contains(gw, "390874471004500713") || posted.Load() != 1 || ran.Load() != 1 || !strings.Contains(strings.Join(events, ""), "test.png") || !strings.Contains(events[len(events)-1], "RUN_FINISHED") {
		t.Fatalf("%s %s %d %d %v", status, gw, posted.Load(), ran.Load(), events)
	}
	if err := a.appendNode(ctx, key, len(events), "duplicate", "failed"); err != nil {
		t.Fatal(err)
	}
	if all, _, err := again.readNode(ctx, key, 0); err != nil || len(all) != len(events) || strings.Join(all, "") != strings.Join(events, "") {
		t.Fatal("idempotency violated")
	}
}

func TestNodeStaleAndRetention(t *testing.T) {
	a := nodeTestDB(t)
	ctx := context.Background()
	key := fmt.Sprintf("creator:node:7:6:%d", time.Now().UnixNano())
	calls := []agent.DirectToolRequest{{ToolName: "edit_image", ToolCallID: "tc_first"}, {ToolName: "edit_image", ToolCallID: "tc_second"}}
	if ok, err := a.claimNode(ctx, key, calls); !ok || err != nil {
		t.Fatal(err)
	}
	if err := a.appendNode(ctx, key, 1, `{"type":"TOOL_CALL_RESULT","toolCallId":"tc_first","error":""}`, ""); err != nil {
		t.Fatal(err)
	}
	if err := a.appendNode(ctx, key, 3, "skip", ""); err == nil {
		t.Fatal("cursor skipped")
	}
	if _, err := a.DB.Exec("UPDATE ai_canvas_jobs SET heartbeat_at=UTC_TIMESTAMP()-INTERVAL 6 MINUTE WHERE job_key=?", key); err != nil {
		t.Fatal(err)
	}
	if err := a.sweepNodes(ctx); err != nil {
		t.Fatal(err)
	}
	if err := a.sweepNodes(ctx); err != nil {
		t.Fatal(err)
	}
	e, found, err := a.readNode(ctx, key, 1)
	if err != nil || !found || len(e) != 2 || !strings.Contains(e[0], "tc_second") || !strings.Contains(e[1], "RUN_FINISHED") {
		t.Fatalf("%v %v", e, err)
	}
	if _, err := a.DB.Exec("UPDATE ai_canvas_jobs SET finished_at=UTC_TIMESTAMP()-INTERVAL 8 DAY WHERE job_key=?", key); err != nil {
		t.Fatal(err)
	}
	if err := a.sweepNodes(ctx); err != nil {
		t.Fatal(err)
	}
	var seq int
	if !errors.Is(a.DB.QueryRow("SELECT seq FROM ai_canvas_job_events WHERE job_key=? LIMIT 1", key).Scan(&seq), sql.ErrNoRows) {
		t.Fatal("expired events retained")
	}
}

func TestNodeExplicitStop(t *testing.T) {
	a := nodeTestDB(t)
	ctx := context.Background()
	key := fmt.Sprintf("creator:node:7:6:%d", time.Now().UnixNano())
	calls := []agent.DirectToolRequest{{ToolName: "edit_image", ToolCallID: "tc_first"}}
	ready := make(chan struct{})
	stopped := make(chan error, 1)
	err := a.startNodeJob(ctx, key, 7, calls, func(job context.Context, s *agent.AGUIStream, _ int64, c *agent.DirectToolRequest) {
		close(ready)
		<-job.Done()
		stopped <- context.Cause(job)
		s.ToolCallResult(c.ToolCallID, c.ToolName, nil, "已停止")
	})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-time.After(3 * time.Second):
		t.Fatal("not running")
	}
	if err := a.stopNode(ctx, key); err != nil {
		t.Fatal(err)
	}
	select {
	case reason := <-stopped:
		if !errors.Is(reason, rustai.ErrUserStop) {
			t.Fatal(reason)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("stop ignored")
	}
	for i := 0; i < 50; i++ {
		var status string
		if err = a.DB.QueryRow("SELECT status FROM ai_canvas_jobs WHERE job_key=?", key).Scan(&status); err != nil {
			t.Fatal(err)
		}
		if status == "stopped" {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("no terminal event")
}
