package storage

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type previewKey struct {
	name     string
	modified time.Time
	size     int64
	width    int
}

// hash names a rendered variant. It changes with the file, so a cached copy is never stale.
func (k previewKey) hash() string {
	sum := sha1.Sum([]byte(fmt.Sprintf("%s|%d|%d|%d", k.name, k.modified.UnixNano(), k.size, k.width)))
	return hex.EncodeToString(sum[:])
}

type previewCache struct {
	mu      sync.Mutex
	items   map[previewKey][]byte
	used    int
	workers chan struct{}
	// dir keeps rendered variants across restarts and memory evictions. Decoding a
	// phone photo costs ~250 ms; a library page of them used to queue behind two workers.
	dir string
}

func newPreviewCache(dir string) *previewCache {
	return &previewCache{items: make(map[previewKey][]byte), workers: make(chan struct{}, max(2, min(8, runtime.NumCPU()-1))), dir: dir}
}

func (c *previewCache) diskPath(key previewKey) string {
	if c.dir == "" {
		return ""
	}
	h := key.hash()
	return filepath.Join(c.dir, h[:2], h)
}

func (c *previewCache) readDisk(key previewKey) []byte {
	if p := c.diskPath(key); p != "" {
		if data, err := os.ReadFile(p); err == nil && len(data) > 0 {
			return data
		}
	}
	return nil
}

// writeDisk is best effort: a failed write only costs a later re-render.
func (c *previewCache) writeDisk(key previewKey, data []byte) {
	p := c.diskPath(key)
	if p == "" || os.MkdirAll(filepath.Dir(p), 0o755) != nil {
		return
	}
	tmp, err := os.CreateTemp(filepath.Dir(p), ".tmp-*")
	if err != nil {
		return
	}
	_, werr := tmp.Write(data)
	cerr := tmp.Close()
	if werr != nil || cerr != nil || os.Rename(tmp.Name(), p) != nil {
		_ = os.Remove(tmp.Name())
	}
}

func (c *previewCache) lookup(key previewKey) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.items[key]
}

func (c *previewCache) render(ctx context.Context, key previewKey, render func() ([]byte, error)) ([]byte, error) {
	if data := c.lookup(key); data != nil {
		return data, nil
	}
	if data := c.readDisk(key); data != nil {
		return c.store(key, data), nil
	}
	select {
	case c.workers <- struct{}{}:
		defer func() { <-c.workers }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if data := c.lookup(key); data != nil {
		return data, nil
	}
	data, err := render()
	if err != nil {
		return nil, err
	}
	c.writeDisk(key, data)
	return c.store(key, data), nil
}

func (c *previewCache) store(key previewKey, data []byte) []byte {
	const limit = 24 << 20
	c.mu.Lock()
	defer c.mu.Unlock()
	if existing := c.items[key]; existing != nil {
		return existing
	}
	for k, old := range c.items {
		if c.used+len(data) <= limit && len(c.items) < 512 {
			break
		}
		delete(c.items, k)
		c.used -= len(old)
	}
	c.items[key] = data
	c.used += len(data)
	return data
}

// Old tabs can keep rendering raw URLs for hours after a deployment. Route
// display-only requests to a distinct cache key. Navigation, downloads, API
// clients and CORS pixel reads keep their original bytes.
func RedirectDisplay(w http.ResponseWriter, r *http.Request) bool {
	switch strings.ToLower(path.Ext(r.URL.Path)) {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif":
	default:
		return false
	}
	q := r.URL.Query()
	if q.Get("width") != "" || q.Get("original") == "1" {
		return false
	}
	w.Header().Add("Vary", "Sec-Fetch-Dest, Sec-Fetch-Mode")
	if r.Header.Get("Sec-Fetch-Dest") != "image" || r.Header.Get("Sec-Fetch-Mode") == "cors" {
		return false
	}
	q.Set("width", "480")
	q.Set("preview", "1")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Location", "?"+q.Encode())
	w.WriteHeader(http.StatusTemporaryRedirect)
	return true
}

// Public files always pass through PublicFS, including requests from older
// clients which still use the /storage/preview/uploads/... route.
func (s *Service) PublicHandler() http.Handler {
	files := s.PublicFS()
	original := http.FileServer(files)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := path.Clean("/" + r.URL.Path)
		width := r.URL.Query().Get("width")
		if strings.HasPrefix(name, "/preview/") {
			name = strings.TrimPrefix(name, "/preview")
			if width == "" {
				width = "480"
			}
		}
		if width == "" {
			if RedirectDisplay(w, r) {
				return
			}
			original.ServeHTTP(w, r)
			return
		}
		file, err := files.Open(name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer file.Close()
		// Stored files never change in place; the ETag still guards a rewrite.
		w.Header().Set("Cache-Control", "public, max-age=86400")
		s.ServePreview(w, r, file, name, width)
	})
}

// ServePreview requires an already authorized file. Never redirect a failed
// resize to the full-size original.
func (s *Service) ServePreview(w http.ResponseWriter, r *http.Request, file http.File, name, requested string) {
	width, err := strconv.Atoi(requested)
	if err != nil || width < 1 || width > 1600 {
		http.Error(w, "invalid width", http.StatusBadRequest)
		return
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	cfg, _, err := image.DecodeConfig(file)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 48_000_000/cfg.Height {
		http.Error(w, "unsupported preview", http.StatusUnsupportedMediaType)
		return
	}
	w.Header().Set("X-Image-Width", strconv.Itoa(cfg.Width))
	w.Header().Set("X-Image-Height", strconv.Itoa(cfg.Height))
	key := previewKey{name, info.ModTime(), info.Size(), min(width, cfg.Width)}
	// Answer a revalidation before decoding anything. The ETag changes with the file.
	etag := `"p` + key.hash()[:20] + `"`
	w.Header().Set("ETag", etag)
	if match := r.Header.Get("If-None-Match"); match != "" && (match == "*" || strings.Contains(match, etag)) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	data, err := s.previews.render(r.Context(), key, func() ([]byte, error) {
		return imagePreview(file, key.width)
	})
	if err != nil {
		http.Error(w, "preview failed", http.StatusUnsupportedMediaType)
		return
	}
	w.Header().Set("Content-Type", http.DetectContentType(data))
	http.ServeContent(w, r, name, info.ModTime(), bytes.NewReader(data))
}

func imagePreview(file io.ReadSeeker, width int) ([]byte, error) {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	src, _, err := image.Decode(file)
	if err != nil {
		return nil, err
	}
	b := src.Bounds()
	height := max(1, (width*b.Dy()+b.Dx()/2)/b.Dx())
	// Bound very tall product sheets without cropping them.
	if height > 3200 {
		width = max(1, width*3200/height)
		height = 3200
	}
	dst := scaledImage(src, width, height, false)
	var buf bytes.Buffer
	if dst.Opaque() {
		err = jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 82})
	} else {
		err = png.Encode(&buf, dst)
	}
	return buf.Bytes(), err
}
