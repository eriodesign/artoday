package security

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"strings"
)

// Wire-compatible with legacy PHP `app\support\Crypto`:
//   key = sha256(appKey)
//   format = "v1:" + base64( iv[12] || tag[16] || ciphertext )
//
// Note: Go's cipher.AEAD.Seal produces ciphertext||tag, so we reorder to
// iv||tag||ciphertext on encrypt and ciphertext||tag on decrypt to maintain
// 100% compatibility with any existing credentials encrypted by PHP.

func deriveKey(appKey string) ([]byte, error) {
	if appKey == "" {
		return nil, errors.New("APP_KEY is required for Crypto")
	}
	sum := sha256.Sum256([]byte(appKey))
	return sum[:], nil
}

func Encrypt(appKey, plain string) (string, error) {
	key, err := deriveKey(appKey)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	iv := make([]byte, 12)
	if _, err := io.ReadFull(rand.Reader, iv); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, iv, []byte(plain), nil)
	// sealed = ciphertext || tag(16)
	if len(sealed) < 16 {
		return "", errors.New("unexpected gcm seal length")
	}
	ct := sealed[:len(sealed)-16]
	tag := sealed[len(sealed)-16:]

	blob := make([]byte, 0, 12+16+len(ct))
	blob = append(blob, iv...)
	blob = append(blob, tag...)
	blob = append(blob, ct...)
	return "v1:" + base64.StdEncoding.EncodeToString(blob), nil
}

func Decrypt(appKey, stored string) (string, error) {
	if !strings.HasPrefix(stored, "v1:") {
		return "", errors.New("unknown ciphertext version")
	}
	blob, err := base64.StdEncoding.DecodeString(stored[3:])
	if err != nil || len(blob) < 12+16 {
		return "", errors.New("malformed ciphertext")
	}
	key, err := deriveKey(appKey)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	iv := blob[:12]
	tag := blob[12:28]
	ct := blob[28:]

	combined := make([]byte, 0, len(ct)+len(tag))
	combined = append(combined, ct...)
	combined = append(combined, tag...)

	plain, err := gcm.Open(nil, iv, combined, nil)
	if err != nil {
		return "", fmt.Errorf("decryption failed: %w", err)
	}
	return string(plain), nil
}
