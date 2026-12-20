package linkimport

import (
	"encoding/json"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Extract product images from HTML in order of confidence.
// 1. Product image in JSON-LD.
//  2. og:image / twitter:image / link rel=image_src；
// 3. Site galleries including Amazon colorImages (hiRes or large), data-old-hires and data-a-dynamic-image,
// JD imageList, Taobao and Tmall auctionImages, 1688 offerImgList or imageList and Shopify /products/<handle>.js.
// 4. Use large <img> elements only if fewer than three images were found to avoid logos and recommendations.
// Normalize CDN size suffixes such as _50x50.jpg, ._AC_SX300_, /n5/ and _400x400.jpg_.webp to deduplicate originals.

// Page is what a product page yields before any image is downloaded.
type Page struct {
	Title      string
	Text       string
	Candidates []string // absolute image URLs in priority order, deduped
	Structured int      // how many candidates came from tiers 1–3
}

type candidateList struct {
	base *url.URL
	list []string
	seen map[string]bool
}

func newCandidates(base *url.URL) *candidateList {
	return &candidateList{base: base, seen: map[string]bool{}}
}

// add resolves raw against the page, normalises CDN size variants and dedupes.
func (c *candidateList) add(raw string) {
	u := resolveImageURL(c.base, raw)
	if u == nil {
		return
	}
	norm := normalizeImageURL(u)
	key := imageKey(norm)
	if c.seen[key] {
		return
	}
	c.seen[key] = true
	c.list = append(c.list, norm.String())
}

func (c *candidateList) addAll(list []string) {
	for _, s := range list {
		c.add(s)
	}
}

var (
	reLDJSON   = regexp.MustCompile(`(?is)<script[^>]*type\s*=\s*["']?application/ld\+json["']?[^>]*>(.*?)</script>`)
	reMeta     = regexp.MustCompile(`(?is)<meta\s[^>]*>`)
	reLink     = regexp.MustCompile(`(?is)<link\s[^>]*>`)
	reImg      = regexp.MustCompile(`(?is)<img\s[^>]*>`)
	reBase     = regexp.MustCompile(`(?is)<base\s[^>]*>`)
	reAttr     = regexp.MustCompile(`(?s)([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`)
	reTitle    = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reAmzTitle = regexp.MustCompile(`(?is)<span[^>]*id\s*=\s*["']productTitle["'][^>]*>(.*?)</span>`)
	reTags     = regexp.MustCompile(`(?s)<[^>]*>`)
	reSpaces   = regexp.MustCompile(`\s+`)

	reAmzInitial  = regexp.MustCompile(`["']colorImages["']\s*:\s*\{\s*["']initial["']\s*:\s*\[`)
	reAmzHiRes    = regexp.MustCompile(`"hiRes"\s*:\s*"(https?:[^"]+)"`)
	reAmzLarge    = regexp.MustCompile(`"large"\s*:\s*"(https?:[^"]+)"`)
	reAmzOldHires = regexp.MustCompile(`(?i)data-old-hires\s*=\s*["']([^"']+)["']`)
	reAmzDynamic  = regexp.MustCompile(`(?i)data-a-dynamic-image\s*=\s*"([^"]+)"`)
	reQuoted      = regexp.MustCompile(`["']([^"']+)["']`)
)

// galleryKeys are JSON / JS keys whose value is the product image list on marketplaces.
var galleryKeys = []string{"auctionImages", "picsPath", "offerImgList", "imageList", "imgList", "mainImages", "itemImages", "skuImages"}

var galleryKeyRes = func() map[string]*regexp.Regexp {
	m := map[string]*regexp.Regexp{}
	for _, k := range galleryKeys {
		m[k] = regexp.MustCompile(`["']?\b` + regexp.QuoteMeta(k) + `\b["']?\s*[:=]\s*`)
	}
	return m
}()

// Discover parses a product page.
func Discover(pageURL *url.URL, body []byte) Page {
	doc := string(body)
	if !utf8.ValidString(doc) {
		doc = strings.ToValidUTF8(doc, "")
	}
	base := pageURL
	for _, tag := range reBase.FindAllString(doc, 1) {
		if href := attrs(tag)["href"]; href != "" {
			if b, err := pageURL.Parse(html.UnescapeString(href)); err == nil && (b.Scheme == "http" || b.Scheme == "https") {
				base = b
			}
		}
	}
	var p Page
	c := newCandidates(base)

	// 1. JSON-LD Product
	var ldName, ldDesc string
	for _, m := range reLDJSON.FindAllStringSubmatch(doc, -1) {
		name, desc, imgs := parseLDProduct(m[1])
		ldName, ldDesc = firstNonEmpty(ldName, name), firstNonEmpty(ldDesc, desc)
		c.addAll(imgs)
	}

	// 2. og / twitter / image_src
	meta := map[string]string{}
	for _, tag := range reMeta.FindAllString(doc, -1) {
		a := attrs(tag)
		key := strings.ToLower(firstNonEmpty(a["property"], a["name"], a["itemprop"]))
		if key == "" || a["content"] == "" {
			continue
		}
		if _, dup := meta[key]; !dup {
			meta[key] = a["content"]
		}
	}
	for _, k := range []string{"og:image:secure_url", "og:image:url", "og:image", "twitter:image", "twitter:image:src"} {
		if v := meta[k]; v != "" {
			c.add(v)
		}
	}
	for _, tag := range reLink.FindAllString(doc, -1) {
		a := attrs(tag)
		if strings.EqualFold(a["rel"], "image_src") && a["href"] != "" {
			c.add(a["href"])
		}
	}

	// 3. marketplace galleries
	c.addAll(amazonImages(doc))
	for _, key := range galleryKeys {
		c.addAll(galleryList(doc, key, pageURL))
	}
	p.Structured = len(c.list)

	// 4. large <img> tags, only when the structured data is thin
	if p.Structured < 3 {
		c.addAll(imgTagImages(doc))
	}
	p.Candidates = c.list

	amzTitle := ""
	if m := reAmzTitle.FindStringSubmatch(doc); m != nil {
		amzTitle = m[1]
	}
	pageTitle := ""
	if m := reTitle.FindStringSubmatch(doc); m != nil {
		pageTitle = m[1]
	}
	if legacyCharset(body) {
		// Skip unreliable text when legacy encodings like GBK and Big5 cannot be decoded. Keep the images.
		return p
	}
	p.Title = truncateRunes(cleanSiteTitle(cleanText(firstNonEmpty(ldName, meta["og:title"], meta["twitter:title"], amzTitle, pageTitle))), 200)
	p.Text = truncateRunes(cleanText(firstNonEmpty(ldDesc, meta["og:description"], meta["twitter:description"], meta["description"])), 500)
	return p
}

var reCharset = regexp.MustCompile(`(?i)<meta[^>]+charset\s*=\s*["']?\s*(gbk|gb2312|gb18030|big5|shift_jis|euc-jp|euc-kr|windows-125\d|iso-8859-\d+)`)

// legacyCharset reports a page declared in a non-UTF-8 encoding (checked in the head only).
func legacyCharset(body []byte) bool {
	head := body
	if len(head) > 4096 {
		head = head[:4096]
	}
	return reCharset.Match(head)
}

// attrs parses the attributes of one start tag (names lower-cased, values HTML-unescaped).
func attrs(tag string) map[string]string {
	out := map[string]string{}
	for _, m := range reAttr.FindAllStringSubmatch(tag, -1) {
		name := strings.ToLower(m[1])
		if _, dup := out[name]; dup {
			continue
		}
		out[name] = strings.TrimSpace(html.UnescapeString(m[2] + m[3] + m[4]))
	}
	return out
}

// ─── JSON-LD ───

func parseLDProduct(raw string) (name, desc string, images []string) {
	raw = strings.TrimSpace(raw)
	raw = strings.TrimPrefix(strings.TrimSuffix(raw, "-->"), "<!--")
	raw = strings.TrimPrefix(strings.TrimSuffix(strings.TrimSpace(raw), "]]>"), "<![CDATA[")
	var v any
	if json.Unmarshal([]byte(raw), &v) != nil {
		// Some sites encode JSON as HTML entities.
		if json.Unmarshal([]byte(html.UnescapeString(raw)), &v) != nil {
			return "", "", nil
		}
	}
	var walk func(any, int)
	walk = func(v any, depth int) {
		if depth > 6 {
			return
		}
		switch x := v.(type) {
		case []any:
			for _, it := range x {
				walk(it, depth+1)
			}
		case map[string]any:
			if g, ok := x["@graph"]; ok {
				walk(g, depth+1)
			}
			if isProductType(x["@type"]) {
				if n, _ := x["name"].(string); n != "" && name == "" {
					name = n
				}
				if d, _ := x["description"].(string); d != "" && desc == "" {
					desc = d
				}
				images = append(images, ldImages(x["image"])...)
				if vs, ok := x["hasVariant"].([]any); ok {
					for _, it := range vs {
						if m, ok := it.(map[string]any); ok {
							images = append(images, ldImages(m["image"])...)
						}
					}
				}
			}
			if m, ok := x["mainEntity"]; ok {
				walk(m, depth+1)
			}
		}
	}
	walk(v, 0)
	return name, desc, images
}

func isProductType(t any) bool {
	switch x := t.(type) {
	case string:
		return strings.EqualFold(x, "Product") || strings.EqualFold(x, "ProductGroup") || strings.HasSuffix(x, "/Product")
	case []any:
		for _, it := range x {
			if isProductType(it) {
				return true
			}
		}
	}
	return false
}

func ldImages(v any) []string {
	switch x := v.(type) {
	case string:
		return []string{x}
	case []any:
		var out []string
		for _, it := range x {
			out = append(out, ldImages(it)...)
		}
		return out
	case map[string]any:
		for _, k := range []string{"contentUrl", "url"} {
			if s, _ := x[k].(string); s != "" {
				return []string{s}
			}
		}
	}
	return nil
}

// ─── marketplace galleries ───

// amazonImages reads the image block: colorImages.initial (hiRes, else large),
// then data-old-hires and the largest entry of data-a-dynamic-image.
func amazonImages(doc string) []string {
	var out []string
	if loc := reAmzInitial.FindStringIndex(doc); loc != nil {
		if arr, ok := balanced(doc, loc[1]-1); ok {
			var items []map[string]any
			if json.Unmarshal([]byte(arr), &items) == nil {
				for _, it := range items {
					hi, _ := it["hiRes"].(string)
					lg, _ := it["large"].(string)
					if s := firstNonEmpty(hi, lg); s != "" {
						out = append(out, s)
					}
				}
			}
		}
	}
	if len(out) == 0 {
		for _, m := range reAmzHiRes.FindAllStringSubmatch(doc, -1) {
			out = append(out, unescapeJS(m[1]))
		}
		if len(out) == 0 {
			for _, m := range reAmzLarge.FindAllStringSubmatch(doc, -1) {
				out = append(out, unescapeJS(m[1]))
			}
		}
	}
	for _, m := range reAmzOldHires.FindAllStringSubmatch(doc, -1) {
		out = append(out, html.UnescapeString(m[1]))
	}
	for _, m := range reAmzDynamic.FindAllStringSubmatch(doc, -1) {
		var dyn map[string][]float64
		if json.Unmarshal([]byte(html.UnescapeString(m[1])), &dyn) != nil {
			continue
		}
		best, area := "", 0.0
		for u, wh := range dyn {
			if len(wh) == 2 && wh[0]*wh[1] > area {
				best, area = u, wh[0]*wh[1]
			}
		}
		if best != "" {
			out = append(out, best)
		}
	}
	return out
}

// galleryList finds `key: [...]` / `"key":[...]` / `key = [...]` and returns its image URLs.
// Elements may be strings or objects (1688 imageList: fullPathImageURI…).
func galleryList(doc, key string, page *url.URL) []string {
	re := galleryKeyRes[key]
	if re == nil {
		re = regexp.MustCompile(`["']?\b` + regexp.QuoteMeta(key) + `\b["']?\s*[:=]\s*`)
	}
	var out []string
	for _, loc := range re.FindAllStringIndex(doc, 8) {
		i := loc[1]
		if i >= len(doc) {
			continue
		}
		switch doc[i] {
		case '[':
			arr, ok := balanced(doc, i)
			if !ok {
				continue
			}
			out = append(out, parseImageArray(arr, page)...)
		case '"':
			// Some pages supply a single comma-separated string.
			if end := strings.IndexByte(doc[i+1:], '"'); end > 0 {
				for _, s := range strings.Split(unescapeJS(doc[i+1:i+1+end]), ",") {
					if looksLikeImage(s) {
						out = append(out, fixMarketplacePath(strings.TrimSpace(s), page))
					}
				}
			}
		}
	}
	return out
}

var imageObjectKeys = []string{"fullPathImageURI", "originalImageURI", "originalImageUrl", "imageURI", "imageUrl", "imgUrl", "url", "src", "original", "big", "image"}

func parseImageArray(arr string, page *url.URL) []string {
	var items []any
	if json.Unmarshal([]byte(arr), &items) != nil {
		// For single-quoted JavaScript arrays, extract only quoted strings.
		var out []string
		for _, m := range reQuoted.FindAllStringSubmatch(arr, -1) {
			if s := unescapeJS(m[1]); looksLikeImage(s) {
				out = append(out, fixMarketplacePath(s, page))
			}
		}
		return out
	}
	var out []string
	for _, it := range items {
		switch x := it.(type) {
		case string:
			if looksLikeImage(x) {
				out = append(out, fixMarketplacePath(x, page))
			}
		case map[string]any:
			for _, k := range imageObjectKeys {
				if s, _ := x[k].(string); s != "" && looksLikeImage(s) {
					out = append(out, fixMarketplacePath(s, page))
					break
				}
			}
		}
	}
	return out
}

// fixMarketplacePath turns JD's bare "jfs/t1/…" paths into CDN URLs.
func fixMarketplacePath(s string, _ *url.URL) string {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "jfs/") {
		return "https://img14.360buyimg.com/n0/" + s
	}
	return s
}

var imageExtRe = regexp.MustCompile(`(?i)\.(jpe?g|png|webp|gif|avif)(?:[_!?.#]|$)`)

func looksLikeImage(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" || strings.HasPrefix(s, "data:") || len(s) > 2048 {
		return false
	}
	return imageExtRe.MatchString(s) || strings.Contains(s, "alicdn.com") || strings.Contains(s, "360buyimg.com") || strings.Contains(s, "media-amazon.com")
}

// imgTagImages returns the best source of each <img>, skipping icons, logos and declared-small images.
func imgTagImages(doc string) []string {
	var out []string
	for _, tag := range reImg.FindAllString(doc, 200) {
		a := attrs(tag)
		if w, h := atoi(a["width"]), atoi(a["height"]); w > 0 && h > 0 && max(w, h) < 300 {
			continue
		}
		src := firstNonEmpty(a["data-old-hires"], a["data-zoom-image"], a["data-large"], a["data-large-image"], a["data-original"],
			a["data-src"], a["data-lazy-src"], a["data-lazy"], largestSrcset(firstNonEmpty(a["srcset"], a["data-srcset"])), a["src"])
		if src == "" || junkImage(src+" "+a["class"]+" "+a["alt"]) {
			continue
		}
		out = append(out, src)
		if len(out) >= 40 {
			break
		}
	}
	return out
}

func junkImage(s string) bool {
	low := strings.ToLower(s)
	if strings.HasPrefix(low, "data:") || strings.Contains(low, ".svg") {
		return true
	}
	for _, w := range []string{"sprite", "logo", "icon", "avatar", "spacer", "blank.", "pixel", "loading", "placeholder", "transparent.", "badge", "qrcode", "1x1"} {
		if strings.Contains(low, w) {
			return true
		}
	}
	return false
}

func largestSrcset(s string) string {
	best, bestW := "", -1.0
	for _, part := range strings.Split(s, ",") {
		f := strings.Fields(strings.TrimSpace(part))
		if len(f) == 0 {
			continue
		}
		w := 1.0
		if len(f) > 1 {
			d := strings.TrimSpace(f[1])
			if n, err := strconv.ParseFloat(strings.TrimRight(d, "wWxX"), 64); err == nil {
				w = n
			}
		}
		if w > bestW {
			best, bestW = f[0], w
		}
	}
	return best
}

// ─── URL handling ───

// resolveImageURL resolves relative / protocol-relative / JS-escaped URLs; only http(s) survive.
func resolveImageURL(base *url.URL, raw string) *url.URL {
	raw = strings.TrimSpace(unescapeJS(html.UnescapeString(raw)))
	if raw == "" || strings.HasPrefix(raw, "data:") || strings.HasPrefix(raw, "javascript:") {
		return nil
	}
	if strings.HasPrefix(raw, "//") {
		scheme := "https"
		if base != nil && base.Scheme == "http" {
			scheme = "http"
		}
		raw = scheme + ":" + raw
	}
	var u *url.URL
	var err error
	if base != nil {
		u, err = base.Parse(raw)
	} else {
		u, err = url.Parse(raw)
	}
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil
	}
	u.Fragment = ""
	return u
}

var (
	reAmazonSize  = regexp.MustCompile(`(?i)\._[a-z0-9,_\-]+_\.(jpe?g|png|gif|webp)$`)
	reAliSuffix   = regexp.MustCompile(`(?i)(\.(?:jpe?g|png|gif|webp))_[^/]*$`)
	reAliDims     = regexp.MustCompile(`(?i)\.\d+x\d+\.(jpe?g|png|gif|webp)$`)
	reJDSize      = regexp.MustCompile(`/n\d+/`)
	reJDThumb     = regexp.MustCompile(`/s\d+x\d+_jfs/`)
	reJDSuffix    = regexp.MustCompile(`(?i)(\.(?:jpe?g|png))(?:!q\d+)?(?:\.dpg)?(?:\.(?:webp|avif))?$`)
	reShopifySize = regexp.MustCompile(`(?i)_(?:\d+x\d*|x\d+|pico|icon|thumb|small|compact|medium|large|grande|original|master)(?:@\dx)?(?:_crop_[a-z]+)?\.(jpe?g|png|gif|webp)$`)
)

// normalizeImageURL rewrites known CDN thumbnails to the original image.
func normalizeImageURL(u *url.URL) *url.URL {
	n := *u
	host := strings.ToLower(n.Hostname())
	switch {
	case strings.Contains(host, "media-amazon.com") || strings.Contains(host, "images-amazon.com") || strings.Contains(host, "ssl-images-amazon.com"):
		n.Path = reAmazonSize.ReplaceAllString(n.Path, ".$1")
		n.RawQuery = ""
	case strings.Contains(host, "alicdn.com") || strings.Contains(host, "tbcdn.cn") || strings.Contains(host, "taobaocdn.com"):
		n.Path = reAliSuffix.ReplaceAllString(n.Path, "$1")
		n.Path = reAliDims.ReplaceAllString(n.Path, ".$1")
		n.RawQuery = ""
	case strings.Contains(host, "360buyimg.com"):
		if strings.HasPrefix(host, "img") {
			n.Host = "img14.360buyimg.com" // Hosts like img10, img11 and img14 serve the same image.
		}
		n.Path = reJDThumb.ReplaceAllString(n.Path, "/jfs/")
		n.Path = reJDSize.ReplaceAllString(n.Path, "/n0/")
		n.Path = reJDSuffix.ReplaceAllString(n.Path, "$1")
		n.RawQuery = ""
	case host == "cdn.shopify.com" || strings.Contains(n.Path, "/cdn/shop/"):
		n.Path = reShopifySize.ReplaceAllString(n.Path, ".$1")
		n.RawQuery = ""
	}
	n.RawPath = ""
	return &n
}

// imageKey is the dedupe key of a normalised URL (scheme-insensitive).
func imageKey(u *url.URL) string {
	k := strings.ToLower(u.Host) + u.EscapedPath()
	if u.RawQuery != "" {
		k += "?" + u.RawQuery
	}
	return k
}

// balanced returns the JSON array / object starting at s[i] ('[' or '{'), honouring strings.
func balanced(s string, i int) (string, bool) {
	if i < 0 || i >= len(s) || (s[i] != '[' && s[i] != '{') {
		return "", false
	}
	depth := 0
	inStr := byte(0)
	for j := i; j < len(s) && j-i < 2<<20; j++ {
		ch := s[j]
		if inStr != 0 {
			switch ch {
			case '\\':
				j++
			case inStr:
				inStr = 0
			}
			continue
		}
		switch ch {
		case '"', '\'':
			inStr = ch
		case '[', '{':
			depth++
		case ']', '}':
			depth--
			if depth == 0 {
				return s[i : j+1], true
			}
		}
	}
	return "", false
}

var jsUnescaper = strings.NewReplacer(`\/`, "/", `/`, "/", `/`, "/", `&`, "&", `=`, "=", `=`, "=")

func unescapeJS(s string) string { return jsUnescaper.Replace(s) }

// ─── text ───

func cleanText(s string) string {
	s = html.UnescapeString(s)
	s = reTags.ReplaceAllString(s, " ")
	s = html.UnescapeString(s)
	s = reSpaces.ReplaceAllString(s, " ")
	s = strings.TrimSpace(s)
	if !utf8.ValidString(s) {
		return ""
	}
	return s
}

var siteSuffixes = []string{"-淘宝网", "-tmall.com天猫", "-天猫Tmall.com", "-天猫", "-阿里巴巴", " - Amazon.com", " : Amazon.com", "-京东", "【行情 报价 价格 评测】", "【图片 价格 品牌 报价】"}

func cleanSiteTitle(s string) string {
	s = strings.TrimPrefix(s, "Amazon.com: ")
	s = strings.TrimPrefix(s, "Amazon.com : ")
	// JD titles may include bracketed keywords, pricing terms and a site suffix.
	for changed := true; changed; {
		changed = false
		for _, suf := range siteSuffixes {
			if strings.HasSuffix(s, suf) {
				s, changed = strings.TrimSpace(strings.TrimSuffix(s, suf)), true
			}
		}
	}
	return s
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func atoi(s string) int {
	n, _ := strconv.Atoi(strings.TrimSuffix(strings.TrimSpace(s), "px"))
	return n
}
