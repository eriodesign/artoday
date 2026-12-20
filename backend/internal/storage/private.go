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

// 存储文件的访问控制：
//   - 公开目录（/storage/uploads、generated…）只能按完整路径取文件，不能列目录；
//   - /storage/private/… 不走公开文件服务，只能带签名访问（模特库的真人照片、授权凭证都放这里），
//     处理函数在每次请求时再检查模特状态，授权到期 / 撤销后链接就失效。
// 签名只绑定路径，不带过期时间：撤销靠服务端状态检查，链接本身是不可猜的能力地址。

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
