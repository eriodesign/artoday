package handlers

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/linkimport"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// Product import tests use only a local httptest server and never call a model.

func postImport(t *testing.T, ts *httptest.Server, uid int64, body any) (int, string, map[string]any) {
	t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", ts.URL+"/api/import/link", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-User-Id", pubid.Encode(uid))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var env struct {
		Message string         `json:"message"`
		Data    map[string]any `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&env)
	return resp.StatusCode, env.Message, env.Data
}

func TestImportLinkRejectsAndRateLimits(t *testing.T) {
	app := &App{Cfg: &config.Config{AuthMode: "mock", MockUserID: 1}, Storage: storage.New(t.TempDir(), 20<<20)}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	uid := 970000 + rand.Int63n(9999)

	for in, want := range map[string]string{
		"http://127.0.0.1/admin":        "url_not_allowed",
		"http://169.254.169.254/latest": "url_not_allowed",
		"http://192.168.0.10/":          "url_not_allowed",
		ts.URL + "/api/health":          "url_not_allowed", // Random local port.
		"gopher://example.com/":         "invalid_url",
		"":                              "invalid_url",
	} {
		code, msg, data := postImport(t, ts, uid, map[string]any{"url": in})
		if code != http.StatusBadRequest || data["error"] != want || msg == "" || msg == want {
			t.Errorf("%q: %d %q %v (want %s with a Chinese message)", in, code, msg, data, want)
		}
	}
	// Each user gets 20 requests per minute. Six were used above.
	for i := 0; i < 14; i++ {
		if code, _, _ := postImport(t, ts, uid, map[string]any{"url": "http://10.0.0.1/"}); code != http.StatusBadRequest {
			t.Fatalf("call %d should still be allowed, got %d", i+7, code)
		}
	}
	code, msg, data := postImport(t, ts, uid, map[string]any{"url": "http://10.0.0.1/"})
	if code != http.StatusTooManyRequests || data["error"] != "rate_limited" || msg != "操作太频繁，请稍后再试" {
		t.Fatalf("21st call: %d %q %v", code, msg, data)
	}
	if code, _, _ := postImport(t, ts, uid+1, map[string]any{"url": "http://10.0.0.1/"}); code != http.StatusBadRequest {
		t.Fatalf("limits are per user, got %d", code)
	}
}

func TestImportLinkSavesAssets(t *testing.T) {
	cfg := config.Load()
	cfg.AuthMode = "mock"
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	// Skip migrations so another branch's work cannot be marked complete. Skip this test if the original ai_assets table is missing.
	var one int
	if err := sqlDB.QueryRowContext(context.Background(), `SELECT 1 FROM ai_assets LIMIT 1`).Scan(&one); err != nil && !errors.Is(err, sql.ErrNoRows) {
		t.Skipf("ai_assets not available: %v", err)
	}
	uid := 960000 + rand.Int63n(9999)
	defer func() { _, _ = sqlDB.Exec(`DELETE FROM ai_assets WHERE user_id=?`, uid) }()

	photo := image.NewNRGBA(image.Rect(0, 0, 900, 1200))
	for y := 0; y < 1200; y++ {
		for x := 0; x < 900; x++ {
			photo.SetNRGBA(x, y, color.NRGBA{R: uint8(x / 4), G: uint8(y / 5), B: 120, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, photo)
	shop := http.NewServeMux()
	fixture := httptest.NewServer(shop)
	defer fixture.Close()
	shop.HandleFunc("/p/1.png", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(buf.Bytes()) })
	shop.HandleFunc("/item", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<html><head><meta property="og:title" content="真人发假发 · 自然黑"><meta property="og:description" content="100% 真人发，蕾丝前额">
<meta property="og:image" content="/p/1.png"></head></html>`)
	})
	fu, _ := url.Parse(fixture.URL)
	prev := linkImporter
	linkImporter = linkimport.New(linkimport.Policy{
		AllowIP:   func(ip netip.Addr) bool { return ip.IsLoopback() },
		AllowPort: func(p string) bool { return p == fu.Port() },
	})
	defer func() { linkImporter = prev }()

	store := storage.New(t.TempDir(), 20<<20)
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	code, msg, data := postImport(t, ts, uid, map[string]any{"url": fixture.URL + "/item"})
	if code != http.StatusOK {
		t.Fatalf("import: %d %q %v", code, msg, data)
	}
	imgs, _ := data["images"].([]any)
	if data["title"] != "真人发假发 · 自然黑" || data["text"] != "100% 真人发，蕾丝前额" || data["source_url"] != fixture.URL+"/item" || len(imgs) != 1 {
		t.Fatalf("response: %+v", data)
	}
	img := imgs[0].(map[string]any)
	u, _ := img["url"].(string)
	if img["width"] != 900.0 || img["height"] != 1200.0 || img["source_url"] != fixture.URL+"/p/1.png" || len(u) < 10 || u[:17] != "/storage/imports/" {
		t.Fatalf("image: %+v", img)
	}
	// Register imported files like uploads. The flowrun checkRef lookup uses user_id and url.
	var src, meta string
	var w, h int
	if err := sqlDB.QueryRow(`SELECT source, width, height, CAST(metadata_json AS CHAR) FROM ai_assets WHERE user_id=? AND url=?`, uid, u).Scan(&src, &w, &h, &meta); err != nil {
		t.Fatalf("asset row: %v", err)
	}
	if src != "external" || w != 900 || h != 1200 || !bytes.Contains([]byte(meta), []byte("/p/1.png")) {
		t.Fatalf("asset row: %s %dx%d %s", src, w, h, meta)
	}
	if _, err := store.LoadImage(u); err != nil {
		t.Fatalf("stored file: %v", err)
	}

	// Pages without usable images return link_blocked and a Chinese message.
	shop.HandleFunc("/login", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, `<title>请登录</title>`) })
	code, msg, data = postImport(t, ts, uid, map[string]any{"url": fixture.URL + "/login"})
	if code != http.StatusUnprocessableEntity || data["error"] != "link_blocked" || msg != "这个页面拦截了自动访问或需要登录，请把商品图另存后上传" {
		t.Fatalf("blocked page: %d %q %v", code, msg, data)
	}
}
