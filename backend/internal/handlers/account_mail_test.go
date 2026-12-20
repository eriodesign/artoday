package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/redisx"
	"golang.org/x/crypto/bcrypt"
)

func TestAccountMailRecovery(t *testing.T) {
	cfg := config.Load()
	d, err := db.Open(cfg)
	if err != nil {
		t.Skip(err)
	}
	defer d.Close()
	d.SetMaxOpenConns(1)
	d.SetConnMaxLifetime(0)
	d.SetConnMaxIdleTime(0)
	redis := redisx.New(cfg)
	defer redis.RDB.Close()
	if err := redis.Ping(t.Context()); err != nil {
		t.Skip(err)
	}
	if _, err = d.Exec("CREATE TEMPORARY TABLE users (id INT, auth_version INT, email VARCHAR(190), password_hash VARCHAR(255))"); err != nil {
		t.Fatal(err)
	}
	if _, err = d.Exec("CREATE TEMPORARY TABLE ai_bm_suspensions (user_id INT)"); err != nil {
		t.Fatal(err)
	}
	if _, err = d.Exec("INSERT INTO users VALUES(37,0,'old@example.test','invalid')"); err != nil {
		t.Fatal(err)
	}
	cfg.AccountMailKey = fmt.Sprintf("test-only-secret-0000000000000000%d", time.Now().UnixNano())
	cfg.AuthMode = "jwt"
	received := make(chan mailInput, 3)
	worker := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/code" || r.Header.Get("Authorization") != "Bearer "+cfg.AccountMailKey {
			t.Error("bad worker request")
			w.WriteHeader(403)
			return
		}
		var msg struct{ To, Code, Purpose string }
		if err := json.NewDecoder(r.Body).Decode(&msg); err != nil || len(msg.Code) != 6 {
			t.Error("invalid code payload")
		}
		received <- mailInput{Email: msg.To, Code: msg.Code, Purpose: msg.Purpose}
		w.WriteHeader(204)
	}))
	defer worker.Close()
	cfg.AccountMailURL = worker.URL
	old := accountMailHTTP
	accountMailHTTP = worker.Client()
	defer func() { accountMailHTTP = old }()
	a := App{DB: d, RDB: redis, Cfg: cfg}
	call := func(path string, in mailInput, version int, want int) {
		t.Helper()
		b, _ := json.Marshal(in)
		req := httptest.NewRequest("POST", "/api/auth/"+path, strings.NewReader(string(b)))
		if version >= 0 {
			req = req.WithContext(httpx.WithUserID(req.Context(), 37))
		}
		w := httptest.NewRecorder()
		if path == "mail-code" {
			a.MailCode(w, req)
		} else {
			a.FinishMail(w, req)
		}
		if w.Code != want {
			t.Fatalf("%s expected %d got %d %s", path, want, w.Code, w.Body.String())
		}
	}
	get := func() mailInput {
		select {
		case m := <-received:
			return m
		case <-time.After(3 * time.Second):
			t.Fatal("no email")
			return mailInput{}
		}
	}
	checkSession := func(want int) {
		r := httptest.NewRequest("GET", "/api/auth/me", nil)
		w := httptest.NewRecorder()
		a.checkAccount(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })).ServeHTTP(w, r.WithContext(httpx.WithUserID(r.Context(), 37)))
		if w.Code != want {
			t.Fatalf("session got %d want %d", w.Code, want)
		}
	}
	checkSession(204)
	call("mail-code", mailInput{Purpose: "reset", Email: "missing@example.test"}, -1, 200)
	call("mail-code", mailInput{Purpose: "change", Email: "new@example.test", Password: "wrong"}, -1, 401)
	call("mail-code", mailInput{Purpose: "change", Email: "new@example.test", Password: "wrong"}, 0, 422)
	in := mailInput{Purpose: "reset", Email: "old@example.test"}
	call("mail-code", in, -1, 200)
	call("mail-code", in, -1, 429)
	msg := get()
	if msg.Email != in.Email {
		t.Fatal("wrong reset address")
	}
	msg.Password = "new-password"
	wrong := msg
	wrong.Code = "xxxxxx"
	call("reset-password", wrong, -1, 422)
	call("reset-password", msg, -1, 200)
	call("reset-password", msg, -1, 422)
	checkSession(401)
	var hash string
	if err = d.QueryRow("SELECT password_hash FROM users WHERE id=37").Scan(&hash); err != nil || bcrypt.CompareHashAndPassword([]byte(hash), []byte(msg.Password)) != nil {
		t.Fatal("password not changed")
	}
	if _, err = d.Exec("UPDATE users SET auth_version=0 WHERE id=37"); err != nil {
		t.Fatal(err)
	}
	in = mailInput{Purpose: "change", Email: "updated@example.test", Password: msg.Password}
	call("mail-code", in, 0, 200)
	in.Code = get().Code
	call("change-email", in, 0, 200)
	checkSession(401)
	var email string
	if err = d.QueryRow("SELECT email FROM users WHERE id=37").Scan(&email); err != nil || email != in.Email {
		t.Fatal("email not changed")
	}
}
