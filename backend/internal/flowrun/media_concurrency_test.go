package flowrun

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/rustai"

	"golang.org/x/sync/errgroup"
)

// Opt in on an isolated MySQL test database with a file descriptor limit
// above 1024. Only the gateway is simulated. No real keys or media downloads.
func TestMediaConcurrency400(t *testing.T) {
	if os.Getenv("ARTODAY_LOAD_TEST") != "1" || !strings.HasPrefix(os.Getenv("DB_DATABASE"), "creator_test_") {
		t.Skip("opt in with ARTODAY_LOAD_TEST=1 on a disposable creator_test_* database")
	}
	const users, runs, shots = 10, 2, 20
	const total = users * runs * shots
	env := newEnv(t)
	var submitted, waiting, videos atomic.Int32
	ready, release := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/v1/images/generations":
			w.WriteHeader(http.StatusAccepted)
			fmt.Fprintf(w, `{"job_id":"%d"}`, submitted.Add(1))
		case strings.HasPrefix(r.URL.Path, "/v1/jobs/"):
			if waiting.Add(1) == total {
				close(ready)
			}
			defer waiting.Add(-1)
			select {
			case <-r.Context().Done():
				return
			case <-release:
			}
			fmt.Fprintf(w, `{"status":"succeeded","data":[{"url":"https://cdn.example.com/concurrency-test/%s.png"}]}`, strings.TrimPrefix(r.URL.Path, "/v1/jobs/"))
		case r.URL.Path == "/v1/videos/generations":
			videos.Add(1)
			fmt.Fprint(w, `{"video_url":"https://example.test/test.mp4"}`)
		case r.URL.Path == "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"demo","code":"demo","modality":"image","is_default":true}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	defer unblock()
	env.eng.RustAI = rustai.NewClient(upstream.URL, "local-stub")
	// Use the production pool sizing and trust only the test gateway certificate.
	transport := env.eng.RustAI.HTTP.Transport.(*http.Transport)
	transport.TLSClientConfig = upstream.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	defer transport.CloseIdleConnections()
	env.eng.Cfg.RustAIImageAsync = true
	env.svc.KeyFunc = func(context.Context, int64) string { return "local-stub" }
	env.svc.Runner.Tool = env.svc.callTool
	t.Cleanup(func() {
		env.svc.ShutdownWait(10 * time.Second)
		for u := range users {
			uid := env.uid + int64(u)
			for _, table := range []string{"ai_flow_run_steps", "ai_flow_run_items"} {
				_, _ = env.db.Exec("DELETE i FROM "+table+" i JOIN ai_flow_runs r ON r.id=i.run_id WHERE r.user_id=? AND r.runner=?", uid, env.svc.Instance)
			}
			_, _ = env.db.Exec("DELETE FROM ai_flow_runs WHERE user_id=? AND runner=?", uid, env.svc.Instance)
			_, _ = env.db.Exec("DELETE FROM ai_assets WHERE user_id=? AND url LIKE 'https://cdn.example.com/concurrency-test/%'", uid)
		}
	})
	// ps reports RSS in KiB on Linux and macOS. This includes the stub server,
	// Go stacks, HTTP buffers, and any heap pages not returned to the OS.
	rss := func() int64 {
		b, _ := exec.Command("ps", "-o", "rss=", "-p", strconv.Itoa(os.Getpid())).Output()
		n, _ := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
		return n
	}
	var base, held runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&base)
	baseRSS := rss()
	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	ids := make([]int64, users*runs)
	var submits errgroup.Group
	for u := range users {
		submits.Go(func() error {
			for run := range runs {
				g := Graph{Version: 1}
				var outputs []string
				for i := range shots {
					ref := fmt.Sprintf("s%d", i)
					g.Nodes = append(g.Nodes, Node{Ref: ref, Tool: "generate_image", Args: map[string]any{"model": "demo", "prompt": "test " + ref}})
					outputs = append(outputs, "node:"+ref)
				}
				g.Outputs = map[string]string{"final": strings.Join(outputs, ",")}
				id, _, err := env.svc.Create(ctx, env.uid+int64(u), &CreateRequest{Graph: g, Title: "load test", Bindings: map[string][]Value{}})
				if err != nil {
					return err
				}
				ids[u*runs+run] = id
			}
			return nil
		})
	}
	if err := submits.Wait(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		var msg string
		_ = env.db.QueryRow("SELECT error FROM ai_flow_runs WHERE runner=? AND status='failed' LIMIT 1", env.svc.Instance).Scan(&msg)
		t.Fatalf("submitted=%d waiting=%d first error=%s", submitted.Load(), waiting.Load(), msg)
	}
	runtime.GC()
	runtime.ReadMemStats(&held)
	t.Logf("%d users, %d runs, %d simultaneous HTTPS polls after %v, extra live heap including loopback gateway %.2f MiB, SQL in use %d/%d",
		users, len(ids), waiting.Load(), time.Since(start).Round(time.Millisecond), float64(int64(held.HeapAlloc)-int64(base.HeapAlloc))/(1<<20), env.db.Stats().InUse, env.db.Stats().MaxOpenConnections)
	if peak := rss(); peak > 0 && baseRSS > 0 {
		t.Logf("combined RSS before %.1f MiB, at barrier %.1f MiB, delta %.1f MiB", float64(baseRSS)/1024, float64(peak)/1024, float64(peak-baseRSS)/1024)
	}

	// A direct video request competes for the same slots, even while all
	// 400 image jobs are in the poll phase.
	probe := func(c context.Context) error {
		_, err := env.eng.RustAI.GenerateVideo(c, "", rustai.VideoRequest{Model: "demo"}, nil)
		return err
	}
	short, stop := context.WithTimeout(ctx, 100*time.Millisecond)
	err := probe(short)
	stop()
	if !errors.Is(err, context.DeadlineExceeded) || videos.Load() != 0 {
		t.Fatalf("a cancelled 401st request reached the gateway: %v, attempts=%d", err, videos.Load())
	}
	resumed := make(chan error, 1)
	go func() { resumed <- probe(ctx) }()
	select {
	case err := <-resumed:
		t.Fatalf("queued video completed before a slot was available: %v", err)
	case <-time.After(25 * time.Millisecond):
	}
	unblock()
	if err := <-resumed; err != nil || videos.Load() != 1 {
		t.Fatalf("no clean handoff after releasing slots: %v, attempts=%d", err, videos.Load())
	}
	t.Log("cancelled 401st request made no upstream calls, next queued video completed once")
	for _, id := range ids {
		if !env.svc.Wait(id, time.Until(start.Add(30*time.Second))) {
			t.Fatalf("run %d did not finish", id)
		}
	}
	var done, steps int
	if err := env.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM ai_flow_runs WHERE runner=? AND status='done'", env.svc.Instance).Scan(&done); err != nil {
		t.Fatal(err)
	}
	if err := env.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM ai_flow_run_steps s JOIN ai_flow_runs r ON r.id=s.run_id WHERE r.runner=? AND s.status='done'", env.svc.Instance).Scan(&steps); err != nil {
		t.Fatal(err)
	}
	t.Logf("completed runs=%d persisted steps=%d submitted=%d total time=%v", done, steps, submitted.Load(), time.Since(start).Round(time.Millisecond))
	if done != len(ids) || steps != total || submitted.Load() != total {
		t.Fail()
	}
}
