package handlers

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"creator-backend/internal/videoanalysis"
)

var (
	douyinID           = regexp.MustCompile(`^[0-9]{12,22}$`)
	douyinPath         = regexp.MustCompile(`^/(?:share/)?(?:video|note|slides)/([0-9]{12,22})/?$`)
	tikTokVideoPath    = regexp.MustCompile(`^/(?:@[^/]+/)?(?:video|v)/(\d+)(?:\.html)?/?$`)
	instagramVideoPath = regexp.MustCompile(`^/(?:[^/]+/)?(?:reels?|tv|p)/([a-zA-Z0-9_-]+)/?$`)
)

// canonicalVideoLink returns a usable source URL and a stable, case-sensitive
// identity. Opaque direct URLs may be signed: never strip or reorder their query.
func canonicalVideoLink(parsed *url.URL, platform string) (string, string) {
	u := *parsed
	u.Scheme = "https"
	u.Fragment, u.RawFragment = "", ""
	switch platform {
	case "douyin":
		id := u.Query().Get("modal_id")
		if m := douyinPath.FindStringSubmatch(u.Path); len(m) == 2 {
			id = m[1]
		} else if u.Path != "/" && !strings.HasPrefix(u.Path, "/user/") && u.Path != "/discover" {
			id = ""
		}
		if douyinID.MatchString(id) && u.Hostname() != "v.douyin.com" {
			if u.Query().Get("modal_id") == id {
				u.RawQuery = "modal_id=" + id
			} else {
				u.RawQuery = ""
			}
			return u.String(), "douyin:" + id
		}
		u.RawQuery, u.ForceQuery = "", false
		return u.String(), u.String()
	case "tiktok", "instagram":
		q := u.Query()
		for key := range q {
			switch strings.ToLower(key) {
			case "q", "t", "is_from_webapp", "is_copy_url", "sender_device", "sender_web_id", "share_app_id", "share_link_id", "_r", "_t", "igsh", "igshid", "fbclid":
				delete(q, key)
			default:
				if strings.HasPrefix(strings.ToLower(key), "utm_") {
					delete(q, key)
				}
			}
		}
		u.RawQuery, u.ForceQuery = q.Encode(), false
		re := tikTokVideoPath
		if platform == "instagram" {
			re = instagramVideoPath
		}
		if match := re.FindStringSubmatch(u.Path); len(match) == 2 {
			return u.String(), platform + ":" + match[1]
		}
	}
	return u.String(), u.String()
}

type downloadedVideo struct {
	path string
	videoanalysis.VideoInfo
}

const maxVideoImportBytes = 80 << 20

// The caller owns a successful download. Each failed candidate closes its
// connection and unlinks its partial file before trying the next address.
func downloadSafeVideo(ctx context.Context, candidates []string, platform string, progress importProgress) (downloadedVideo, error) {
	client := videoFetchPolicy.SafeClient(75 * time.Second)
	lastErr := errors.New("no valid video candidate")
	for i, raw := range candidates {
		if err := ctx.Err(); err != nil {
			return downloadedVideo{}, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
		if platform == "douyin" {
			req.Header.Set("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")
			req.Header.Set("Referer", "https://www.iesdouyin.com/")
		}
		if platform == "tiktok" {
			req.Header.Set("Referer", "https://www.tiktok.com/")
		}
		attempt := i + 1
		if progress != nil {
			progress(videoImportEvent{Stage: "download", Attempt: attempt})
		}
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		video, err := streamVideo(ctx, resp, maxVideoImportBytes, progress, attempt)
		resp.Body.Close()
		if err == nil {
			return video, nil
		}
		lastErr = err
	}
	return downloadedVideo{}, lastErr
}

func streamVideo(ctx context.Context, resp *http.Response, limit int64, progress importProgress, attempt int) (downloadedVideo, error) {
	var video downloadedVideo
	if resp.StatusCode != http.StatusOK {
		return video, fmt.Errorf("video status %d", resp.StatusCode)
	}
	if resp.ContentLength == 0 || resp.ContentLength > limit {
		return video, errors.New("video size out of range")
	}
	reader := bufio.NewReader(io.LimitReader(resp.Body, limit+1))
	header, err := reader.Peek(12)
	if err != nil {
		return video, err
	}
	ext := ".mp4"
	switch {
	case string(header[:4]) == "\x1a\x45\xdf\xa3":
		ext = ".webm"
	case string(header[4:8]) == "ftyp":
		if string(header[8:12]) == "qt  " {
			ext = ".mov"
		}
	case string(header[4:8]) == "moov" || string(header[4:8]) == "mdat" || string(header[4:8]) == "wide":
		ext = ".mov"
	default:
		return video, errors.New("unsupported video header")
	}
	file, err := os.CreateTemp("", "artoday-video-*"+ext)
	if err != nil {
		return video, err
	}
	var dest io.Writer = file
	if progress != nil {
		counter := &downloadCounter{report: progress, event: videoImportEvent{Stage: "download", Attempt: attempt, Total: max(0, resp.ContentLength)}}
		dest = io.MultiWriter(file, counter)
	}
	n, err := io.Copy(dest, reader)
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err == nil && (n > limit || (resp.ContentLength > 0 && n != resp.ContentLength)) {
		err = errors.New("video size out of range")
	}
	if err == nil && progress != nil {
		progress(videoImportEvent{Stage: "download", Attempt: attempt, Bytes: n, Total: n})
	}
	if err == nil && videoanalysis.Available() {
		progress.stage("probe")
		video.VideoInfo, err = videoanalysis.Probe(ctx, file.Name())
	}
	if err != nil {
		os.Remove(file.Name())
		return video, err
	}
	video.path = file.Name()
	return video, nil
}

// Count bytes accepted by the temporary file, never bytes sent by the browser.
// Limit flushes on fast links and report the validated final size separately.
type downloadCounter struct {
	report importProgress
	event  videoImportEvent
	last   time.Time
}

func (c *downloadCounter) Write(buf []byte) (int, error) {
	c.event.Bytes += int64(len(buf))
	if time.Since(c.last) >= 150*time.Millisecond && (c.event.Total == 0 || c.event.Bytes < c.event.Total) {
		c.report(c.event)
		c.last = time.Now()
	}
	return len(buf), nil
}
