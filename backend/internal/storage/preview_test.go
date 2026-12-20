package storage

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPreviewCacheSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	key := previewKey{"/uploads/a.jpg", time.Unix(100, 0), 42, 256}
	calls := 0
	render := func() ([]byte, error) { calls++; return []byte("thumb"), nil }

	first := newPreviewCache(dir)
	if _, err := first.render(context.Background(), key, render); err != nil {
		t.Fatal(err)
	}
	// A new process starts with an empty memory cache.
	second := newPreviewCache(dir)
	data, err := second.render(context.Background(), key, render)
	if err != nil || string(data) != "thumb" || calls != 1 {
		t.Fatalf("restart re-rendered: calls=%d data=%q err=%v", calls, data, err)
	}
	// A changed file gets a new key and is rendered again.
	changed := key
	changed.modified = time.Unix(200, 0)
	if _, err := second.render(context.Background(), changed, render); err != nil || calls != 2 {
		t.Fatalf("changed file reused a stale preview: calls=%d", calls)
	}
	if newPreviewCache("").diskPath(key) != "" {
		t.Fatal("a cache without a directory must not touch the disk")
	}
}

func TestServePreviewRevalidatesWithoutDecoding(t *testing.T) {
	base := t.TempDir()
	s := New(base, 0)
	img := image.NewRGBA(image.Rect(0, 0, 800, 600))
	for i := range img.Pix {
		img.Pix[i] = 0x80
	}
	img.Set(1, 1, color.RGBA{255, 0, 0, 255})
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(base, "uploads", "photo.jpg")
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	serve := func(etag string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/uploads/photo.jpg?width=256", nil)
		if etag != "" {
			req.Header.Set("If-None-Match", etag)
		}
		rec := httptest.NewRecorder()
		s.PublicHandler().ServeHTTP(rec, req)
		return rec
	}
	first := serve("")
	if first.Code != http.StatusOK || first.Header().Get("ETag") == "" || first.Header().Get("Cache-Control") == "" {
		t.Fatalf("preview: %d etag=%q cache=%q", first.Code, first.Header().Get("ETag"), first.Header().Get("Cache-Control"))
	}
	if again := serve(first.Header().Get("ETag")); again.Code != http.StatusNotModified || again.Body.Len() != 0 {
		t.Fatalf("revalidation: %d with %d bytes", again.Code, again.Body.Len())
	}
	// The rendered variant is on disk under private/, out of the public tree.
	matches, _ := filepath.Glob(filepath.Join(base, "private", ".previews", "*", "*"))
	if len(matches) != 1 {
		t.Fatalf("expected one cached preview on disk, got %v", matches)
	}
	if rec := serveRaw(s, "/private/.previews/x"); rec.Code != http.StatusNotFound {
		t.Fatalf("cached previews must not be public: %d", rec.Code)
	}
}

func serveRaw(s *Service, p string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	s.PublicHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
	return rec
}
