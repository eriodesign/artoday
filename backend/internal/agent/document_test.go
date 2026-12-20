package agent

import (
	"context"
	"encoding/json"

	"image/color"
	"strings"
	"sync"
	"testing"
)

// Use mockEngine with an empty key to keep these tests offline.

func TestComposeDocumentSlidesInDemoMode(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	product := savePNG(t, e, testPhoto(200, 260))
	refs := []Reference{{ID: "prod", Kind: "image", URL: product, Role: "product", Width: 200, Height: 260}}
	var progress []string
	res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "compose_document", map[string]any{
		"prompt": "假发新品发布会：真人发、蕾丝前额、12 个色号", "count": 7.0, "reference_images": []any{"prod"},
	}, func(s string, _ int) { progress = append(progress, s) })
	if err != nil {
		t.Fatal(err)
	}
	if res["kind"] != "document" || res["op"] != "compose_document" || res["format"] != "slides" || res["style"] != "business" || res["language"] != "简体中文" {
		t.Fatalf("contract: kind=%v op=%v format=%v style=%v lang=%v", res["kind"], res["op"], res["format"], res["style"], res["language"])
	}
	items, _ := res["items"].([]map[string]any)
	imgs, _ := res["images"].([]string)
	if len(items) != 7 || items[0]["layout"] != "cover" || items[6]["layout"] != "closing" || items[0]["index"] != 1 {
		t.Fatalf("items: %d %+v", len(items), items)
	}
	// The seven demo layouts need four illustrations.
	var withImage []string
	for _, it := range items {
		u, has := it["image_url"].(string)
		if docTextOnly[it["layout"].(string)] {
			if has {
				t.Fatalf("text-only layout %v must not get an image", it["layout"])
			}
			continue
		}
		if !has || it["image_width"] != 1024 || it["image_height"] != 576 {
			t.Fatalf("slide %v should carry a 16:9 image: %+v", it["index"], it)
		}
		withImage = append(withImage, u)
		if _, ok := it["bullets"].([]string); !ok {
			t.Fatalf("bullets must always be a list: %+v", it)
		}
	}
	if len(imgs) != 4 || strings.Join(imgs, ",") != strings.Join(withImage, ",") {
		t.Fatalf("images must follow slide order: %v vs %v", imgs, withImage)
	}
	if res["url"] != imgs[0] || res["width"] != 1024 || res["height"] != 576 || res["cost_usd"] != 0.0 || res["cache"] != nil {
		t.Fatalf("url/size/cost/cache: %v %v×%v %v %v", res["url"], res["width"], res["height"], res["cost_usd"], res["cache"])
	}
	if ids, _ := res["source_ids"].([]string); len(ids) != 1 || ids[0] != "prod" {
		t.Fatalf("source ids: %v", res["source_ids"])
	}
	theme, _ := res["theme"].(map[string]any)
	if pal, _ := theme["palette"].([]string); len(pal) < 3 || theme["font_style"] != "modern_sans" {
		t.Fatalf("theme: %+v", theme)
	}
	if txt, _ := res["text"].(string); !strings.Contains(txt, "01 封面｜") || !strings.Contains(txt, "07 结束页｜谢谢") || !strings.Contains(txt, "· 演示要点一") {
		t.Fatalf("outline: %q", txt)
	}
	if res["summary"] != "7 页演示文稿 · 4 张配图" || len(progress) == 0 {
		t.Fatalf("summary %v, progress %v", res["summary"], progress)
	}
	// The center of a demo illustration must preserve the supplied product pixels.
	out, err := e.Storage.LoadImage(imgs[0])
	if err != nil {
		t.Fatal(err)
	}
	if c := out.NRGBAAt(512, 288); c.B != 90 {
		t.Fatalf("demo image should place the product reference, centre=%v", c)
	}
}

func TestComposeDocumentDocAndOptions(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	run := func(args map[string]any) map[string]any {
		t.Helper()
		res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{}, "compose_document", args, nil)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	res := run(map[string]any{"prompt": "门店运营手册", "format": "doc", "style": "editorial", "aspect_ratio": "4:3", "language": "en"})
	items, _ := res["items"].([]map[string]any)
	imgs, _ := res["images"].([]string)
	if res["format"] != "doc" || len(items) != 5 || items[0]["heading"] != "概述" || items[4]["heading"] != "总结与下一步" || res["language"] != "English" {
		t.Fatalf("doc: format=%v items=%d %+v lang=%v", res["format"], len(items), items, res["language"])
	}
	if paras, _ := items[0]["paragraphs"].([]string); len(paras) == 0 {
		t.Fatalf("paragraphs: %+v", items[0])
	}
	if len(imgs) != 2 || items[0]["image_url"] != imgs[0] || items[2]["image_url"] != imgs[1] || items[1]["image_url"] != nil || items[0]["image_width"] != 1024 || items[0]["image_height"] != 768 {
		t.Fatalf("doc images: %v %+v", imgs, items)
	}
	if theme, _ := res["theme"].(map[string]any); theme["font_style"] != "luxury_serif" || theme["style"] != "editorial" {
		t.Fatalf("editorial theme: %+v", theme)
	}
	if res["summary"] != "5 节图文文档 · 2 张配图" {
		t.Fatalf("summary %v", res["summary"])
	}

	// An outline-only result has no illustrations or URLs.
	res = run(map[string]any{"prompt": "季度复盘", "with_images": false})
	if imgs, _ := res["images"].([]string); len(imgs) != 0 || res["url"] != nil || res["summary"] != "6 页演示文稿" {
		t.Fatalf("with_images=false: images=%v url=%v summary=%v", res["images"], res["url"], res["summary"])
	}
	// Clamp page and section counts to the supported ranges.
	if items, _ := run(map[string]any{"prompt": "x", "count": 50.0, "with_images": false})["items"].([]map[string]any); len(items) != 12 {
		t.Fatalf("slides clamp to 12, got %d", len(items))
	}
	if items, _ := run(map[string]any{"prompt": "x", "format": "doc", "count": 1.0, "with_images": false})["items"].([]map[string]any); len(items) != 3 {
		t.Fatalf("doc sections clamp to 3, got %d", len(items))
	}
	if _, err := e.RunHeadless(ctx, 1, "", &StreamRequest{}, "compose_document", map[string]any{"format": "doc"}, nil); err == nil || err.Error() != "请填写文档的主题和要点，或连接参考图" {
		t.Fatalf("empty brief: %v", err)
	}

	// Reuse a manually edited plan when the inputs match.
	cached := docPlan{Title: "手改的标题", Palette: []string{"#111111", "#EEEEEE", "#0EA5E9"}, FontStyle: "rounded",
		Slides: []docSlide{{Layout: "cover", Title: "封面"}, {Layout: "title_bullets", Title: "要点", Bullets: []string{"a"}}, {Layout: "image_left", Title: "图", ImagePrompt: "a cup"}, {Layout: "closing", Title: "完"}}}
	raw, _ := json.Marshal(cached)
	key := docPlanKey("复用测试", "slides", "business", "简体中文", 4, nil)
	res = run(map[string]any{"prompt": "复用测试", "count": 4.0, "plan": string(raw), "plan_key": key})
	if res["title"] != "手改的标题" || !strings.Contains(res["summary"].(string), "复用了节点里保存的规划") {
		t.Fatalf("cached plan not reused: %v %v", res["title"], res["summary"])
	}
	if imgs, _ := res["images"].([]string); len(imgs) != 1 {
		t.Fatalf("cached plan has one image slide, got %d", len(imgs))
	}
	res = run(map[string]any{"prompt": "换了主题", "count": 4.0, "plan": string(raw), "plan_key": key})
	if res["title"] == "手改的标题" {
		t.Fatal("a plan made for other inputs must not be reused")
	}
}

func TestDocPlanParsingAndPalette(t *testing.T) {
	raw := "好的，这是规划：\n```json\n{\"title\":\"新品发布\",\"theme\":{\"palette\":[\"#6366F1\",\"#8b5cf6\",\"#0F172A\",\"#fff\",\"not-a-colour\",\"#F59E0B\"],\"font_style\":\"luxury_serif\"},\n" +
		"\"slides\":[{\"layout\":\"COVER\",\"title\":\"封面\",\"image_prompt\":\"hero\"},{\"layout\":\"quote\",\"title\":\"一句话\",\"image_prompt\":\"should be dropped\"},{\"title\":\"\",\"bullets\":[]},{\"layout\":\"weird\",\"title\":\"未知版式\",\"image_prompt\":\"x\"},{\"layout\":\"title_bullets\",\"title\":\"超出\"}],}\n```"
	p, ok := docPlanFrom(raw, "slides", "business", 3)
	if !ok || len(p.Slides) != 3 || p.Title != "新品发布" {
		t.Fatalf("parse: %+v", p)
	}
	if p.Slides[0].Layout != "cover" || p.Slides[1].ImagePrompt != "" || p.Slides[2].Layout != "image_right" {
		t.Fatalf("layouts: %+v", p.Slides)
	}
	if strings.Join(p.Palette, ",") != "#0F172A,#FFFFFF,#F59E0B" || p.FontStyle != "luxury_serif" {
		t.Fatalf("purple must be dropped from the palette: %v %s", p.Palette, p.FontStyle)
	}
	if got := p.imageTargets("slides"); len(got) != 2 || got[0].index != 0 || got[1].index != 2 || got[1].layout != "image_right" {
		t.Fatalf("image targets: %+v", got)
	}
	// Fall back to the style defaults for mostly purple palettes and unknown fonts.
	p, _ = docPlanFrom(`{"title":"t","theme":{"palette":["#A855F7","#D946EF"],"font_style":"comic"},"sections":[{"title":"用 title 当标题","paragraphs":["p"]},{"heading":"","paragraphs":[]}]}`, "doc", "ecommerce", 10)
	if strings.Join(p.Palette, ",") != strings.Join(docStyles["ecommerce"].palette, ",") || p.FontStyle != "heavy_display" || len(p.Sections) != 1 || p.Sections[0].Heading != "用 title 当标题" {
		t.Fatalf("fallbacks: %+v", p)
	}
	if _, ok := docPlanFrom("", "slides", "business", 5); ok {
		t.Fatal("empty plan must not count as cached")
	}

	for _, c := range []string{"#6366F1", "#4F46E5", "#8B5CF6", "#A855F7", "#D946EF", "#FF00FF", "#1E1B4B", "#7C3AED"} {
		if !docPurple(c) {
			t.Errorf("%s is purple / indigo / fuchsia", c)
		}
	}
	for _, c := range []string{"#0EA5E9", "#1E3A5F", "#2563EB", "#1D4ED8", "#EF4444", "#F59E0B", "#808080", "#6B6B67", "#14B8A6", "#EC4899", "#FFFFFF", "#000000"} {
		if docPurple(c) {
			t.Errorf("%s is not purple", c)
		}
	}
	for name, st := range docStyles {
		for _, c := range st.palette {
			if docPurple(c) {
				t.Errorf("default palette %s contains purple %s", name, c)
			}
		}
		if textStyleHint(st.font) == "" {
			t.Errorf("style %s font %s is not a text_style preset", name, st.font)
		}
	}
	if docLanguage("") != "简体中文" || docLanguage("EN") != "English" || docLanguage("日本語") != "日本語" {
		t.Fatal("language normalisation")
	}
}

// Demo illustrations must exclude purple.
func TestMockDocImagesHaveNoPurple(t *testing.T) {
	e := mockEngine(t)
	for i := 0; i < 8; i++ {
		p := e.saveMockDocImage(context.Background(), 1, 0, "", "16:9", i)
		img, err := e.Storage.LoadImage(p.Local)
		if err != nil {
			t.Fatal(err)
		}
		seen := map[color.NRGBA]bool{}
		b := img.Bounds()
		for y := b.Min.Y; y < b.Max.Y; y += 7 {
			for x := b.Min.X; x < b.Max.X; x += 7 {
				seen[img.NRGBAAt(x, y)] = true
			}
		}
		for c := range seen {
			if hex := colorHex(c); docPurple(hex) {
				t.Fatalf("mock image %d contains purple %s", i, hex)
			}
		}
	}
}

func colorHex(c color.NRGBA) string {
	const digits = "0123456789ABCDEF"
	b := []byte{'#', 0, 0, 0, 0, 0, 0}
	for i, v := range []uint8{c.R, c.G, c.B} {
		b[1+i*2], b[2+i*2] = digits[v>>4], digits[v&15]
	}
	return string(b)
}

func TestComposeDocumentBoardWiring(t *testing.T) {
	var schema map[string]any
	for _, s := range boardToolSchemas() {
		if f := s["function"].(map[string]any); f["name"] == "compose_document" {
			schema = f
		}
	}
	if schema == nil || !boardToolNames["compose_document"] || ToolDisplayTitle("compose_document") == "compose_document" {
		t.Fatal("compose_document not wired into the board agent")
	}
	props := schema["parameters"].(map[string]any)["properties"].(map[string]any)
	for _, k := range []string{"prompt", "format", "count", "style", "language", "aspect_ratio", "with_images", "reference_images", "model", "text_model"} {
		if props[k] == nil {
			t.Errorf("schema misses %s", k)
		}
	}
	if toolCardTitle("compose_document", map[string]any{"format": "doc"}) != "图文文档" || toolCardTitle("compose_document", nil) != "演示文稿" {
		t.Fatal("card titles")
	}
	if !strings.Contains((&Engine{Cfg: mockEngine(t).Cfg}).boardSystemPrompt(&StreamRequest{}, nil), "compose_document") {
		t.Fatal("planner prompt should mention compose_document")
	}

	// Number images and outline text separately. Send a compact result to the planner.
	reg := &outputRegistry{}
	res := map[string]any{"kind": "document", "format": "slides", "title": "T", "text": "T\n01 封面｜T", "summary": "s",
		"images": []string{"/storage/a.png", "/storage/b.png"}, "remote_urls": []string{"", ""}, "sizes": [][2]int{{1024, 576}, {1024, 576}},
		"items": []map[string]any{{"index": 1}, {"index": 2}, {"index": 3}}}
	reg.label(plannedCall{ID: "c1"}, res)
	req := &StreamRequest{}
	reg.flush(req)
	if len(req.References) != 3 || req.References[0].Label != "生成图1" || req.References[0].Width != 1024 || req.References[2].Kind != "text" || req.References[2].Label != "生成文本1" {
		t.Fatalf("registry: %+v", req.References)
	}
	var compact map[string]any
	_ = json.Unmarshal([]byte(compactToolResult(res, nil)), &compact)
	if compact["kind"] != "document" || compact["items"] != 3.0 || compact["text_label"] != "生成文本1" || len(compact["image_labels"].([]any)) != 2 {
		t.Fatalf("compact: %+v", compact)
	}
}

// A presentation request in demo mode should invoke compose_document.
func TestMockBoardAgentPicksComposeDocument(t *testing.T) {
	e := mockEngine(t)
	var mu sync.Mutex
	var started []string
	stream := NewSinkStream(func(ev map[string]any) {
		if ev["type"] == "TOOL_CALL_START" {
			mu.Lock()
			started = append(started, ev["toolName"].(string))
			mu.Unlock()
		}
	})
	defer stream.Close()
	e.runBoardMockAgent(context.Background(), stream, 1, &StreamRequest{Surface: "board"}, "帮我做一份 6 页的新品发布 PPT")
	mu.Lock()
	defer mu.Unlock()
	if len(started) != 1 || started[0] != "compose_document" {
		t.Fatalf("mock agent tools: %v", started)
	}
}
