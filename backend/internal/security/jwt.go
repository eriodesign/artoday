package security

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// Wire-compatible HS256 JWT implementation matching legacy PHP `app\support\Jwt`.

func b64urlEncode(b []byte) string {
	return base64.RawURLEncoding.EncodeToString(b)
}

func b64urlDecode(s string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(s)
}

func SignJWT(appKey string, claims map[string]any, ttlSeconds int64) (string, error) {
	if appKey == "" {
		return "", errors.New("APP_KEY not configured — cannot sign JWT")
	}
	now := time.Now().Unix()
	payload := map[string]any{
		"iat": now,
		"nbf": now,
	}
	for k, v := range claims {
		payload[k] = v
	}
	if ttlSeconds > 0 {
		payload["exp"] = now + ttlSeconds
	}
	headerBytes, _ := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	h := b64urlEncode(headerBytes)
	p := b64urlEncode(payloadBytes)
	mac := hmac.New(sha256.New, []byte(appKey))
	mac.Write([]byte(h + "." + p))
	sig := b64urlEncode(mac.Sum(nil))
	return h + "." + p + "." + sig, nil
}

func VerifyJWT(appKey, token string) (map[string]any, string) {
	if appKey == "" {
		return nil, "missing_secret"
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, "malformed_token"
	}
	h, p, s := parts[0], parts[1], parts[2]
	mac := hmac.New(sha256.New, []byte(appKey))
	mac.Write([]byte(h + "." + p))
	expected := b64urlEncode(mac.Sum(nil))
	if !hmac.Equal([]byte(expected), []byte(s)) {
		return nil, "bad_signature"
	}
	raw, err := b64urlDecode(p)
	if err != nil {
		return nil, "bad_payload"
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil || payload == nil {
		return nil, "bad_payload"
	}
	now := time.Now().Unix()
	if nbf, ok := asInt64(payload["nbf"]); ok && now < nbf {
		return nil, "not_yet_valid"
	}
	if exp, ok := asInt64(payload["exp"]); ok && now >= exp {
		return nil, "expired"
	}
	return payload, ""
}

func asInt64(v any) (int64, bool) {
	switch x := v.(type) {
	case float64:
		return int64(x), true
	case int64:
		return x, true
	case int:
		return int64(x), true
	case json.Number:
		n, err := x.Int64()
		return n, err == nil
	default:
		return 0, false
	}
}
