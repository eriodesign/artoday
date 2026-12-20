package collab

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// Build the archive before writing any response bytes. A missing object must
// not silently produce an incomplete delivery, even if it is on a remote CDN.
func (a *Service) download(w http.ResponseWriter, r *http.Request) {
	s := a.request(r)
	if err := s.authenticate(); err != nil {
		WriteError(w, err)
		return
	}
	data, err := s.delivery(r)
	if err != nil {
		WriteError(w, err)
		return
	}
	f, err := os.CreateTemp("", "artoday-delivery-*.zip")
	if err != nil {
		WriteError(w, err)
		return
	}
	defer os.Remove(f.Name())
	defer f.Close()
	pack := data.(object)
	if err = s.archive(f, pack); err != nil {
		WriteError(w, err)
		return
	}
	if err = s.authenticate(); err != nil {
		WriteError(w, err)
		return
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		WriteError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="work-%s.zip"`, pubid.Encode(httpx.PathInt64(r, "id"))))
	w.Header().Set("Cache-Control", "private, no-store")
	_, _ = io.Copy(w, f)
}
func (s *session) archive(out io.Writer, pack object) error {
	z := zip.NewWriter(out)
	for i, item := range pack["outputs"].([]object) {
		if err := s.ctx.Err(); err != nil {
			return err
		}
		v, ok := item["value"].(object)
		if !ok {
			return invalid("交付内容无效")
		}
		var data []byte
		ext := ".txt"
		if v["kind"] == "text" {
			txt, _ := v["text"].(string)
			data = []byte(txt)
		} else {
			ref, _ := v["url"].(string)
			f, err := s.findFile(ref)
			if err != nil {
				return err
			}
			var mime string
			data, mime, err = s.Files.ReadBytes(f.url)
			if err != nil {
				return invalid("部分素材不可用，暂时无法打包")
			}
			ext = map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "video/mp4": ".mp4", "video/webm": ".webm", "audio/mpeg": ".mp3", "audio/wav": ".wav"}[strings.Split(mime, ";")[0]]
			if ext == "" {
				ext = ".bin"
			}
		}
		name := fmt.Sprintf("%03d-%s%s", i+1, item["id"], ext)
		entry, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			return err
		}
		if _, err = io.Copy(entry, bytes.NewReader(data)); err != nil {
			return err
		}
		// Keep the manifest portable. Temporary signatures have no place in it.
		item["file"] = name
		delete(v, "url")
		delete(v, "poster_url")
		delete(v, "remote_url")
	}
	manifest, err := z.Create("manifest.json")
	if err != nil {
		return err
	}
	enc := json.NewEncoder(manifest)
	enc.SetIndent("", "  ")
	if err = enc.Encode(pack); err != nil {
		return err
	}
	return z.Close()
}
