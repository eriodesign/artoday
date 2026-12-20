package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"strconv"
	"sync"
	"syscall"
	"time"

	"creator-backend/internal/handlers"
	"creator-backend/internal/httpx"
)

// A private, process-owned listener survives public HTTP shutdown. Only these
// three operations need the original process's in-memory progress/cancel funcs.
// Both listeners use the same JWT and resource authorization middleware.
var ownerRoutes = []string{
	"GET /api/flow-runs/{id}",
	"POST /api/flow-runs/{id}/cancel",
	"POST /api/workflow/runs/{runId}/cancel",
}

func ownerOnly(h http.Handler) http.Handler {
	m := http.NewServeMux()
	for _, route := range ownerRoutes {
		m.Handle(route, h)
	}
	return m
}

func routeOwner(local http.Handler, socket string, ownedByPeer func(*http.Request) bool) http.Handler {
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		d := net.Dialer{Timeout: time.Second}
		return d.DialContext(ctx, "unix", socket)
	}, DisableKeepAlives: true, ResponseHeaderTimeout: 30 * time.Second}
	peer := &httputil.ReverseProxy{Transport: transport, Rewrite: func(p *httputil.ProxyRequest) {
		p.Out.URL.Scheme = "http"
		p.Out.URL.Host = "localhost"
		p.Out.Host = p.In.Host
	}, ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
		// An owner can finish between the DB read and dial. Reads can use
		// the persisted result. Never replay a cancellation on a second process.
		if r.Method == http.MethodGet {
			local.ServeHTTP(w, r)
			return
		}
		http.Error(w, "retry cancellation", http.StatusServiceUnavailable)
	}}
	routes := http.NewServeMux()
	for _, route := range ownerRoutes {
		routes.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			if _, err := os.Stat(socket); err == nil && ownedByPeer(r) {
				peer.ServeHTTP(w, r)
				return
			}
			local.ServeHTTP(w, r)
		})
	}
	routes.Handle("/", local)
	return routes
}

func slotSocket(port int) string { return fmt.Sprintf("/run/creator-%d/owner.sock", port) }

func startSlot(app *handlers.App, local http.Handler, peerPort int) (http.Handler, *http.Server) {
	sock := slotSocket(app.Cfg.AppPort)
	// RuntimeDirectory is private to this unit, including on automatic restart.
	if err := os.Remove(sock); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Fatal(err)
	}
	l, err := net.Listen("unix", sock)
	if err != nil {
		log.Fatal(err)
	}
	owner := &http.Server{Handler: ownerOnly(local), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := owner.Serve(l); err != nil && err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()
	h := routeOwner(local, slotSocket(peerPort), func(r *http.Request) bool {
		if id := httpx.PathInt64(r, "runId"); id > 0 {
			return !app.Executor.Running(id)
		}
		id := httpx.PathInt64(r, "id")
		var peer bool
		return id > 0 && app.DB.QueryRowContext(r.Context(), `SELECT runner=? AND status IN ('running','queued') FROM ai_flow_runs WHERE id=?`, app.Flows.Peer, id).Scan(&peer) == nil && peer
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/health" {
			w.Header().Set("X-Creator-Slot", strconv.Itoa(app.Cfg.AppPort))
		}
		h.ServeHTTP(w, r)
	}), owner
}

// The release script changes current only after the new slot is healthy.
// Background maintenance follows that link, not the life of paid tasks.
func maintenance(ctx context.Context, current, storageDir string, workers ...func(context.Context)) {
	// An advisory lock on the shared storage directory prevents overlapping
	// sweepers while the old process finishes its last maintenance cycle.
	if current != "" {
		dir, err := os.Open(storageDir)
		if err != nil {
			log.Fatalf("maintenance directory: %v", err)
		}
		defer dir.Close()
		here, err := os.Stat(".")
		if err != nil {
			log.Fatal(err)
		}
		for {
			target, err := os.Stat(current)
			if err == nil && os.SameFile(here, target) {
				err = syscall.Flock(int(dir.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
				if err == nil {
					break
				}
				if !errors.Is(err, syscall.EWOULDBLOCK) {
					log.Fatalf("maintenance lock: %v", err)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
		}
	}
	var wg sync.WaitGroup
	for _, work := range workers {
		wg.Add(1)
		go func() { defer wg.Done(); work(ctx) }()
	}
	wg.Wait()
}
