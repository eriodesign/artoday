package agent

import (
	"strings"
	"testing"
)

func TestProductDetailProviderCopyAndArtDirection(t *testing.T) {
	const prompt = "文案层：沿岸而行\n风从湖面吹来。\n字体层：几何切口\n场景层：逆光\n内容层：手握实物\n" + renderRequirements + "\n参考光源的方位"
	for _, edited := range []bool{false, true} {
		input, expected := prompt, "沿岸而行\n风从湖面吹来。"
		if edited {
			expected = "校对原文\nOne, two."
			input += confirmedCopy + "\n" + expected
		}
		got, err := renderMarketScreenFor("product_detail", "两张参考图", input, "")
		if err != nil || strings.Contains(got, "缩小字号") || (edited && strings.Contains(got, "沿岸而行")) {
			t.Fatalf("unexpected detail copy: %s, %v", got, err)
		}
		for _, part := range []string{expected, "几何切口", "逆光", "手握实物", "参考光源的方位", "手机单屏可读", "不得改写"} {
			if strings.Count(got, part) != 1 {
				t.Fatalf("wanted %q once in %s", part, got)
			}
		}
	}
	blank, err := renderMarketScreenFor("product_detail", "", prompt, "本屏无文字")
	if err != nil || strings.Contains(blank, "手机单屏可读") || !strings.Contains(blank, "不添加任何标题") {
		t.Fatalf("blank plate received typesetting: %s, %v", blank, err)
	}
	other, err := renderMarketScreenFor("product_main", "", prompt, "")
	if err != nil || !strings.Contains(other, "空间不足时缩小字号") {
		t.Fatalf("changed another app: %s, %v", other, err)
	}
}

func TestCreativeEditsRecomposeOnlyWhenExpected(t *testing.T) {
	for _, app := range []string{"sketch_render", "sticker_studio", "product_views", "garment_flatlay"} {
		if !recomposesImage("edit", app) || recomposesImage("inpaint", app) || recomposesImage("upscale", app) {
			t.Errorf("%s should allow moving the subject only in creative edit mode", app)
		}
	}
	for _, app := range []string{"", "single", "product_retouch", "product_recolor", "remove_watermark"} {
		if recomposesImage("edit", app) {
			t.Errorf("%s must preserve source coordinates", app)
		}
	}
}

func TestTryOnFramingAndImageRoles(t *testing.T) {
	roles := []string{"primary", "aux", "aux"}
	for framing, want := range map[string]string{"full": "从头顶到双脚", "upper": "上半身", "original": "裁切范围"} {
		got, err := singleBinding(roles, 3, framing, "")
		if err != nil || !strings.Contains(got, want) || !strings.Contains(got, "图2：只取上装") ||
			!strings.Contains(got, "图3：只取下装") || strings.Contains(got, "光线与构图") {
			t.Fatalf("%s: %q %v", framing, got, err)
		}
	}
	if got, err := singleBinding(roles[:2], 2, "full", ""); err != nil || strings.Contains(got, "图3") || !strings.Contains(got, "整套") {
		t.Fatalf("single garment: %q %v", got, err)
	}
	if got, err := singleBinding(roles[:1], 1, "", ""); err != nil || !strings.Contains(got, "光线与构图") {
		t.Fatalf("ordinary edit changed: %q %v", got, err)
	}
	if _, err := singleBinding(roles, 2, "full", ""); err == nil {
		t.Fatal("accepted missing reference")
	}
	if _, err := singleBinding(roles, 3, "other", ""); err == nil {
		t.Fatal("accepted unknown framing")
	}
}

func TestTryOnScene(t *testing.T) {
	roles := []string{"primary", "aux"}
	for scene, want := range map[string]string{"studio": "无缝摄影棚", "window": "纱帘", "street": "人行道"} {
		got, err := singleBinding(roles, 2, "full", scene)
		if err != nil || !strings.Contains(got, want) {
			t.Fatalf("scene %s: %q %v", scene, got, err)
		}
		locked, err := singleBinding(roles, 2, "original", scene)
		if err != nil || strings.Contains(locked, want) || !strings.Contains(locked, "背景与光线") {
			t.Fatalf("scene changed original: %q %v", locked, err)
		}
	}
	if _, err := singleBinding(roles, 2, "upper", "invalid"); err == nil {
		t.Fatal("accepted unknown scene")
	}
}

func TestMarketPromptSelectsOnlyTargetScreen(t *testing.T) {
	for _, headings := range [][]string{
		{"【第 1 屏 · 封面】", "【第 2 屏 · 细节】", "【第 3 屏 · 场景】"},
		{"主文案1：", "主文案2：", "主文案3："},
		{"屏幕定位“1-封面”", "屏幕定位“2-细节”", "屏幕定位“3-场景”"},
	} {
		plan := headings[0] + "A" + headings[1] + "B" + headings[2] + "C【本次生成要求】统一构图"
		if got := MarketPrompt(plan, 2); !strings.Contains(got, "B") || strings.ContainsAny(got, "AC") || !strings.Contains(got, "统一构图") {
			t.Errorf("unexpected screen %s", got)
		}
	}
	if got := MarketPrompt("确认后的文案", 1); got != "确认后的文案" {
		t.Fatalf("modified confirmed copy %q", got)
	}
}

func TestGarmentScreenCopyAndImageOrder(t *testing.T) {
	plan := `【第 1 屏 · 品牌主视觉】
文案层：主标题“防水夹克”；副标题“立领拉链设计”；标签“宽松版型”；补充文案“简洁外形，日常穿搭”。
字体层：现代通用黑
内容层：自然站立
VISIBLE_TEXT_OVERLAY：防水夹克；立领拉链设计；宽松版型；简洁外形，日常穿搭。
【第 2 屏 · 双半身展示】
文案层：主标题“防水夹克”；副标题“多角度展示”；标签“正面”“侧面”；补充文案“立领与袖部轮廓”。
场景层：白底
内容层：图2同一模特，左正右侧
VISIBLE_TEXT_OVERLAY：防水夹克；多角度展示；正面；侧面；立领与袖部轮廓。
【第 3 屏 · 服装细节】
文案层：主标题“服装细节”；副标题“结构与纹理”；标签“面料纹理”“立领拉链”“松紧袖口”；补充文案“细节近距离呈现”。
字体层：现代通用黑
内容层：左侧一张大图、右侧上下两张小图
VISIBLE_TEXT_OVERLAY：服装细节；结构与纹理；面料纹理；立领拉链；松紧袖口；细节近距离呈现。
【本次生成要求】
【用户输入信息】
主标题：防水夹克
输出语言：中文
文字颜色：#222222
服装详情的所有标题、卖点、参数必须继承本规范。
本张实际输入图片依次为：服装图1、模特参考1。风格参考仅用于版式与氛围，不改变商品。`
	for i, want := range []string{
		"主标题：“防水夹克”\n副标题：“立领拉链设计”\n标签：“宽松版型”\n补充文案：“简洁外形，日常穿搭”",
		"主标题：“防水夹克”\n副标题：“多角度展示”\n标签：“正面”\n标签：“侧面”\n补充文案：“立领与袖部轮廓”",
		"主标题：“服装细节”\n副标题：“结构与纹理”\n标签：“面料纹理”\n标签：“立领拉链”\n标签：“松紧袖口”\n补充文案：“细节近距离呈现”",
	} {
		selected := MarketPrompt(plan, i+1)
		if selected == "" || MarketPrompt(selected, i+1) != selected {
			t.Fatal("board and flow selection differ")
		}
		roles := garmentRoles(map[string]any{"market_screen": i + 1}, selected)
		if i > 0 {
			roles = append(roles, "anchor")
		}
		got, err := garmentPrompt(selected, roles, len(roles), "")
		if err != nil || !strings.Contains(got, want) || !strings.Contains(got, "图2：指定模特") || !strings.Contains(got, "#222222") || strings.Contains(got, "VISIBLE_TEXT_OVERLAY") || strings.Count(got, "主标题：") != 1 || strings.Contains(got, "图3：同组首图") != (i > 0) {
			t.Fatalf("screen %d: %v %s", i+1, err, got)
		}
		if i == 2 && (strings.Contains(got, "防水夹克") || strings.Contains(got, "正面") || !strings.Contains(got, "左侧一张大图、右侧上下两张小图")) {
			t.Fatal(got)
		}
	}
}

func TestGarmentEditedCopyAndInvalidInputs(t *testing.T) {
	roles := []string{"primary", "model", "anchor"}
	prompt := "文案层：旧稿\n内容层：左边\nVISIBLE_TEXT_OVERLAY：旧稿\n【用户输入信息】\n主标题：全局\n" + confirmedCopy + "\n主标题：NEW 款\n标签：A；B\n完整文案清单：原稿无效"
	for _, text := range []string{"", "本屏无文字", "手动覆盖"} {
		got, err := garmentPrompt(MarketPrompt(prompt, 2), roles, 3, text)
		if err != nil || strings.Contains(got, "旧稿") || strings.Contains(got, "全局") || !strings.Contains(got, "左边") || strings.Contains(got, "主标题：NEW 款\n标签：A；B") != (text == "") || !strings.Contains(got, text) {
			t.Fatalf("%s %v", got, err)
		}
	}
	if _, err := garmentPrompt(prompt, roles, 2, ""); err == nil {
		t.Error("silently dropped the anchor")
	}
	if _, err := garmentPrompt("场景层：白底", roles, 3, ""); err == nil {
		t.Error("missing copy accepted")
	}
	if got := separateScreenLabels("主标题“秋季”\n额外一行"); got != "主标题“秋季”\n额外一行" {
		t.Fatal(got)
	}
	for _, plan := range []string{"【第1屏】文案", "【第2屏】A【第2屏】B", "【第2屏】【第3屏】C", "{1}"} {
		if got := MarketPrompt(plan+"【本次生成要求】约束", 2); got != "" {
			t.Errorf("unexpected fallback: %q", got)
		}
	}
}

func TestGarmentVisualSeparatesIdentityFromClothing(t *testing.T) {
	roles := []string{"primary", "model"}
	plan, err := garmentPlan("行走抓拍", "model_reference", roles, 2)
	if err != nil || !strings.Contains(plan, "图2是唯一人物来源") || !strings.Contains(plan, "上传模特试穿") {
		t.Fatalf("missing model binding: %s %v", plan, err)
	}
	generated, err := garmentPlan("展示穿搭", "default", roles[:1], 1)
	if err != nil || !strings.Contains(generated, "虚拟模特") || strings.Contains(generated, "指定模特") {
		t.Fatalf("unexpected identity: %s %v", generated, err)
	}
	for _, bad := range []struct {
		variant string
		roles   []string
		count   int
	}{
		{"model_reference", roles, 1}, {"model_reference", roles[:1], 1}, {"default", roles, 2}, {"model_reference", []string{"primary", "model", "anchor"}, 3},
	} {
		if _, err := garmentPlan("策划", bad.variant, bad.roles, bad.count); err == nil {
			t.Errorf("accepted invalid roles: %v", bad)
		}
	}

	// A real legacy visual plan mentioned the portrait only on screen 1.
	const suffix = "本张实际输入图片依次为：服装图1、模特参考1。风格参考仅用于版式与氛围，不改变商品。"
	prompt := "【第1屏】文案层：主标题「黑色连帽夹克」；副标题：无；标签：无；补充文案：无。\n内容层：图2只作人物参考\n【第2屏】文案层：本屏无文字。\n场景层：连廊\n内容层：沿用第1屏同一人物，行走抓拍\nVISIBLE_TEXT_OVERLAY：无\n【本次生成要求】" + suffix
	selected := MarketPrompt(prompt, 2)
	legacy := garmentRoles(map[string]any{"market_screen": 2}, selected)
	if strings.Join(legacy, ",") != "primary,model" {
		t.Fatalf("unrecognized legacy roles %v", legacy)
	}
	for _, r := range [][]string{legacy, append(legacy, "anchor")} {
		got, err := garmentPrompt(selected, r, len(r), "")
		if err != nil || !strings.Contains(got, "图2是唯一人物来源") || !strings.Contains(got, "本屏无文字") || !strings.Contains(got, "行走抓拍") || strings.Contains(got, "黑色连帽夹克") || strings.Contains(got, suffix) || strings.Contains(got, "【本屏唯一可见文案】") {
			t.Fatalf("lost independent shot constraints: %s %v", got, err)
		}
	}
	first, err := garmentPrompt(MarketPrompt(prompt, 1), roles, 2, "")
	if err != nil || strings.Contains(first, "副标题") || !strings.Contains(first, "主标题「黑色连帽夹克」") {
		t.Fatal(first, err)
	}
	multi, err := garmentBinding([]string{"primary", "primary", "model", "model", "reference", "anchor"}, 6)
	if err != nil || !strings.Contains(multi, "图3是唯一人物来源") || !strings.Contains(multi, "图6：同组首图") {
		t.Fatal(multi, err)
	}
}

func TestDesktopPlanBoundariesAndCopy(t *testing.T) {
	const plan = "### 主文案一｜封面\n文案层：主标题：首发\n场景层：雪地\n**主文案二：**\n文案层：本屏无文字。\n场景层：林间\n主文案3｜细节\n文案层：标签：内层\n内容层：特写"
	if err := validateMarketPlan(plan, 3); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{strings.Replace(plan, "主文案二", "主文案三", 1), strings.Replace(plan, "文案层：标签：内层", "", 1), plan + "\n主文案4：示例"} {
		if validateMarketPlan(bad, 3) == nil {
			t.Fatal("accepted invalid batch", bad)
		}
	}
	selection := MarketPrompt(plan+"【本次生成要求】\n【用户输入信息】\n主标题：首发", 2)
	out, err := renderMarketScreen("图1：产品", selection, "")
	if err != nil || strings.Contains(out, "首发") || strings.Contains(out, "内层") || !strings.Contains(out, "林间") || !strings.Contains(out, "本屏无文字") {
		t.Fatal(out, err)
	}
	out, err = renderMarketScreen("", selection+confirmedCopy+"\n最终稿\n完整文案清单：附注", "")
	if err != nil || strings.Contains(out, "本屏无文字") || !strings.Contains(out, "最终稿") || strings.Contains(out, "附注") {
		t.Fatal(out, err)
	}
}

func TestMarketBindingUsesPerShotOrder(t *testing.T) {
	for _, c := range []struct {
		app   string
		roles []string
		want  string
	}{
		{"single", []string{"primary", "aux"}, "图2：辅助参考"},
		{"product_main", []string{"primary", "model", "reference"}, "图2：仅作为指定人物"},
		{"product_poster", []string{"primary", "reference"}, "图2：仅参考画面风格"},
		{"clone_detail", []string{"aux", "primary"}, "图2：真实商品"},
		{"buyer_show", []string{"anchor", "primary"}, "图1：本组首张实拍"},
		{"sku", []string{"anchor", "aux", "variant"}, "图3：对应变体"},
	} {
		got, err := marketBinding(c.app, c.roles, len(c.roles))
		if err != nil || !strings.Contains(got, c.want) {
			t.Errorf("%s %s %v", c.app, got, err)
		}
		if _, err := marketBinding(c.app, c.roles, len(c.roles)-1); err == nil {
			t.Errorf("%s accepted missing reference", c.app)
		}
	}
}

func TestVisibleProductFacts(t *testing.T) {
	plan := "【第1屏】文案层：本屏无文字。场景层：85mm 镜头。\n【第2屏】文案层：含棉 95%，纯棉。场景层：50mm"
	if err := validateCopyFacts(plan, "含棉 95% 纯棉", 2); err != nil {
		t.Fatal(err)
	}
	if err := validateCopyFacts(plan, "含棉 5% 纯棉", 2); err == nil || !strings.Contains(err.Error(), "第 2 屏") {
		t.Fatal(err)
	}
}

func TestWhiteProductShotDropsPlannedScene(t *testing.T) {
	only := "【白底主图】\n纯白背景，无人物\n" + confirmedCopy + "\n本屏无文字"
	plan := "【第1屏】文案层：特价\n场景层：人物在海边\n【第2屏】文案层：第二张\n场景层：草地"
	for _, input := range []string{plan + "【本次生成要求】\n" + only, only} {
		selected := MarketPrompt(input, 1)
		if selected != only {
			t.Fatalf("unexpected white shot: %s", selected)
		}
		out, err := renderMarketScreen("测试", selected, "")
		if err != nil || !strings.Contains(out, "本屏无文字") || strings.Contains(out, "海边") || strings.Contains(out, "特价") {
			t.Fatalf("unexpected instructions: %v %s", err, out)
		}
	}
}

func TestPoseReferenceSeparatesIdentityFromFraming(t *testing.T) {
	roles := []string{"primary", "pose", "aux"}
	got, err := singleBinding(roles, 3, "", "")
	// A real photo as the pose reference must not carry its own scene over (seen with a quarry backdrop).
	if err != nil || !strings.Contains(got, "图1：人物原图") || !strings.Contains(got, "图2：人物姿势") ||
		!strings.Contains(got, "背景、场景和光线沿用图1") ||
		strings.Contains(got, "光线与构图") || strings.Contains(got, "不改变原图其他区域") {
		t.Fatalf("pose must leave framing to the instruction: %s, %v", got, err)
	}
	if _, err := singleBinding(roles, 2, "", ""); err == nil {
		t.Fatal("missing reference accepted")
	}
	ordinary, err := singleBinding([]string{"primary", "aux"}, 2, "", "")
	if err != nil || !strings.Contains(ordinary, "光线与构图") {
		t.Fatalf("ordinary edit should preserve the original composition: %s, %v", ordinary, err)
	}
}

func TestDetailPlannerLayerHeadingsAndScreenIsolation(t *testing.T) {
	plan := "【第1屏】\r\n**文案层**  \r\nCenter part\r\nSoft waves\r\n\r\n**字体层**  \r\nSerif\r\n**场景层**\r\nStudio\r\n**内容层**\r\nPortrait\r\n" +
		"【第2屏】\n### 文案层\nDark roots\nBrown ends\n### 字体层\nSerif\n场景层\nSpotlight\n内容层\nMacro\n" +
		"【第3屏】\n**文案层：**\n无文字。\n**场景层**：Window\n**内容层**\nSide view"
	if err := validateMarketPlan(plan, 3); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"Center part\r\nSoft waves", "Dark roots\nBrown ends", "无文字。"} {
		screen := MarketPrompt(plan+"【本次生成要求】\nDo not print headings", i+1)
		visual, copy := screenLayers(screen)
		if copy != want || strings.Contains(visual, "**") || strings.Contains(visual, want) || !strings.Contains(visual, []string{"Portrait", "Macro", "Side view"}[i]) {
			t.Errorf("screen %d: copy=%q, visual=%q", i+1, copy, visual)
		}
		final, err := renderMarketScreen("product", screen, "")
		if err != nil || strings.Contains(final, "文案层") || i == 2 && strings.Contains(final, "唯一可见文案") {
			t.Errorf("screen %d: %q, %v", i+1, final, err)
		}
	}
	bad := strings.Replace(plan, "Dark roots\nBrown ends", "", 1)
	if validateMarketPlan(bad, 3) == nil {
		t.Fatal("empty Markdown copy accepted")
	}
}

func TestCloneLayoutIsNotProduct(t *testing.T) {
	got, err := marketBinding("clone_detail", []string{"aux", "primary", "primary", "primary"}, 4)
	if err != nil || !strings.Contains(got, "图1：待换品的版式底稿") || !strings.Contains(got, "图2：真实商品") || strings.Count(got, "只为图2补充") != 2 {
		t.Fatal(got, err)
	}
	for _, roles := range [][]string{nil, {"primary"}, {"aux"}, {"primary", "aux"}, {"aux", "primary", "aux"}} {
		if _, err := marketBinding("clone_detail", roles, len(roles)); err == nil {
			t.Errorf("accepted invalid roles %v", roles)
		}
	}
}

func TestMarketCopyFactsAcrossLanguages(t *testing.T) {
	const facts = "20 英寸，帽围 55 厘米，标称重量 0.3 千克"
	const prefix = "【第1屏】\n**文案层**\n"
	const suffix = "\n**字体层**\n间距 2 mm\n场景层：棚拍"
	for _, text := range []string{"20-inch\n55 cm\n0.3 kg", "20 inches / 55CM", "20″"} {
		if err := validateCopyFacts(prefix+text+suffix, facts, 1); err != nil {
			t.Fatalf("translation rejected %q: %v", text, err)
		}
	}
	for _, text := range []string{"22 inches", "20 cm", "55 mm", "0.4 kg"} {
		if err := validateCopyFacts(prefix+text+suffix, facts, 1); err == nil {
			t.Errorf("unverified claim accepted %q", text)
		}
	}
}
