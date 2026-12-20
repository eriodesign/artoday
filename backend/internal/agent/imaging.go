package agent

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Nano Banana supports 14 aspect ratios, up to 14 references and precise text rendering.
// Build prompts from reference roles, lighting, camera and motion presets.

var bananaAspects = []string{"1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "1:4", "4:1", "1:8", "8:1"}

// modelKey returns "code id" in lower case for capability checks of an image
// model; "auto" / "image/default" resolve to the engine's default image model.
func (e *Engine) modelKey(model string) string {
	low := strings.ToLower(strings.TrimSpace(model))
	alias := low == "" || low == "auto" || low == "default" || strings.HasSuffix(low, "/default")
	for _, m := range e.RustAI.CachedModels() {
		if m.Code == model || m.ID == model || (alias && m.IsDefault && m.Modality == "image") {
			return strings.ToLower(m.Code + " " + m.ID)
		}
	}
	return low
}

// clampAspect maps a ratio the model does not accept to the nearest one it does.
func clampAspect(aspect, key string) string {
	list := aspectsFor(key)
	for _, a := range list {
		if a == aspect {
			return aspect
		}
	}
	w, h := aspectParts(aspect)
	if n := nearestAspectIn(int(w*1000), int(h*1000), list); n != "" {
		return n
	}
	return aspect
}

func isBananaKey(key string) bool {
	return strings.Contains(key, "nano-banana") || strings.Contains(key, "gemini")
}

// aspectsFor lists the aspect ratios an image model accepts; unknown models get the common set.
func aspectsFor(key string) []string {
	if isBananaKey(key) {
		return bananaAspects
	}
	return supportedAspects
}

// clampImageResolution keeps a requested tier within what the model line can render.
func clampImageResolution(res, key string) string {
	rank := map[string]int{"1K": 1, "2K": 2, "4K": 4, "8K": 8}
	top := "4K"
	switch {
	case strings.Contains(key, "nano-banana-2-lite"):
		top = "1K"
	case strings.Contains(key, "seedream"), strings.Contains(key, "grok-imagine-image"):
		top = "2K"
	case strings.Contains(key, "wavespeed") && strings.Contains(key, "nano-banana-3"):
		top = "8K"
	}
	if rank[res] > rank[top] {
		return top
	}
	return res
}

// maxRefsFor is the reference-image limit of a model (catalog value, 16 when unknown).
func (e *Engine) maxRefsFor(model string) int {
	for _, m := range e.RustAI.CachedModels() {
		if (m.Code == model || m.ID == model) && m.MaxRefs > 0 {
			return m.MaxRefs
		}
	}
	return 16
}

// canvasLayoutPrompt applies only to an untyped single reference on the board.
// Keep the user's own words separately so a retry never stacks these rules.
func canvasLayoutPrompt(instruction, aspect, target string) string {
	var scope string
	switch target {
	case "cover":
		scope = "只交付单页封面平面原稿。整张画布就是印在封面上的二维图文，正视展开，四边满版。\n" +
			"先在图 1 内确定用户指定的那一本；未指定具体对象时取最靠前、正面最完整的一本。只以该书封面四角以内的印刷内容为版式依据，校正透视、补齐遮挡。" +
			"排除手、桌面、背后的书、页边厚度、装订阴影、拍摄背景、外部分类标签和促销横幅。禁止实物样机、成摞展示、透视倾斜或画中画。\n" +
			"逐一对齐原设计的色块、色带、标题框和插图，保留各自的相对坐标、轮廓、占比、上下层次与间距。不同文字框分别原位排字，不合并成居中的大标题。" +
			"插图保持原造型、朝向和姿态，不添加无关道具。仅替换要求变更的文字，其他可辨认的印刷文字按原文保留，不自行添加口号、品牌或表格。"
		if strings.Contains(instruction, "英语") {
			scope += "中文教学用书中的“英语”默认是科目名。将原科目栏文字原位替换为“英语”，保留其他标题及副标题的原语言，除非用户明确要求翻译或指定其他印字。"
		}
	case "artwork":
		scope = "只输出图 1 中用户所指的平面图案本身。校正透视、褶皱和遮挡，保持其轮廓、内部排版、配色与细节。去掉承载图案的商品、其他物体、场景和外部广告。"
	default:
		scope = "以图 1 的完整画面为构图母版。保留主体数量、拍摄视角、前后遮挡和背景。按原位置复现色块分区、文字层级和插图大小，避免把局部图案放大为全图主角。"
	}
	return scope + "\n输出画幅 " + aspect + "，比例变化时先延展背景与留白，不拉伸主体或裁掉文字。按下方要求修改，明确指定的改动优先。如要求添加填写栏，放在留白区，不代填。不要把指令印在图上。\n" + instruction
}

// refRolePreamble explains to the image model what each reference is for, using
// the user-assigned person, product, scene or style roles of mentioned references.
// offset is the number of images sent before these refs (edit: image 1 is the source).
// Character refs of the same identity group (a talent's views) become one line that
// names the views and adds the talent's identity description from the database.
func refRolePreamble(req *StreamRequest, refs []resolvedRef, offset int) string {
	var lines []string
	type group struct {
		nums     []int
		views    []string
		identity string
	}
	groups := map[string]*group{}
	for i, r := range refs {
		ref := req.refByID(r.ID)
		if ref == nil {
			continue
		}
		n := i + 1 + offset
		if ref.Role == "character" && ref.Group != "" {
			g := groups[ref.Group]
			if g == nil {
				g = &group{identity: ref.identity}
				groups[ref.Group] = g
				lines = append(lines, "\x00"+ref.Group) // Keep a placeholder at the first occurrence.
			}
			g.nums = append(g.nums, n)
			if v := viewLabel(ref.View); v != "" {
				g.views = append(g.views, v)
			}
			continue
		}
		switch ref.Role {
		case "character":
			lines = append(lines, fmt.Sprintf("Image %d is a character reference: keep this person's face, hairstyle, body type and identity exactly the same.", n))
		case "product":
			lines = append(lines, fmt.Sprintf("Image %d is a product/object reference: reproduce its shape, proportions, materials, colours, logos and printed text exactly.", n))
		case "scene":
			lines = append(lines, fmt.Sprintf("Image %d is the scene reference: use this environment, set and lighting.", n))
		case "style":
			lines = append(lines, fmt.Sprintf("Image %d is a style reference: match its colour palette, lighting and rendering style, but do not copy its content.", n))
		}
	}
	for i, l := range lines {
		if key, ok := strings.CutPrefix(l, "\x00"); ok {
			g := groups[key]
			lines[i] = identityLine(imageNumbers(g.nums), len(g.nums), g.views, g.identity)
		}
	}
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, " ") + "\n"
}

// videoIdentityPreamble keeps one identity across frames when the video request
// carries person references (character role / a talent's views).
func videoIdentityPreamble(req *StreamRequest, refs []resolvedRef) string {
	identity := ""
	var charNums, otherNums []int
	for i, r := range refs {
		ref := req.refByID(r.ID)
		if ref != nil && (ref.Role == "character" || ref.TalentID > 0) {
			charNums = append(charNums, i+1)
			if identity == "" {
				identity = strings.TrimSpace(ref.identity)
			}
		} else {
			otherNums = append(otherNums, i+1)
		}
	}
	if len(charNums) == 0 {
		return ""
	}
	// Character-only reference pack (e.g. storyboard/character I2V): preserve existing behavior.
	if len(otherNums) == 0 {
		s := "The reference images show one person from several angles; keep this exact face, body and outfit consistent in every frame; the hair stays as in the first frame."
		if identity != "" {
			s += " Person: " + identity
		}
		return s + " "
	}
	// Mixed product + character references (e.g. viral product video cloning): explicitly
	// separate product ground-truth images from the talent/presenter identity pack.
	prodLabel := imageNumbers(otherNums)
	prodVerb := "shows"
	if len(otherNums) > 1 {
		prodVerb = "show"
	}
	charLabel := imageNumbers(charNums)
	charVerb := "shows"
	if len(charNums) > 1 {
		charVerb = "show"
	}
	s := fmt.Sprintf("%s %s the exact product to showcase (preserve its exact shape, colors, packaging, texture and details). %s %s the SAME presenter/character; keep this exact face, facial features, skin tone, body proportions and identity consistent in every frame.",
		prodLabel, prodVerb, charLabel, charVerb)
	if identity != "" {
		s += " Presenter: " + strings.TrimSuffix(identity, ".") + "."
	}
	return s + " "
}

// videoRefLimit: how many reference images a video model takes (0 = none, per catalog).
func (e *Engine) videoRefLimit(model string) int {
	for _, m := range e.RustAI.CachedModels() {
		if m.Code == model || m.ID == model {
			return m.MaxRefs
		}
	}
	return 16
}

var viewLabels = map[string]string{
	"front": "front", "3q_left": "three-quarter left", "3q_right": "three-quarter right", "profile_left": "left profile",
	"profile_right": "right profile", "back": "back", "full_body": "full body", "face_closeup": "face close-up", "smile": "smiling",
	"source_photo": "photo",
}

func viewLabel(v string) string { return viewLabels[v] }

// imageNumbers renders "Image 3" / "Images 3 and 4" / "Images 3, 4 and 5".
func imageNumbers(nums []int) string {
	parts := make([]string, len(nums))
	for i, n := range nums {
		parts[i] = strconv.Itoa(n)
	}
	switch len(parts) {
	case 0:
		return ""
	case 1:
		return "Image " + parts[0]
	}
	return "Images " + strings.Join(parts[:len(parts)-1], ", ") + " and " + parts[len(parts)-1]
}

// identityLine is the instruction for one person's identity pack. Hair and
// clothing in the references are explicitly ignored: for wigs / apparel the
// product comes from elsewhere and must not be copied from the model's photos.
func identityLine(subject string, count int, views []string, identity string) string {
	verb := "shows the"
	if count > 1 {
		verb = "show the SAME"
	}
	var b strings.Builder
	b.WriteString(subject + " " + verb + " person")
	if len(views) > 0 {
		b.WriteString(" (" + strings.Join(views, ", ") + ")")
	}
	b.WriteString(". Keep this person's face, facial features, skin tone, body type and identity exactly the same; ignore the hair and clothing in these references.")
	if s := strings.TrimSpace(identity); s != "" {
		b.WriteString(" Person: " + s)
		if !strings.HasSuffix(s, ".") {
			b.WriteString(".")
		}
	}
	return b.String()
}

// textStyles maps text_style to type presets. Leave the prompt intact for missing or unknown styles.
var textStyles = map[string]string{
	"modern_sans":   "clean, bold modern sans-serif (geometric grotesque / Chinese 黑体), crisp, highly legible e-commerce headline typography",
	"luxury_serif":  "elegant light high-contrast serif (Didone style / Chinese 宋体) with generous letter-spacing, refined understated luxury",
	"humanist_kai":  "warm humanist Chinese Kai (楷体) regular-script letterforms with soft calligraphic strokes, paired with a gentle humanist serif for Latin",
	"heavy_display": "ultra-heavy condensed display sans, oversized and punchy poster headline with tight spacing and strong contrast",
	"logo":          "bespoke wordmark lettering like a brand logo: custom letterforms, consistent stroke, carefully balanced kerning, iconic and minimal",
	"rounded":       "friendly rounded sans-serif (Chinese 圆体) with soft round stroke ends, approachable and cute",
	"brush":         "expressive Chinese brush calligraphy (毛笔楷书 / 行楷) with ink texture, dry-brush edges and dynamic strokes",
	"jp_mincho":     "Japanese decorative Mincho serif (明朝体) with thin horizontals, triangular serifs and a refined Japanese editorial magazine feel",
}

// textStyleHint is the typography description of a text_style preset ("" = unset / unknown).
func textStyleHint(style string) string {
	return textStyles[strings.TrimSpace(style)]
}

// textRenderSuffix asks for exact typography (Nano Banana renders text reliably),
// optionally in a text_style preset. Without text it only carries the style
// (for text already quoted in the prompt).
func textRenderSuffix(text, style string) string {
	text = strings.TrimSpace(text)
	hint := textStyleHint(style)
	if text == "" {
		if hint == "" {
			return ""
		}
		return "\nTypography for any text in the image: " + hint + "."
	}
	s := fmt.Sprintf("\nRender this text in the image exactly as written, character by character, with clean professional typography that fits the design: \"%s\"", text)
	if hint != "" {
		s += "\nTypography: " + hint + "."
	}
	return s
}

// textBlockSuffix preserves the headline and smaller supporting copy on each panel.
func textBlockSuffix(headline, body, style string) string {
	headline, body = strings.TrimSpace(headline), strings.TrimSpace(body)
	if headline == "" || body == "" {
		return textRenderSuffix(firstNonEmpty(headline, body), style)
	}
	s := fmt.Sprintf("\nRender this text in the image exactly as written, character by character (Chinese characters, numbers and punctuation included), with clean professional typography that fits the design: "+
		"the headline \"%s\" large and prominent, and the supporting copy \"%s\" smaller, in a clear hierarchy. No other text.", headline, body)
	if hint := textStyleHint(style); hint != "" {
		s += "\nTypography: " + hint + "."
	}
	return s
}

type textEdit struct{ from, to string }

func textEdits(v any) []textEdit {
	arr, _ := v.([]any)
	var out []textEdit
	for _, it := range arr {
		m, _ := it.(map[string]any)
		from := strings.TrimSpace(fmt.Sprint(m["from"]))
		to := strings.TrimSpace(fmt.Sprint(m["to"]))
		if m == nil || from == "" || from == "<nil>" || from == to {
			continue
		}
		if to == "<nil>" {
			to = ""
		}
		out = append(out, textEdit{from, to})
	}
	return out
}

// retextPrompt builds an edit request for replacing or translating text.
func retextPrompt(args map[string]any, instruction string) (string, error) {
	edits := textEdits(args["text_edits"])
	lang := strArg(args, "translate_to")
	if len(edits) == 0 && lang == "" && strings.TrimSpace(instruction) == "" {
		return "", fmt.Errorf("请填写要替换的文字，或选择翻译语言")
	}
	var b strings.Builder
	b.WriteString("Edit only the text/typography in this image. ")
	if lang != "" {
		b.WriteString(fmt.Sprintf("Translate every piece of visible text into %s with natural, idiomatic wording (keep brand names). ", lang))
	}
	for _, ed := range edits {
		if ed.to == "" {
			b.WriteString(fmt.Sprintf("Remove the text \"%s\" and restore the background behind it. ", ed.from))
		} else {
			b.WriteString(fmt.Sprintf("Replace the text \"%s\" with \"%s\". ", ed.from, ed.to))
		}
	}
	b.WriteString("Render every new string exactly as given, character by character (Chinese characters, numbers and punctuation included). ")
	if hint := textStyleHint(strArg(args, "text_style")); hint != "" {
		b.WriteString("Set the new text in this typography: " + hint + "; keep each text's size, colour, perspective, alignment and position; only adjust spacing if the new text is longer. ")
	} else {
		b.WriteString("Keep each text's font style, weight, size, colour, effects, perspective, alignment and position; only adjust spacing if the new text is longer. ")
	}
	b.WriteString("Keep everything else in the image pixel-identical.")
	if s := strings.TrimSpace(instruction); s != "" {
		b.WriteString(" " + s)
	}
	return b.String(), nil
}

var cameraAngles = map[string]string{
	"front":         "straight-on eye-level front view",
	"three_quarter": "three-quarter view from about 45 degrees",
	"side":          "clean side profile view",
	"high":          "high-angle shot looking down",
	"low":           "low-angle hero shot looking up",
	"top":           "top-down bird's-eye / flat-lay view",
	"closeup":       "tight close-up on the subject",
	"wide":          "wide shot revealing more of the environment",
}

var lightings = map[string]string{
	"softbox":   "soft diffused studio softbox lighting",
	"window":    "natural soft window light from the side",
	"golden":    "warm golden-hour sunlight with long soft shadows",
	"backlight": "strong backlight with a glowing rim light",
	"dramatic":  "dramatic low-key side lighting with deep shadows",
	"overcast":  "even, soft overcast daylight",
	"neon":      "night city neon lights in teal and warm amber with reflections",
}

var focuses = map[string]string{
	"shallow": "shallow depth of field with creamy background bokeh (f/1.8)",
	"deep":    "everything in crisp focus (f/11)",
	"macro":   "macro detail shot with fine texture",
}

var colorGrades = map[string]string{
	"clean": "clean, bright commercial colour grade",
	"film":  "analog film look with fine grain and soft warm tones",
	"muted": "muted, desaturated premium grey tones",
	"warm":  "warm cosy tones",
	"cool":  "cool, crisp tones",
	"bw":    "high-contrast black and white",
}

func preset(table map[string]string, v string) string {
	v = strings.TrimSpace(v)
	if v == "" || v == "auto" {
		return ""
	}
	if p, ok := table[v]; ok {
		return p
	}
	return v
}

// cameraPrompt changes the angle, light, focus or grading while keeping the subject.
func cameraPrompt(args map[string]any, instruction string) string {
	var parts []string
	if p := preset(cameraAngles, strArg(args, "camera_angle")); p != "" {
		parts = append(parts, "camera angle: "+p)
	}
	if p := preset(lightings, strArg(args, "lighting")); p != "" {
		parts = append(parts, "lighting: "+p)
	}
	if p := preset(focuses, strArg(args, "focus")); p != "" {
		parts = append(parts, "focus: "+p)
	}
	if p := preset(colorGrades, strArg(args, "color_grade")); p != "" {
		parts = append(parts, "colour grade: "+p)
	}
	instruction = strings.TrimSpace(instruction)
	if len(parts) == 0 && instruction == "" {
		parts = append(parts, "lighting: "+lightings["softbox"])
	}
	p := "Re-photograph this exact scene as a professional photographer"
	if len(parts) > 0 {
		p += ", changing only the " + strings.Join(parts, "; ")
	}
	p += ". Keep the subject's identity, face, outfit, product design, printed text and every detail unchanged; photorealistic."
	if instruction != "" {
		p += " " + instruction
	}
	return p
}

// cutoutPrompt isolates the subject on a flat chroma backdrop; storage.KeyToCutout then removes it.
func cutoutPrompt(screen, subject, instruction string) string {
	hex := "#00FF00 green"
	if screen == "blue" {
		hex = "#0000FF blue"
	}
	what := "the main subject"
	if s := strings.TrimSpace(subject); s != "" {
		what = s
	}
	p := fmt.Sprintf("Keep ONLY %s exactly as it appears in this image — same pose, size, position in the frame, details and colours — "+
		"and replace everything else (background, text, other objects) with a perfectly flat, uniform pure %s chroma-key backdrop. "+
		"No shadows, no gradient, no reflections and no colour spill on the subject; crisp natural edges, keep fine hair strands.", what, hex)
	if s := strings.TrimSpace(instruction); s != "" {
		p += " " + s
	}
	return p
}

// screenBackdrop asks for a flat chroma-key background the result is keyed out of afterwards.
func screenBackdrop(screen string) string {
	hex := "#00FF00 纯绿色"
	if screen == "blue" {
		hex = "#0000FF 纯蓝色"
	}
	return "底色必须是完全均匀的 " + hex + " 抠图幕布：不是浅色，没有渐变、阴影、投影和纹理；主体和描边里都不要用这种颜色。"
}

var videoCameraMoves = map[string]string{
	"static":     "locked-off static camera",
	"push_in":    "slow push-in towards the subject",
	"pull_out":   "slow pull-out revealing the scene",
	"pan":        "smooth horizontal pan",
	"orbit":      "smooth orbit around the subject",
	"crane":      "rising crane shot",
	"tracking":   "tracking shot following the subject",
	"handheld":   "subtle handheld documentary movement",
	"dolly_zoom": "dolly zoom (vertigo effect)",
	"aerial":     "sweeping aerial drone shot",
}

var motionLevels = map[string]string{
	"subtle": "subtle, gentle motion",
	"medium": "natural, moderate motion",
	"strong": "dynamic, energetic motion",
}

// videoMotionSuffix adds camera movement and action intensity to a video prompt.
func videoMotionSuffix(args map[string]any) string {
	var parts []string
	if p := preset(videoCameraMoves, strArg(args, "camera")); p != "" {
		parts = append(parts, "Camera: "+p+".")
	}
	if p := preset(motionLevels, strArg(args, "motion")); p != "" {
		parts = append(parts, "Motion: "+p+".")
	}
	if len(parts) == 0 {
		return ""
	}
	return " " + strings.Join(parts, " ")
}

// editLines uses the catalog's edit priority for local edits when no model is specified.
func editLines(models []rustai.ModelInfo) []string {
	return rustai.RoleCodes(models, "edit", "image")
}

// lineCooldown lowers a route's priority for ten minutes after a retryable failure
// so subsequent edits avoid known outages or exhausted quotas.
var lineCooldown sync.Map // model code → time.Time

const lineCooldownFor = 10 * time.Minute

// siblingLine returns the same model on another route (same catalog family).
// Used to fall back on line errors.
func (e *Engine) siblingLine(code string) string {
	models := e.RustAI.CachedModels()
	if len(models) == 0 {
		// Try the legacy alternative while the catalog loads at startup.
		if alt := rustai.LegacySibling(code); alt != "" && !lineDown(alt) {
			return alt
		}
		return ""
	}
	for _, alt := range rustai.Siblings(models, code) {
		if !lineDown(alt) {
			return alt
		}
	}
	return ""
}

func lineDown(code string) bool {
	t, ok := lineCooldown.Load(code)
	return ok && time.Now().Before(t.(time.Time))
}

// liveEditLines is editLines without the lines cooling down after a failure.
func liveEditLines(models []rustai.ModelInfo) []string {
	lines := editLines(models)
	out := make([]string, 0, len(lines))
	for _, c := range lines {
		if !lineDown(c) {
			out = append(out, c)
		}
	}
	return out
}

// Use the same automatic route for generation and editing. A concrete selection always wins.
func (e *Engine) editModel(req *StreamRequest, args map[string]any) string {
	var preferred string
	if !e.RustAI.HasImagePolicy() {
		preferred = e.firstAvailable(liveEditLines(e.RustAI.CachedModels()), "image")
	}
	return pickModel(strArg(args, "model"), req.Preferences.ImageModel, preferred, e.cfgModel("image"), "image/default")
}

// nextEditLine is an edit line not tried yet in this call (in editLines order).
func (e *Engine) nextEditLine(tried map[string]bool) string {
	for _, c := range liveEditLines(e.RustAI.CachedModels()) {
		if !tried[c] && e.firstAvailable([]string{c}, "image") != "" {
			return c
		}
	}
	return ""
}

// aspectMismatch reports whether an output's shape is far from the requested
// ratio — the tell-tale of an edit request answered as plain text-to-image
// (reference image ignored).
func aspectMismatch(img persistedImage, aspect string) bool {
	if img.W <= 0 || img.H <= 0 || aspect == "" {
		return false
	}
	aw, ah := aspectParts(aspect)
	return math.Abs(math.Log((float64(img.W)/float64(img.H))/(aw/ah))) > 0.08
}

// errRefDropped indicates that the result is unrelated to the supplied image.
var errRefDropped = errors.New("图像引擎这次没有用上原图（返回的是无关的新图），已自动换线路重试仍不行，结果没有放到画布上；请稍后再试，或在模型里换一个")

// generateEdit runs an edit (reference images present), persists the result and
// verifies the reference was honoured; on a dropped reference it retries once on
// another edit line. Returns the images, the model that produced them and cost.
func (e *Engine) generateEdit(ctx context.Context, userID, projectID int64, apiKey string, req rustai.ImageRequest, onProgress func(string)) ([]persistedImage, string, float64, error) {
	return e.generateEditChecked(ctx, userID, projectID, apiKey, req, onProgress, nil)
}

// generateEditChecked is generateEdit with an extra validator: when it rejects
// the output (e.g. the result has nothing in common with the source — the
// reference was dropped) the call is retried once, preferably on another line.
func (e *Engine) generateEditChecked(ctx context.Context, userID, projectID int64, apiKey string, req rustai.ImageRequest, onProgress func(string), valid func([]byte) bool) ([]persistedImage, string, float64, error) {
	return e.generateFramedEdit(ctx, userID, projectID, apiKey, req, onProgress, valid, storage.EditFrame{}, false)
}

func (e *Engine) generateFramedEdit(ctx context.Context, userID, projectID int64, apiKey string, req rustai.ImageRequest, onProgress func(string), valid func([]byte) bool, frame storage.EditFrame, singleBillable bool) ([]persistedImage, string, float64, error) {
	var cost float64
	tried := map[string]bool{}
	var lastErr error = errRefDropped
	// Try at most three times. After receiving an image, retry automatically only when the charge is explicitly zero.
	for attempt := 0; attempt < 3; attempt++ {
		tried[req.Model] = true
		res, err := e.RustAI.GenerateImage(ctx, apiKey, req, onProgress)
		if err != nil {
			if e.RustAI.HasImagePolicy() || ctx.Value(plannedMedia{}) != nil {
				return nil, req.Model, cost, err
			}
			if rustai.Retryable(err) {
				lineCooldown.Store(req.Model, time.Now().Add(lineCooldownFor))
			}
			if next := e.nextEditLine(tried); next != "" && rustai.Retryable(err) {
				log.Printf("[agent] %s failed (%v), retrying on %s", req.Model, err, next)
				req.Model = next
				lastErr = err
				if onProgress != nil {
					onProgress("这条模型线路暂时不可用，正在换线路重试…")
				}
				continue
			}
			return nil, req.Model, cost, err
		}
		cost += res.BillableUSD()
		model := req.Model
		if !isConcreteModel(req.Model) && res.Model != "" {
			model = res.Model
		}
		if frame.Output.X > 0 {
			imgs, frameErr := e.framedShot(ctx, userID, projectID, res, frame, req.AspectRatio, valid)
			if !errors.Is(frameErr, errRefDropped) {
				return imgs, model, cost, frameErr
			}
		} else {
			imgs := e.persistGeneratedImages(ctx, userID, projectID, res)
			if len(imgs) == 0 {
				return nil, model, cost, errors.New("图像编辑未返回结果")
			}
			// For Google outputs with C2PA provenance, check for inputTo ingredients as evidence of reference use.
			// Otherwise compare aspect ratios and structural similarity.
			if len(req.ReferenceImages) == 0 {
				return imgs, model, cost, nil
			}
			raw, width, height, dropped := e.Storage.InspectEdit(imgs[0].Local)
			if width > 0 && height > 0 {
				imgs[0].W, imgs[0].H = width, height
			}
			if !dropped && !aspectMismatch(imgs[0], req.AspectRatio) && (valid == nil || raw == nil || valid(raw)) {
				return imgs, model, cost, nil
			}
			log.Printf("[agent] %s ignored the reference (got %dx%d for %s, provenance-without-input=%v)", req.Model, imgs[0].W, imgs[0].H, req.AspectRatio, dropped)
		}
		lastErr = errRefDropped
		// Apps reserve one image per node. A missing settlement is not free.
		if e.RustAI.HasImagePolicy() || (singleBillable && !res.ConfirmedFree()) {
			return nil, model, cost, errors.New("生成结果未通过参考图或画幅校验，已停止自动重试。请检查素材或更换模型。")
		}
		if ctx.Value(plannedMedia{}) != nil {
			return nil, model, cost, lastErr
		}
		if next := e.nextEditLine(tried); next != "" {
			req.Model = next
		}
		if onProgress != nil {
			onProgress("模型没有用上原图，正在重试…")
		}
	}
	if !errors.Is(lastErr, errRefDropped) {
		return nil, req.Model, cost, lastErr
	}
	return nil, req.Model, cost, errRefDropped
}

// relatedTo returns a validator rejecting outputs whose overall structure has
// nothing in common with the source (an in-place edit answered as a brand-new
// picture). The bar is low on purpose: real edits (new background, recolour)
// keep the subject in place and score well above it.
func (e *Engine) relatedTo(srcURL string) func([]byte) bool {
	return func(output []byte) bool {
		score, err := e.Storage.AlignmentWithOutput(srcURL, output)
		return err != nil || score >= 0.15
	}
}
