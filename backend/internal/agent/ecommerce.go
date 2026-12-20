package agent

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"log"
	"strings"
	"sync"

	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"

	xdraw "golang.org/x/image/draw"
)

// Commerce design tools
//   - edit_image handles product, outfit, person and background replacement, object removal or addition, and layout transfer.
// generateEditChecked verifies the source was used and retries on another route if it was dropped.
//   - detail_page plans 3–8 panels by channel and category, then renders each with the product and exact headline.
// Long-image stitching and white-background shots run locally in pixelops.go and storage/compose.go.

// Commerce editing modes for edit_image

type replaceMode struct {
	needRef bool   // A reference image is required.
	refRole string // Only chat may infer a missing reference from a user mention with this role.
	missing string // Hint shown when no reference is connected
	inPlace bool   // Use relatedTo to detect results that have lost the source structure.
}

var replaceModes = map[string]replaceMode{
	"replace_product":    {needRef: true, refRole: "product", missing: "请连接参考图（要换上的商品）", inPlace: true},
	"replace_clothing":   {needRef: true, refRole: "product", missing: "请连接参考图（要换上的服装）", inPlace: true},
	"replace_person":     {needRef: true, refRole: "character", missing: "请连接参考图（要换上的人物）", inPlace: true},
	"replace_background": {refRole: "scene", inPlace: true},
	"remove_object":      {inPlace: true},
	"add_object":         {refRole: "product", inPlace: true},
	"copy_layout":        {needRef: true, refRole: "style", missing: "请连接参考图（要模仿的版式）"},
}

func isReplaceMode(mode string) bool {
	_, ok := replaceModes[mode]
	return ok
}

// replaceCheck validates the inputs of an e-commerce edit mode (nRefs = reference images after image 1).
func replaceCheck(mode, instruction string, nRefs int) error {
	rm, ok := replaceModes[mode]
	if !ok {
		return nil
	}
	instruction = strings.TrimSpace(instruction)
	switch {
	case rm.needRef && nRefs == 0:
		return errors.New(rm.missing)
	case mode == "remove_object" && instruction == "":
		return errors.New("请填写要去掉的内容（例如：右下角的水印、背景里的路人）")
	case mode == "add_object" && instruction == "" && nRefs == 0:
		return errors.New("请填写要添加的内容，或连接要添加物体的参考图")
	case mode == "replace_background" && instruction == "" && nRefs == 0:
		return errors.New("请填写新背景的描述，或连接背景参考图")
	}
	return nil
}

// replacePrompt builds the English prompt of an e-commerce edit mode. Image 1 is
// the photo being edited; images 2… are the nRefs references (role preamble is
// prepended by the caller). text / textStyle only apply to copy_layout.
func replacePrompt(mode, instruction string, nRefs int, text, textStyle string) string {
	instruction = strings.TrimSpace(instruction)
	nums := make([]int, max(1, nRefs))
	for i := range nums {
		nums[i] = i + 2
	}
	ref := imageNumbers(nums) // "Image 2" / "Images 2 and 3"
	refLow := strings.ToLower(ref[:1]) + ref[1:]
	shows := "shows"
	if nRefs > 1 {
		shows = "show"
	}
	var b strings.Builder
	switch mode {
	case "replace_product":
		fmt.Fprintf(&b, "Image 1 is the photo to edit. %s %s the new product. Replace the product in image 1 with the product from %s: reproduce its exact shape, proportions, materials, colours, logos and printed text. "+
			"Put it where the original product is, at the same position, scale, angle and perspective. Keep the scene, background, props, people, hands, composition and framing of image 1 unchanged, "+
			"and relight the new product to match the scene (same light direction and colour temperature, natural contact shadows and reflections). Do not bring in the background or anything else from %s.", ref, shows, refLow, refLow)
	case "replace_clothing":
		fmt.Fprintf(&b, "Image 1 shows a person. %s %s the garment. Dress the person in image 1 in the garment from %s: reproduce its exact cut, silhouette, length, fabric texture, colour, pattern, print, logos, buttons, seams and details, "+
			"fitted naturally to the person's body and pose with realistic folds, drape and shadows. Keep the person's face, identity, hair, skin, body shape, pose and hands, and the background, lighting and framing of image 1 unchanged. "+
			"Ignore any model, mannequin, hanger or background in %s.", ref, shows, refLow, refLow)
	case "replace_person":
		fmt.Fprintf(&b, "Image 1 is the photo to edit. %s %s the new person. Replace the person in image 1 with the person from %s: use their face, facial features, skin tone, body type and identity. "+
			"Keep the pose, framing and hand positions of image 1, and keep the clothing, accessories and every product the person wears or holds exactly as in image 1 (same shape, colour, texture, logos and printed text). "+
			"Keep the background, lighting and composition unchanged. Ignore the clothing and background in %s.", ref, shows, refLow, refLow)
	case "replace_background":
		keep := "Keep the main subject of image 1 exactly as it is — same pixels as far as possible: shape, position, scale, pose, colours, textures, edges, logos and printed text; do not move, resize or redraw it. "
		if nRefs > 0 {
			fmt.Fprintf(&b, "Image 1 is the photo to edit. %s %s the new background. %sReplace only the background with the environment from %s, matching its perspective and horizon to the subject's camera angle.", ref, shows, keep, refLow)
		} else {
			b.WriteString(keep + "Replace only the background with: " + instruction + ".")
			instruction = ""
		}
		b.WriteString(" Match the lighting direction and colour temperature on the subject's edges, and add natural contact shadows and reflections so the subject sits in the new scene.")
	case "remove_object":
		fmt.Fprintf(&b, "Remove the following from this image: %s. Fill the area naturally by continuing the surrounding background, textures, lighting and perspective so no trace, outline, smudge or shadow of it remains. "+
			"Keep everything else in the image unchanged — same composition, subject, colours and details.", instruction)
		instruction = ""
	case "add_object":
		if nRefs > 0 {
			fmt.Fprintf(&b, "Image 1 is the photo to edit. %s %s the object to add. Add this object into image 1, reproducing its exact shape, materials, colours, logos and printed text.", ref, shows)
		} else {
			fmt.Fprintf(&b, "Add the following into this image: %s.", instruction)
			instruction = ""
		}
		b.WriteString(" Choose a natural position and scale unless told otherwise, and match the scene's perspective, lighting direction, colour temperature and depth of field, " +
			"with realistic contact shadows and reflections so it looks photographed in place. Keep everything already in the image unchanged.")
	case "copy_layout":
		fmt.Fprintf(&b, "Image 1 shows the product. %s %s the layout reference. Create a new e-commerce design for the product in image 1 that clones the layout of %s: "+
			"the same composition and grid, product placement and scale, camera angle, background treatment, colour scheme, graphic elements, text block positions, typographic hierarchy and font styles. "+
			"Reproduce the product from image 1 exactly (shape, proportions, materials, colours, logos and printed text). Do not copy the product, brand names, logos or wording of %s; ", ref, shows, refLow, refLow)
		if strings.TrimSpace(text) != "" {
			b.WriteString("replace its text with the text below, in the same positions and typographic style.")
		} else {
			b.WriteString("where it has text, set short new copy for this product in the same positions and typographic style.")
		}
		b.WriteString(textRenderSuffix(text, textStyle))
	}
	if instruction != "" {
		b.WriteString(" Additional instructions: " + instruction)
	}
	return b.String()
}

// layoutFromImage reports copy_layout with layout_source=image: image 1 is the
// layout to copy (e.g. one slice of a competitor's detail page) and the
// reference images are our real product photos — the default ("refs") is the
// other way round.
func layoutFromImage(mode string, args map[string]any) bool {
	return mode == "copy_layout" && strArg(args, "layout_source") == "image"
}

// copyLayoutFromImagePrompt is the copy_layout prompt with the roles flipped
// (layout_source=image): image 1 = layout reference, images 2… = our product.
func copyLayoutFromImagePrompt(instruction string, nRefs int, text, textStyle string) string {
	nums := make([]int, max(1, nRefs))
	for i := range nums {
		nums[i] = i + 2
	}
	ref := imageNumbers(nums)
	refLow := strings.ToLower(ref[:1]) + ref[1:]
	shows := "shows"
	if nRefs > 1 {
		shows = "show"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Image 1 is the layout reference. %s %s our product (real product photos). Recreate image 1 as a new e-commerce design for our product: "+
		"keep the layout, composition and grid, product placement and scale, camera angle, background treatment, colour palette, graphic elements, text block positions, typographic hierarchy and font styles of image 1. "+
		"Replace the product in image 1 with the product from %s, identical to the photos — same shape, proportions, materials, colours, logos and printed text; nothing of the original product may remain. ", ref, shows, refLow)
	if strings.TrimSpace(text) != "" {
		b.WriteString("Replace ALL text in the layout with the text below, in the same positions and typographic style.")
	} else {
		b.WriteString("Replace ALL text in the layout with short neutral copy about our product, in the same positions and typographic style.")
	}
	b.WriteString(" Never keep the original brand names, logos, prices, watermarks or wording of image 1.")
	b.WriteString(textRenderSuffix(text, textStyle))
	if instruction = strings.TrimSpace(instruction); instruction != "" {
		b.WriteString(" Additional instructions: " + instruction)
	}
	return b.String()
}

// Product detail pages

type detailScreen struct {
	Role     string `json:"role"`
	Headline string `json:"headline"`
	Copy     string `json:"copy"`
	Visual   string `json:"visual"`
}

type detailPlan struct {
	Title   string         `json:"title"`
	Product string         `json:"product"`
	Look    string         `json:"look"`
	Screens []detailScreen `json:"screens"`
}

var detailRoles = map[string][2]string{ // Map roles to localized names and English prompt descriptions.
	"cover":         {"首屏", "cover / hero screen with the core promise"},
	"selling_point": {"卖点", "key selling point"},
	"material":      {"材质", "material and texture close-up"},
	"detail":        {"细节", "detail close-up"},
	"craft":         {"工艺", "craftsmanship / process close-up"},
	"scene":         {"场景", "lifestyle usage scene"},
	"usage":         {"使用方法", "how-to-use steps"},
	"fit":           {"上身效果", "on-model fit and silhouette"},
	"color":         {"颜色", "colour options"},
	"spec":          {"规格参数", "specification sheet"},
	"size_chart":    {"尺码表", "size chart with measurements"},
	"comparison":    {"对比", "comparison with ordinary products"},
	"package":       {"包装清单", "package contents"},
	"service":       {"售后服务", "service and guarantee"},
	"brand":         {"品牌故事", "brand story"},
}

var detailKinds = map[string]string{
	"product": "General product: cover with the hero shot and the core promise, then the strongest selling points one per screen, a material or detail close-up, a usage scene, and end with a specification screen.",
	"garment": "Apparel: emphasise fit and silhouette on a model (fit), fabric texture close-ups (weave, stretch, thickness), colour options and styling scenes; include exactly one size_chart screen near the end whose copy is a compact size table (size and key measurements), plus care details if space allows.",
	"extreme": "Premium / technical product with high information density (极致详情页): material and craftsmanship macro close-ups, exploded or cutaway views, process details, data callouts, a comparison with ordinary products and a dense specification screen. Each screen carries more information: headline plus 2-4 short labelled callouts in the copy (separate them with ' | ').",
}

type detailPlatform struct {
	label, notes, layout, lang string
}

var detailPlatforms = map[string]detailPlatform{
	"taobao":      {"Taobao / Tmall", "淘宝 / 天猫手机详情页（750-790px 宽）：情绪化大标题、强色块、商品占比大", "Taobao / Tmall mobile detail page screen: bold emotional headline, strong colour blocks, generous product scale", "简体中文"},
	"jd":          {"JD.com", "京东详情页：干净可信、参数驱动、强调品质与售后保障", "JD.com detail page screen: clean and trustworthy, specification-driven, quality-assurance tone", "简体中文"},
	"amazon":      {"Amazon", "Amazon A+ 页面：干净高级、利益点式标题；不得出现价格、促销、徽章、联系方式或竞品比较", "Amazon A+ content module: clean premium look, benefit-led headline, light or lifestyle background; no prices, promotions, badges, contact details or competitor references", "English"},
	"xiaohongshu": {"Xiaohongshu", "小红书笔记图：真实、清新、有生活方式感，柔和自然光，口语化文案", "Xiaohongshu (RED) lifestyle note image: authentic, airy and aesthetic, soft natural light, casual friendly text", "简体中文"},
}

const detailPageSystem = `You are a senior e-commerce art director and conversion copywriter. Plan a product detail page (详情页) as a sequence of vertical screens that will be stacked top to bottom into one long page. Return JSON only:
{"title":"short Chinese title for this detail page","product":"precise English visual description of the product — shape, proportions, materials, colours, logos, printed text — so it looks identical on every screen","look":"English description of the shared visual system for all screens: palette, background treatment, lighting, graphic elements, typography mood",
 "screens":[{"role":"cover|selling_point|material|detail|craft|scene|usage|fit|color|spec|size_chart|comparison|package|service|brand","headline":"short headline in the target language","copy":"supporting copy in the target language","visual":"English description of the screen image: framing, product placement, props, background, and where the text block sits"}]}
Rules: the first screen is the cover. One clear idea per screen, ordered for conversion. Headlines are short (Chinese at most 12 characters, English at most 8 words); copy is 1-2 short lines (Chinese at most 30 characters) unless the category notes ask for denser information.
Only state facts given in the brief or visible in the product images — never invent certifications, awards, prices, discounts or numbers. Keep the product identical across screens and keep one consistent visual system.`

// detailPlanKey identifies the inputs a plan was made for; a cached plan is reused only while it matches.
func detailPlanKey(brief, kind, platform, language string, screens int, refs []resolvedRef) string {
	h := sha1.New()
	fmt.Fprintf(h, "%s\x00%s\x00%s\x00%s\x00%d", brief, kind, platform, language, screens)
	for _, r := range refs {
		h.Write([]byte("\x00" + r.URL))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// detailMaxScreens caps a plan; a confirmed / hand-edited plan may differ from
// the `screens` arg (the plan wins) but never exceeds this.
const detailMaxScreens = 8

// detailRoleKey normalises a role written by the planner or by a person editing
// the plan. Map known aliases to canonical roles such as selling_point and preserve unknown ones.
func detailRoleKey(role string) string {
	r := strings.ToLower(strings.TrimSpace(role))
	r = strings.NewReplacer(" ", "_", "-", "_").Replace(r)
	if _, ok := detailRoles[r]; ok {
		return r
	}
	for k, v := range detailRoles {
		if v[0] == strings.TrimSpace(role) {
			return k
		}
	}
	return r
}

// detailPlanFrom reads a plan object (planner reply, or the cached / hand-edited
// `plan` arg as JSON text or object), keeping at most n screens. It is tolerant
// of edits: text is kept as written, screens with no headline, copy or visual
// are dropped, roles are normalised (Chinese labels accepted, empty → selling_point).
func detailPlanFrom(v any, n int) (detailPlan, bool) {
	var obj map[string]any
	switch x := v.(type) {
	case map[string]any:
		obj = x
	case string:
		if strings.TrimSpace(x) == "" {
			return detailPlan{}, false
		}
		o, err := parseJSONObject(x)
		if err != nil {
			return detailPlan{}, false
		}
		obj = o
	default:
		return detailPlan{}, false
	}
	p := detailPlan{Title: strArg(obj, "title"), Product: strArg(obj, "product"), Look: strArg(obj, "look")}
	arr, _ := obj["screens"].([]any)
	for _, it := range arr {
		m, _ := it.(map[string]any)
		s := detailScreen{
			Role:     detailRoleKey(strArg(m, "role")),
			Headline: strArg(m, "headline"),
			Copy:     strArg(m, "copy"),
			Visual:   strArg(m, "visual"),
		}
		if s.Visual == "" && s.Headline == "" && s.Copy == "" {
			continue
		}
		if s.Role == "" {
			s.Role = "selling_point"
		}
		p.Screens = append(p.Screens, s)
		if len(p.Screens) == n {
			break
		}
	}
	return p, len(p.Screens) > 0
}

func detailRoleLabel(role string, i int) string {
	if r, ok := detailRoles[role]; ok {
		return r[0]
	}
	return fmt.Sprintf("第 %d 屏", i+1)
}

func detailRoleEN(role string) string {
	if r, ok := detailRoles[role]; ok {
		return r[1]
	}
	return strings.ReplaceAll(role, "_", " ")
}

// planText renders the plan for people (text output / chat).
func (p detailPlan) planText() string {
	var b strings.Builder
	b.WriteString(firstNonEmpty(p.Title, "详情页"))
	for i, s := range p.Screens {
		fmt.Fprintf(&b, "\n%02d %s｜%s", i+1, detailRoleLabel(s.Role, i), s.Headline)
		if s.Copy != "" {
			b.WriteString("\n   " + s.Copy)
		}
	}
	return b.String()
}

func (e *Engine) planDetailPage(ctx context.Context, apiKey, model, user string, images []string) (detailPlan, float64, error) {
	call := func(strict bool) (*rustai.ChatResult, error) {
		var content any = user
		if len(images) > 0 {
			parts := []map[string]any{{"type": "text", "text": user}}
			for _, u := range images {
				parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]any{"url": u}})
			}
			content = parts
		}
		temp, maxTok := 0.7, 4096
		r := rustai.ChatRequest{
			Model:       model,
			Messages:    []rustai.ChatMessage{{Role: "system", Content: detailPageSystem}, {Role: "user", Content: content}},
			Temperature: &temp,
			MaxTokens:   &maxTok,
		}
		if strict {
			temp = 0.2
			r.Messages[0].Content = detailPageSystem + "\n\nIMPORTANT: reply with ONE minified JSON object only — no markdown, no comments, no text before or after it."
			r.ResponseFormat = map[string]any{"type": "json_object"}
		}
		return e.RustAI.ChatCompletion(ctx, apiKey, r, nil)
	}
	res, err := call(false)
	if err != nil {
		return detailPlan{}, 0, err
	}
	cost := res.CostUSD
	obj, perr := parseJSONObject(res.Text)
	if perr != nil {
		log.Printf("[agent] detail_page plan from %s is not JSON, retrying strict: %q", model, truncateText(res.Text, 300))
		if res, err = call(true); err != nil {
			return detailPlan{}, cost, err
		}
		cost += res.CostUSD
		if obj, perr = parseJSONObject(res.Text); perr != nil {
			return detailPlan{}, cost, errors.New("详情页规划返回格式不正确，请重试")
		}
	}
	p, ok := detailPlanFrom(obj, 8)
	if !ok {
		return detailPlan{}, cost, errors.New("详情页规划没有返回任何一屏，请补充商品信息后重试")
	}
	return p, cost, nil
}

// mockDetailPlan is the demo-mode plan: fixed roles per kind, the last screen is spec / size chart.
func mockDetailPlan(kind, brief string, n int) detailPlan {
	roles := map[string][]string{
		"product": {"cover", "selling_point", "material", "scene", "detail", "usage", "package", "spec"},
		"garment": {"cover", "fit", "material", "detail", "color", "scene", "service", "size_chart"},
		"extreme": {"cover", "material", "craft", "detail", "comparison", "scene", "package", "spec"},
	}[kind]
	pick := append(append([]string{}, roles[:n-1]...), roles[len(roles)-1])
	p := detailPlan{Title: "演示详情页", Product: "the product in the reference images", Look: "clean light studio look"}
	short := truncateText(brief, 18)
	for i, r := range pick {
		p.Screens = append(p.Screens, detailScreen{Role: r, Headline: detailRoleLabel(r, i), Copy: "演示文案：" + short, Visual: detailRoleEN(r)})
	}
	return p
}

// saveMockScreen is a demo-mode detail screen: a PNG (so stitch_images can use it)
// with the first product reference placed on a light tint and a dark band where the text goes.
func (e *Engine) saveMockScreen(ctx context.Context, userID, projectID int64, productURL, aspect string, idx int) persistedImage {
	w, h := mockDims(aspect)
	// Use gray, pale blue, cyan and amber to avoid purple.
	tints := []color.NRGBA{{0xF1, 0xF1, 0xEF, 255}, {0xE6, 0xF0, 0xF7, 255}, {0xE7, 0xF4, 0xF1, 255}, {0xFA, 0xF1, 0xE2, 255}}
	bg := tints[idx%len(tints)]
	var out *image.RGBA
	if productURL != "" {
		if img, err := e.Storage.LoadImage(productURL); err == nil {
			out, _, _ = storage.FitCanvasImage(img, storage.FitOptions{Width: w, Height: h, Fill: 0.6, Background: bg, Bottom: idx%2 == 1})
		}
	}
	if out == nil {
		out = image.NewRGBA(image.Rect(0, 0, w, h))
		xdraw.Draw(out, out.Rect, &image.Uniform{C: bg}, image.Point{}, xdraw.Src)
	}
	xdraw.Draw(out, image.Rect(w/10, h/14, w*9/10, h/14+h/12), &image.Uniform{C: color.NRGBA{0x12, 0x12, 0x12, 255}}, image.Point{}, xdraw.Src)
	var buf bytes.Buffer
	if png.Encode(&buf, out) != nil {
		return persistedImage{}
	}
	sf, err := e.Storage.SaveBytes(buf.Bytes(), "png", "image/png", fmt.Sprintf("demo_screen_%d.png", idx), "generated")
	if err != nil {
		return persistedImage{}
	}
	e.insertAsset(ctx, userID, projectID, sf, 0)
	return persistedImage{Local: sf.URL, W: sf.Width, H: sf.Height}
}

// generateScreen renders one image: with references it goes through
// generateEditChecked (verifies the product reference was used, switches line
// otherwise); without, plain text-to-image with a fallback to the sibling line.
func (e *Engine) generateScreen(ctx context.Context, userID, projectID int64, apiKey string, req rustai.ImageRequest) ([]persistedImage, string, float64, error) {
	if len(req.ReferenceImages) > 0 {
		return e.generateEditChecked(ctx, userID, projectID, apiKey, req, nil, nil)
	}
	used := req.Model
	res, err := e.RustAI.GenerateImage(ctx, apiKey, req, nil)
	if err != nil && !e.RustAI.HasImagePolicy() && rustai.Retryable(err) {
		if alt := e.siblingLine(req.Model); alt != "" {
			r2 := req
			r2.Model = alt
			if res, err = e.RustAI.GenerateImage(ctx, apiKey, r2, nil); err == nil {
				used = alt
			}
		}
	}
	if err != nil {
		return nil, used, 0, err
	}
	if !isConcreteModel(used) && res.Model != "" {
		used = res.Model
	}
	return e.persistGeneratedImages(ctx, userID, projectID, res), used, res.BillableUSD(), nil
}

func (e *Engine) toolDetailPage(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	brief := firstNonEmpty(strArg(args, "prompt"), strArg(args, "brief"))
	refs := e.resolveRefList(req, args["reference_images"])
	if r, ok := e.firstRefArg(req, args, "reference_image", "image"); ok {
		refs = appendUniqueRef(refs, r)
	}
	if len(refs) == 0 && req.Source != "node" && req.Surface == "board" {
		for _, r := range req.generationRefs() {
			refs = appendUniqueRef(refs, resolvedRef{URL: firstNonEmpty(r.URL, r.RemoteURL), Remote: r.RemoteURL, ID: r.ID})
		}
	}
	if brief == "" && len(refs) == 0 {
		return nil, errors.New("请填写商品信息与卖点，或连接商品图")
	}
	brief = withBrandTone(brief, args)
	n := clampInt(intArg(args, "screens", 5), 3, 8)
	kind := strArg(args, "kind")
	if _, ok := detailKinds[kind]; !ok {
		kind = "product"
	}
	platformKey := strArg(args, "platform")
	platform, ok := detailPlatforms[platformKey]
	if !ok {
		platformKey, platform = "taobao", detailPlatforms["taobao"]
	}
	language := strArg(args, "language")
	if language == "" || language == "auto" {
		language = platform.lang
	} else if language == "中文" || strings.EqualFold(language, "zh") {
		language = "简体中文"
	}
	textStyle := strArg(args, "text_style")
	model := pickModel(strArg(args, "model"), req.Preferences.ImageModel, e.Cfg.RustAIImageModel, "image/default")
	mkey := e.modelKey(model)
	aspect := clampAspect(firstNonEmpty(strArg(args, "aspect_ratio"), "3:4"), mkey)
	resolution := clampImageResolution(normImageResolution(firstNonEmpty(resolutionArg(args), req.Preferences.Resolution)), mkey)
	if limit := e.maxRefsFor(model); len(refs) > limit {
		refs = refs[:limit]
	}
	mock := e.isMock(apiKey)
	planOnly := boolArg(args, "plan_only", false)
	textModel := pickModel(strArg(args, "text_model"), req.Preferences.TextModel, req.Preferences.AgentModel, e.Cfg.RustAITextModel, "auto")
	if len(refs) > 0 {
		textModel = pickModel(strArg(args, "text_model"), req.Preferences.VisionModel, e.Cfg.RustAIVisionModel, "vision/default")
	}

	// Reuse an edited or approved cached plan while inputs are unchanged.
	// Respect panels added or removed in the cached plan. Only image generation is billed again.
	key := detailPlanKey(brief, kind, platformKey, language, n, refs)
	var cost float64
	plan, cached := detailPlanFrom(args["plan"], detailMaxScreens)
	cached = cached && strArg(args, "plan_key") == key
	switch {
	case cached:
	case mock:
		plan = mockDetailPlan(kind, brief, n)
	default:
		stream.ToolCallProgress(tcID, "正在规划详情页…", 6)
		var images []string
		if len(refs) > 0 {
			for _, r := range refs[:min(3, len(refs))] {
				if u, err := e.visionImage(r, 768); err == nil {
					images = append(images, u)
				}
			}
		}
		user := fmt.Sprintf("商品信息 / 卖点：%s\n屏数：%d（正好 %d 屏）\n品类重点：%s\n平台：%s — %s\n文案语言：%s",
			firstNonEmpty(brief, "（见商品图）"), n, n, detailKinds[kind], platform.label, platform.notes, language)
		if len(images) > 0 {
			user += "\n附上的图片是商品参考图。"
		}
		var err error
		plan, cost, err = e.planDetailPage(ctx, apiKey, textModel, user, images)
		if err != nil {
			return nil, err
		}
	}

	planList := make([]map[string]any, len(plan.Screens))
	for i, sc := range plan.Screens {
		planList[i] = map[string]any{"index": i + 1, "role": sc.Role, "role_label": detailRoleLabel(sc.Role, i), "headline": sc.Headline, "copy": sc.Copy, "visual": sc.Visual}
	}
	if planOnly {
		// For approval, return the editable plan first. Resume with the cached plan and plan_key after confirmation.
		result := planOnlyResult("detail_page", plan, key, cost, fmt.Sprintf("已规划 %d 屏文案，确认后出图", len(plan.Screens)), plan.planText())
		result["title"] = firstNonEmpty(plan.Title, "详情页")
		result["screens"] = planList
		result["detail_kind"], result["platform"], result["language"] = kind, platformKey, language
		result["model"], result["model_label"] = textModel, e.RustAI.ModelLabel(textModel)
		result["prompt"], result["user_prompt"], result["source_ids"] = brief, brief, nonNilStrings(refIDs(refs))
		if cached {
			result["reused"] = true
		}
		return result, nil
	}

	var refImgs []string
	if !mock {
		for _, r := range refs {
			in, err := e.engineImage(r)
			if err != nil {
				return nil, fmt.Errorf("读取商品图失败：%w", err)
			}
			refImgs = append(refImgs, in)
		}
	}
	// Preserve the product by default. Use explicit reference roles for people, styles and other inputs.
	preamble := refRolePreamble(req, refs, 0)
	if preamble == "" && len(refs) > 0 {
		nums := make([]int, len(refs))
		for i := range nums {
			nums[i] = i + 1
		}
		preamble = imageNumbers(nums) + " show the product: reproduce its exact shape, proportions, materials, colours, logos and printed text on every screen.\n"
		if len(refs) == 1 {
			preamble = "Image 1 is the product reference: reproduce its exact shape, proportions, materials, colours, logos and printed text on every screen.\n"
		}
	}

	total := len(plan.Screens)
	stream.ToolCallProgress(tcID, fmt.Sprintf("正在生成 %d 屏详情页…", total), 15)
	type shot struct {
		img   persistedImage
		model string
		cost  float64
		err   error
		ok    bool
	}
	shots := make([]shot, total)
	sem := make(chan struct{}, 3)
	var wg sync.WaitGroup
	var mu sync.Mutex
	done := 0
	for i, s := range plan.Screens {
		wg.Add(1)
		go func(i int, s detailScreen) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			defer func() {
				mu.Lock()
				done++
				stream.ToolCallProgress(tcID, fmt.Sprintf("详情页 %d/%d", done, total), 15+80*done/total)
				mu.Unlock()
			}()
			if mock {
				productURL := ""
				if len(refs) > 0 {
					productURL = refs[0].URL
				}
				if p := e.saveMockScreen(ctx, userID, req.ProjectID.Int64(), productURL, aspect, i); p.Local != "" {
					shots[i] = shot{img: p, model: "mock-preview", ok: true}
				}
				return
			}
			prompt := fmt.Sprintf("%sE-commerce product detail page for %s, screen %d of %d — %s. %s", preamble, platform.label, i+1, total, detailRoleEN(s.Role), s.Visual)
			if plan.Product != "" {
				prompt += "\nProduct (identical on every screen): " + plan.Product
			}
			if plan.Look != "" {
				prompt += "\nShared visual system: " + plan.Look
			}
			prompt += "\nLayout: " + platform.layout + ". Leave a clean area for the text block. Polished commercial retail design, photorealistic product, no watermark, no borders, no app UI."
			prompt += textBlockSuffix(s.Headline, s.Copy, textStyle)
			imgs, used, c, err := e.generateScreen(ctx, userID, req.ProjectID.Int64(), apiKey, rustai.ImageRequest{
				Model: model, Prompt: prompt, AspectRatio: aspect, Resolution: resolution, N: 1,
				Async: e.Cfg.RustAIImageAsync, ReferenceImages: refImgs,
			})
			shots[i] = shot{model: used, cost: c, err: err}
			if err == nil && len(imgs) > 0 {
				shots[i].img, shots[i].ok = imgs[0], true
			}
		}(i, s)
	}
	wg.Wait()

	var imgs []persistedImage
	var screens []map[string]any
	usedModel := model
	var firstErr error
	for i, s := range shots {
		cost += s.cost
		if !s.ok {
			if firstErr == nil && s.err != nil {
				firstErr = s.err
			}
			continue
		}
		if s.model != "" {
			usedModel = s.model
		}
		sc := plan.Screens[i]
		imgs = append(imgs, s.img)
		screens = append(screens, map[string]any{
			"index": i + 1, "role": sc.Role, "role_label": detailRoleLabel(sc.Role, i), "title": detailRoleLabel(sc.Role, i),
			"headline": sc.Headline, "copy": sc.Copy, "visual": sc.Visual,
		})
	}
	if len(imgs) == 0 {
		if firstErr != nil {
			return nil, firstErr
		}
		return nil, errors.New("详情页各屏全部生成失败，请稍后重试")
	}
	text := plan.planText()
	result := e.imageResult("detail_page", imgs, brief, brief, usedModel, aspect, resolution, cost, refIDs(refs))
	result["title"] = firstNonEmpty(plan.Title, "详情页")
	result["screens"] = screens
	result["plan"] = planList
	result["plan_text"] = text
	result["text"] = text
	result["product_spec"] = plan.Product
	result["look"] = plan.Look
	result["detail_kind"], result["platform"], result["language"] = kind, platformKey, language
	if textStyle != "" {
		result["text_style"] = textStyle
	}
	if !mock {
		// Cache the plan across font changes and retries. Replan for new selling points, panel counts, channels or products.
		if raw, err := json.Marshal(plan); err == nil {
			result["cache"] = map[string]any{"plan": string(raw), "plan_key": key}
		}
	}
	if len(imgs) < total {
		result["summary"] = fmt.Sprintf("%d 屏里有 %d 屏生成失败", total, total-len(imgs))
	} else if cached {
		result["summary"] = "复用了节点里保存的详情页规划"
	}
	return result, nil
}

// planOnlyResult is the result of a plan_only run (detail_page / compose_document):
// the plan as an object (to show / edit) plus the cache the next run reuses as-is.
func planOnlyResult(op string, plan any, key string, cost float64, summary, text string) map[string]any {
	raw, _ := json.Marshal(plan)
	var obj map[string]any
	_ = json.Unmarshal(raw, &obj)
	return map[string]any{
		"kind": "plan", "op": op, "plan": obj,
		"cache":    map[string]any{"plan": string(raw), "plan_key": key},
		"cost_usd": cost, "summary": summary, "text": text,
	}
}

// withBrandTone appends brand_tone to adjust the voice of the brief while keeping facts intact.
func withBrandTone(brief string, args map[string]any) string {
	tone := strings.TrimSpace(strArg(args, "brand_tone"))
	if tone == "" {
		return brief
	}
	if r := []rune(tone); len(r) > 300 {
		tone = string(r[:300])
	}
	return strings.TrimSpace(brief + "\n\n品牌文案语气（只影响措辞和口吻，不要编造事实）：" + tone)
}
