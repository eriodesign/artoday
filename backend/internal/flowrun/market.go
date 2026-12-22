package flowrun

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"creator-backend/internal/rustai"
)

func validMarketSize(size string, fields map[string]any) bool {
	model, _ := fields["modelId"].(string)
	return slices.Contains([]string{"1K", "2K", "4K"}, size) ||
		(size == "auto" && rustai.AutomaticImageSize(model))
}

func validateMarket(req *CreateRequest) error {
	id, market := strings.CutPrefix(req.AppID, "market:")
	if !market {
		return nil
	}
	for _, n := range req.Graph.Nodes {
		if _, found := n.Args["media_tool"]; found {
			return errors.New("应用节点不可指定媒体工具路由")
		}
	}
	spec, ok := marketSpecs[id]
	perImage := spec.EditMode != ""
	f, valid := req.Meta["input"].(map[string]any)
	if !ok || !valid || req.Meta["workflow"] != id || len(req.Graph.Fanout) > 0 || len(req.ItemOverrides) > 0 {
		return errors.New("应用参数无效")
	}
	field := marketFields(f).text
	series := spec.Renderer == "lookbook" || (spec.Renderer == "wig" && f["seriesMode"] == true)
	for key, options := range spec.Enums {
		if series && spec.Renderer == "wig" {
			continue // series texture and wardrobe belong to each set
		}
		if !slices.Contains(options, field(key)) {
			return fmt.Errorf("应用选项 %s 无效", key)
		}
	}
	if len(spec.Platforms) > 0 && !slices.Contains(spec.Platforms, field("targetPlatform")) {
		return errors.New("请选择目标平台")
	}
	languages := spec.Languages
	if len(languages) == 0 {
		languages = []string{"", "中文", "英文", "中英"}
	}
	if !slices.Contains(languages, field("outputLanguage")) {
		return errors.New("输出语言无效")
	}
	n, _ := f["imageCount"].(float64)
	count := int(n)
	if count < 1 || count > 14 || float64(count) != n {
		return errors.New("生成张数应在 1–14 之间")
	}
	if series {
		return validateLookbook(req, spec, f, count)
	}
	switch spec.Renderer {
	case "wig":
		return validateWigGraph(req, spec, f, count)
	case "story", "curves", "panorama":
		return validateFrameGraph(req, id, spec, f, count)
	}
	limits := maps.Clone(spec.Limits)
	limits["reference"] = 4
	suite := spec.ShotEditor
	phase, _ := req.Meta["phase"].(string)
	confirmed, _ := f["confirmed"].([]any)
	if phase != "" {
		if !suite || req.Meta["stage"] != "image" || count < 2 || len(confirmed) != count || (phase != "first" && phase != "rest") {
			return errors.New("请先确认整套策划")
		}
		if phase == "rest" {
			limits["anchor"] = 1
			if len(req.Bindings["anchor_1"]) != 1 {
				return errors.New("缺少已确认首图")
			}
		}
	}
	if perImage || id == "clone_detail" {
		delete(limits, "reference")
	}
	if id == "sku" {
		for i := 0; i < count-1; i++ {
			limits[fmt.Sprintf("variant%d", i)] = 1
		}
	}
	// sizes counts images (the wiring checks walk zone_1…zone_N). The limits count
	// A talent slot can contain multiple views of one person.
	sizes := map[string]int{}
	persons := map[string]int{}
	views := map[string]int{}
	for key, vals := range req.Bindings {
		zone, _, _ := strings.Cut(key, "_")
		sizes[zone] += len(vals)
		if len(vals) != 1 || vals[0].Kind != "image" || vals[0].URL == "" {
			return fmt.Errorf("素材槽 %s 超出限制或格式错误", zone)
		}
		if person := talentPerson(zone, vals[0]); person != "" {
			if views[person]++; views[person] > maxTalentViews {
				return errors.New("每位模特最多使用 4 张视图")
			}
			if views[person] > 1 {
				continue
			}
		}
		if persons[zone]++; persons[zone] > limits[zone] {
			return fmt.Errorf("素材槽 %s 超出限制或格式错误", zone)
		}
	}
	if spec.Limits["primary"] > 0 && sizes["primary"] == 0 {
		return errors.New("缺少主体图片")
	}
	if !validMarketSize(field("resolution"), f) {
		return errors.New("分辨率无效")
	}
	if !slices.Contains(spec.Ratios, field("aspectRatio")) {
		return errors.New("画面比例无效")
	}
	if perImage {
		return spec.validateEdit(req, id, f, count, sizes["primary"])
	}
	batch := spec.Renderer == "editor" && field("singleEditSubMode") == "batch"
	if !batch && spec.Counts != nil && !slices.Contains(spec.Counts, count) {
		return errors.New("当前应用不支持此张数")
	}
	stage, _ := req.Meta["stage"].(string)
	if spec.StageField != "" && field(spec.StageField) != stage {
		return errors.New("阶段不匹配")
	}
	prefix := spec.ScreenPrefix
	if prefix != "" && field(prefix+"ScreenPlanMode") == "manual" {
		quotas, _ := f[prefix+"ScreenTypePlan"].([]any)
		total := 0
		for i, v := range quotas {
			if v == nil {
				continue
			}
			n, ok := v.(float64)
			if !ok || n < 0 || n > 14 || float64(int(n)) != n || i >= len(spec.Screens) || int(n) > spec.Screens[i].Max {
				return errors.New("屏型配额无效")
			}
			total += int(n)
		}
		if total != count {
			return errors.New("屏型配额与张数不符")
		}
	}
	if field("extremeDetailMode") == "manual" && field("featureGroupText") == "" {
		return errors.New("请填写卖点")
	}
	if field("modelSource") == "upload" && sizes["model"] == 0 {
		return errors.New("缺少模特参考")
	}
	if id == "garment_detail" && field("garmentStyle") == "custom" && field("styleInput") == "" {
		return errors.New("请填写自定义服装风格")
	}
	if id == "product_poster" && field("posterStyle") == "fashion" && sizes["reference"] == 0 {
		return errors.New("请添加版式参考图")
	}
	if id == "garment_visual" {
		if err := validateGarmentVisual(req, f, sizes, count); err != nil {
			return err
		}
	}
	if spec.CopyModeField != "" && field(spec.CopyModeField) == "specified" {
		copies, _ := f["specifiedCopies"].([]any)
		if len(copies) < count {
			return errors.New("请补齐逐张文案")
		}
		for _, v := range copies[:count] {
			text, _ := v.(string)
			if strings.TrimSpace(text) == "" {
				return errors.New("请补齐逐张文案")
			}
		}
	}
	// Old one-pass plans and user-approved screens keep their original graph.
	// Only a complete, correctly wired product-detail chain may add two calls.
	detailChain := id == "product_detail" && slices.ContainsFunc(req.Graph.Nodes, func(n Node) bool {
		return n.Ref == "research" || n.Ref == "direction" || n.Args["detail_review"] == true ||
			n.Args["market_stage"] == "detail_research" || n.Args["market_stage"] == "detail_direction"
	})
	if detailChain {
		if phase != "" || len(confirmed) != 0 || !validDetailChain(req, spec, f, sizes, stage, count) {
			return errors.New("请检查商品分析、分镜与定稿的连线")
		}
	} else if id == "product_detail" && !validDetailProofSources(req.Graph.Nodes, f, sizes, phase) {
		return errors.New("请核对品牌标识和字体参考图的用途，字体图只用于策划")
	}
	if stage != "image" && !detailChain {
		allowed := stage == "review" && suite || slices.Contains(spec.Stages, stage)
		if !allowed || len(req.Graph.Nodes) != 1 || req.Graph.Nodes[0].Tool != "analyze_image" {
			return errors.New("分析流程无效")
		}
		if stage == "analysis" && field("mainTitle") == "" {
			return errors.New("分析前请填写产品名称")
		}
		if stage == "master_analysis" && sizes["aux"] != 1 {
			return errors.New("请提供母版")
		}
		return nil
	}
	switch id {
	case "product_detail":
		if field("mainTitle") == "" || !slices.Contains([]string{"auto", "minimalist", "tech", "nature", "luxury", "industrial", "custom"}, field("styleId")) || (field("styleId") == "custom" && field("styleInput") == "") {
			return errors.New("请填写主标题和详情风格")
		}
	case "promo_banner":
		if field("subTitle") == "" {
			return errors.New("请填写核心卖点")
		}
		if f["multiPlacement"] == true {
			placements, _ := f["placements"].([]any)
			if len(placements) != count || len(req.Graph.Nodes) != count {
				return errors.New("投放用途与生成张数不符")
			}
			seen := make(map[string]bool)
			for i, item := range placements {
				key, _ := item.(string)
				ratio := spec.Placements[key]
				node := req.Graph.Nodes[i]
				placement := node.Args["market_placement"]
				if ratio == "" || seen[key] || node.Ref != fmt.Sprintf("screen%d", i+1) || node.Args["aspect_ratio"] != ratio || (placement != nil && placement != key) {
					return errors.New("请检查投放用途、顺序和画幅比例")
				}
				seen[key] = true
			}
		}
	case "sku":
		variants, _ := f["skuVariants"].([]any)
		if field("skuProductName") == "" || len(variants) == 0 || count != len(variants)+1 || (field("skuBaseMode") == "master" && sizes["aux"] != 1) {
			return errors.New("母版或变体数量有误")
		}
		for _, v := range variants {
			variant, _ := v.(map[string]any)
			name, _ := variant["name"].(string)
			if strings.TrimSpace(name) == "" {
				return errors.New("变体名称不能为空")
			}
		}
	case "clone_detail":
		if count != sizes["aux"] {
			return errors.New("参考图数量与输出张数不符")
		}
		if err := validateClone(req, sizes["primary"], count); err != nil {
			return err
		}
	case "single":
		action := field("singleBatchAction")
		if !batch && action != "custom" || action == "ratio" && field("aspectRatio") == "auto" {
			return errors.New("请检查图片编辑模式和目标比例")
		}
		if (batch && count != sizes["primary"]) || (!batch && sizes["primary"] != 1) {
			return errors.New("请检查原图数量")
		}
		if (action == "replace_product" || action == "replace_clothing") && sizes["aux"] == 0 {
			return errors.New("缺少替换图")
		}
		tryOn := field("editPreset") == "outfit" && action == "custom" && field("singlePromptMode") == "unified"
		if field("outfitMode") == "compare" && (!tryOn || batch) {
			return errors.New("一人多套需要在普通编辑中选择搭配试穿")
		}
		if tryOn {
			if err := validateOutfit(req, f, sizes["aux"], count, batch); err != nil {
				return err
			}
		}
		if batch && f["singleBatchPairedMode"] == true && sizes["aux"] > 0 && sizes["aux"] != count {
			return errors.New("一对一配对数量不符")
		}
		if action == "translate" && field("singleBatchTargetLanguage") == "" {
			return errors.New("缺少翻译语言")
		}
	}
	images, planners, stitches := 0, 0, 0
	for _, node := range req.Graph.Nodes {
		switch node.Tool {
		case "generate_image", "edit_image":
			key := "prompt"
			if spec.Renderer == "editor" {
				key = "instruction"
			}
			prompt, _ := node.Args[key].(string)
			if strings.TrimSpace(prompt) == "" || (node.Tool == "edit_image") != (spec.Renderer == "editor") {
				return errors.New("请检查生图指令和节点类型")
			}
			if c, exists := node.Args["count"]; exists && c != float64(1) {
				return errors.New("每屏应生成一张图")
			}
			isolated := node.Args["market_shot"] != nil
			if isolated && (!suite || !validIsolatedShot(&node, f, spec, images, phase, sizes)) {
				return errors.New("请检查本屏的商品图、模特与参考图连线")
			}
			if id == "sku" || (id == "product_poster" && field("posterStyle") == "fashion") {
				if !validLayoutShot(&node, id, f, sizes, images) {
					return errors.New("请检查版式参考图和商品图连线")
				}
			}
			if phase != "" {
				want := images + 1
				if phase == "rest" {
					want++
				}
				if node.Ref != fmt.Sprintf("screen%d", want) || node.Args["market_screen"] != float64(want) {
					return errors.New("分段生成屏号错误")
				}
				if phase == "rest" && !isolated {
					refs, _ := node.Args["market_refs"].([]any)
					if len(refs) == 0 || len(node.Inputs) != len(refs) || refs[len(refs)-1] != "anchor" || node.Inputs[len(refs)-1].From != "slot:anchor_1" {
						return errors.New("首图参考缺失")
					}
				}
			}
			images++
		case "analyze_image":
			planners++
		case "stitch_images":
			stitches++
			if !slices.Contains([]string{"product_detail", "extreme_detail", "garment_detail", "clone_detail"}, id) || len(node.Inputs) != count {
				return errors.New("长图拼接输入有误")
			}
		default:
			return errors.New("应用中出现不支持的节点")
		}
	}
	expected := count
	if phase == "first" {
		expected = 1
	}
	if phase == "rest" {
		expected--
	}
	if detailChain && stage == "review" {
		return nil // validDetailChain checks the exact three nodes and the final output.
	}
	if images != expected || (!detailChain && planners > 1) || stitches > 1 || (stitches == 1) != (f["autoStitchLongImage"] == true) {
		return errors.New("生成节点数量与张数不符")
	}
	return nil
}

func marketShotKind(f map[string]any, spec marketSpec, index int) string {
	shots, _ := f["shots"].([]any)
	var shot map[string]any
	if index < len(shots) {
		shot, _ = shots[index].(map[string]any)
	}
	kind, _ := shot["kind"].(string)
	prefix := spec.ScreenPrefix
	if kind == "" && prefix != "" && f[prefix+"ScreenPlanMode"] == "manual" {
		plan, _ := f[prefix+"ScreenTypePlan"].([]any)
		end := 0
		for i, quota := range plan {
			n, _ := quota.(float64)
			end += int(n)
			if index < end && i < len(spec.Screens) {
				kind = spec.Screens[i].Kind
				break
			}
		}
	}
	return kind
}

// Only an explicitly product-only or model-excluded shot may omit a proof
// anchor. Legacy graphs without this flag still require their full wiring.
func validIsolatedShot(node *Node, f map[string]any, spec marketSpec, index int, phase string, sizes map[string]int) bool {
	if phase == "rest" {
		index++
	}
	kind := marketShotKind(f, spec, index)
	prefix := spec.ScreenPrefix
	productOnly := kind == "白底主图" || kind == "材质特写"
	switch node.Args["market_shot"] {
	case "product_only":
		if !productOnly {
			return false
		}
	case "no_model":
		bindings, _ := f[prefix+"SlotBindings"].([]any)
		if productOnly || prefix == "" || f[prefix+"BindingEnabled"] != true || index >= len(bindings) {
			return false
		}
		binding, _ := bindings[index].(map[string]any)
		if binding["model"] != float64(-1) {
			return false
		}
	default:
		return false
	}
	var expected marketSources
	bindings, _ := f[prefix+"SlotBindings"].([]any)
	var product float64
	if prefix != "" && f[prefix+"BindingEnabled"] == true && index < len(bindings) {
		binding, _ := bindings[index].(map[string]any)
		product, _ = binding["primary"].(float64)
	}
	for i := 1; i <= sizes["primary"]; i++ {
		if product == 0 || product == float64(i) {
			expected.add("primary", fmt.Sprintf("slot:primary_%d", i))
		}
	}
	if len(expected) == 0 {
		return false
	}
	if !productOnly {
		for i := 1; i <= sizes["reference"]; i++ {
			if role := marketReferenceRole(f, i); role != "pose" {
				expected.add(role, fmt.Sprintf("slot:reference_%d", i))
			}
		}
	}
	confirmed, _ := f["confirmed"].([]any)
	return expected.matches(node, len(confirmed) == 0)
}

// Check the actual wiring before reserving credits. Images arrive in input
// order, so a correct count alone cannot detect a portrait and product swap.
func validateGarmentVisual(req *CreateRequest, f map[string]any, sizes map[string]int, count int) error {
	if (f["modelSource"] == "upload") != (sizes["model"] > 0) {
		return errors.New("模特来源和已选模特图不一致")
	}
	if f["garmentVisualModelRefCount"] != float64(sizes["model"]) || f["garmentVisualClothingRefCount"] != float64(sizes["primary"]) {
		return errors.New("服装或模特图数量已变化，请刷新应用后重新提交")
	}
	variant := "default"
	if sizes["model"] > 0 {
		variant = "model_reference"
	}
	var roles, sources []string
	seen := make(map[string]bool)
	for _, zone := range []string{"primary", "model", "reference"} {
		for i := 1; i <= sizes[zone]; i++ {
			key := fmt.Sprintf("%s_%d", zone, i)
			values := req.Bindings[key]
			if len(values) != 1 || seen[values[0].URL] {
				return errors.New("请检查服装、模特和风格素材是否缺失或重复")
			}
			seen[values[0].URL] = true
			role := zone
			if zone == "reference" {
				role = marketReferenceRole(f, i)
			}
			roles = append(roles, role)
			sources = append(sources, "slot:"+key)
		}
	}
	// Index zero is the shared planner. All other entries must be unique.
	copyList, _ := f["confirmed"].([]any)
	reviewed := len(copyList) == count && req.Meta["stage"] == "image"
	screens := make([]bool, count+1)
	for _, node := range req.Graph.Nodes {
		screen := 0
		if node.Tool == "generate_image" {
			n, _ := node.Args["market_screen"].(float64)
			screen = int(n)
			if screen < 1 || screen > count || float64(screen) != n || node.Ref != fmt.Sprintf("screen%d", screen) {
				return errors.New("服装视觉屏号有误")
			}
		}
		productOnly := screen > 0 && node.Args["market_shot"] == "product_only"
		wantVariant := variant
		if productOnly {
			wantVariant = "default"
		}
		if screens[screen] || node.Args["market_variant"] != wantVariant {
			return errors.New("服装视觉屏号重复或模特模式不一致")
		}
		screens[screen] = true
		expected, links := roles, sources
		if productOnly {
			expected, links = roles[:sizes["primary"]], sources[:sizes["primary"]]
		} else if screen > 1 {
			anchor := "node:screen1"
			if req.Meta["phase"] == "rest" {
				anchor = "slot:anchor_1"
			}
			expected, links = append(roles, "anchor"), append(sources, anchor)
		}
		actual, _ := node.Args["market_refs"].([]any)
		inputs := node.Inputs
		if screen > 0 && !reviewed {
			if len(inputs) == 0 || inputs[len(inputs)-1].Arg != "prompt_in" || inputs[len(inputs)-1].From != "node:plan" {
				return errors.New("服装视觉缺少策划连线")
			}
			inputs = inputs[:len(inputs)-1]
		}
		if len(actual) != len(expected) || len(inputs) != len(expected) {
			return errors.New("服装视觉参考图数量有误")
		}
		for i, role := range expected {
			in := inputs[i]
			arg, multi := "reference_images", true
			if screen == 0 && i == 0 {
				arg, multi = "image", false
			}
			if actual[i] != role || in.From != links[i] || in.Arg != arg || in.Multi != multi {
				return errors.New("服装视觉参考图顺序或连线有误")
			}
		}
	}
	if screens[0] == reviewed {
		return errors.New("服装视觉缺少逐屏策划")
	}
	return nil
}

// Every layout has one independent render. The first input drives automatic
// framing, so reversing it with a product also changes the delivered size.
func validateClone(req *CreateRequest, products, count int) error {
	for i, node := range req.Graph.Nodes {
		if i == count && node.Tool == "stitch_images" {
			for j, input := range node.Inputs {
				if input.From != fmt.Sprintf("node:screen%d", j+1) || input.Arg != "images" {
					return errors.New("长图拼接输入有误")
				}
			}
			continue
		}
		roles, _ := node.Args["market_refs"].([]any)
		if i >= count || node.Tool != "generate_image" || node.Ref != fmt.Sprintf("screen%d", i+1) ||
			node.Args["market_app"] != "clone_detail" || len(node.Inputs) != products+1 || len(roles) != len(node.Inputs) {
			return errors.New("请检查克隆参考图与产品图的连线顺序")
		}
		for j, input := range node.Inputs {
			role, index := "primary", j
			if j == 0 {
				role, index = "aux", i+1
			}
			key := fmt.Sprintf("%s_%d", role, index)
			if input.From != "slot:"+key || input.Arg != "reference_images" || !input.Multi ||
				roles[j] != role || len(req.Bindings[key]) != 1 {
				return errors.New("请检查克隆参考图与产品图的连线顺序")
			}
		}
	}
	return nil
}

// Each comparison node receives the same portrait and exactly one complete
// outfit. A second garment on an individual node would trigger split cropping.
func validateOutfit(req *CreateRequest, f map[string]any, clothes, count int, batch bool) error {
	compare := f["outfitMode"] == "compare"
	framing, _ := f["outfitFraming"].(string)
	scene, _ := f["outfitScene"].(string)
	if clothes < 1 || len(req.Graph.Nodes) != count || f["singleBatchPairedMode"] == true {
		return errors.New("请检查试穿的服装和生成张数")
	}
	if !slices.Contains([]string{"", "studio", "window", "street"}, scene) || (scene != "" && (framing == "original" || framing == "")) {
		return errors.New("请检查试穿场景和取景方式")
	}
	if compare {
		if batch || clothes != count || framing == "" || req.Meta["stage"] != "image" || f["outfitTopKeep"] != nil || f["outfitBottomKeep"] != nil {
			return errors.New("一人多套需要一张人物图，每套服装单独生成一张")
		}
		seen := make(map[string]bool)
		for _, values := range req.Bindings {
			if seen[values[0].URL] {
				return errors.New("人物和各套服装不能使用重复图片")
			}
			seen[values[0].URL] = true
		}
	} else if clothes > 2 || (f["outfitMode"] != nil && f["outfitMode"] != "mix") {
		return errors.New("试穿需要一套服装或按顺序提供上装和下装")
	}
	finals := make([]string, 0, count)
	for i, node := range req.Graph.Nodes {
		args := node.Args
		if scene != "" && args["market_scene"] != scene || scene == "" && args["market_scene"] != nil {
			return errors.New("试穿场景与节点设置不符")
		}
		// Older saved graphs have no framing on either side.
		if framing != "" || args["market_framing"] != nil {
			if !slices.Contains([]string{"full", "upper", "original"}, framing) || args["market_framing"] != framing ||
				args["market_app"] != "single" || args["raw"] != true || args["mode"] != "edit" {
				return errors.New("请检查试穿取景及节点设置")
			}
		}
		first, refs := 1, clothes
		if compare {
			first, refs = i+1, 1
			roles, _ := args["market_refs"].([]any)
			if node.Ref != fmt.Sprintf("screen%d", i+1) || len(roles) != 2 || roles[0] != "primary" || roles[1] != "aux" ||
				args["market_top_keep"] != nil || args["market_bottom_keep"] != nil || args["count"] != float64(1) {
				return errors.New("每套服装需要独立的试穿节点，不可混搭裁切")
			}
			finals = append(finals, "node:"+node.Ref)
		} else if clothes == 2 && framing != "" {
			for option, key := range map[string]string{"outfitTopKeep": "market_top_keep", "outfitBottomKeep": "market_bottom_keep"} {
				if f[option] == nil && args[key] == nil {
					continue
				}
				v, ok := f[option].(float64)
				if !ok || v < 10 || v > 100 || float64(int(v)) != v || args[key] != v {
					return errors.New("请检查上下装的取用范围")
				}
			}
		}
		person := 1
		if batch {
			person = i + 1
		}
		portrait := fmt.Sprintf("primary_%d", person)
		if len(node.Inputs) != 1+refs || node.Inputs[0].Arg != "image" || node.Inputs[0].From != "slot:"+portrait || len(req.Bindings[portrait]) != 1 {
			return errors.New("试穿人物与原图顺序不符")
		}
		for j, input := range node.Inputs[1:] {
			slot := fmt.Sprintf("aux_%d", first+j)
			if input.Arg != "reference_images" || input.From != "slot:"+slot || !input.Multi || len(req.Bindings[slot]) != 1 {
				return errors.New("试穿服装与参考图顺序不符")
			}
		}
	}
	if compare && req.Graph.Outputs["final"] != strings.Join(finals, ",") {
		return errors.New("试穿成图顺序与服装不符")
	}
	return nil
}

const maxTalentViews = 4

// talentPerson names the person a model-zone image belongs to ("" for a plain photo).
func talentPerson(zone string, v Value) string {
	if v.Group == "" || v.TalentID.Int64() <= 0 || strings.TrimRight(zone, "0123456789") != "model" {
		return ""
	}
	return zone + "|" + v.Group
}
