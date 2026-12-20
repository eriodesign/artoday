package storage

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPublicFSHidesDirsAndPrivate(t *testing.T) {
	s := New(t.TempDir(), 1<<20)
	for _, p := range []string{"uploads/2026/a.png", "private/talents/3/x.png"} {
		full := filepath.Join(s.BaseDir, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	srv := http.StripPrefix("/storage/", http.FileServer(s.PublicFS()))
	for path, want := range map[string]int{
		"/storage/uploads/2026/a.png":                 200,
		"/storage/uploads/2026/":                      404,
		"/storage/uploads/":                           404,
		"/storage/private/talents/3/x.png":            404,
		"/storage/uploads/../private/talents/3/x.png": 404,
	} {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if rec.Code != want && !(want == 404 && rec.Code >= 300 && rec.Code < 400) {
			t.Errorf("%s: got %d want %d", path, rec.Code, want)
		}
	}
}

func TestPrivateURLSigning(t *testing.T) {
	s := New(t.TempDir(), 1<<20)
	s.SetSignKey("k1")
	u := s.SignPrivateURL("/storage/private/talents/3/2026/12/10/a.png")
	sig := u[len("/storage/private/talents/3/2026/12/10/a.png?sig="):]
	if !s.VerifyPrivateURL("/storage/private/talents/3/2026/12/10/a.png", sig) {
		t.Fatal("valid signature rejected")
	}
	if s.VerifyPrivateURL("/storage/private/talents/4/2026/12/10/a.png", sig) {
		t.Fatal("signature must be bound to the path")
	}
	if got := s.SignPrivateURL("/storage/uploads/a.png"); got != "/storage/uploads/a.png" {
		t.Fatalf("public paths are not signed: %s", got)
	}
	if p, err := s.DiskPathFromURL(u); err != nil || filepath.Base(p) != "a.png" {
		t.Fatalf("signed url should map to disk path: %v %s", err, p)
	}
	s2 := New(t.TempDir(), 1<<20)
	s2.SetSignKey("k2")
	if s2.VerifyPrivateURL("/storage/private/talents/3/2026/12/10/a.png", sig) {
		t.Fatal("other key must not verify")
	}
}

func TestNormalizeImageForEngineCompactsLargeImages(t *testing.T) {
	s := New(t.TempDir(), 40<<20)
	// Convert a large opaque 2400 × 3200 noise PNG to JPEG with a 2048 px long edge.
	big := image.NewNRGBA(image.Rect(0, 0, 2400, 3200))
	for i := range big.Pix {
		big.Pix[i] = uint8((i * 7919) % 251)
		if i%4 == 3 {
			big.Pix[i] = 255
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, big)
	sf, _ := s.SaveBytes(buf.Bytes(), "png", "image/png", "big.png", "t")
	out, err := s.NormalizeImageForRustAI(sf.URL)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(out, "data:image/jpeg;base64,") {
		t.Fatalf("large opaque image should become JPEG: %s", out[:30])
	}
	raw, _ := base64.StdEncoding.DecodeString(strings.TrimPrefix(out, "data:image/jpeg;base64,"))
	cfg, _, _ := image.DecodeConfig(bytes.NewReader(raw))
	if cfg.Height != 2048 || cfg.Width != 1536 {
		t.Fatalf("should be scaled to 2048 max side, got %dx%d", cfg.Width, cfg.Height)
	}
	// Preserve small transparent PNGs as supplied.
	small := image.NewNRGBA(image.Rect(0, 0, 40, 40))
	buf.Reset()
	_ = png.Encode(&buf, small)
	sf2, _ := s.SaveBytes(buf.Bytes(), "png", "image/png", "s.png", "t")
	out2, _ := s.NormalizeImageForRustAI(sf2.URL)
	if !strings.HasPrefix(out2, "data:image/png;base64,") {
		t.Fatal("small transparent PNG should stay PNG")
	}
}
