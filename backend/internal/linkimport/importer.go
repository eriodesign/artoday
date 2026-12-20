package linkimport

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math/bits"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

// Error is a user-facing import failure: Code is machine readable, Message is Chinese.
type Error struct {
	Code    string
	Message string
	Status  int
	Err     error
}

func (e *Error) Error() string { return e.Message }
func (e *Error) Unwrap() error { return e.Err }

var (
	msgInvalidURL = "请粘贴以 http:// 或 https:// 开头的商品链接"
	msgNotAllowed = "这个链接不能访问：只支持公网上的 http / https 页面"
	msgFetch      = "打开商品页面失败，请检查链接或稍后重试"
	msgNotFound   = "商品页面不存在或已下架，请检查链接"
	msgBlocked    = "这个页面拦截了自动访问或需要登录，请把商品图另存后上传"
	msgNoImages   = "没有拿到可用的商品图（图片太小、无法访问或不是图片），请把商品图另存后上传"
)

func fail(code, msg string, status int, err error) *Error {
	return &Error{Code: code, Message: msg, Status: status, Err: err}
}

// Image is one verified product image.
type Image struct {
	Data      []byte
	Mime, Ext string
	Width     int
	Height    int
	SourceURL string
}

// Result is what a product link yields.
type Result struct {
	Title     string
	Text      string
	SourceURL string
	Images    []Image
}

// Importer fetches product pages and their images through the SSRF-safe client.
type Importer struct {
	Policy         Policy
	RequestTimeout time.Duration // one request incl. redirects and body (default 12s)
	Timeout        time.Duration // whole import (default 25s)
	PageLimit      int64         // page body (default 3MB; longer pages are parsed truncated)
	ImageLimit     int64         // one image (default 15MB)
	MaxImages      int           // default 24
	MinLongSide    int           // default 300
	MaxCandidates  int           // images tried (default 40)
	Concurrency    int           // parallel image downloads (default 4)
	MaxTotalBytes  int64         // image bytes kept per import (default 150MB)

	once   sync.Once
	client *http.Client
}

// New returns an importer with production limits.
func New(p Policy) *Importer {
	return &Importer{Policy: p}
}

func (im *Importer) defaults() {
	im.once.Do(func() {
		if im.RequestTimeout <= 0 {
			im.RequestTimeout = 12 * time.Second
		}
		if im.Timeout <= 0 {
			im.Timeout = 25 * time.Second
		}
		if im.PageLimit <= 0 {
			im.PageLimit = 3 << 20
		}
		if im.ImageLimit <= 0 {
			im.ImageLimit = 15 << 20
		}
		if im.MaxImages <= 0 {
			im.MaxImages = 24
		}
		if im.MinLongSide <= 0 {
			im.MinLongSide = 300
		}
		if im.MaxCandidates <= 0 {
			im.MaxCandidates = 40
		}
		if im.Concurrency <= 0 {
			im.Concurrency = 4
		}
		if im.MaxTotalBytes <= 0 {
			im.MaxTotalBytes = 150 << 20
		}
		im.client = im.Policy.newClient(im.RequestTimeout)
	})
}

// ParseURL validates user input (adds https:// when the scheme is missing).
func ParseURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 4096 || strings.ContainsAny(raw, " \t\r\n") {
		return nil, fail("invalid_url", msgInvalidURL, http.StatusBadRequest, nil)
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + strings.TrimPrefix(raw, "//")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return nil, fail("invalid_url", msgInvalidURL, http.StatusBadRequest, err)
	}
	if s := strings.ToLower(u.Scheme); s != "http" && s != "https" {
		return nil, fail("invalid_url", msgInvalidURL, http.StatusBadRequest, nil)
	}
	u.Fragment = ""
	return u, nil
}

const pageAccept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
const imageAccept = "image/webp,image/jpeg,image/png,image/*;q=0.8"

var reShopifyProduct = regexp.MustCompile(`/products/([A-Za-z0-9][A-Za-z0-9\-_%.]*)`)

// Import fetches the page at raw and returns its product images (verified, deduped, in page order).
func (im *Importer) Import(ctx context.Context, raw string) (*Result, error) {
	im.defaults()
	u, err := ParseURL(raw)
	if err != nil {
		return nil, err
	}
	if err := im.Policy.checkURL(u); err != nil {
		return nil, fail("url_not_allowed", msgNotAllowed, http.StatusBadRequest, err)
	}
	ctx, cancel := context.WithTimeout(ctx, im.Timeout)
	defer cancel()

	resp, err := get(ctx, im.client, im.Policy, u, pageAccept, "", func(ct string) (int64, bool) {
		if strings.HasPrefix(ct, "image/") {
			return im.ImageLimit, false
		}
		return im.PageLimit, true
	})
	if err != nil {
		return nil, fetchError(err)
	}
	switch {
	case resp.Status == http.StatusNotFound || resp.Status == http.StatusGone:
		return nil, fail("link_not_found", msgNotFound, http.StatusUnprocessableEntity, nil)
	case resp.Status >= 300:
		// Statuses 401, 403, 429, 503 and unresolved redirects usually indicate access restrictions or a required login.
		return nil, fail("link_blocked", msgBlocked, http.StatusUnprocessableEntity, nil)
	}
	res := &Result{SourceURL: resp.FinalURL.String()}

	// A direct image URL.
	if strings.HasPrefix(resp.ContentType, "image/") {
		if img, _, ok := im.verify(resp.Body, resp.FinalURL.String()); ok {
			res.Images = []Image{img}
			return res, nil
		}
		return nil, fail("link_blocked", msgBlocked, http.StatusUnprocessableEntity, nil)
	}

	page := Discover(resp.FinalURL, resp.Body)
	if cs := strings.ToLower(resp.ContentType); cs != "" && headerLegacyCharset(cs) {
		page.Title, page.Text = "", ""
	}
	res.Title, res.Text = page.Title, page.Text
	cands := page.Candidates

	// Shopify exposes the full gallery and title at /products/<handle>.js.
	if m := reShopifyProduct.FindStringSubmatch(resp.FinalURL.Path); m != nil && looksShopify(resp.FinalURL, resp.Body) {
		if title, text, imgs := im.shopifyProduct(ctx, resp.FinalURL, m[1]); len(imgs) > 0 || title != "" {
			res.Title, res.Text = firstNonEmpty(title, res.Title), firstNonEmpty(text, res.Text)
			c := newCandidates(resp.FinalURL)
			c.addAll(imgs)
			c.addAll(cands)
			cands = c.list
		}
	}

	res.Images = im.download(ctx, cands, resp.FinalURL)
	if len(res.Images) == 0 {
		return nil, fail("link_blocked", msgBlocked, http.StatusUnprocessableEntity, nil)
	}
	return res, nil
}

// MaxListURLs caps the image URLs a client may send to ImportImages.
const MaxListURLs = 80

// ImportImages downloads an explicit list of image URLs collected on the client
// (the bookmark button runs in the user's logged-in tab on Taobao / JD / 1688,
// which block server-side page fetches). The page itself is never fetched: it is
// only the base for relative URLs and the Referer. Every image request goes
// through the same SSRF-safe client, CDN size variants are upgraded to the
// original and duplicates dropped, exactly as for Import.
func (im *Importer) ImportImages(ctx context.Context, pageURL, title, text string, raw []string) (*Result, error) {
	im.defaults()
	page, err := ParseURL(pageURL)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 {
		return nil, fail("no_images", msgNoImages, http.StatusBadRequest, nil)
	}
	if len(raw) > MaxListURLs {
		raw = raw[:MaxListURLs]
	}
	ctx, cancel := context.WithTimeout(ctx, im.Timeout)
	defer cancel()
	c := newCandidates(page)
	c.addAll(raw)
	res := &Result{SourceURL: page.String(), Title: clip(title, 200), Text: clip(text, 2000)}
	res.Images = im.download(ctx, c.list, page)
	if len(res.Images) == 0 {
		return nil, fail("no_images", msgNoImages, http.StatusUnprocessableEntity, nil)
	}
	return res, nil
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

func headerLegacyCharset(ct string) bool {
	for _, cs := range []string{"gbk", "gb2312", "gb18030", "big5", "shift_jis", "euc-", "windows-125", "iso-8859-"} {
		if strings.Contains(ct, "charset="+cs) {
			return true
		}
	}
	return false
}

func fetchError(err error) *Error {
	var be *BlockedError
	if errors.As(err, &be) {
		return fail("url_not_allowed", msgNotAllowed, http.StatusBadRequest, err)
	}
	if errors.Is(err, errTooManyRedirects) {
		return fail("link_blocked", msgBlocked, http.StatusUnprocessableEntity, err)
	}
	return fail("link_fetch_failed", msgFetch, http.StatusBadGateway, err)
}

func looksShopify(u *url.URL, body []byte) bool {
	if strings.HasSuffix(strings.ToLower(u.Hostname()), ".myshopify.com") {
		return true
	}
	return bytes.Contains(body, []byte("cdn.shopify.com")) || bytes.Contains(body, []byte("Shopify.shop")) || bytes.Contains(body, []byte("/cdn/shop/"))
}

func (im *Importer) shopifyProduct(ctx context.Context, page *url.URL, handle string) (title, text string, images []string) {
	ju := &url.URL{Scheme: page.Scheme, Host: page.Host, Path: "/products/" + strings.TrimSuffix(handle, ".js") + ".js"}
	resp, err := get(ctx, im.client, im.Policy, ju, "application/json,text/javascript,*/*;q=0.5", page.String(), func(string) (int64, bool) { return im.PageLimit, false })
	if err != nil || resp.Status >= 300 {
		return "", "", nil
	}
	var p struct {
		Title       string   `json:"title"`
		Description string   `json:"description"`
		Images      []string `json:"images"`
		Media       []struct {
			Src       string `json:"src"`
			MediaType string `json:"media_type"`
		} `json:"media"`
	}
	if json.Unmarshal(resp.Body, &p) != nil {
		return "", "", nil
	}
	images = append(images, p.Images...)
	for _, m := range p.Media {
		if m.Src != "" && (m.MediaType == "" || m.MediaType == "image") {
			images = append(images, m.Src)
		}
	}
	return truncateRunes(cleanText(p.Title), 200), truncateRunes(cleanText(p.Description), 500), images
}

type fetchedImage struct {
	img Image
	fp  fingerprint
	sum [20]byte
	ok  bool
}

// download fetches candidates in parallel, keeps page order, verifies each one
// decodes, drops small and duplicate images, and caps the count.
func (im *Importer) download(ctx context.Context, cands []string, page *url.URL) []Image {
	if len(cands) > im.MaxCandidates {
		cands = cands[:im.MaxCandidates]
	}
	out := make([]fetchedImage, len(cands))
	sem := make(chan struct{}, im.Concurrency)
	var wg sync.WaitGroup
	referer := page.Scheme + "://" + page.Host + "/"
	var total atomic.Int64 // Cap retained image bytes per import to limit memory use on hostile pages.
	for i, c := range cands {
		u, err := url.Parse(c)
		if err != nil {
			continue
		}
		wg.Add(1)
		go func(i int, u *url.URL) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			resp, err := get(ctx, im.client, im.Policy, u, imageAccept, referer, func(string) (int64, bool) { return im.ImageLimit, false })
			if err != nil || resp.Status >= 300 {
				return
			}
			if total.Add(int64(len(resp.Body))) > im.MaxTotalBytes {
				return
			}
			img, decoded, ok := im.verify(resp.Body, u.String())
			if !ok {
				return
			}
			out[i] = fetchedImage{img: img, fp: fingerprintOf(decoded), sum: sha1.Sum(img.Data), ok: true}
		}(i, u)
	}
	wg.Wait()

	// For identical files and near-identical resizes with matching structure and color, keep the largest at the earliest position.
	var kept []fetchedImage
	seen := map[[20]byte]bool{}
	for _, f := range out {
		if !f.ok || seen[f.sum] {
			continue
		}
		seen[f.sum] = true
		dup := -1
		for j := range kept {
			if kept[j].fp.valid && f.fp.valid && kept[j].fp.near(f.fp) {
				dup = j
				break
			}
		}
		if dup >= 0 {
			if f.img.Width*f.img.Height > kept[dup].img.Width*kept[dup].img.Height {
				kept[dup] = f
			}
			continue
		}
		kept = append(kept, f)
	}
	var imgs []Image
	for _, f := range kept {
		imgs = append(imgs, f.img)
		if len(imgs) == im.MaxImages {
			break
		}
	}
	return imgs
}

const maxPixels = 25_000_000 // A 5000 × 5000 pixel cap supports product photos and limits decoded image memory.

// verify checks the bytes are a real image (fully decodable, not a pixel bomb) and large enough.
func (im *Importer) verify(data []byte, src string) (Image, image.Image, bool) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > maxPixels {
		return Image{}, nil, false
	}
	if max(cfg.Width, cfg.Height) < im.MinLongSide {
		return Image{}, nil, false
	}
	mime, ext := "image/"+format, format
	switch format {
	case "jpeg":
		ext = "jpg"
	case "png", "gif", "webp":
	default:
		return Image{}, nil, false
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return Image{}, nil, false
	}
	return Image{Data: data, Mime: mime, Ext: ext, Width: cfg.Width, Height: cfg.Height, SourceURL: src}, decoded, true
}

// fingerprint is a tiny structural (dHash 9×8) + colour (4×4 mean) signature for near-duplicate detection.
type fingerprint struct {
	dhash uint64
	grid  [16][3]uint8
	valid bool
}

func fingerprintOf(src image.Image) fingerprint {
	g := image.NewRGBA(image.Rect(0, 0, 9, 8))
	xdraw.BiLinear.Scale(g, g.Rect, src, src.Bounds(), xdraw.Src, nil)
	var fp fingerprint
	lum := func(c color.RGBA) int { return 299*int(c.R) + 587*int(c.G) + 114*int(c.B) }
	bit := 0
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			if lum(g.RGBAAt(x, y)) > lum(g.RGBAAt(x+1, y)) {
				fp.dhash |= 1 << bit
			}
			bit++
		}
	}
	c := image.NewRGBA(image.Rect(0, 0, 4, 4))
	xdraw.BiLinear.Scale(c, c.Rect, src, src.Bounds(), xdraw.Src, nil)
	for i := 0; i < 16; i++ {
		px := c.RGBAAt(i%4, i/4)
		fp.grid[i] = [3]uint8{px.R, px.G, px.B}
	}
	fp.valid = true
	return fp
}

// near: same structure (≤ 3 differing dHash bits) and the same colours (mean channel difference < 10).
// Colour variants of one product shot differ in colour, so they are kept.
func (a fingerprint) near(b fingerprint) bool {
	if bits.OnesCount64(a.dhash^b.dhash) > 3 {
		return false
	}
	sum := 0
	for i := range a.grid {
		for ch := 0; ch < 3; ch++ {
			d := int(a.grid[i][ch]) - int(b.grid[i][ch])
			if d < 0 {
				d = -d
			}
			sum += d
		}
	}
	return sum/48 < 10
}
