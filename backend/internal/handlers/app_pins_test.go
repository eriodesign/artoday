package handlers

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
)

func TestAppPinsRequireLogin(t *testing.T) {
	for _, method := range []string{"GET", "PUT"} {
		w := httptest.NewRecorder()
		(&App{}).AppPins(w, httptest.NewRequest(method, "/api/me/app-pins", nil))
		if w.Code != 401 {
			t.Fatalf("%s: expected 401, got %d", method, w.Code)
		}
	}
}

func TestAppPinsIsolationAndOrder(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer conn.Close()
	if err := db.Migrate(context.Background(), conn, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}
	a := &App{DB: conn}
	first := time.Now().UnixNano()
	second := first + 1
	defer conn.Exec("DELETE FROM ai_app_pins WHERE user_id IN (?,?)", first, second)

	call := func(uid int64, body string, code int) string {
		t.Helper()
		method := "PUT"
		if body == "" {
			method = "GET"
		}
		r := httptest.NewRequest(method, "/api/me/app-pins", strings.NewReader(body))
		w := httptest.NewRecorder()
		a.AppPins(w, r.WithContext(httpx.WithUserID(r.Context(), uid)))
		if w.Code != code {
			t.Fatalf("response %d: %s", w.Code, w.Body.String())
		}
		var env struct{ Data struct{ IDs []string } }
		if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
			t.Fatal(err)
		}
		return strings.Join(env.Data.IDs, ",")
	}
	call(first, `{"id":"https://example.org","pinned":true}`, 400)
	call(first, `{"id":"single"}`, 400)
	for _, key := range []string{"single", "/apps/edit/batch-ghost", "video:ugc", "single"} {
		call(first, `{"id":"`+key+`","pinned":true}`, 200)
	}
	if ids := call(second, "", 200); ids != "" {
		t.Fatal(ids)
	}
	call(second, `{"id":"single","pinned":true}`, 200)
	if ids := call(first, "", 200); ids != "video:ugc,/apps/edit/batch-ghost,single" {
		t.Fatal(ids)
	}
	for i := 0; i < 2; i++ {
		call(first, `{"id":"single","pinned":false}`, 200)
	}
	if ids := call(first, "", 200); ids != "video:ugc,/apps/edit/batch-ghost" {
		t.Fatal(ids)
	}
	if ids := call(second, "", 200); ids != "single" {
		t.Fatal(ids)
	}
}
