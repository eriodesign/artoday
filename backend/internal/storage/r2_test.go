package storage

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestR2PublishesPublicAssetsAndFilmsButNotPrivateFiles(t *testing.T) {
	var mu sync.Mutex
	uploads := map[string]struct {
		body []byte
		ct   string
		auth string
		hash string
	}{}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		data, _ := io.ReadAll(r.Body)
		mu.Lock()
		uploads[r.URL.Path] = struct {
			body []byte
			ct   string
			auth string
			hash string
		}{
			body: data,
			ct:   r.Header.Get("Content-Type"),
			auth: r.Header.Get("Authorization"),
			hash: r.Header.Get("x-amz-content-sha256"),
		}
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	store := New(t.TempDir(), 20<<20)
	store.SetSignKey("test-secret")
	if !store.ConfigureR2(R2Config{
		Endpoint:        srv.URL,
		Bucket:          "assets-bucket",
		AccessKeyID:     "AKIA_TEST",
		SecretAccessKey: "SECRET_TEST",
		PublicBase:      "https://cdn.example.com",
		KeyPrefix:       "assets/creator/storage",
	}) {
		t.Fatal("expected R2 to be configured")
	}

	// 1. Public image upload -> published to R2 & returns cdn.example.com URL
	img, err := store.SaveBytes([]byte("fake-webp-bytes"), "webp", "image/webp", "demo.webp", "uploads")
	if err != nil {
		t.Fatalf("SaveBytes failed: %v", err)
	}
	if !strings.HasPrefix(img.URL, "https://cdn.example.com/assets/creator/storage/uploads/") {
		t.Fatalf("unexpected image URL: %s", img.URL)
	}
	if !IsImageCDN(img.URL) {
		t.Fatalf("expected IsImageCDN true for %s", img.URL)
	}
	if img.DiskPath != "" {
		t.Fatalf("expected zero local disk copy when R2 is enabled, got DiskPath=%s", img.DiskPath)
	}

	// 2. Rendered MP4 film -> streamed to R2 with UNSIGNED-PAYLOAD & video/mp4, no local copy in BaseDir
	srcFilm := filepath.Join(t.TempDir(), "render.mp4")
	if err := os.WriteFile(srcFilm, []byte("ftypmp42-sample-video"), 0o644); err != nil {
		t.Fatal(err)
	}
	film, err := store.SaveFilm(srcFilm)
	if err != nil {
		t.Fatalf("SaveFilm failed: %v", err)
	}
	if !strings.HasPrefix(film.URL, "https://cdn.example.com/assets/creator/storage/generated/") || !strings.HasSuffix(film.URL, ".mp4") {
		t.Fatalf("unexpected film URL: %s", film.URL)
	}
	if film.DiskPath != "" {
		t.Fatalf("expected zero local disk copy for R2 film, got DiskPath=%s", film.DiskPath)
	}

	// Confirm BaseDir has ZERO public files written so far
	var baseFiles []string
	_ = filepath.WalkDir(store.BaseDir, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			baseFiles = append(baseFiles, p)
		}
		return nil
	})
	if len(baseFiles) != 0 {
		t.Fatalf("expected empty BaseDir after R2 public uploads, found: %v", baseFiles)
	}

	// 3. Private file -> stays local & signed, never uploaded to public R2
	priv, err := store.SaveBytes([]byte("secret-bytes"), "png", "image/png", "secret.png", "private/talents/1")
	if err != nil {
		t.Fatalf("SaveBytes(private) failed: %v", err)
	}
	if !strings.HasPrefix(priv.URL, "/storage/private/") {
		t.Fatalf("private file should stay local, got: %s", priv.URL)
	}

	// 4. Verify EnsureLocalMedia fetches R2 film into OS temp cache without writing into BaseDir
	store.Client = &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			mu.Lock()
			item, ok := uploads["/assets-bucket"+req.URL.Path]
			mu.Unlock()
			if !ok {
				return &http.Response{StatusCode: http.StatusNotFound, Body: io.NopCloser(strings.NewReader("not found"))}, nil
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{item.ct}},
				Body:       io.NopCloser(bytes.NewReader(item.body)),
			}, nil
		}),
	}
	localPath, size, err := store.EnsureLocalMedia(context.Background(), film.URL)
	if err != nil || size != int64(len("ftypmp42-sample-video")) || localPath == "" {
		t.Fatalf("EnsureLocalMedia failed: path=%s size=%d err=%v", localPath, size, err)
	}
	if strings.HasPrefix(localPath, store.BaseDir) {
		t.Fatalf("EnsureLocalMedia must cache in OS temp dir, not persistent BaseDir: %s", localPath)
	}
	_ = os.Remove(localPath)

	mu.Lock()
	if len(uploads) != 2 {
		mu.Unlock()
		t.Fatalf("expected exactly 2 R2 uploads (image + film), got %d", len(uploads))
	}
	for p, u := range uploads {
		if !strings.HasPrefix(p, "/assets-bucket/assets/creator/storage/") {
			mu.Unlock()
			t.Fatalf("unexpected R2 path: %s", p)
		}
		if !strings.HasPrefix(u.auth, "AWS4-HMAC-SHA256 Credential=AKIA_TEST/") {
			mu.Unlock()
			t.Fatalf("missing SigV4 auth header for %s: %s", p, u.auth)
		}
		if strings.HasSuffix(p, ".mp4") && (u.ct != "video/mp4" || u.hash != "UNSIGNED-PAYLOAD") {
			mu.Unlock()
			t.Fatalf("unexpected mp4 metadata: ct=%s hash=%s", u.ct, u.hash)
		}
	}
	mu.Unlock()

	// Link imports upload from a file too. A subsequent trim must not wait
	// for a fresh CDN read or leave the input under the public storage root.
	imported, err := store.SaveVideoFile(t.Context(), srcFilm, "imports", "fixture.mp4")
	if err != nil || imported.DiskPath != "" || imported.OriginalFilename != "fixture.mp4" || !strings.Contains(imported.URL, "/imports/") {
		t.Fatalf("streaming video import: %+v err=%v", imported, err)
	}
	defer os.Remove(cdnCachePath(imported.URL))
	cached, err := os.ReadFile(cdnCachePath(imported.URL))
	if err != nil || string(cached) != "ftypmp42-sample-video" {
		t.Fatalf("video import did not seed CDN cache: %v", err)
	}
	if _, err := store.SaveVideoFile(t.Context(), srcFilm, "private", "secret.mp4"); err == nil {
		t.Fatal("public video import must not accept a private folder")
	}

	// EnsurePublicURL uploads a pre-existing local /storage/ file on demand and blocks private paths.
	localRel := filepath.Join("uploads", "ref.png")
	if err := os.MkdirAll(filepath.Dir(filepath.Join(store.BaseDir, localRel)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.BaseDir, localRel), []byte{0x89, 'P', 'N', 'G'}, 0o644); err != nil {
		t.Fatal(err)
	}
	pub, err := store.EnsurePublicURL(context.Background(), "/storage/uploads/ref.png")
	if err != nil || pub != "https://cdn.example.com/assets/creator/storage/uploads/ref.png" {
		t.Fatalf("EnsurePublicURL failed: pub=%q err=%v", pub, err)
	}
	if _, err := store.EnsurePublicURL(context.Background(), "/storage/private/talents/1/a.png"); err == nil {
		t.Fatal("EnsurePublicURL must reject private talent paths")
	}
}
