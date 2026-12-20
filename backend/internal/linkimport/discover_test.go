package linkimport

import (
	"net/url"
	"reflect"
	"testing"
)

func mustURL(t *testing.T, s string) *url.URL {
	t.Helper()
	u, err := url.Parse(s)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func TestDiscoverJSONLDAndOpenGraph(t *testing.T) {
	page := `<!doctype html><html><head><meta charset="utf-8">
<title>Linen Shirt – Example Store</title>
<base href="https://shop.example.com/assets/">
<meta property="og:title" content="Linen Shirt (OG)">
<meta property="og:image" content="//cdn.example.com/og.jpg">
<meta name="twitter:image" content="https://cdn.example.com/a.jpg">
<meta name="description" content="Breathable &amp; light.">
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Store","image":"https://cdn.example.com/site-logo.png"},
 {"@type":["Product"],"name":"Linen Shirt","description":"<p>100% linen, <b>relaxed</b> fit.</p>",
  "image":["https://cdn.example.com/a.jpg",{"@type":"ImageObject","url":"img/b.jpg"},"https://cdn.example.com/a.jpg#zoom"]}]}
</script></head><body><img src="/hero.jpg" width="1200" height="800"></body></html>`
	p := Discover(mustURL(t, "https://shop.example.com/products/linen"), []byte(page))
	want := []string{
		"https://cdn.example.com/a.jpg",             // JSON-LD first
		"https://shop.example.com/assets/img/b.jpg", // ImageObject, relative to <base>
		"https://cdn.example.com/og.jpg",            // og:image (protocol-relative)
		// Three structured images are enough. Skip <img> elements to exclude banners and recommendations.
	}
	if !reflect.DeepEqual(p.Candidates, want) {
		t.Fatalf("candidates:\n got %q\nwant %q", p.Candidates, want)
	}
	if p.Structured != 3 {
		t.Fatalf("structured = %d", p.Structured)
	}
	if p.Title != "Linen Shirt" || p.Text != "100% linen, relaxed fit." {
		t.Fatalf("title/text: %q / %q", p.Title, p.Text)
	}

	// Fall back to the Open Graph title and meta description when JSON-LD is absent.
	p = Discover(mustURL(t, "https://x.example/p"), []byte(`<meta property="og:title" content="A &amp; B"><meta name="description" content="desc">`))
	if p.Title != "A & B" || p.Text != "desc" || len(p.Candidates) != 0 {
		t.Fatalf("og fallback: %+v", p)
	}
}

func TestDiscoverAmazon(t *testing.T) {
	page := `<html><head><title>Amazon.com: Travel Mug : Home &amp; Kitchen</title></head><body>
<span id="productTitle" class="a-size-large">   Insulated Travel Mug, 16 oz   </span>
<div id="imgTagWrapperId"><img alt="mug" data-old-hires="https://m.media-amazon.com/images/I/71main._AC_SL1500_.jpg"
 data-a-dynamic-image="{&quot;https://m.media-amazon.com/images/I/41small._AC_SX300_.jpg&quot;:[300,300],&quot;https://m.media-amazon.com/images/I/71main._AC_SX679_.jpg&quot;:[679,679]}"
 src="https://m.media-amazon.com/images/I/41small._AC_SX300_.jpg"></div>
<script>
P.when('A').register("ImageBlockATF", function(A){ var data = {
 'colorImages': { 'initial': [{"hiRes":"https://m.media-amazon.com/images/I/71main._AC_SL1500_.jpg","thumb":"https://m.media-amazon.com/images/I/41t._AC_US40_.jpg","large":"https://m.media-amazon.com/images/I/41main.jpg","main":{"https://m.media-amazon.com/images/I/71main._AC_SX355_.jpg":[355,355]},"variant":"MAIN"},
   {"hiRes":null,"thumb":"https://m.media-amazon.com/images/I/41u._AC_US40_.jpg","large":"https://m.media-amazon.com/images/I/51side.jpg","variant":"PT01"},
   {"hiRes":"https://m.media-amazon.com/images/I/81back._AC_SL1500_.jpg","large":"https://m.media-amazon.com/images/I/41back.jpg","variant":"PT02"}]},
 'colorToAsin': {'initial': {}}};
});
</script></body></html>`
	p := Discover(mustURL(t, "https://www.amazon.com/dp/B000TEST"), []byte(page))
	want := []string{
		"https://m.media-amazon.com/images/I/71main.jpg", // hiRes, size modifier stripped (= original)
		"https://m.media-amazon.com/images/I/51side.jpg", // no hiRes → large
		"https://m.media-amazon.com/images/I/81back.jpg",
	}
	if !reflect.DeepEqual(p.Candidates, want) {
		t.Fatalf("amazon candidates:\n got %q\nwant %q", p.Candidates, want)
	}
	if p.Title != "Insulated Travel Mug, 16 oz" {
		t.Fatalf("amazon title %q", p.Title)
	}

	// Without colorImages, select the largest image from data-old-hires or data-a-dynamic-image.
	p = Discover(mustURL(t, "https://www.amazon.co.jp/dp/X"), []byte(`<img data-a-dynamic-image="{&quot;https://m.media-amazon.com/images/I/31s._AC_SY200_.jpg&quot;:[200,200],&quot;https://m.media-amazon.com/images/I/61big._AC_SY879_.jpg&quot;:[879,879]}">`))
	if !reflect.DeepEqual(p.Candidates, []string{"https://m.media-amazon.com/images/I/61big.jpg"}) {
		t.Fatalf("dynamic image: %q", p.Candidates)
	}
}

func TestDiscoverTaobaoTmallJD1688(t *testing.T) {
	taobao := `<html><head><title>夏季冰丝防晒衣女-淘宝网</title>
<meta property="og:image" content="https://img.alicdn.com/imgextra/i1/123/O1CN01aaa.jpg_50x50.jpg"></head><body>
<script>
var g_config = { idata: { item: {
  auctionImages    : ["//img.alicdn.com/imgextra/i1/123/O1CN01aaa.jpg_400x400.jpg","//gd2.alicdn.com/imgextra/i2/123/O1CN01bbb.png_.webp","//img.alicdn.com/imgextra/i3/123/O1CN01ccc.jpg"]
}}};
</script></body></html>`
	p := Discover(mustURL(t, "https://item.taobao.com/item.htm?id=1"), []byte(taobao))
	want := []string{
		"https://img.alicdn.com/imgextra/i1/123/O1CN01aaa.jpg", // og:image and gallery[0] are the same picture
		"https://gd2.alicdn.com/imgextra/i2/123/O1CN01bbb.png",
		"https://img.alicdn.com/imgextra/i3/123/O1CN01ccc.jpg",
	}
	if !reflect.DeepEqual(p.Candidates, want) || p.Title != "夏季冰丝防晒衣女" {
		t.Fatalf("taobao:\n got %q %q\nwant %q", p.Candidates, p.Title, want)
	}

	tmall := `<script>TShop.Setup({"api":{},"propertyPics":{"default":["//img.alicdn.com/bao/uploaded/i4/1/O1CN01x.jpg"]},"auctionImages":["\/\/img.alicdn.com\/bao\/uploaded\/i4\/1\/O1CN01x.jpg_60x60q90.jpg","\/\/img.alicdn.com\/bao\/uploaded\/i2\/1\/O1CN01y.jpg"]});</script>`
	p = Discover(mustURL(t, "https://detail.tmall.com/item.htm?id=2"), []byte(tmall))
	if !reflect.DeepEqual(p.Candidates, []string{"https://img.alicdn.com/bao/uploaded/i4/1/O1CN01x.jpg", "https://img.alicdn.com/bao/uploaded/i2/1/O1CN01y.jpg"}) {
		t.Fatalf("tmall: %q", p.Candidates)
	}

	jd := `<html><head><meta charset="utf-8"><title>【京东】保温杯【行情 报价 价格 评测】-京东</title></head><body>
<img id="spec-img" src="//img10.360buyimg.com/n5/s54x54_jfs/t1/100/1/2/abc.jpg.avif">
<script>var pageConfig = { product: { skuid: 100, imageList: ["jfs/t1/100/1/2/abc.jpg","jfs/t1/100/3/4/def.png"], cat: [1,2,3] } };</script></body></html>`
	p = Discover(mustURL(t, "https://item.jd.com/100.html"), []byte(jd))
	want = []string{"https://img14.360buyimg.com/n0/jfs/t1/100/1/2/abc.jpg", "https://img14.360buyimg.com/n0/jfs/t1/100/3/4/def.png"}
	if !reflect.DeepEqual(p.Candidates, want) {
		t.Fatalf("jd:\n got %q\nwant %q", p.Candidates, want)
	}
	if p.Title != "【京东】保温杯" {
		t.Fatalf("jd title %q", p.Title)
	}

	ali1688 := `<script>window.__INIT_DATA = {"offerImgList":["https://cbu01.alicdn.com/img/ibank/O1CN01m.310x310.jpg"],
"imageList":[{"size310x310ImageURI":"https://cbu01.alicdn.com/img/ibank/O1CN01m.310x310.jpg","fullPathImageURI":"https://cbu01.alicdn.com/img/ibank/O1CN01m.jpg"},{"fullPathImageURI":"https://cbu01.alicdn.com/img/ibank/O1CN01n.jpg"}]};</script>`
	p = Discover(mustURL(t, "https://detail.1688.com/offer/1.html"), []byte(ali1688))
	if !reflect.DeepEqual(p.Candidates, []string{"https://cbu01.alicdn.com/img/ibank/O1CN01m.jpg", "https://cbu01.alicdn.com/img/ibank/O1CN01n.jpg"}) {
		t.Fatalf("1688: %q", p.Candidates)
	}
}

func TestNormalizeImageURL(t *testing.T) {
	cases := map[string]string{
		"https://m.media-amazon.com/images/I/71abc._AC_SX300_SY300_QL70_ML2_.jpg": "https://m.media-amazon.com/images/I/71abc.jpg",
		"https://images-na.ssl-images-amazon.com/images/I/61x._SL1000_.png":       "https://images-na.ssl-images-amazon.com/images/I/61x.png",
		"https://img.alicdn.com/imgextra/i1/1/O1CN01.jpg_q50.jpg_.webp":           "https://img.alicdn.com/imgextra/i1/1/O1CN01.jpg",
		"https://cbu01.alicdn.com/img/ibank/O1CN01.220x220.jpg?x=1":               "https://cbu01.alicdn.com/img/ibank/O1CN01.jpg",
		"https://img11.360buyimg.com/n1/s450x450_jfs/t1/2/3/x.jpg!q70.dpg.webp":   "https://img14.360buyimg.com/n0/jfs/t1/2/3/x.jpg",
		"https://cdn.shopify.com/s/files/1/2/products/tee_1024x1024@2x.jpg?v=123": "https://cdn.shopify.com/s/files/1/2/products/tee.jpg",
		"https://brand.example/cdn/shop/files/tee_large.png?v=1&width=533":        "https://brand.example/cdn/shop/files/tee.png",
		"https://cdn.example.com/products/tee_1024x1024.jpg?w=300":                "https://cdn.example.com/products/tee_1024x1024.jpg?w=300", // unknown CDN untouched
	}
	for in, want := range cases {
		if got := normalizeImageURL(mustURL(t, in)).String(); got != want {
			t.Errorf("normalize %s\n got %s\nwant %s", in, got, want)
		}
	}
}

func TestDiscoverImgTagsAndText(t *testing.T) {
	page := `<html><head><meta charset="gbk"><title>乱码标题</title></head><body>
<img src="/static/logo.png" width="1200" height="400">
<img src="/a.jpg" width="120" height="120">
<img data-src="/lazy.jpg" src="data:image/gif;base64,R0lGOD">
<img srcset="/s-480.jpg 480w, /s-1600.jpg 1600w, /s-800.jpg 800w">
<img src="/icons/cart.svg">
</body></html>`
	p := Discover(mustURL(t, "https://brand.example/item"), []byte(page))
	if !reflect.DeepEqual(p.Candidates, []string{"https://brand.example/lazy.jpg", "https://brand.example/s-1600.jpg"}) {
		t.Fatalf("img tags: %q", p.Candidates)
	}
	if p.Title != "" || p.Text != "" {
		t.Fatalf("legacy charset pages must not return (possibly garbled) text: %q %q", p.Title, p.Text)
	}
}
