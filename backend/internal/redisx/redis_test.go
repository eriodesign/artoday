package redisx

import (
	"context"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestAtomicRateLimit(t *testing.T) {
	ctx := context.Background()
	if code, _ := (*Client)(nil).AllowAIRateLimit(ctx, 1, 10, 300); code != "rate_limit_unavailable" {
		t.Fatal(code)
	}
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
	c := &Client{RDB: db}
	for i := 0; i < 50 && c.Ping(ctx) != nil; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	var wg sync.WaitGroup
	var accepted atomic.Int32
	for range 500 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, _ := c.AllowAIRateLimit(ctx, 22, 30, 300)
			if code == "" {
				accepted.Add(1)
			} else if code != "rate_limited_minute" {
				t.Error(code)
			}
		}()
	}
	wg.Wait()
	if accepted.Load() != 30 {
		t.Fatalf("accepted %d", accepted.Load())
	}
	if code, _ := c.AllowAIRateLimit(ctx, 22, 0, 30); code != "rate_limited_hour" {
		t.Fatal(code)
	}
	db.Close()
	if code, _ := c.AllowAIRateLimit(ctx, 22, 30, 300); code != "rate_limit_unavailable" {
		t.Fatal(code)
	}
}
