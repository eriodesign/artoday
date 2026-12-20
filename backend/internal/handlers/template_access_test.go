package handlers

import (
	"creator-backend/internal/config"
	"creator-backend/internal/storage"
	"database/sql"
	_ "github.com/go-sql-driver/mysql"
	"net/http/httptest"
	"testing"
)

func TestSharedAppsRequireAuthentication(t *testing.T) {
	app := App{Cfg: &config.Config{}, Storage: storage.New(t.TempDir(), 1024)}
	handler := app.Handler()
	for _, path := range []string{"/api/shared-apps", "/api/shared-apps/abc", "/api/templates/abc/access"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 401 {
			t.Fatalf("%s: got %d", path, w.Code)
		}
	}
}
func TestHealthUnavailableDependencies(t *testing.T) {
	db, err := sql.Open("mysql", "test@unix("+t.TempDir()+"/missing.sock)/test")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	app := App{Cfg: &config.Config{}, DB: db, Storage: storage.New(t.TempDir(), 1024)}
	w := httptest.NewRecorder()
	app.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/api/health", nil))
	if w.Code != 503 {
		t.Fatalf("unexpected health result: %d %s", w.Code, w.Body.String())
	}
}
