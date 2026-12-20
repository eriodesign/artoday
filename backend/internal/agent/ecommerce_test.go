package agent

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

// Run all tests with mockEngine and empty credentials to avoid live calls.

func savePNG(t *testing.T, e *Engine, img image.Image) string {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	sf, err := e.Storage.SaveBytes(buf.Bytes(), "png", "image/png", "x.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	return sf.URL
}

func testPhoto(w, h int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(40 + x%200), G: uint8(30 + y%200), B: 90, A: 255})
		}
	}
	return img
}

func TestTextRenderSuffixStyles(t *testing.T) {
	plain := textRenderSuffix("夏日限定", "")
	if plain != "\nRender this text in the image exactly as written, character by character, with clean professional typography that fits the design: \"夏日限定\"" {
		t.Fatalf("empty style must keep the old suffix: %q", plain)
	}
	if textRenderSuffix("夏日限定", "no_such_style") != plain {
		t.Fatal("unknown style must keep the old suffix")
	}
	if s := textRenderSuffix("夏日限定", "brush"); !strings.HasPrefix(s, plain) || !strings.Contains(s, "brush calligraphy") {
		t.Fatalf("brush style missing: %q", s)
	}
	if textRenderSuffix("", "") != "" || !strings.Contains(textRenderSuffix("", "luxury_serif"), "serif") {
		t.Fatal("style without text should only carry the typography hint")
	}
	for k := range textStyles {
		if textStyleHint(k) == "" {
			t.Errorf("preset %s has no hint", k)
		}
	}
	b := textBlockSuffix("轻薄透气", "3D 立体网面，久穿不闷", "modern_sans")
	if !strings.Contains(b, `"轻薄透气" large`) || !strings.Contains(b, `"3D 立体网面，久穿不闷" smaller`) || !strings.Contains(b, "sans-serif") {
		t.Fatalf("text block: %q", b)
	}
	// Keep the original font unless a replacement style is specified.
	p, _ := retextPrompt(map[string]any{"text_edits": []any{map[string]any{"from": "A", "to": "B"}}, "text_style": "jp_mincho"}, "")
	if !strings.Contains(p, "Mincho") || strings.Contains(p, "Keep each text's font style") {
		t.Fatalf("retext with style: %s", p)
	}
	p, _ = retextPrompt(map[string]any{"text_edits": []any{map[string]any{"from": "A", "to": "B"}}}, "")
	if !strings.Contains(p, "Keep each text's font style, weight, size") {
		t.Fatalf("retext without style must keep the font: %s", p)
	}
}

func TestReplacePromptsAndChecks(t *testing.T) {
	for mode, rm := range replaceModes {
		if editOp(mode) != mode || editModeLabel(mode) == "" {
			t.Errorf("%s: editOp / label not wired", mode)
		}
		if rm.needRef {
			if err := replaceCheck(mode, "x", 0); err == nil || !strings.Contains(err.Error(), "请连接参考图") {
				t.Errorf("%s without reference should ask for one, got %v", mode, err)
			}
		}
		if err := replaceCheck(mode, "something", 1); err != nil {
			t.Errorf("%s with reference + instruction should pass: %v", mode, err)
		}
	}
	if err := replaceCheck("replace_product", "", 0); err == nil || err.Error() != "请连接参考图（要换上的商品）" {
		t.Fatalf("replace_product message: %v", err)
	}
	if replaceCheck("remove_object", "", 0) == nil || replaceCheck("add_object", "", 0) == nil || replaceCheck("replace_background", "", 0) == nil {
		t.Fatal("remove / add / background need an instruction or a reference")
	}
	if replaceCheck("add_object", "", 1) != nil || replaceCheck("replace_background", "", 1) != nil {
		t.Fatal("a reference alone is enough for add_object / replace_background")
	}

	p := replacePrompt("replace_product", "keep the tag", 1, "", "")
	if !strings.HasPrefix(p, "Image 1 is the photo to edit. Image 2 shows the new product.") || !strings.Contains(p, "from image 2") || !strings.HasSuffix(p, "Additional instructions: keep the tag") {
		t.Fatalf("replace_product: %s", p)
	}
	if p := replacePrompt("replace_clothing", "", 2, "", ""); !strings.Contains(p, "Images 2 and 3 show the garment") {
		t.Fatalf("multi-reference numbering: %s", p)
	}
	if p := replacePrompt("replace_person", "", 1, "", ""); !strings.Contains(p, "every product the person wears or holds exactly as in image 1") {
		t.Fatalf("replace_person must keep the product: %s", p)
	}
	if p := replacePrompt("replace_background", "a sunny beach", 0, "", ""); !strings.Contains(p, "Replace only the background with: a sunny beach.") || strings.Contains(p, "Additional instructions") {
		t.Fatalf("text background: %s", p)
	}
	if p := replacePrompt("replace_background", "warmer", 1, "", ""); !strings.Contains(p, "environment from image 2") || !strings.HasSuffix(p, "Additional instructions: warmer") {
		t.Fatalf("reference background: %s", p)
	}
	if p := replacePrompt("remove_object", "the watermark", 0, "", ""); !strings.HasPrefix(p, "Remove the following from this image: the watermark.") {
		t.Fatalf("remove_object: %s", p)
	}
	if p := replacePrompt("add_object", "a coffee cup on the left", 0, "", ""); !strings.HasPrefix(p, "Add the following into this image: a coffee cup on the left.") {
		t.Fatalf("add_object: %s", p)
	}
	p = replacePrompt("copy_layout", "", 1, "新品上市", "heavy_display")
	if !strings.Contains(p, "clones the layout of image 2") || !strings.Contains(p, `"新品上市"`) || !strings.Contains(p, "condensed display") {
		t.Fatalf("copy_layout with text: %s", p)
	}
}

// Expect a localized error for missing references. With a reference, edit in place and include the role.
func TestEditReplaceModesInDemoMode(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	photo := savePNG(t, e, testPhoto(120, 160))
	product := savePNG(t, e, testPhoto(80, 80))
	refs := []Reference{{ID: "p", Kind: "image", URL: photo, Width: 120, Height: 160}, {ID: "n", Kind: "image", URL: product, Role: "product", Width: 80, Height: 80}}

	if _, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "edit_image", map[string]any{"image": "p", "mode": "replace_product"}, nil); err == nil || err.Error() != "请连接参考图（要换上的商品）" {
		t.Fatalf("missing reference: %v", err)
	}
	if _, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "edit_image", map[string]any{"image": "p", "mode": "remove_object"}, nil); err == nil {
		t.Fatal("remove_object without instruction must fail")
	}
	res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "edit_image", map[string]any{"image": "p", "mode": "replace_product", "reference_image": "n"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	ep, _ := res["engine_prompt"].(string)
	if res["op"] != "replace_product" || res["mode_label"] != "换商品" || !strings.Contains(ep, "Image 2 is a product/object reference") || !strings.Contains(ep, "Image 2 shows the new product") {
		t.Fatalf("result: op=%v label=%v prompt=%s", res["op"], res["mode_label"], ep)
	}
	if ids, _ := res["source_ids"].([]string); len(ids) != 2 {
		t.Fatalf("both inputs should be sources: %v", res["source_ids"])
	}
	// Match the layout reference's square aspect ratio by default.
	res, err = e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "edit_image", map[string]any{"image": "p", "mode": "copy_layout", "reference_images": []any{"n"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res["aspect_ratio"] != "1:1" {
		t.Fatalf("copy_layout should follow the layout reference ratio, got %v", res["aspect_ratio"])
	}
	res, err = e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs[:1]}, "edit_image", map[string]any{"image": "p", "mode": "replace_background", "instruction": "white marble"}, nil)
	if err != nil || !strings.Contains(res["engine_prompt"].(string), "white marble") {
		t.Fatalf("text background: %v %v", err, res["engine_prompt"])
	}
}

// Exercise detail generation, stitching and white-background rendering in demo mode.
func TestDetailPageStitchAndFitInDemoMode(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	// Product cutout with transparency
	cut := image.NewNRGBA(image.Rect(0, 0, 200, 200))
	for y := 50; y < 150; y++ {
		for x := 70; x < 130; x++ {
			cut.SetNRGBA(x, y, color.NRGBA{R: 20, G: 120, B: 200, A: 255})
		}
	}
	product := savePNG(t, e, cut)
	refs := []Reference{{ID: "prod", Kind: "image", URL: product, Role: "product", Width: 200, Height: 200}}

	var progress []string
	res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "detail_page", map[string]any{
		"prompt": "冰丝防晒衣，UPF50+，轻薄透气", "reference_images": []any{"prod"}, "screens": 4.0, "kind": "garment", "text_style": "modern_sans",
	}, func(s string, _ int) { progress = append(progress, s) })
	if err != nil {
		t.Fatal(err)
	}
	imgs, _ := res["images"].([]string)
	screens, _ := res["screens"].([]map[string]any)
	if res["kind"] != "image" || res["detail_kind"] != "garment" {
		t.Fatalf("board contract kind must stay image: kind=%v detail_kind=%v", res["kind"], res["detail_kind"])
	}
	if res["op"] != "detail_page" || len(imgs) != 4 || len(screens) != 4 || len(progress) == 0 {
		t.Fatalf("expected 4 screens: op=%v images=%d screens=%d", res["op"], len(imgs), len(screens))
	}
	if screens[0]["role"] != "cover" || screens[3]["role"] != "size_chart" || screens[1]["index"] != 2 || screens[3]["title"] != "尺码表" {
		t.Fatalf("screen meta: %+v", screens)
	}
	if res["platform"] != "taobao" || res["language"] != "简体中文" || res["cost_usd"] != 0.0 || res["cache"] != nil {
		t.Fatalf("defaults / demo: platform=%v lang=%v cost=%v cache=%v", res["platform"], res["language"], res["cost_usd"], res["cache"])
	}
	if txt, _ := res["text"].(string); !strings.Contains(txt, "01 首屏") || !strings.Contains(txt, "04 尺码表") {
		t.Fatalf("plan text: %q", txt)
	}
	if res["width"] != 768 || res["height"] != 1024 {
		t.Fatalf("3:4 demo screens expected, got %v×%v", res["width"], res["height"])
	}

	// Stack four 768×1024 panels with no gaps to produce 768×4096.
	var srefs []Reference
	var ids []any
	for i, u := range imgs {
		id := "s" + string(rune('a'+i))
		srefs = append(srefs, Reference{ID: id, Kind: "image", URL: u})
		ids = append(ids, id)
	}
	st, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: srefs}, "stitch_images", map[string]any{"images": ids}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if st["width"] != 768 || st["height"] != 4096 || st["operation"] != "stitch_images" || st["model_label"] != "本地处理" || st["transparent"] != nil {
		t.Fatalf("stitch: %v×%v op=%v transparent=%v", st["width"], st["height"], st["operation"], st["transparent"])
	}
	if _, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: srefs}, "stitch_images", map[string]any{"images": ids[:1]}, nil); err == nil {
		t.Fatal("stitching one image must fail")
	}

	// Fit a 60×100 product in an 800×800 square at 85% coverage, giving a height of 680.
	fit, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "fit_canvas", map[string]any{"image": "prod", "width": 800.0, "height": 800.0}, nil)
	if err != nil {
		t.Fatal(err)
	}
	out, err := e.Storage.LoadImage(fit["url"].(string))
	if err != nil {
		t.Fatal(err)
	}
	if out.Rect.Dx() != 800 || out.Rect.Dy() != 800 || !strings.HasSuffix(fit["url"].(string), ".jpg") {
		t.Fatalf("fit output %v %s", out.Rect, fit["url"])
	}
	if c := out.NRGBAAt(400, 400); c.B < 180 || c.R > 40 {
		t.Fatalf("product should be centred: %v", c)
	}
	// A 408×680 image leaves margins of 196 horizontally and 60 vertically.
	for _, p := range []image.Point{{400, 55}, {400, 745}, {190, 400}, {610, 400}} {
		if c := out.NRGBAAt(p.X, p.Y); c.R < 250 || c.G < 250 || c.B < 250 {
			t.Fatalf("margin should be white at %v: %v", p, c)
		}
	}
	for _, p := range []image.Point{{400, 65}, {400, 735}, {202, 400}, {598, 400}} {
		if c := out.NRGBAAt(p.X, p.Y); c.B < 180 || c.R > 40 {
			t.Fatalf("product box edge at %v: %v", p, c)
		}
	}
}

func TestDetailPlanCacheAndParsing(t *testing.T) {
	refs := []resolvedRef{{URL: "/storage/a.png"}}
	k := detailPlanKey("卖点", "product", "taobao", "简体中文", 5, refs)
	if k != detailPlanKey("卖点", "product", "taobao", "简体中文", 5, refs) || k == detailPlanKey("卖点2", "product", "taobao", "简体中文", 5, refs) ||
		k == detailPlanKey("卖点", "product", "taobao", "简体中文", 6, refs) {
		t.Fatal("plan key must follow the inputs")
	}
	raw := "```json\n{\"title\":\"夏季\",\"product\":\"a jacket\",\"screens\":[{\"role\":\"COVER\",\"headline\":\"轻\",\"copy\":\"c\",\"visual\":\"v\"},{\"headline\":\"\",\"visual\":\"\"},{\"role\":\"spec\",\"headline\":\"参数\",\"visual\":\"table\"},{\"role\":\"scene\",\"visual\":\"x\"}]}\n```"
	p, ok := detailPlanFrom(raw, 2)
	if !ok || len(p.Screens) != 2 || p.Screens[0].Role != "cover" || p.Screens[1].Role != "spec" || p.Product != "a jacket" {
		t.Fatalf("parse plan: %+v", p)
	}
	if _, ok := detailPlanFrom("", 5); ok {
		t.Fatal("empty plan must not count as cached")
	}
	if s := p.planText(); !strings.HasPrefix(s, "夏季\n01 首屏｜轻\n   c\n02 规格参数｜参数") {
		t.Fatalf("plan text: %q", s)
	}
	if m := mockDetailPlan("extreme", "x", 3); len(m.Screens) != 3 || m.Screens[2].Role != "spec" {
		t.Fatalf("mock plan: %+v", m.Screens)
	}
}

func TestBoardSchemasCoverNewTools(t *testing.T) {
	names := map[string]bool{}
	for _, s := range boardToolSchemas() {
		names[s["function"].(map[string]any)["name"].(string)] = true
	}
	for _, n := range []string{"detail_page", "stitch_images", "fit_canvas"} {
		if !names[n] || !boardToolNames[n] || ToolDisplayTitle(n) == n {
			t.Errorf("%s not wired: schema=%v allowed=%v title=%s", n, names[n], boardToolNames[n], ToolDisplayTitle(n))
		}
	}
}
