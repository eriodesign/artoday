// Command gateway serves Artoday's model gateway on its own port, for
// deployments that run it apart from the backend (GATEWAY_MODE=remote,
// RUST_AI_BASE_URL=http://gateway:8800, RUST_AI_API_KEY=<one of GATEWAY_API_KEYS>).
//
//	GATEWAY_ADDR        listen address (default 127.0.0.1:8800)
//	GATEWAY_API_KEYS    comma-separated keys clients must send (required unless bound to loopback)
//	GATEWAY_PUBLIC_URL  base URL clients use to fetch produced files (default http://GATEWAY_ADDR)
//	GATEWAY_DATA_DIR    where produced videos and audio are kept (default ./gateway-data)
//
// Provider keys, GATEWAY_MODELS_FILE, GATEWAY_ROLES and GATEWAY_MOCK work as in
// the backend; see docs/providers.md.
package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"creator-backend/internal/gateway"
	"creator-backend/internal/gateway/builtin"
)

func main() {
	addr := env("GATEWAY_ADDR", "127.0.0.1:8800")
	var keys []string
	for _, k := range strings.Split(os.Getenv("GATEWAY_API_KEYS"), ",") {
		if k = strings.TrimSpace(k); k != "" {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 && !loopback(addr) {
		log.Fatal("[gateway] set GATEWAY_API_KEYS when listening beyond loopback: anyone who can reach it would spend your provider credits")
	}
	files := gateway.DirFiles{Dir: env("GATEWAY_DATA_DIR", "gateway-data"), BaseURL: env("GATEWAY_PUBLIC_URL", "http://"+addr)}
	g, _, err := builtin.New(builtin.Options{
		ModelsFile: os.Getenv("GATEWAY_MODELS_FILE"),
		Roles:      os.Getenv("GATEWAY_ROLES"),
		Mock:       env("GATEWAY_MOCK", "auto"),
		Files:      files,
		Keys:       keys,
	})
	if err != nil {
		log.Fatalf("[gateway] %v", err)
	}
	defer g.Close()
	mux := http.NewServeMux()
	mux.Handle("GET /v1/files/{name}", files)
	mux.Handle("/", g)
	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		log.Printf("[gateway] listening on %s", addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

func env(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

func loopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
