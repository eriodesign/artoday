package linkimport

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
)

// Tests use local httptest servers and a fake resolver with no external network traffic.

func TestPublicIP(t *testing.T) {
	blocked := []string{"127.0.0.1", "127.8.8.8", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
		"100.64.0.1", "100.127.255.254", "0.0.0.0", "0.1.2.3", "224.0.0.1", "239.255.255.250", "255.255.255.255", "198.18.0.1",
		"::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:a00:1::1"}
	for _, s := range blocked {
		if PublicIP(netip.MustParseAddr(s)) {
			t.Errorf("%s must be blocked", s)
		}
	}
	for _, s := range []string{"8.8.8.8", "1.1.1.1", "93.184.216.34", "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"} {
		if !PublicIP(netip.MustParseAddr(s)) {
			t.Errorf("%s must be allowed", s)
		}
	}
}

func fakeResolver(m map[string][]string) func(context.Context, string) ([]netip.Addr, error) {
	return func(_ context.Context, host string) ([]netip.Addr, error) {
		list, ok := m[host]
		if !ok {
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		}
		var out []netip.Addr
		for _, s := range list {
			out = append(out, netip.MustParseAddr(s))
		}
		return out, nil
	}
}

func importErr(t *testing.T, err error) *Error {
	t.Helper()
	var ie *Error
	if !errors.As(err, &ie) {
		t.Fatalf("expected *Error, got %T %v", err, err)
	}
	return ie
}

// Production rejects loopback, private addresses, nonstandard ports and non-HTTP(S) schemes before dialing.
func TestDefaultPolicyRejectsWithoutConnecting(t *testing.T) {
	var hits atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer ts.Close()
	im := New(Policy{Resolve: fakeResolver(map[string][]string{
		"internal.test": {"10.0.0.7"},
		"rebind.test":   {"93.184.216.34", "127.0.0.1"}, // Any private address invalidates the entire DNS result.
		"meta.test":     {"169.254.169.254"},
		"v6.test":       {"fd00::5"},
	})})
	cases := map[string]string{
		ts.URL + "/page":                "url_not_allowed", // Loopback with a random port.
		"http://127.0.0.1/":             "url_not_allowed",
		"http://10.1.2.3/item":          "url_not_allowed",
		"https://[::1]/":                "url_not_allowed",
		"http://[fe80::1]/":             "url_not_allowed",
		"http://100.64.3.4/":            "url_not_allowed",
		"http://example.com:8080/":      "url_not_allowed", // Port validation.
		"http://internal.test/":         "url_not_allowed", // A hostname resolving to a private address.
		"http://rebind.test/":           "url_not_allowed",
		"http://meta.test/latest":       "url_not_allowed",
		"https://v6.test/":              "url_not_allowed",
		"http://user:pass@example.com/": "url_not_allowed",
		"ftp://example.com/a.jpg":       "invalid_url",
		"javascript:alert(1)":           "invalid_url",
		"":                              "invalid_url",
		"http://exa mple.com/":          "invalid_url",
		"file:///etc/passwd":            "invalid_url",
	}
	for in, code := range cases {
		_, err := im.Import(context.Background(), in)
		if err == nil {
			t.Errorf("%q: expected %s", in, code)
			continue
		}
		if ie := importErr(t, err); ie.Code != code || ie.Message == "" {
			t.Errorf("%q: got %s (%s), want %s", in, ie.Code, ie.Message, code)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("blocked destinations must never be contacted, server got %d hits", hits.Load())
	}
}

func pngBytes(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// pattern draws a picture that is structurally distinct per seed.
func pattern(w, h int, seed int64, tint color.NRGBA) *image.NRGBA {
	r := rand.New(rand.NewSource(seed))
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	cells := 6
	vals := make([]uint8, cells*cells)
	for i := range vals {
		vals[i] = uint8(r.Intn(256))
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			v := vals[(y*cells/h)*cells+x*cells/w]
			img.SetNRGBA(x, y, color.NRGBA{R: uint8((int(v) + int(tint.R)) / 2), G: uint8((int(v) + int(tint.G)) / 2), B: uint8((int(v) + int(tint.B)) / 2), A: 255})
		}
	}
	return img
}

// testPolicy allows the httptest server (loopback, its port) and resolves fake names to it.
func testPolicy(ts *httptest.Server) Policy {
	u, _ := url.Parse(ts.URL)
	port := u.Port()
	return Policy{
		AllowIP:   func(ip netip.Addr) bool { return ip.IsLoopback() || PublicIP(ip) },
		AllowPort: func(p string) bool { return p == port },
		Resolve: fakeResolver(map[string][]string{
			"shop.test":     {"127.0.0.1"},
			"internal.test": {"10.0.0.7"},
		}),
	}
}

func TestRedirectsAreRevalidated(t *testing.T) {
	var private atomic.Int32
	mux := http.NewServeMux()
	ts := httptest.NewServer(mux)
	defer ts.Close()
	port := strings.TrimPrefix(ts.URL[strings.LastIndex(ts.URL, ":"):], ":")
	mux.HandleFunc("/to-private-ip", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://10.1.2.3:"+port+"/x", http.StatusFound)
	})
	mux.HandleFunc("/to-private-name", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://internal.test:"+port+"/x", http.StatusFound)
	})
	mux.HandleFunc("/to-other-port", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://127.0.0.1:1/x", http.StatusFound)
	})
	mux.HandleFunc("/to-file", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "file:///etc/passwd", http.StatusFound)
	})
	n := 0
	mux.HandleFunc("/loop", func(w http.ResponseWriter, r *http.Request) {
		n++
		http.Redirect(w, r, fmt.Sprintf("/loop?n=%d", n), http.StatusFound)
	})
	mux.HandleFunc("/x", func(w http.ResponseWriter, r *http.Request) { private.Add(1) })

	im := New(testPolicy(ts))
	for path, code := range map[string]string{
		"/to-private-ip":   "url_not_allowed",
		"/to-private-name": "url_not_allowed",
		"/to-other-port":   "url_not_allowed",
		"/to-file":         "url_not_allowed",
		"/loop":            "link_blocked", // More than three redirects.
	} {
		_, err := im.Import(context.Background(), ts.URL+path)
		if err == nil {
			t.Errorf("%s: expected %s", path, code)
			continue
		}
		if ie := importErr(t, err); ie.Code != code {
			t.Errorf("%s: got %s (%v), want %s", path, ie.Code, ie.Err, code)
		}
	}
	if private.Load() != 0 {
		t.Fatal("redirect targets must be checked before connecting")
	}
	if n > maxRedirects+1 {
		t.Fatalf("followed %d redirects", n)
	}
}

func TestImportEndToEnd(t *testing.T) {
	big := pngBytes(t, pattern(800, 600, 1, color.NRGBA{200, 120, 40, 255}))
	half := pngBytes(t, pattern(400, 300, 1, color.NRGBA{200, 120, 40, 255}))    // Keep only the larger variant of the same image.
	variant := pngBytes(t, pattern(800, 600, 1, color.NRGBA{20, 120, 220, 255})) // Preserve color variants of an otherwise identical SKU.
	other := pngBytes(t, pattern(600, 900, 2, color.NRGBA{40, 160, 120, 255}))
	small := pngBytes(t, pattern(280, 200, 3, color.NRGBA{90, 90, 90, 255})) // Skip images with a long edge under 300 px.
	var jpg bytes.Buffer
	_ = jpeg.Encode(&jpg, pattern(500, 500, 4, color.NRGBA{230, 200, 60, 255}), nil)
	broken := append([]byte{}, big[:len(big)/3]...) // Skip truncated images that have a valid header but fail to decode.

	var sawHost, sawReferer string
	mux := http.NewServeMux()
	ts := httptest.NewServer(mux)
	defer ts.Close()
	serve := func(b []byte, ct string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", ct)
			_, _ = w.Write(b)
		}
	}
	mux.HandleFunc("/img/big.png", serve(big, "image/png"))
	mux.HandleFunc("/img/big-copy.png", serve(big, "image/png"))
	mux.HandleFunc("/img/half.png", serve(half, "image/png"))
	mux.HandleFunc("/img/variant.png", serve(variant, "image/png"))
	mux.HandleFunc("/img/other.png", serve(other, "image/png"))
	mux.HandleFunc("/img/small.png", serve(small, "image/png"))
	mux.HandleFunc("/img/photo.jpg", func(w http.ResponseWriter, r *http.Request) {
		sawReferer = r.Header.Get("Referer")
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(jpg.Bytes())
	})
	mux.HandleFunc("/img/broken.png", serve(broken, "image/png"))
	mux.HandleFunc("/img/notimage.png", serve([]byte("<html>login</html>"), "text/html"))
	mux.HandleFunc("/item", func(w http.ResponseWriter, r *http.Request) {
		sawHost = r.Host
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<html><head><title>保温杯 – 店铺</title>
<meta property="og:image" content="/img/half.png">
<script type="application/ld+json">{"@type":"Product","name":"316 不锈钢保温杯","description":"12 小时保温","image":["/img/big.png","/img/small.png","/img/broken.png"]}</script>
</head><body><script>var cfg = {"imageList":["/img/variant.png","/img/notimage.png","/img/big-copy.png","/img/other.png","/img/photo.jpg"]};</script></body></html>`)
	})
	mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/item", http.StatusMovedPermanently)
	})

	im := New(testPolicy(ts))
	port := ts.URL[strings.LastIndex(ts.URL, ":")+1:]
	// Using a fake hostname, dial the validated IP from Resolve and preserve the original Host header.
	res, err := im.Import(context.Background(), "http://shop.test:"+port+"/start")
	if err != nil {
		t.Fatal(err)
	}
	if sawHost != "shop.test:"+port {
		t.Fatalf("Host header %q", sawHost)
	}
	if res.Title != "316 不锈钢保温杯" || res.Text != "12 小时保温" || res.SourceURL != "http://shop.test:"+port+"/item" {
		t.Fatalf("meta: %+v", res)
	}
	var got []string
	for _, img := range res.Images {
		got = append(got, fmt.Sprintf("%s %dx%d %s", strings.TrimPrefix(img.SourceURL, "http://shop.test:"+port), img.Width, img.Height, img.Ext))
	}
	want := []string{"/img/big.png 800x600 png", "/img/variant.png 800x600 png", "/img/other.png 600x900 png", "/img/photo.jpg 500x500 jpg"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("images:\n got %q\nwant %q", got, want)
	}
	if sawReferer != "http://shop.test:"+port+"/" {
		t.Fatalf("image referer %q", sawReferer)
	}
	if res.Images[0].Mime != "image/png" || res.Images[3].Mime != "image/jpeg" || !bytes.Equal(res.Images[0].Data, big) {
		t.Fatal("image bytes / mime")
	}
}

func TestImportLimitsAndFailures(t *testing.T) {
	mux := http.NewServeMux()
	ts := httptest.NewServer(mux)
	defer ts.Close()
	var list []string
	for i := 0; i < 30; i++ {
		b := pngBytes(t, pattern(320, 320, int64(100+i), color.NRGBA{uint8(i * 8), 128, 200, 255}))
		path := fmt.Sprintf("/g/%d.png", i)
		mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(b) })
		list = append(list, `"`+path+`"`)
	}
	mux.HandleFunc("/many", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `<script>var x = {"auctionImages":[%s]};</script>`, strings.Join(list, ","))
	})
	mux.HandleFunc("/empty", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<html><head><title>登录</title></head><body><img src="/logo.png"></body></html>`)
	})
	mux.HandleFunc("/forbidden", func(w http.ResponseWriter, r *http.Request) { http.Error(w, "robot check", http.StatusForbidden) })
	mux.HandleFunc("/gone", http.NotFound)
	direct := pngBytes(t, pattern(640, 480, 7, color.NRGBA{10, 10, 10, 255}))
	mux.HandleFunc("/direct.png", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(direct)
	})
	huge := pngBytes(t, pattern(1200, 1200, 8, color.NRGBA{10, 10, 10, 255}))
	mux.HandleFunc("/huge", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<meta property="og:image" content="/huge.png">`)
	})
	mux.HandleFunc("/huge.png", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(huge) })

	im := New(testPolicy(ts))
	im.MaxCandidates = 40
	res, err := im.Import(context.Background(), ts.URL+"/many")
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Images) != 24 || !strings.HasSuffix(res.Images[0].SourceURL, "/g/0.png") || !strings.HasSuffix(res.Images[23].SourceURL, "/g/23.png") {
		t.Fatalf("expected the first 24 images in order, got %d", len(res.Images))
	}

	for path, code := range map[string]string{"/empty": "link_blocked", "/forbidden": "link_blocked", "/gone": "link_not_found"} {
		_, err := im.Import(context.Background(), ts.URL+path)
		if err == nil {
			t.Errorf("%s: expected %s", path, code)
			continue
		}
		ie := importErr(t, err)
		if ie.Code != code {
			t.Errorf("%s: got %s want %s", path, ie.Code, code)
		}
		if code == "link_blocked" && ie.Message != "这个页面拦截了自动访问或需要登录，请把商品图另存后上传" {
			t.Errorf("link_blocked message: %q", ie.Message)
		}
	}

	// Direct image link.
	res, err = im.Import(context.Background(), ts.URL+"/direct.png")
	if err != nil || len(res.Images) != 1 || res.Images[0].Width != 640 {
		t.Fatalf("direct image: %v %+v", err, res)
	}

	// Skip oversized images. Return link_blocked if no usable image remains.
	small := New(testPolicy(ts))
	small.ImageLimit = int64(len(huge) - 1)
	if _, err := small.Import(context.Background(), ts.URL+"/huge"); err == nil || importErr(t, err).Code != "link_blocked" {
		t.Fatalf("oversized image must be skipped: %v", err)
	}
	// Limit total retained image bytes per import.
	budget := New(testPolicy(ts))
	budget.MaxTotalBytes = 1
	if _, err := budget.Import(context.Background(), ts.URL+"/many"); err == nil || importErr(t, err).Code != "link_blocked" {
		t.Fatalf("byte budget must stop keeping images: %v", err)
	}
	// Parse an oversized page up to the limit without rejecting it.
	trunc := New(testPolicy(ts))
	trunc.PageLimit = 60
	mux.HandleFunc("/long", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<meta property="og:image" content="/direct.png">`+strings.Repeat("x", 5000))
	})
	if res, err := trunc.Import(context.Background(), ts.URL+"/long"); err != nil || len(res.Images) != 1 {
		t.Fatalf("truncated page: %v", err)
	}
}

func TestShopifyProductJSON(t *testing.T) {
	a := pngBytes(t, pattern(1000, 1000, 11, color.NRGBA{200, 200, 200, 255}))
	b := pngBytes(t, pattern(1000, 1000, 12, color.NRGBA{60, 60, 60, 255}))
	mux := http.NewServeMux()
	ts := httptest.NewServer(mux)
	defer ts.Close()
	mux.HandleFunc("/files/a.png", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(a) })
	mux.HandleFunc("/files/b.png", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(b) })
	mux.HandleFunc("/products/linen-tee", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<html><head><title>Linen Tee</title><link rel="preconnect" href="https://cdn.shopify.com"></head><body>Shopify.shop = "x.myshopify.com";</body></html>`)
	})
	mux.HandleFunc("/products/linen-tee.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"title":"Linen Tee","description":"<p>Soft <strong>washed</strong> linen.</p>","images":["%[1]s/files/a.png","%[1]s/files/b.png"],"media":[{"media_type":"image","src":"%[1]s/files/a.png"}]}`, ts.URL)
	})
	res, err := New(testPolicy(ts)).Import(context.Background(), ts.URL+"/products/linen-tee?variant=1")
	if err != nil {
		t.Fatal(err)
	}
	if res.Title != "Linen Tee" || res.Text != "Soft washed linen." || len(res.Images) != 2 {
		t.Fatalf("shopify: %q %q %d", res.Title, res.Text, len(res.Images))
	}
}

// Bookmarklet imports download only client-supplied images with SSRF protection, deduplication and size filtering. Taobao and JD may block direct page access.
func TestImportImagesList(t *testing.T) {
	big := pngBytes(t, pattern(800, 600, 1, color.NRGBA{200, 120, 40, 255}))
	other := pngBytes(t, pattern(600, 900, 2, color.NRGBA{40, 160, 120, 255}))
	small := pngBytes(t, pattern(280, 200, 3, color.NRGBA{90, 90, 90, 255}))
	var pageHits atomic.Int32
	mux := http.NewServeMux()
	ts := httptest.NewServer(mux)
	defer ts.Close()
	serve := func(b []byte) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(b)
		}
	}
	mux.HandleFunc("/img/big.png", serve(big))
	mux.HandleFunc("/img/big-again.png", serve(big))
	mux.HandleFunc("/img/other.png", serve(other))
	mux.HandleFunc("/img/small.png", serve(small))
	mux.HandleFunc("/item", func(w http.ResponseWriter, r *http.Request) { pageHits.Add(1) })
	port := ts.URL[strings.LastIndex(ts.URL, ":")+1:]
	base := "http://shop.test:" + port
	im := New(testPolicy(ts))

	res, err := im.ImportImages(context.Background(), base+"/item", "  316 保温杯  ", "", []string{
		"/img/big.png", base + "/img/small.png", "//shop.test:" + port + "/img/big-again.png", base + "/img/other.png",
		"http://internal.test:" + port + "/img/big.png", "javascript:alert(1)", "data:image/png;base64,AAAA",
	})
	if err != nil {
		t.Fatal(err)
	}
	if pageHits.Load() != 0 {
		t.Fatal("the page itself must not be fetched")
	}
	var got []string
	for _, img := range res.Images {
		got = append(got, strings.TrimPrefix(img.SourceURL, base))
	}
	if strings.Join(got, "|") != "/img/big.png|/img/other.png" || res.Title != "316 保温杯" {
		t.Fatalf("got %q title %q", got, res.Title)
	}

	if _, err := im.ImportImages(context.Background(), base+"/item", "", "", []string{"http://internal.test:" + port + "/img/big.png"}); err == nil || importErr(t, err).Code != "no_images" {
		t.Fatalf("private-only list: %v", err)
	}
	if _, err := im.ImportImages(context.Background(), "ftp://x/y", "", "", []string{base + "/img/big.png"}); err == nil || importErr(t, err).Code != "invalid_url" {
		t.Fatalf("bad page url: %v", err)
	}
}
