package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestOwnerForwarding(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "owner.sock")
	l, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	old := http.Server{Handler: ownerOnly(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test" {
			w.WriteHeader(401)
			return
		}
		io.WriteString(w, "old")
	}))}
	go old.Serve(l)
	defer old.Close()
	local := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "new") })
	h := routeOwner(local, socket, func(r *http.Request) bool { return r.PathValue("id") == "old" || r.PathValue("runId") == "old" })
	for _, tc := range []struct{ method, path, want string }{
		{"GET", "/api/flow-runs/old", "old"}, {"POST", "/api/flow-runs/old/cancel", "old"}, {"POST", "/api/workflow/runs/old/cancel", "old"},
		{"GET", "/api/flow-runs/new", "new"}, {"POST", "/api/flow-runs", "new"}, {"POST", "/api/flow-runs/old/resume", "new"},
	} {
		r := httptest.NewRequest(tc.method, tc.path, nil)
		w := httptest.NewRecorder()
		r.Header.Set("Authorization", "Bearer test")
		h.ServeHTTP(w, r)
		if w.Body.String() != tc.want {
			t.Fatalf("%s: %d %s", tc.path, w.Code, w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/api/flow-runs/old", nil))
	if w.Code != 401 {
		t.Fatalf("owner auth bypassed: %d", w.Code)
	}
}
