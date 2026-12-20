package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/redisx"
	"creator-backend/internal/storage"
)

// Require both a valid invitation and the email verification code.
func TestRegisterInviteCode(t *testing.T) {
	cfg := config.Load()
	cfg.AuthMode = "jwt"
	if cfg.AppKey == "" {
		cfg.AppKey = "test-invite-secret-key-0123456789abcdef"
	}
	cfg.RegisterInviteCode = "artoday-2026"
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	email := fmt.Sprintf("invite-%d@example.test", time.Now().UnixNano())
	defer func() { _, _ = sqlDB.Exec(`DELETE FROM users WHERE email=?`, email) }()
	app := &App{Cfg: cfg, DB: sqlDB, Billing: billing.New(sqlDB), Storage: storage.New(t.TempDir(), 20<<20)}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	post := func(body map[string]any) (int, string) {
		b, _ := json.Marshal(body)
		resp, err := http.Post(ts.URL+"/api/auth/register", "application/json", bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var env struct{ Message string }
		_ = json.NewDecoder(resp.Body).Decode(&env)
		return resp.StatusCode, env.Message
	}
	resp, err := http.Get(ts.URL + "/api/auth/config")
	if err != nil {
		t.Fatal(err)
	}
	var cfgEnv struct {
		Data struct {
			InviteRequired bool `json:"invite_required"`
		}
	}
	_ = json.NewDecoder(resp.Body).Decode(&cfgEnv)
	resp.Body.Close()
	if resp.StatusCode != 200 || !cfgEnv.Data.InviteRequired {
		t.Fatalf("auth config: %d %+v", resp.StatusCode, cfgEnv)
	}
	if code, msg := post(map[string]any{"email": email, "password": "secret123"}); code != 403 || msg != "invite_required" {
		t.Fatalf("no code: %d %s", code, msg)
	}
	if code, msg := post(map[string]any{"email": email, "password": "secret123", "invite_code": "nope"}); code != 403 || msg != "invalid_invite_code" {
		t.Fatalf("wrong code: %d %s", code, msg)
	}
	if code, msg := post(map[string]any{"email": email, "password": "secret123", "account_type": "personal", "invite_code": " artoday-2026 "}); code != 503 {
		t.Fatalf("mail disabled: %d %s", code, msg)
	}
}

func TestVerifiedRegistration(t *testing.T) {
	cfg := config.Load()
	cfg.AppKey = "signup-test-only-secret-0123456789abcdef"
	cfg.AuthMode = "jwt"
	cfg.RegisterInviteCode = "trial"
	cfg.AccountMailKey = fmt.Sprintf("signup-test-only-secret-00000000000%d", time.Now().UnixNano())
	d, err := db.Open(cfg)
	if err != nil {
		t.Skip(err)
	}
	defer d.Close()
	redis := redisx.New(cfg)
	defer redis.RDB.Close()
	if err := redis.Ping(t.Context()); err != nil {
		t.Skip(err)
	}
	base := fmt.Sprintf("signup-%d", time.Now().UnixNano())
	email := base + "@example.test"
	defer func() {
		for _, table := range []string{"ai_credit_transactions", "ai_signup_claims"} {
			if _, err := d.Exec("DELETE FROM "+table+" WHERE user_id IN (SELECT id FROM users WHERE email LIKE ?)", base+"%"); err != nil {
				t.Error(err)
			}
		}
		if _, err := d.Exec("DELETE FROM users WHERE email LIKE ?", base+"%"); err != nil {
			t.Error(err)
		}
	}()
	delivered := make(chan string, 3)
	receive := func() string {
		t.Helper()
		select {
		case code := <-delivered:
			return code
		case <-time.After(3 * time.Second):
			t.Fatal("no registration email")
			return ""
		}
	}
	worker := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m struct{ To, Purpose, Code string }
		if json.NewDecoder(r.Body).Decode(&m) != nil || m.Purpose != "register" || m.To != email || len(m.Code) != 6 {
			t.Error("unexpected delivery")
		}
		delivered <- m.Code
		w.WriteHeader(204)
	}))
	defer worker.Close()
	cfg.AccountMailURL = worker.URL
	old := accountMailHTTP
	accountMailHTTP = worker.Client()
	defer func() { accountMailHTTP = old }()
	app := &App{Cfg: cfg, DB: d, RDB: redis, Billing: billing.New(d), Storage: storage.New(t.TempDir(), 20<<20)}
	handler := app.Handler()
	post := func(path string, in map[string]string) int {
		b, _ := json.Marshal(in)
		r := httptest.NewRequest("POST", "/api/auth/"+path, bytes.NewReader(b))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w.Code
	}
	req := map[string]string{"email": email, "purpose": "register", "account_type": "personal", "password": "safe-1234"}
	check := func(path string, status int) {
		t.Helper()
		if got := post(path, req); got != status {
			t.Fatalf("%s got %d want %d", path, got, status)
		}
	}
	check("mail-code", 403)
	req["invite_code"] = "trial"
	check("register", 422)
	check("mail-code", 200)
	check("mail-code", 429)
	code := receive()
	req["code"] = code
	check("reset-password", 422)
	req["purpose"] = "reset"
	check("reset-password", 422)
	req["purpose"] = "register"
	req["email"] = base + "+wrong@example.test"
	check("register", 422)
	req["email"] = email
	req["account_type"] = "bm"
	check("register", 422)
	req["account_type"] = "personal"
	req["role"] = "manager"
	outcomes := make(chan int, 2)
	for i := 0; i < 2; i++ {
		go func() { outcomes <- post("register", req) }()
	}
	one, two := <-outcomes, <-outcomes
	if !(one == 201 && two == 422 || one == 422 && two == 201) {
		t.Fatalf("concurrent verification %d %d", one, two)
	}
	check("register", 422)
	var count int
	if err := d.QueryRow(`SELECT COUNT(*) FROM users u JOIN ai_credit_transactions t ON u.id=t.user_id
        LEFT JOIN ai_enterprise_accounts e ON e.user_id=u.id WHERE u.email=? AND e.user_id IS NULL AND t.ref_type='signup' AND t.delta=20 AND u.credits_balance=20`, email).Scan(&count); err != nil || count != 1 {
		t.Fatalf("signup grant %d %v", count, err)
	}
	if _, err := d.Exec("UPDATE users SET email=? WHERE email=?", base+"-changed@example.test", email); err != nil {
		t.Fatal(err)
	}
	email = base + "+again@example.test"
	req["email"] = email
	// Simulate a later registration after the cooldown with a different mail secret.
	cfg.AccountMailKey += "2"
	check("mail-code", 200)
	req["code"] = receive()
	check("register", 201)
	if err := d.QueryRow("SELECT COUNT(*) FROM users WHERE email=? AND credits_balance=0", email).Scan(&count); err != nil || count != 1 {
		t.Fatalf("repeat grant %d %v", count, err)
	}
	email = base + "-guesses@example.test"
	req["email"] = email
	check("mail-code", 200)
	correct := receive()
	req["code"] = "000000"
	if correct == "000000" {
		req["code"] = "000001"
	}
	for i := 0; i < 5; i++ {
		check("register", 422)
	}
	req["code"] = correct
	check("register", 422)
	if err := d.QueryRow("SELECT COUNT(*) FROM users WHERE email=?", email).Scan(&count); err != nil || count != 0 {
		t.Fatalf("invalid code created user %d %v", count, err)
	}
}

func TestSignupMailboxAndSource(t *testing.T) {
	if signupMailbox("A.b+c@googlemail.com") != "ab@gmail.com" || signupMailbox("A.b@work.test") != "a.b@work.test" {
		t.Fatal("alias handling")
	}
	req := httptest.NewRequest("POST", "/", nil)
	req.Header.Set("X-Real-IP", "2001:db8::12")
	req.RemoteAddr = "192.0.2.1:643"
	if mailSource(req) != "192.0.2.1" {
		t.Fatal("untrusted header")
	}
	req.RemoteAddr = "127.0.0.1:123"
	if mailSource(req) != "2001:db8::" {
		t.Fatal("ipv6 prefix")
	}
}
