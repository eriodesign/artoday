package handlers

import (
	"creator-backend/internal/config"
	"creator-backend/internal/storage"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReviewBoundary(t *testing.T) {
	app := App{Cfg: &config.Config{}, Storage: storage.New(t.TempDir(), 1024)}
	h := app.Handler()
	for _, method := range []string{"GET", "POST", "DELETE"} {
		path := "/api/projects/abc/review-links"
		if method == "DELETE" {
			path += "/xyz"
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, path, nil))
		if w.Code != 401 {
			t.Fatal(method, w.Code)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/review", strings.NewReader(`{"token":"bad"}`)))
	if w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code)
	}
	raw := []byte(`{"elements":[{"id":"a","kind":"frame","title":"A","reviews":[{"created":1,"url":"/storage/private/test"},{"created":2,"url":"/storage/test.png","signature":"hidden","notes":[{"text":"OK","x":0.2,"y":0.1,"private":true}]}]}]}`)
	s, url := selectReview(raw, "a", 2)
	b, _ := json.Marshal(s)
	if url != "/storage/test.png" || s.Index != 1 || s.Notes[0].Text != "OK" || strings.ContainsAny(string(b), "/") || strings.Contains(string(b), "private") || strings.Contains(string(b), "hidden") {
		t.Fatal(string(b))
	}
	if _, url = selectReview(raw, "a", 1); url != "" {
		t.Fatal("private file")
	}
}
