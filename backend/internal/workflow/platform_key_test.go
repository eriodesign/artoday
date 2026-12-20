package workflow

import (
	"context"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/security"
	"testing"
)

func TestOnlyPlatformKeyCanGenerate(t *testing.T) {
	cfg := config.Load()
	cfg.RustAIAPIKey = ""
	cfg.AppKey = "isolated-key-test"
	cfg.GatewayMode = config.GatewayRemote // stored keys only route to a hosted gateway
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer conn.Close()
	// Mask real tables on a single isolated MySQL connection.
	conn.SetMaxOpenConns(1)
	tx, err := conn.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		"CREATE TEMPORARY TABLE ai_providers (id int, name text)",
		"CREATE TEMPORARY TABLE ai_provider_credentials (id int auto_increment primary key, provider_id int, owner_id int, team_id int, status text, kind text, cred_json_encrypted text)",
		"INSERT INTO ai_providers VALUES (1, 'ifashop_rust_ai')",
	} {
		if _, err := tx.Exec(q); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	add := func(owner, team any, key string) {
		t.Helper()
		enc, err := security.Encrypt(cfg.AppKey, `{"api_key":"`+key+`"}`)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := conn.Exec("INSERT INTO ai_provider_credentials (provider_id,owner_id,team_id,status,kind,cred_json_encrypted) VALUES (1,?,?,'active','api_key',?)", owner, team, enc); err != nil {
			t.Fatal(err)
		}
	}
	e := &Executor{Cfg: cfg, DB: conn}
	add(42, nil, "personal")
	add(nil, 10, "team")
	if e.ResolveRustAIKey(context.Background(), 42) != "" {
		t.Fatal("picked a personal or team key")
	}
	add(nil, nil, "platform")
	add(42, nil, "newer-personal")
	for _, uid := range []int64{0, 42, 43} {
		if e.ResolveRustAIKey(context.Background(), uid) != "platform" {
			t.Fatalf("user %d did not use platform credential", uid)
		}
	}
}
