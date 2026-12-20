package storage

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strings"
)

// Stored file access rules.
//   - Public paths such as /storage/uploads and generated require a complete filename. Directory listings are disabled.
//   - Files under /storage/private/ require signatures, including photos of real people and consent documents.
// The handler checks talent status on every request and invalidates access on expiry or revocation.
// Sign only the path. The unguessable URL has no expiry and relies on server-side revocation checks.

// PrivatePrefix is the URL prefix of files that must never be served publicly.
const PrivatePrefix = "/storage/private/"

// SetSignKey sets the HMAC key for private URLs. Without a key a random one is
// used, so signed links stop working after a restart.
func (s *Service) SetSignKey(key string) {
	if key != "" {
		s.signKey = []byte(key)
		return
	}
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	s.signKey = b
	log.Printf("[storage] APP_KEY is empty: private file links are signed with a per-process key and expire on restart")
}

func (s *Service) sign(urlPath string) string {
	if s.signKey == nil {
		s.SetSignKey("")
	}
	m := hmac.New(sha256.New, s.signKey)
	m.Write([]byte("private-file:" + urlPath))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))[:27]
}

// SignPrivateURL returns urlPath with its signature (?sig=…). Public paths are returned as is.
func (s *Service) SignPrivateURL(urlPath string) string {
	p := stripQuery(urlPath)
	if !strings.HasPrefix(p, PrivatePrefix) {
		return urlPath
	}
	return p + "?sig=" + s.sign(p)
}

// VerifyPrivateURL checks the signature of a private file request.
func (s *Service) VerifyPrivateURL(urlPath, sig string) bool {
	p := stripQuery(urlPath)
	return strings.HasPrefix(p, PrivatePrefix) && sig != "" && hmac.Equal([]byte(sig), []byte(s.sign(p)))
}

// Team capabilities use their own signature domain. Generic talent signing
// must never be able to mint a team capability, even for a valid storage path.
func (s *Service) SignTeamURL(p string) string {
	return p + "?sig=" + s.sign("team:"+p)
}

func (s *Service) VerifyTeamURL(p, sig string) bool {
	return strings.HasPrefix(p, PrivatePrefix+"team/") && sig != "" && hmac.Equal([]byte(sig), []byte(s.sign("team:"+p)))
}

func stripQuery(u string) string {
	if i := strings.IndexAny(u, "?#"); i >= 0 {
		return u[:i]
	}
	return u
}

// PublicFS wraps the storage directory for the public file server: no
// directory listings and nothing under private/.
func (s *Service) PublicFS() http.FileSystem {
	return publicFS{http.Dir(s.BaseDir)}
}

type publicFS struct{ root http.FileSystem }

func (p publicFS) Open(name string) (http.File, error) {
	clean := path.Clean("/" + name)
	if clean == "/private" || strings.HasPrefix(clean, "/private/") {
		return nil, fs.ErrNotExist
	}
	f, err := p.root.Open(clean)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil || st.IsDir() {
		_ = f.Close()
		return nil, fs.ErrNotExist
	}
	return f, nil
}
