package storage

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"sync"
	"time"
)

var (
	cdnMu    sync.RWMutex
	cdnHosts []string
)

// SetCDNHosts names the hosts that serve this server's published files: the
// R2 public base (added by ConfigureR2) and CDN_HOSTS, e.g. a previous CDN
// that older links still point to. Links on any other host are external.
func SetCDNHosts(hosts ...string) {
	cdnMu.Lock()
	defer cdnMu.Unlock()
	cdnHosts = nil
	for _, h := range hosts {
		if h = strings.ToLower(strings.TrimSpace(h)); h != "" && !slices.Contains(cdnHosts, h) {
			cdnHosts = append(cdnHosts, h)
		}
	}
}

func addCDNHost(host string) {
	cdnMu.Lock()
	defer cdnMu.Unlock()
	if host = strings.ToLower(host); host != "" && !slices.Contains(cdnHosts, host) {
		cdnHosts = append(cdnHosts, host)
	}
}

func isCDNHost(host string) bool {
	cdnMu.RLock()
	defer cdnMu.RUnlock()
	return slices.Contains(cdnHosts, strings.ToLower(host))
}

// IsImageCDN recognises only durable first-party links. A path containing
// "/storage/" on this host is still remote, including during asset deletion.
func IsImageCDN(ref string) bool {
	if !strings.HasPrefix(ref, "https://") {
		return false
	}
	u, err := url.Parse(ref)
	return err == nil && u.User == nil && isCDNHost(u.Hostname()) &&
		(u.Port() == "" || u.Port() == "443") && strings.Trim(u.Path, "/") != ""
}

// IsStableImageCDN rejects temporary and private paths when storing a
// long-lived reference to an already published image.
func IsStableImageCDN(ref string) bool {
	if !IsImageCDN(ref) || strings.ContainsAny(ref, "?#") {
		return false
	}
	u, err := url.Parse(ref)
	return err == nil && !strings.Contains(strings.ToLower(u.Path)+"/", "/private/")
}

// GeneratedImage registers metadata without fetching or mirroring CDN content.
// Data URIs and expiring third-party URLs still require durable storage.
func (s *Service) GeneratedImage(ref, fallback string) (*StoredFile, error) {
	if !IsImageCDN(ref) {
		return s.DownloadAndSave(ref, "generated", fallback)
	}
	u, _ := url.Parse(ref)
	name := path.Base(u.Path)
	mime := mimeFromExt(strings.TrimPrefix(strings.ToLower(path.Ext(name)), "."))
	if !strings.HasPrefix(mime, "image/") {
		mime = mimeFromExt(fallback)
	}
	return &StoredFile{URL: ref, Filename: name, OriginalFilename: name, MimeType: mime, AssetType: "image"}, nil
}

// Only jobs that need pixels (compositing, verification, ZIP) read originals.
// Do not follow a redirect off the approved host or return a truncated image.
func (s *Service) readCDN(ref string) ([]byte, string, error) {
	data, _, err := s.fetchCDN(context.Background(), ref)
	if err != nil {
		return nil, "", err
	}
	return data, http.DetectContentType(data), nil
}

// A finished generation may still be propagating to the CDN. Retry only
// the same first-party GET, never the paid model submission.
func (s *Service) InspectGeneratedEdit(ctx context.Context, ref string) ([]byte, int, int, bool) {
	if !IsImageCDN(ref) {
		return s.InspectEdit(ref)
	}
	for attempt := 0; attempt < 3 && ctx.Err() == nil; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return nil, 0, 0, false
			case <-time.After(time.Duration(attempt) * 400 * time.Millisecond):
			}
		}
		raw, retry, err := s.fetchCDN(ctx, ref)
		if err == nil {
			w, h := probeImageSize(raw)
			if w > 0 && h > 0 {
				return raw, w, h, inputIgnored(raw)
			}
		} else if !retry {
			break
		}
	}
	return nil, 0, 0, false
}

func (s *Service) fetchCDN(ctx context.Context, ref string) (data []byte, retry bool, err error) {
	client := *s.Client
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 3 || !IsImageCDN(req.URL.String()) {
			return http.ErrUseLastResponse
		}
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ref, nil)
	if err != nil {
		return nil, false, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, true, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		retry = resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusRequestTimeout || resp.StatusCode >= 500
		return nil, retry, errors.New("无法读取云端图片")
	}
	const limit = 40 << 20
	data, err = io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, true, err
	}
	if len(data) > limit {
		return nil, false, errors.New("云端图片超过大小限制")
	}
	return data, false, nil
}
