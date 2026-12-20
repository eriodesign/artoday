package gateway

import (
	"context"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// DirFiles stores produced files in a directory and serves them at
// BaseURL/v1/files/{name}. It is used by the standalone gateway; the
// in-process gateway writes to the backend's own storage instead.
type DirFiles struct {
	Dir     string
	BaseURL string
}

var fileName = regexp.MustCompile(`^[a-f0-9]{32}\.[a-z0-9]{2,5}$`)

func (d DirFiles) Save(_ context.Context, data []byte, mimeType string) (string, error) {
	if err := os.MkdirAll(d.Dir, 0o755); err != nil {
		return "", err
	}
	name := randomHex(16) + extFor(mimeType)
	if err := os.WriteFile(filepath.Join(d.Dir, name), data, 0o644); err != nil {
		return "", err
	}
	return strings.TrimRight(d.BaseURL, "/") + "/v1/files/" + name, nil
}

func (d DirFiles) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !fileName.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	http.ServeFile(w, r, filepath.Join(d.Dir, name))
}

func extFor(mimeType string) string {
	switch strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0])) {
	case "video/mp4":
		return ".mp4"
	case "video/webm":
		return ".webm"
	case "audio/wav", "audio/x-wav", "audio/wave":
		return ".wav"
	case "audio/mpeg":
		return ".mp3"
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	}
	if exts, _ := mime.ExtensionsByType(mimeType); len(exts) > 0 {
		return exts[0]
	}
	return ".bin"
}
