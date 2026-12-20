package storage

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"creator-backend/internal/linkimport"
	_ "golang.org/x/image/webp"
)

type StoredFile struct {
	Filename         string
	OriginalFilename string
	MimeType         string
	FileSize         int64
	Width            int
	Height           int
	URL              string
	AssetType        string // image|video|audio|font|other
	DiskPath         string
}

// Limit transient buffers at the leaf operations only. These slots are
// released before calling the model. A remote URL requires no input buffer.
var (
	inputBuffers    = make(chan struct{}, 4)
	downloadBuffers = make(chan struct{}, 4)
)

func holdBuffer(pool chan struct{}) func() {
	pool <- struct{}{}
	return func() { <-pool }
}

type Service struct {
	BaseDir  string
	MaxSize  int64
	Client   *http.Client
	signKey  []byte
	previews *previewCache
	garments *previewCache
	r2       *r2Client
}

func New(baseDir string, maxSize int64) *Service {
	_ = os.MkdirAll(baseDir, 0o755)
	if maxSize <= 0 {
		maxSize = 20 * 1024 * 1024
	}
	// Rendered previews persist inside private/: never served without a signature, unlike the public tree.
	return &Service{
		BaseDir:  baseDir,
		previews: newPreviewCache(filepath.Join(baseDir, "private", ".previews")),
		garments: newPreviewCache(""),
		MaxSize:  maxSize,
		Client:   &http.Client{Timeout: 60 * time.Second},
	}
}

const maxVideoUploadBytes int64 = 80 * 1024 * 1024

func (s *Service) SaveMultipart(fh *multipart.FileHeader, subdir string) (*StoredFile, error) {
	extHint := strings.ToLower(strings.TrimPrefix(filepath.Ext(fh.Filename), "."))
	limit := s.MaxSize
	if extHint == "mp4" || extHint == "mov" || extHint == "webm" || extHint == "m4v" {
		if maxVideoUploadBytes > limit {
			limit = maxVideoUploadBytes
		}
	}
	if fh.Size > limit {
		return nil, fmt.Errorf("file too large (max %d bytes)", limit)
	}
	f, err := fh.Open()
	if err != nil {
		return nil, err
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("file too large")
	}

	mimeType := http.DetectContentType(data)
	ext := extHint
	if ext == "" {
		ext = extFromMime(mimeType)
	}
	if ext == "svg" || strings.Contains(mimeType, "svg") {
		mimeType = "image/svg+xml"
	}
	return s.SaveBytes(data, ext, mimeType, fh.Filename, subdir)
}

func (s *Service) SaveBase64(b64, ext, subdir string) (*StoredFile, error) {
	if strings.HasPrefix(b64, "data:") {
		if comma := strings.IndexByte(b64, ','); comma > 0 {
			meta := b64[5:comma]
			if ext == "" {
				if semi := strings.IndexByte(meta, ';'); semi > 0 {
					ext = extFromMime(meta[:semi])
				}
			}
			b64 = b64[comma+1:]
		}
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil {
		// Try RawStdEncoding fallback
		data, err = base64.RawStdEncoding.DecodeString(strings.TrimSpace(b64))
		if err != nil {
			return nil, fmt.Errorf("invalid base64: %w", err)
		}
	}
	mimeType := http.DetectContentType(data)
	if ext == "" {
		ext = extFromMime(mimeType)
	}
	return s.SaveBytes(data, ext, mimeType, "", subdir)
}

func (s *Service) SaveBytes(data []byte, ext, mimeType, origName, subdir string) (*StoredFile, error) {
	if ext == "" {
		ext = "bin"
	}
	ext = strings.TrimPrefix(strings.ToLower(ext), ".")
	if subdir == "" {
		subdir = "uploads"
	}
	datePath := time.Now().Format("2006/01/02")
	relDir := filepath.Join(subdir, datePath)

	randBytes := make([]byte, 8)
	_, _ = rand.Read(randBytes)
	name := fmt.Sprintf("%d_%s.%s", time.Now().UnixMilli(), hex.EncodeToString(randBytes), ext)

	if mimeType == "" || mimeType == "application/octet-stream" {
		mimeType = mimeFromExt(ext)
	}
	w, h := probeImageSize(data)
	relObj := filepath.ToSlash(filepath.Join(relDir, name))
	cleanSubdir := strings.TrimLeft(filepath.ToSlash(subdir), "/")
	isPrivate := cleanSubdir == "private" || strings.HasPrefix(cleanSubdir, "private/")

	if s.r2 != nil && !isPrivate {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		err := s.r2.putBytes(ctx, s.r2.objectKey(relObj), data, mimeType)
		cancel()
		if err != nil {
			return nil, err
		}
		pubURL := s.r2.publicURL(relObj)
		assetType := assetTypeFromMime(mimeType, ext)
		if assetType == "video" {
			seedCDNCache(pubURL, data)
		}
		return &StoredFile{
			Filename:         name,
			OriginalFilename: origName,
			MimeType:         mimeType,
			FileSize:         int64(len(data)),
			Width:            w,
			Height:           h,
			URL:              pubURL,
			AssetType:        assetType,
		}, nil
	}

	absDir := filepath.Join(s.BaseDir, relDir)
	if err := os.MkdirAll(absDir, 0o755); err != nil {
		return nil, err
	}
	diskPath := filepath.Join(absDir, name)
	if err := os.WriteFile(diskPath, data, 0o644); err != nil {
		return nil, err
	}

	return &StoredFile{
		Filename:         name,
		OriginalFilename: origName,
		MimeType:         mimeType,
		FileSize:         int64(len(data)),
		Width:            w,
		Height:           h,
		URL:              "/storage/" + relObj,
		AssetType:        assetTypeFromMime(mimeType, ext),
		DiskPath:         diskPath,
	}, nil
}

// DownloadAndSave fetches a remote HTTP/HTTPS media URL (e.g. returned by Rust AI)
// and persists it into local storage so generated assets remain permanently accessible.
func (s *Service) DownloadAndSave(remoteURL, subdir, fallbackExt string) (*StoredFile, error) {
	defer holdBuffer(downloadBuffers)()
	if strings.HasPrefix(remoteURL, "data:") {
		return s.SaveBase64(remoteURL, fallbackExt, subdir)
	}
	// The in-process gateway already wrote its output to local storage.
	if strings.HasPrefix(remoteURL, "/storage/") {
		p, err := s.DiskPathFromURL(remoteURL)
		if err != nil {
			return nil, err
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		mimeType := http.DetectContentType(data)
		ext := strings.TrimPrefix(filepath.Ext(p), ".")
		if ext == "" {
			ext = extFromMime(mimeType)
		}
		return s.SaveBytes(data, ext, mimeFromExt(ext), filepath.Base(p), subdir)
	}
	req, err := http.NewRequest(http.MethodGet, remoteURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("download %s: status %d", remoteURL, resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 100*1024*1024))
	if err != nil {
		return nil, err
	}
	mimeType := resp.Header.Get("Content-Type")
	if semi := strings.IndexByte(mimeType, ';'); semi > 0 {
		mimeType = strings.TrimSpace(mimeType[:semi])
	}
	if mimeType == "" {
		mimeType = http.DetectContentType(data)
	}
	ext := extFromMime(mimeType)
	if ext == "bin" && fallbackExt != "" {
		ext = fallbackExt
	}
	return s.SaveBytes(data, ext, mimeType, filepath.Base(remoteURL), subdir)
}

// DeleteByURL removes a `/storage/...` file from disk safely.
func (s *Service) DeleteByURL(urlPath string) {
	p, err := s.DiskPathFromURL(urlPath)
	if err != nil {
		return
	}
	_ = os.Remove(p)
}

func (s *Service) DiskPathFromURL(urlPath string) (string, error) {
	if IsImageCDN(urlPath) {
		return "", errors.New("remote CDN asset")
	}
	const prefix = "/storage/"
	urlPath = stripQuery(urlPath) // Private file URLs carry the ?sig= parameter.
	idx := strings.Index(urlPath, prefix)
	if idx < 0 {
		return "", errors.New("not a local storage url")
	}
	rel := filepath.Clean(urlPath[idx+len(prefix):])
	if strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return "", errors.New("invalid storage path")
	}
	abs := filepath.Join(s.BaseDir, rel)
	base := filepath.Clean(s.BaseDir)
	if abs != base && !strings.HasPrefix(abs, base+string(filepath.Separator)) {
		return "", errors.New("path traversal blocked")
	}
	return abs, nil
}

// ReadBytes reads image/media bytes from a local `/storage/...` URL, `data:` URL, or HTTP(S) URL.
func (s *Service) ReadBytes(ref string) ([]byte, string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil, "", errors.New("empty media ref")
	}
	if strings.HasPrefix(ref, "data:") {
		comma := strings.IndexByte(ref, ',')
		if comma < 0 {
			return nil, "", errors.New("malformed data url")
		}
		meta := ref[5:comma]
		mimeType := ""
		if semi := strings.IndexByte(meta, ';'); semi > 0 {
			mimeType = meta[:semi]
		}
		raw, err := base64.StdEncoding.DecodeString(ref[comma+1:])
		if err != nil {
			return nil, "", err
		}
		if mimeType == "" {
			mimeType = http.DetectContentType(raw)
		}
		return raw, mimeType, nil
	}
	if IsImageCDN(ref) {
		return s.readCDN(ref)
	}
	if strings.HasPrefix(ref, "/storage/") || strings.Contains(ref, "/storage/") && (strings.Contains(ref, "127.0.0.1") || strings.Contains(ref, "localhost")) {
		p, err := s.DiskPathFromURL(ref)
		if err == nil {
			data, err := os.ReadFile(p)
			if err != nil {
				return nil, "", err
			}
			return data, http.DetectContentType(data), nil
		}
	}
	if strings.HasPrefix(ref, "http://") || strings.HasPrefix(ref, "https://") {
		client := s.Client
		if client == nil || client.Transport == nil {
			var policy linkimport.Policy
			if err := policy.CheckRawURL(ref); err != nil {
				return nil, "", errors.New("不允许读取该链接地址")
			}
			timeout := 60 * time.Second
			if client != nil && client.Timeout > 0 {
				timeout = client.Timeout
			}
			client = policy.NewSafeClient(timeout)
		}
		resp, err := client.Get(ref)
		if err != nil {
			return nil, "", err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 400 {
			return nil, "", fmt.Errorf("外部图片下载失败（状态码 %d）", resp.StatusCode)
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, 40*1024*1024))
		if err != nil {
			return nil, "", err
		}
		return data, http.DetectContentType(data), nil
	}
	return nil, "", fmt.Errorf("unsupported media ref: %s", ref)
}

// NormalizeImageForRustAI converts local `/storage/...` URLs and non-PNG data URLs
// into `data:image/png;base64,...` so the model gateway's `fetch_image_as_base64`
// (which accepts public HTTP(S) URLs and `data:image/png;base64,...`) always succeeds.
func (s *Service) NormalizeImageForRustAI(ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", errors.New("empty image reference")
	}
	// Public remote HTTPS URL (not localhost/127.0.0.1) can be passed directly
	if (strings.HasPrefix(ref, "https://") || strings.HasPrefix(ref, "http://")) &&
		!strings.Contains(ref, "127.0.0.1") && !strings.Contains(ref, "localhost") {
		return ref, nil
	}
	defer holdBuffer(inputBuffers)()
	raw, mimeType, err := s.ReadBytes(ref)
	if err != nil {
		return "", err
	}
	data, mt, err := compactForEngine(raw, mimeType)
	if err != nil {
		return "", err
	}
	return "data:" + mt + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

// Inline lossless references can exceed the nginx body limit. Six 1752 × 2336 PNG views returned 413 in testing.
// Pass small PNG and JPEG files through. Limit larger images to 2048 px, use JPEG quality 90 for opaque images and keep PNG for transparency.
const (
	engineMaxInline = 1500 << 10
	engineMaxSide   = 2048
)

func compactForEngine(raw []byte, mimeType string) ([]byte, string, error) {
	small := len(raw) <= engineMaxInline
	if small && (mimeType == "image/jpeg" || mimeType == "image/png") {
		if cfg, _, err := image.DecodeConfig(bytes.NewReader(raw)); err == nil && cfg.Width <= engineMaxSide && cfg.Height <= engineMaxSide {
			return raw, mimeType, nil
		}
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		// Pass undecodable input through for server-side validation.
		return raw, firstNonEmptyMime(mimeType), nil
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w > engineMaxSide || h > engineMaxSide {
		if w >= h {
			w, h = engineMaxSide, max(1, h*engineMaxSide/w)
		} else {
			w, h = max(1, w*engineMaxSide/h), engineMaxSide
		}
	}
	n := toNRGBA(img, w, h)
	var buf bytes.Buffer
	if hasAlpha(n) {
		if err := png.Encode(&buf, n); err != nil {
			return nil, "", err
		}
		return buf.Bytes(), "image/png", nil
	}
	if err := jpeg.Encode(&buf, n, &jpeg.Options{Quality: 90}); err != nil {
		return nil, "", err
	}
	return buf.Bytes(), "image/jpeg", nil
}

func hasAlpha(img *image.NRGBA) bool {
	for i := 3; i < len(img.Pix); i += 4 {
		if img.Pix[i] < 250 {
			return true
		}
	}
	return false
}

func firstNonEmptyMime(m string) string {
	if m == "" {
		return "image/png"
	}
	return m
}

func probeImageSize(data []byte) (int, int) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}

func extFromMime(m string) string {
	m = strings.ToLower(strings.TrimSpace(m))
	switch {
	case strings.Contains(m, "png"):
		return "png"
	case strings.Contains(m, "jpeg"), strings.Contains(m, "jpg"):
		return "jpg"
	case strings.Contains(m, "webp"):
		return "webp"
	case strings.Contains(m, "gif"):
		return "gif"
	case strings.Contains(m, "svg"):
		return "svg"
	case strings.Contains(m, "mp4"):
		return "mp4"
	case strings.Contains(m, "webm"):
		return "webm"
	case strings.Contains(m, "mpeg"), strings.Contains(m, "mp3"):
		return "mp3"
	case strings.Contains(m, "wav"):
		return "wav"
	default:
		return "bin"
	}
}

func mimeFromExt(ext string) string {
	switch ext {
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "webp":
		return "image/webp"
	case "gif":
		return "image/gif"
	case "svg":
		return "image/svg+xml"
	case "mp4":
		return "video/mp4"
	case "webm":
		return "video/webm"
	case "mp3":
		return "audio/mpeg"
	case "wav":
		return "audio/wav"
	default:
		return "application/octet-stream"
	}
}

func assetTypeFromMime(m, ext string) string {
	if strings.HasPrefix(m, "image/") || ext == "png" || ext == "jpg" || ext == "jpeg" || ext == "webp" || ext == "gif" || ext == "svg" {
		return "image"
	}
	if strings.HasPrefix(m, "video/") || ext == "mp4" || ext == "webm" || ext == "mov" {
		return "video"
	}
	if strings.HasPrefix(m, "audio/") || ext == "mp3" || ext == "wav" {
		return "audio"
	}
	if ext == "ttf" || ext == "otf" || ext == "woff" || ext == "woff2" {
		return "font"
	}
	return "other"
}

// SaveFilm publishes a finished local render without buffering the entire film in RAM.
func (s *Service) SaveFilm(path string) (*StoredFile, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	return s.SaveVideoFile(ctx, path, "generated", "episode.mp4")
}

// SaveVideoFile streams a verified local video to storage. The caller owns path.
func (s *Service) SaveVideoFile(ctx context.Context, path, subdir, original string) (*StoredFile, error) {
	if subdir != "generated" && subdir != "imports" && subdir != "uploads" {
		return nil, errors.New("invalid video directory")
	}
	ext := strings.ToLower(filepath.Ext(original))
	mime := map[string]string{".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm"}[ext]
	if mime == "" {
		return nil, errors.New("invalid video extension")
	}
	stat, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if stat.Size() == 0 {
		return nil, errors.New("empty render")
	}
	var id [16]byte
	if _, err = rand.Read(id[:]); err != nil {
		return nil, err
	}
	rel := filepath.Join(subdir, time.Now().Format("2006/01/02"))
	name := hex.EncodeToString(id[:]) + ext
	relObj := filepath.ToSlash(filepath.Join(rel, name))
	sf := &StoredFile{Filename: name, OriginalFilename: original, MimeType: mime, AssetType: "video", FileSize: stat.Size()}
	if s.r2 != nil {
		if err := s.r2.putFile(ctx, s.r2.objectKey(relObj), path, mime); err != nil {
			return nil, err
		}
		sf.URL = s.r2.publicURL(relObj)
		if subdir != "generated" {
			if f, err := os.Open(path); err == nil {
				seedCDNCacheFrom(sf.URL, f)
				f.Close()
			}
		}
		return sf, nil
	}

	src, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer src.Close()
	dir := filepath.Join(s.BaseDir, rel)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return nil, err
	}
	tmp, err := os.CreateTemp(dir, ".film-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	n, err := io.Copy(tmp, src)
	closeErr := tmp.Close()
	if err != nil {
		return nil, err
	}
	if closeErr != nil {
		return nil, closeErr
	}
	if n == 0 {
		return nil, errors.New("empty render")
	}
	dst := filepath.Join(dir, name)
	if err = os.Chmod(tmp.Name(), 0644); err != nil {
		return nil, err
	}
	if err = os.Rename(tmp.Name(), dst); err != nil {
		return nil, err
	}
	sf.DiskPath, sf.FileSize, sf.URL = dst, n, "/storage/"+relObj
	return sf, nil
}
