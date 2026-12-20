package storage

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// R2Config configures optional Cloudflare R2 S3-compatible publishing so public
// uploads, generated images, audio, and MP4 films are served from its public URL
// (R2_PUBLIC_BASE).
type R2Config struct {
	Endpoint        string
	Bucket          string
	AccessKeyID     string
	SecretAccessKey string
	PublicBase      string
	KeyPrefix       string
}

type r2Client struct {
	endpoint   string
	host       string
	bucket     string
	accessKey  string
	secretKey  string
	publicBase string
	keyPrefix  string
	httpClient *http.Client
}

// ConfigureR2 enables direct Cloudflare R2 publishing when all required S3
// credentials are provided. Returns true when R2 publishing is active.
func (s *Service) ConfigureR2(cfg R2Config) bool {
	ep := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	bucket := strings.TrimSpace(cfg.Bucket)
	ak := strings.TrimSpace(cfg.AccessKeyID)
	sk := strings.TrimSpace(cfg.SecretAccessKey)
	if ep == "" || bucket == "" || ak == "" || sk == "" {
		s.r2 = nil
		return false
	}
	u, err := url.Parse(ep)
	if err != nil || u.Host == "" {
		s.r2 = nil
		return false
	}
	pub := strings.TrimRight(strings.TrimSpace(cfg.PublicBase), "/")
	pubURL, err := url.Parse(pub)
	if pub == "" || err != nil || pubURL.Host == "" {
		log.Printf("[storage] R2 publishing disabled: set R2_PUBLIC_BASE to the public URL of the bucket")
		s.r2 = nil
		return false
	}
	addCDNHost(pubURL.Hostname())
	prefix := strings.Trim(strings.TrimSpace(cfg.KeyPrefix), "/")
	if prefix == "" {
		prefix = "assets/creator/storage"
	}
	s.r2 = &r2Client{
		endpoint:   ep,
		host:       u.Host,
		bucket:     bucket,
		accessKey:  ak,
		secretKey:  sk,
		publicBase: pub,
		keyPrefix:  prefix,
		httpClient: &http.Client{Timeout: 5 * time.Minute},
	}
	return true
}

func (s *Service) HasR2() bool {
	return s.r2 != nil
}

func (c *r2Client) objectKey(rel string) string {
	rel = strings.TrimLeft(filepath.ToSlash(rel), "/")
	if c.keyPrefix == "" {
		return rel
	}
	return c.keyPrefix + "/" + rel
}

func (c *r2Client) publicURL(rel string) string {
	return c.publicBase + "/" + c.objectKey(rel)
}

func (c *r2Client) relFromPublicURL(raw string) (string, bool) {
	prefix := c.publicBase + "/" + c.keyPrefix + "/"
	if !strings.HasPrefix(raw, prefix) {
		return "", false
	}
	rel := stripQuery(strings.TrimPrefix(raw, prefix))
	rel = filepath.Clean(rel)
	if rel == "." || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return "", false
	}
	return rel, true
}

func encodeS3Key(key string) string {
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

func hmacSHA256(key, data []byte) []byte {
	h := hmac.New(sha256.New, key)
	h.Write(data)
	return h.Sum(nil)
}

func sha256HexBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (c *r2Client) signPut(key, contentType, cacheControl, payloadHash string, now time.Time) (string, http.Header) {
	amzDate := now.UTC().Format("20060102T150405Z")
	dateStamp := amzDate[:8]
	uri := "/" + c.bucket + "/" + encodeS3Key(key)

	headersMap := map[string]string{
		"cache-control":        cacheControl,
		"content-type":         contentType,
		"host":                 c.host,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	names := make([]string, 0, len(headersMap))
	for k := range headersMap {
		names = append(names, k)
	}
	sort.Strings(names)

	var canonBuf strings.Builder
	for _, k := range names {
		canonBuf.WriteString(k)
		canonBuf.WriteByte(':')
		canonBuf.WriteString(headersMap[k])
		canonBuf.WriteByte('\n')
	}
	signedHeaders := strings.Join(names, ";")
	canonicalReq := fmt.Sprintf("PUT\n%s\n\n%s\n%s\n%s", uri, canonBuf.String(), signedHeaders, payloadHash)

	scope := dateStamp + "/auto/s3/aws4_request"
	stringToSign := fmt.Sprintf("AWS4-HMAC-SHA256\n%s\n%s\n%s", amzDate, scope, sha256HexBytes([]byte(canonicalReq)))
	kDate := hmacSHA256([]byte("AWS4"+c.secretKey), []byte(dateStamp))
	kRegion := hmacSHA256(kDate, []byte("auto"))
	kService := hmacSHA256(kRegion, []byte("s3"))
	kSigning := hmacSHA256(kService, []byte("aws4_request"))
	sig := hex.EncodeToString(hmacSHA256(kSigning, []byte(stringToSign)))

	h := http.Header{}
	h.Set("Content-Type", contentType)
	h.Set("Cache-Control", cacheControl)
	h.Set("x-amz-date", amzDate)
	h.Set("x-amz-content-sha256", payloadHash)
	h.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s", c.accessKey, scope, signedHeaders, sig))
	return c.endpoint + uri, h
}

func (c *r2Client) putBytes(ctx context.Context, key string, data []byte, contentType string) error {
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	payloadHash := sha256HexBytes(data)
	cacheControl := "public, max-age=31536000, immutable"
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		reqURL, hdrs := c.signPut(key, contentType, cacheControl, payloadHash, time.Now())
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, reqURL, bytes.NewReader(data))
		if err != nil {
			return err
		}
		req.Header = hdrs
		req.ContentLength = int64(len(data))
		resp, err := c.httpClient.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return nil
		}
		lastErr = fmt.Errorf("r2 put %s: status %d (%s)", key, resp.StatusCode, strings.TrimSpace(string(body)))
		if resp.StatusCode < 500 {
			return lastErr
		}
	}
	return lastErr
}

// putFile streams a file directly from disk to R2 using UNSIGNED-PAYLOAD so
// large rendered MP4 films never buffer in memory.
func (c *r2Client) putFile(ctx context.Context, key, diskPath, contentType string) error {
	stat, err := os.Stat(diskPath)
	if err != nil {
		return err
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	cacheControl := "public, max-age=31536000, immutable"
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		f, err := os.Open(diskPath)
		if err != nil {
			return err
		}
		reqURL, hdrs := c.signPut(key, contentType, cacheControl, "UNSIGNED-PAYLOAD", time.Now())
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, reqURL, f)
		if err != nil {
			f.Close()
			return err
		}
		req.Header = hdrs
		req.ContentLength = stat.Size()
		resp, err := c.httpClient.Do(req)
		f.Close()
		if err != nil {
			lastErr = err
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return nil
		}
		lastErr = fmt.Errorf("r2 putFile %s: status %d (%s)", key, resp.StatusCode, strings.TrimSpace(string(body)))
		if resp.StatusCode < 500 {
			return lastErr
		}
	}
	return lastErr
}

func cdnCachePath(ref string) string {
	sum := sha256HexBytes([]byte(ref))
	ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(stripQuery(ref))), ".")
	if ext == "" || len(ext) > 6 {
		ext = "bin"
	}
	return filepath.Join(os.TempDir(), "creator-cdn-cache", sum[:2], sum+"."+ext)
}

// OpenCachedVideo only reads an existing render. A preview miss must never
// cause a second download over the same stalled CDN connection.
func OpenCachedVideo(ref string) (*os.File, error) {
	if !IsStableImageCDN(ref) || !strings.HasSuffix(ref, ".mp4") {
		return nil, os.ErrNotExist
	}
	dst := cdnCachePath(ref)
	name := filepath.Base(dst)
	file, err := os.OpenInRoot(filepath.Join(os.TempDir(), "creator-cdn-cache"), filepath.Join(name[:2], name))
	if err != nil {
		return nil, err
	}
	// As in EnsureLocalMedia, keep recently viewed media out of the next
	// two-hour cache sweep. Refresh only the same regular file we opened.
	if info, err := file.Stat(); err == nil && info.Mode().IsRegular() && time.Since(info.ModTime()) > time.Minute {
		if current, err := os.Lstat(dst); err == nil && os.SameFile(info, current) {
			now := time.Now()
			_ = os.Chtimes(dst, now, now)
		}
	}
	return file, nil
}

// seedCDNCache warms the local CDN cache right after an R2 write so immediate
// ffprobe / poster / trim / analyze steps hit disk in 0ms without re-downloading.
func seedCDNCache(ref string, data []byte) {
	seedCDNCacheFrom(ref, bytes.NewReader(data))
}

func seedCDNCacheFrom(ref string, src io.Reader) {
	if !IsImageCDN(ref) {
		return
	}
	dst := cdnCachePath(ref)
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".cdn-seed-*")
	if err != nil {
		return
	}
	defer os.Remove(tmp.Name())
	if n, err := io.Copy(tmp, src); err != nil || n == 0 {
		_ = tmp.Close()
		return
	}
	if err := tmp.Close(); err != nil {
		return
	}
	_ = os.Rename(tmp.Name(), dst)
}

// EnsureLocalMedia returns a local path for a storage asset or a first-party
// CDN URL, fetching into the ephemeral cache when necessary.
func (s *Service) EnsureLocalMedia(ctx context.Context, ref string) (string, int64, error) {
	if p, err := s.DiskPathFromURL(ref); err == nil {
		stat, err := os.Stat(p)
		if err != nil || !stat.Mode().IsRegular() {
			return "", 0, errors.New("片段文件缺失")
		}
		return p, stat.Size(), nil
	}
	if !IsImageCDN(ref) {
		return "", 0, errors.New("不支持的媒体地址")
	}
	if s.r2 != nil {
		if rel, ok := s.r2.relFromPublicURL(ref); ok {
			legacy := filepath.Join(s.BaseDir, rel)
			if stat, err := os.Stat(legacy); err == nil && stat.Mode().IsRegular() && stat.Size() > 0 {
				return legacy, stat.Size(), nil
			}
		}
	}
	cacheRoot := filepath.Join(os.TempDir(), "creator-cdn-cache")
	dst := cdnCachePath(ref)
	if stat, err := os.Stat(dst); err == nil && stat.Mode().IsRegular() && stat.Size() > 0 {
		now := time.Now()
		_ = os.Chtimes(dst, now, now)
		return dst, stat.Size(), nil
	}
	pruneCDNCache(cacheRoot, 2*time.Hour)
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", 0, err
	}
	client := *s.Client
	client.Timeout = 5 * time.Minute
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 3 || !IsImageCDN(req.URL.String()) {
			return http.ErrUseLastResponse
		}
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ref, nil)
	if err != nil {
		return "", 0, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", 0, fmt.Errorf("无法读取云端媒体（状态码 %d）", resp.StatusCode)
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".cdn-*")
	if err != nil {
		return "", 0, err
	}
	defer os.Remove(tmp.Name())
	n, err := io.Copy(tmp, io.LimitReader(resp.Body, 500<<20))
	closeErr := tmp.Close()
	if err != nil || closeErr != nil || n == 0 {
		return "", 0, errors.New("云端媒体下载失败")
	}
	if err := os.Rename(tmp.Name(), dst); err != nil {
		return "", 0, err
	}
	return dst, n, nil
}

func pruneCDNCache(root string, maxAge time.Duration) {
	cutoff := time.Now().Add(-maxAge)
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, err := d.Info(); err == nil && info.ModTime().Before(cutoff) {
			_ = os.Remove(p)
		}
		return nil
	})
}

// EnsurePublicURL returns an http(s) URL for a public `/storage/...` asset,
// uploading it to R2 on demand when R2 publishing is active. Private paths
// (`/storage/private/...`) are never uploaded to public R2 buckets.
func (s *Service) EnsurePublicURL(ctx context.Context, ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", errors.New("empty media ref")
	}
	if strings.HasPrefix(ref, "https://") || strings.HasPrefix(ref, "http://") {
		return ref, nil
	}
	clean := stripQuery(ref)
	if !strings.HasPrefix(clean, "/storage/") || strings.HasPrefix(clean, "/storage/private/") {
		return "", errors.New("private or unsupported path")
	}
	if s.r2 == nil {
		return "", errors.New("r2 publishing disabled")
	}
	diskPath, err := s.DiskPathFromURL(clean)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(s.BaseDir, diskPath)
	if err != nil || strings.HasPrefix(rel, "..") {
		return "", errors.New("invalid storage path")
	}
	rel = filepath.ToSlash(rel)
	ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(diskPath)), ".")
	if err := s.r2.putFile(ctx, s.r2.objectKey(rel), diskPath, mimeFromExt(ext)); err != nil {
		return "", err
	}
	return s.r2.publicURL(rel), nil
}
