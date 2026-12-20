package agent

import (
	"context"
	"image"
	"image/color"
	"math"
	"strings"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
)

// Use mockEngine with an empty key to keep these tests offline.

// plan_only returns the plan and cache without images. Use the approved edits directly on confirmation.
func TestDetailPagePlanOnlyThenEditedPlan(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	product := savePNG(t, e, testPhoto(200, 200))
	refs := []Reference{{ID: "prod", Kind: "image", URL: product, Role: "product", Width: 200, Height: 200}}
	base := map[string]any{"prompt": "冰丝防晒衣，UPF50+", "reference_images": []any{"prod"}, "screens": 4.0, "kind": "garment"}
	args := func(extra map[string]any) map[string]any {
		out := map[string]any{}
		for k, v := range base {
			out[k] = v
		}
		for k, v := range extra {
			out[k] = v
		}
		return out
	}

	res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "detail_page", args(map[string]any{"plan_only": true}), nil)
	if err != nil {
		t.Fatal(err)
	}
	if res["kind"] != "plan" || res["op"] != "detail_page" || res["images"] != nil || res["url"] != nil || res["cost_usd"] != 0.0 {
		t.Fatalf("plan_only contract: kind=%v op=%v images=%v url=%v cost=%v", res["kind"], res["op"], res["images"], res["url"], res["cost_usd"])
	}
	if res["summary"] != "已规划 4 屏文案，确认后出图" {
		t.Fatalf("summary %v", res["summary"])
	}
	if txt, _ := res["text"].(string); !strings.Contains(txt, "01 首屏") || !strings.Contains(txt, "04 尺码表") {
		t.Fatalf("outline: %q", txt)
	}
	cache, _ := res["cache"].(map[string]any)
	planStr, _ := cache["plan"].(string)
	key, _ := cache["plan_key"].(string)
	if planStr == "" || key == "" {
		t.Fatalf("plan_only must return a cache even in demo mode: %+v", cache)
	}
	plan, _ := res["plan"].(map[string]any)
	screens, _ := plan["screens"].([]any)
	if len(screens) != 4 || plan["title"] != "演示详情页" {
		t.Fatalf("plan object: %+v", plan)
	}
	if sc, _ := res["screens"].([]map[string]any); len(sc) != 4 || sc[3]["role_label"] != "尺码表" {
		t.Fatalf("screens list: %+v", res["screens"])
	}

	// Honor a changed headline, deleted second panel and localized role names despite the original count of four.
	first := screens[0].(map[string]any)
	first["headline"] = "夏天穿它不怕晒"
	edited := map[string]any{"title": "我改过的详情页", "product": plan["product"], "look": plan["look"],
		"screens": []any{first, screens[2], screens[3], map[string]any{"role": "", "headline": "", "copy": "", "visual": ""},
			map[string]any{"role": "颜色", "headline": "三色可选", "copy": "", "visual": ""}}}
	res, err = e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "detail_page", args(map[string]any{"plan": edited, "plan_key": key}), nil)
	if err != nil {
		t.Fatal(err)
	}
	imgs, _ := res["images"].([]string)
	got, _ := res["screens"].([]map[string]any)
	if res["kind"] != "image" || len(imgs) != 4 || len(got) != 4 {
		t.Fatalf("edited plan should render exactly 4 screens (empty one dropped): images=%d screens=%d", len(imgs), len(got))
	}
	want := []string{"夏天穿它不怕晒", screens[2].(map[string]any)["headline"].(string), screens[3].(map[string]any)["headline"].(string), "三色可选"}
	for i, w := range want {
		if got[i]["headline"] != w {
			t.Fatalf("screen %d headline %v, want %q (re-planned?)", i+1, got[i]["headline"], w)
		}
	}
	if got[3]["role"] != "color" || got[3]["title"] != "颜色" || res["title"] != "我改过的详情页" {
		t.Fatalf("role / title: %+v %v", got[3], res["title"])
	}
	if !strings.Contains(res["summary"].(string), "复用了节点里保存的详情页规划") {
		t.Fatalf("summary %v", res["summary"])
	}
	// Accept a cached JSON plan string and regenerate it when inputs such as selling points change.
	res, err = e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "detail_page", args(map[string]any{"plan": planStr, "plan_key": key, "prompt": "换了卖点"}), nil)
	if err != nil {
		t.Fatal(err)
	}
	if res["title"] == "我改过的详情页" || len(res["images"].([]string)) != 4 {
		t.Fatalf("plan for other inputs must not be reused: %v", res["title"])
	}
}

func TestComposeDocumentPlanOnlyThenEditedPlan(t *testing.T) {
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
	res := run(map[string]any{"prompt": "新品发布会", "count": 6.0, "plan_only": true})
	if res["kind"] != "plan" || res["op"] != "compose_document" || res["images"] != nil || res["summary"] != "已规划 6 页文案，确认后出图" || res["format"] != "slides" {
		t.Fatalf("slides plan_only: kind=%v images=%v summary=%v format=%v", res["kind"], res["images"], res["summary"], res["format"])
	}
	cache, _ := res["cache"].(map[string]any)
	key, _ := cache["plan_key"].(string)
	plan, _ := res["plan"].(map[string]any)
	slides, _ := plan["slides"].([]any)
	if key == "" || len(slides) != 6 || cache["plan"] == "" {
		t.Fatalf("plan / cache: %d %+v", len(slides), cache)
	}
	if items, _ := res["items"].([]map[string]any); len(items) != 6 || items[0]["layout_label"] != "封面" {
		t.Fatalf("items: %+v", res["items"])
	}

	// Change the cover title, remove page three and localize the layout while keeping count at six.
	cover := slides[0].(map[string]any)
	cover["title"] = "我们的新品"
	s4 := slides[3].(map[string]any)
	s4["layout"] = "左图右文"
	edited := map[string]any{"title": plan["title"], "palette": plan["palette"], "font_style": plan["font_style"],
		"slides": []any{cover, slides[1], s4, slides[4], slides[5]}}
	res = run(map[string]any{"prompt": "新品发布会", "count": 6.0, "plan": edited, "plan_key": key})
	items, _ := res["items"].([]map[string]any)
	if res["kind"] != "document" || len(items) != 5 {
		t.Fatalf("edited deck should have 5 slides: kind=%v items=%d", res["kind"], len(items))
	}
	wantTitles := []string{"我们的新品", slides[1].(map[string]any)["title"].(string), s4["title"].(string), slides[4].(map[string]any)["title"].(string), slides[5].(map[string]any)["title"].(string)}
	for i, w := range wantTitles {
		if items[i]["title"] != w {
			t.Fatalf("slide %d title %v, want %q", i+1, items[i]["title"], w)
		}
	}
	if items[2]["layout"] != "image_left" || !strings.Contains(res["summary"].(string), "复用了节点里保存的规划") || !strings.HasPrefix(res["summary"].(string), "5 页演示文稿") {
		t.Fatalf("layout %v summary %v", items[2]["layout"], res["summary"])
	}

	// A plan-only document without illustrations still needs a confirmation step.
	res = run(map[string]any{"prompt": "门店运营手册", "format": "doc", "with_images": false, "plan_only": true})
	if res["summary"] != "已规划 5 节文案，确认后生成文档" || res["kind"] != "plan" {
		t.Fatalf("doc plan_only: %v %v", res["kind"], res["summary"])
	}
}

// Auto-slicing should find three sections separated by whitespace and preserve their order.
func TestSliceImageToolInDemoMode(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	cols := []color.NRGBA{{220, 60, 40, 255}, {40, 170, 90, 255}, {240, 160, 30, 255}}
	img := image.NewNRGBA(image.Rect(0, 0, 300, 1280))
	for y := 0; y < 1280; y++ {
		sec, in := y/440, y%440
		for x := 0; x < 300; x++ {
			c := color.NRGBA{255, 255, 255, 255}
			if in < 400 {
				d := uint8((x*7 + y*3) % 60)
				c = cols[sec]
				c.R -= min(c.R, d)
			}
			img.SetNRGBA(x, y, c)
		}
	}
	long := savePNG(t, e, img)
	refs := []Reference{{ID: "long", Kind: "image", URL: long, Width: 300, Height: 1280}}
	res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "slice_image", map[string]any{"image": "long", "mode": "auto"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	imgs, _ := res["images"].([]string)
	sizes, _ := res["sizes"].([][2]int)
	if res["kind"] != "image" || res["op"] != "slice_image" || res["operation"] != "slice_image" || res["model_label"] != "本地处理" || res["cost_usd"] != 0.0 {
		t.Fatalf("contract: %v %v %v %v %v", res["kind"], res["op"], res["operation"], res["model_label"], res["cost_usd"])
	}
	if len(imgs) != 3 || len(sizes) != 3 || res["url"] != imgs[0] || res["summary"] != "切成 3 段" || res["mode"] != "auto" {
		t.Fatalf("pieces: %v %v url=%v summary=%v", imgs, sizes, res["url"], res["summary"])
	}
	if sizes[0] != [2]int{300, 420} || sizes[1] != [2]int{300, 440} || res["width"] != 300 || res["height"] != 420 || res["transparent"] != nil {
		t.Fatalf("sizes: %v %v×%v", sizes, res["width"], res["height"])
	}
	if ids, _ := res["source_ids"].([]string); len(ids) != 1 || ids[0] != "long" {
		t.Fatalf("source ids: %v", res["source_ids"])
	}
	for mode, count := range map[string]int{"grid2": 4, "grid3": 9} {
		grid, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "slice_image", map[string]any{"image": "long", "mode": mode}, nil)
		cells, _ := grid["images"].([]string)
		if err != nil || len(cells) != count || grid["mode"] != mode || grid["cost_usd"] != 0.0 || grid["transparent"] != nil {
			t.Fatalf("grid output: %s, %d, %v", mode, len(cells), err)
		}
	}
	// Equal slices and fixed heights
	res, _ = e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "slice_image", map[string]any{"image": "long", "count": 5.0}, nil)
	if imgs, _ := res["images"].([]string); len(imgs) != 5 {
		t.Fatalf("count 5: %d", len(imgs))
	}
	res, _ = e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, "slice_image", map[string]any{"image": "long", "mode": "height", "height": 500.0}, nil)
	if sizes, _ := res["sizes"].([][2]int); len(sizes) != 3 || sizes[2] != [2]int{300, 280} {
		t.Fatalf("height 500: %v", res["sizes"])
	}
	if _, err := e.RunHeadless(ctx, 1, "", &StreamRequest{}, "slice_image", map[string]any{}, nil); err == nil || !strings.Contains(err.Error(), "缺少输入") {
		t.Fatalf("missing image: %v", err)
	}
	// Check chat availability, card title and zero cost.
	if !boardToolNames["slice_image"] || ToolDisplayTitle("slice_image") != "切图" || e.EstimateToolUSD(nil, "slice_image", nil) != 0 {
		t.Fatal("slice_image not wired into the board tools / titles / credits")
	}
	found := false
	for _, s := range boardToolSchemas() {
		if s["function"].(map[string]any)["name"] == "slice_image" {
			found = true
		}
	}
	if !found {
		t.Fatal("slice_image schema missing")
	}
}

// With layout_source=image, take the layout and aspect ratio from image one and the product from the reference.
func TestCopyLayoutFromImageFlipsRoles(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	layout := savePNG(t, e, testPhoto(300, 600))  // A portrait panel sliced from an existing detail page
	product := savePNG(t, e, testPhoto(400, 400)) // Target product
	refs := []Reference{
		{ID: "slice", Kind: "image", URL: layout, Width: 300, Height: 600},
		{ID: "prod", Kind: "image", URL: product, Width: 400, Height: 400},
	}
	run := func(args map[string]any) map[string]any {
		t.Helper()
		res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs, Source: "node"}, "edit_image", args, nil)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	flip := run(map[string]any{"mode": "copy_layout", "layout_source": "image", "image": "slice", "reference_images": []any{"prod"}, "text": "夏日清凉"})
	p, _ := flip["engine_prompt"].(string)
	if !strings.HasPrefix(p, "Image 1 is the layout reference. Image 2 shows our product") || !strings.Contains(p, "Replace ALL text in the layout with the text below") ||
		!strings.Contains(p, "Never keep the original brand names, logos, prices") || !strings.Contains(p, `"夏日清凉"`) {
		t.Fatalf("flipped prompt: %s", p)
	}
	if ids, _ := flip["source_ids"].([]string); strings.Join(ids, ",") != "slice,prod" {
		t.Fatalf("image order must be layout first, product second: %v", ids)
	}
	if flip["source_url"] != layout || flip["layout_source"] != "image" || flip["aspect_ratio"] != "9:16" {
		t.Fatalf("source / aspect should follow the layout image: %v %v %v", flip["source_url"], flip["layout_source"], flip["aspect_ratio"])
	}
	// When copy is missing, use neutral copy about the target product.
	if p := run(map[string]any{"mode": "copy_layout", "layout_source": "image", "image": "slice", "reference_images": []any{"prod"}})["engine_prompt"].(string); !strings.Contains(p, "short neutral copy about our product") {
		t.Fatalf("no text: %s", p)
	}

	// In refs mode, image one supplies the product. The layout reference sets the aspect ratio.
	def := run(map[string]any{"mode": "copy_layout", "image": "prod", "reference_images": []any{"slice"}})
	if p, _ := def["engine_prompt"].(string); !strings.Contains(p, "Image 1 shows the product. Image 2 shows the layout reference") {
		t.Fatalf("default prompt: %s", p)
	}
	if ids, _ := def["source_ids"].([]string); strings.Join(ids, ",") != "prod,slice" || def["aspect_ratio"] != "9:16" || def["layout_source"] != nil {
		t.Fatalf("default order / aspect: %v %v", ids, def["aspect_ratio"])
	}
	// Reversed inputs with no product connected
	if _, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs, Source: "node"}, "edit_image", map[string]any{"mode": "copy_layout", "layout_source": "image", "image": "slice"}, nil); err == nil || !strings.Contains(err.Error(), "商品实拍图") {
		t.Fatalf("missing product photos: %v", err)
	}
}

// Estimate a single text or vision call for plan_only, using $0.01 if no catalog price is available.
func TestEstimatePlanOnly(t *testing.T) {
	e := &Engine{Cfg: &config.Config{AIProvider: "mock"}, RustAI: rustai.NewClient("", "")}
	for _, c := range []struct {
		tool string
		args map[string]any
		want float64
	}{
		{"detail_page", map[string]any{"plan_only": true, "screens": 8.0}, 0.01},
		{"detail_page", map[string]any{"plan_only": true, "reference_images": []any{"图1"}}, 0.01},
		{"compose_document", map[string]any{"plan_only": true, "count": 12.0}, 0.01},
		{"compose_document", map[string]any{"count": 4.0}, 0.01 + 4*0.045},
		{"slice_image", map[string]any{"mode": "auto"}, 0},
	} {
		if got := e.EstimateToolUSD(&StreamRequest{}, c.tool, c.args); math.Abs(got-c.want) > 1e-9 {
			t.Errorf("%s %v: got %v want %v", c.tool, c.args, got, c.want)
		}
	}
}
