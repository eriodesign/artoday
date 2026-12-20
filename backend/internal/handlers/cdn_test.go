package handlers

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

type resultTransport func(*http.Request) (*http.Response, error)

func (fn resultTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestCDNResultRoundTrip(t *testing.T) {
	cfg := config.Load()
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	cfg.MigrationsDir = "../../database/migrations"
	if err := db.Migrate(t.Context(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}
	const uid int64 = 951071
	const ref = "https://cdn.example.com/storage/generated/test-runar-951071.png?key=origin"
	dir := t.TempDir()
	store := storage.New(dir, 0)
	app := App{Storage: store, DB: sqlDB}
	var img bytes.Buffer
	if err := png.Encode(&img, image.NewNRGBA(image.Rect(0, 0, 5, 10))); err != nil {
		t.Fatal(err)
	}
	calls := 0
	store.Client.Transport = resultTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.String() != ref {
			t.Fatalf("unexpected request %q", r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(img.Bytes())), Header: http.Header{}}, nil
	})
	ctx := httpx.WithUserID(t.Context(), uid)
	out := app.directImageURLs(ctx, uid, 0, &rustai.ImageResult{URLs: []string{ref}})
	var assetID int64
	if err := sqlDB.QueryRow("SELECT id FROM ai_assets WHERE user_id=? AND url=? ORDER BY id DESC LIMIT 1", uid, ref).Scan(&assetID); err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Exec("DELETE FROM ai_assets WHERE user_id=? AND id=?", uid, assetID)
	if len(out) != 1 || out[0] != ref || calls != 0 {
		t.Fatalf("unexpected persistence %v calls=%d", out, calls)
	}
	r := httptest.NewRequestWithContext(ctx, "POST", "/", bytes.NewBufferString(`{"urls":["`+ref+`"]}`))
	w := httptest.NewRecorder()
	app.AssetAvailability(w, r)
	if !bytes.Contains(w.Body.Bytes(), []byte("available")) || calls != 0 {
		t.Fatal(w.Body.String())
	}
	result, err := sqlDB.Exec("INSERT INTO ai_flow_runs (user_id,status,graph_json,inputs_json) VALUES (?,'done','{}','{}')", uid)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := result.LastInsertId()
	defer sqlDB.Exec("DELETE FROM ai_flow_runs WHERE id=?", id)
	values, _ := json.Marshal([]map[string]string{{"kind": "image", "url": ref}, {"kind": "image", "url": "https://other.invalid/i.png"}})
	if _, err = sqlDB.Exec("INSERT INTO ai_flow_run_items(run_id,item_index,inputs_json,final_json) VALUES (?,0,'{}',?)", id, values); err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Exec("DELETE FROM ai_flow_run_items WHERE run_id=?", id)
	r = httptest.NewRequestWithContext(ctx, "GET", "/", nil)
	r.SetPathValue("id", pubid.Encode(id))
	w = httptest.NewRecorder()
	app.DownloadFlowRun(w, r)
	archive, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil || calls != 1 || len(archive.File) != 2 || archive.File[0].Name != "01.png" || archive.File[1].Name != "missing.txt" {
		t.Fatalf("unexpected archive, calls=%d, err=%v", calls, err)
	}
	file, err := archive.File[0].Open()
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	got, err := io.ReadAll(file)
	if err != nil || !bytes.Equal(got, img.Bytes()) {
		t.Fatal("archive did not contain the original")
	}
	if files, _ := os.ReadDir(dir); len(files) != 0 {
		t.Fatal("image was mirrored to disk")
	}
}
