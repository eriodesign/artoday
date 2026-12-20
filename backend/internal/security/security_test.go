package security

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestCryptoRoundTripAndWireFormat(t *testing.T) {
	appKey := "test-secret-app-key-123456"
	plain := `{"api_key":"test_live_token_001"}`

	enc, err := Encrypt(appKey, plain)
	if err != nil {
		t.Fatalf("Encrypt failed: %v", err)
	}
	if !strings.HasPrefix(enc, "v1:") {
		t.Fatalf("expected v1: prefix, got %s", enc)
	}
	blob, err := base64.StdEncoding.DecodeString(enc[3:])
	if err != nil {
		t.Fatalf("base64 decode failed: %v", err)
	}
	// Wire format: iv(12) + tag(16) + ciphertext(len(plain))
	if len(blob) != 12+16+len(plain) {
		t.Fatalf("unexpected wire blob len %d, want %d", len(blob), 12+16+len(plain))
	}

	got, err := Decrypt(appKey, enc)
	if err != nil {
		t.Fatalf("Decrypt failed: %v", err)
	}
	if got != plain {
		t.Fatalf("Decrypt mismatch: got %q, want %q", got, plain)
	}
	if _, err := Decrypt("wrong-key", enc); err == nil {
		t.Fatalf("expected Decrypt to fail with wrong key")
	}
}

func TestJWTSignAndVerify(t *testing.T) {
	key := "jwt-secret-key"
	tok, err := SignJWT(key, map[string]any{"sub": 42}, 3600)
	if err != nil {
		t.Fatalf("SignJWT failed: %v", err)
	}
	payload, reason := VerifyJWT(key, tok)
	if reason != "" {
		t.Fatalf("VerifyJWT failed: %s", reason)
	}
	if int64(payload["sub"].(float64)) != 42 {
		t.Fatalf("expected sub=42, got %v", payload["sub"])
	}
	if _, reason := VerifyJWT("bad-key", tok); reason != "bad_signature" {
		t.Fatalf("expected bad_signature, got %q", reason)
	}
}
