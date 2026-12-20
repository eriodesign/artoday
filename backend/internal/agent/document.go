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
	"math"
	"strconv"
	"strings"
	"sync"

	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"

	xdraw "golang.org/x/image/draw"
)

// compose_document plans a presentation or document in one call. Use vision for up to three product or brand thumbnails.
// Keep the title, palette, page layouts, key points, notes and paragraphs editable.
// Generate one text-free illustration per selected section, up to three at a time. Keep text in items.
// An image failure affects only its page. Save cache.plan so retries pay only for illustrations.

type docSlide struct {
	Layout      string   `json:"layout"`
	Title       string   `json:"title"`
	Subtitle    string   `json:"subtitle,omitempty"`
	Bullets     []string `json:"bullets,omitempty"`
	Notes       string   `json:"notes,omitempty"`
	ImagePrompt string   `json:"image_prompt,omitempty"`
}

type docSection struct {
	Heading     string   `json:"heading"`
	Paragraphs  []string `json:"paragraphs,omitempty"`
	Bullets     []string `json:"bullets,omitempty"`
	ImagePrompt string   `json:"image_prompt,omitempty"`
}

type docPlan struct {
	Title     string       `json:"title"`
	Palette   []string     `json:"palette,omitempty"`
	FontStyle string       `json:"font_style,omitempty"`
	Slides    []docSlide   `json:"slides,omitempty"`
	Sections  []docSection `json:"sections,omitempty"`
}

var docLayoutLabels = map[string]string{
	"cover": "封面", "title_bullets": "要点", "image_left": "左图右文", "image_right": "左文右图",
	"full_image": "整页大图", "quote": "引言", "closing": "结束页",
}

// docTextOnly layouts never get an image (saves a generation per slide).
var docTextOnly = map[string]bool{"title_bullets": true, "quote": true, "closing": true}

type docStyle struct {
	zh, en, look string
	palette      []string
	font         string
}

// Default palettes exclude purple.
var docStyles = map[string]docStyle{
	"business":  {"商务", "business", "clean corporate look: confident and trustworthy, generous whitespace, navy and slate with one warm accent, crisp professional photography", []string{"#0F172A", "#1E3A5F", "#F59E0B", "#F8FAFC"}, "modern_sans"},
	"minimal":   {"极简", "minimal", "minimal look: lots of negative space, neutral greys with a single accent colour, simple objects, soft diffused light, calm and precise", []string{"#121212", "#6B6B67", "#E0E0DC", "#0EA5E9"}, "modern_sans"},
	"editorial": {"杂志", "editorial", "editorial magazine look: cinematic photography, warm film tones, elegant and story-driven", []string{"#1C1917", "#B45309", "#F5F0E8", "#0F766E"}, "luxury_serif"},
	"ecommerce": {"电商", "e-commerce", "e-commerce campaign look: bold product hero shots, high contrast, energetic colour blocks, clean studio lighting", []string{"#111827", "#EF4444", "#F59E0B", "#FFFFFF"}, "heavy_display"},
}

const docFontKeys = "modern_sans|luxury_serif|humanist_kai|heavy_display|logo|rounded|brush|jp_mincho"

const docFactRules = `Facts: use only the facts, numbers, names, dates and claims given in the brief (or clearly visible in attached images). Never invent statistics, prices, customer names, awards, certifications or quotes; when the brief lacks specifics, write general but useful content, or a short placeholder in 【】 such as 【补充数据】.
Colours: never use purple, violet, indigo, magenta or fuchsia.
image_prompt: a concrete English description of a photo or illustration — subject, setting, composition, lighting, mood — consistent with the theme; never ask for text, letters, numbers, labelled charts, logos or UI inside the image (text stays editable in the app).
Write every text field (title, subtitle, bullets, notes, heading, paragraphs) in the target language.`

const docSlidesSystem = `You are a senior presentation designer and editor. Plan an editable slide deck; all slide text goes into the JSON fields, never into images. Return JSON only:
{"title":"deck title","theme":{"palette":["#RRGGBB","… 3-5 colours: background, text, primary, accent"],"font_style":"` + docFontKeys + `"},
 "slides":[{"layout":"cover|title_bullets|image_left|image_right|full_image|quote|closing","title":"…","subtitle":"…","bullets":["…"],"notes":"speaker notes","image_prompt":"English image description, or empty"}]}
Rules: exactly the requested number of slides; the first is cover and the last is closing; vary the layouts. Titles are short (Chinese at most 16 characters, English at most 8 words). title_bullets / image_left / image_right slides carry 3-5 one-line bullets. quote slides put the quote in title and its source in subtitle. notes are 1-3 sentences for the presenter.
Give image_prompt only to cover, image_left, image_right and full_image slides; leave it empty for title_bullets, quote and closing.
` + docFactRules

const docDocSystem = `You are a senior editor and document designer. Plan an illustrated document (Word style) whose text stays editable. Return JSON only:
{"title":"document title","theme":{"palette":["#RRGGBB","… 3-5 colours"],"font_style":"` + docFontKeys + `"},
 "sections":[{"heading":"…","paragraphs":["…"],"bullets":["…"],"image_prompt":"English image description, or empty"}]}
Rules: exactly the requested number of sections in a logical order (overview first, summary or next steps last). Each section has 1-3 paragraphs of 2-4 sentences and 0-5 short bullets. Give image_prompt to the sections where a picture genuinely helps (about half of them), empty for the rest.
` + docFactRules

// docPurple reports colours in the violet / indigo / purple / fuchsia range (banned everywhere in the UI).
func docPurple(hex string) bool {
	r, g, b, ok := parseHexColor(hex)
	if !ok {
		return false
	}
	rf, gf, bf := float64(r)/255, float64(g)/255, float64(b)/255
	mx, mn := math.Max(rf, math.Max(gf, bf)), math.Min(rf, math.Min(gf, bf))
	d := mx - mn
	l := (mx + mn) / 2
	if d < 1e-6 {
		return false
	}
	s := d / (1 - math.Abs(2*l-1))
	var h float64
	switch mx {
	case rf:
		h = math.Mod((gf-bf)/d, 6)
	case gf:
		h = (bf-rf)/d + 2
	default:
		h = (rf-gf)/d + 4
	}
	h *= 60
	if h < 0 {
		h += 360
	}
	return s > 0.2 && h >= 235 && h <= 320
}

func parseHexColor(s string) (r, g, b uint8, ok bool) {
	s = strings.TrimPrefix(strings.TrimSpace(s), "#")
	if len(s) == 3 {
		s = string([]byte{s[0], s[0], s[1], s[1], s[2], s[2]})
	}
	if len(s) != 6 {
		return 0, 0, 0, false
	}
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return 0, 0, 0, false
	}
	return uint8(v >> 16), uint8(v >> 8), uint8(v), true
}

// docPalette keeps valid, non-purple colours (#RRGGBB, at most 6); fewer than 3 → the style's palette.
func docPalette(v any, style string) []string {
	var out []string
	seen := map[string]bool{}
	for _, c := range stringList(v) {
		r, g, b, ok := parseHexColor(c)
		if !ok {
			continue
		}
		hex := fmt.Sprintf("#%02X%02X%02X", r, g, b)
		if docPurple(hex) || seen[hex] {
			continue
		}
		seen[hex] = true
		out = append(out, hex)
		if len(out) == 6 {
			break
		}
	}
	if len(out) < 3 {
		return append([]string{}, docStyles[style].palette...)
	}
	return out
}

func docFont(v, style string) string {
	if textStyleHint(v) != "" {
		return strings.TrimSpace(v)
	}
	return docStyles[style].font
}

// docMaxItems caps a plan; a confirmed / hand-edited plan may have a different
// number of slides / sections than the `count` arg (the plan wins) but never more than this.
func docMaxItems(format string) int {
	if format == "doc" {
		return 10
	}
	return 12
}

// docLayoutKey normalises a layout written by the planner or by a person editing
// the plan (including localized cover and image layouts). Preserve unknown layouts verbatim.
func docLayoutKey(layout string) string {
	l := strings.ToLower(strings.TrimSpace(layout))
	l = strings.NewReplacer(" ", "_", "-", "_").Replace(l)
	if _, ok := docLayoutLabels[l]; ok {
		return l
	}
	for k, v := range docLayoutLabels {
		if v == strings.TrimSpace(layout) {
			return k
		}
	}
	return l
}

// docPlanFrom reads a plan (planner reply, or the cached / hand-edited `plan`
// arg as JSON text or object), keeping at most n items. Edits are kept as
// written; empty slides / sections are dropped.
func docPlanFrom(v any, format, style string, n int) (docPlan, bool) {
	var obj map[string]any
	switch x := v.(type) {
	case map[string]any:
		obj = x
	case string:
		if strings.TrimSpace(x) == "" {
			return docPlan{}, false
		}
		o, err := parseJSONObject(x)
		if err != nil {
			return docPlan{}, false
		}
		obj = o
	default:
		return docPlan{}, false
	}
	p := docPlan{Title: strArg(obj, "title")}
	theme, _ := obj["theme"].(map[string]any)
	palette, font := obj["palette"], strArg(obj, "font_style")
	if theme != nil {
		palette, font = theme["palette"], firstNonEmpty(strArg(theme, "font_style"), font)
	}
	p.Palette, p.FontStyle = docPalette(palette, style), docFont(font, style)
	if format == "doc" {
		arr, _ := obj["sections"].([]any)
		for _, it := range arr {
			m, _ := it.(map[string]any)
			s := docSection{Heading: strArg(m, "heading"), Paragraphs: stringList(m["paragraphs"]), Bullets: stringList(m["bullets"]), ImagePrompt: strArg(m, "image_prompt")}
			if s.Heading == "" {
				s.Heading = strArg(m, "title")
			}
			if s.Heading == "" && len(s.Paragraphs) == 0 && len(s.Bullets) == 0 {
				continue
			}
			p.Sections = append(p.Sections, s)
			if len(p.Sections) == n {
				break
			}
		}
		return p, len(p.Sections) > 0
	}
	arr, _ := obj["slides"].([]any)
	for _, it := range arr {
		m, _ := it.(map[string]any)
		s := docSlide{
			Layout: docLayoutKey(strArg(m, "layout")), Title: strArg(m, "title"), Subtitle: strArg(m, "subtitle"),
			Bullets: stringList(m["bullets"]), Notes: strArg(m, "notes"), ImagePrompt: strArg(m, "image_prompt"),
		}
		if s.Title == "" && s.Subtitle == "" && len(s.Bullets) == 0 {
			continue
		}
		if _, ok := docLayoutLabels[s.Layout]; !ok {
			s.Layout = "title_bullets"
			if len(p.Slides) == 0 {
				s.Layout = "cover"
			} else if s.ImagePrompt != "" {
				s.Layout = "image_right"
			}
		}
		if docTextOnly[s.Layout] {
			s.ImagePrompt = ""
		}
		p.Slides = append(p.Slides, s)
		if len(p.Slides) == n {
			break
		}
	}
	return p, len(p.Slides) > 0
}

// docPlanKey identifies the inputs a plan was made for; a cached plan is reused only while it matches.
func docPlanKey(brief, format, style, language string, n int, refs []resolvedRef) string {
	h := sha1.New()
	fmt.Fprintf(h, "%s\x00%s\x00%s\x00%s\x00%d", brief, format, style, language, n)
	for _, r := range refs {
		h.Write([]byte("\x00" + r.URL))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// outline renders the plan for people (text output / chat / flow text port).
func (p docPlan) outline(format string) string {
	var b strings.Builder
	b.WriteString(firstNonEmpty(p.Title, map[bool]string{true: "图文文档", false: "演示文稿"}[format == "doc"]))
	if format == "doc" {
		for i, s := range p.Sections {
			fmt.Fprintf(&b, "\n\n%02d %s", i+1, s.Heading)
			for _, para := range s.Paragraphs {
				b.WriteString("\n" + para)
			}
			for _, bl := range s.Bullets {
				b.WriteString("\n· " + bl)
			}
		}
		return b.String()
	}
	for i, s := range p.Slides {
		fmt.Fprintf(&b, "\n%02d %s｜%s", i+1, docLayoutLabels[s.Layout], s.Title)
		if s.Subtitle != "" {
			b.WriteString("\n   " + s.Subtitle)
		}
		for _, bl := range s.Bullets {
			b.WriteString("\n   · " + bl)
		}
	}
	return b.String()
}

// imageTargets lists (item index, image prompt, layout) of the items that get an image.
func (p docPlan) imageTargets(format string) []docImageTarget {
	var out []docImageTarget
	if format == "doc" {
		for i, s := range p.Sections {
			if s.ImagePrompt != "" {
				out = append(out, docImageTarget{i, s.ImagePrompt, ""})
			}
		}
		return out
	}
	for i, s := range p.Slides {
		if s.ImagePrompt != "" && !docTextOnly[s.Layout] {
			out = append(out, docImageTarget{i, s.ImagePrompt, s.Layout})
		}
	}
	return out
}

type docImageTarget struct {
	index  int
	prompt string
	layout string
}

// mockDocPlan is the demo-mode plan (fixed structure, no model call).
func mockDocPlan(format, style, brief string, n int) docPlan {
	topic := firstNonEmpty(truncateText(brief, 16), "演示主题")
	p := docPlan{Palette: append([]string{}, docStyles[style].palette...), FontStyle: docStyles[style].font}
	if format == "doc" {
		p.Title = "演示文档：" + topic
		heads := []string{"概述", "背景与目标", "核心方案", "执行计划", "预期效果", "风险与对策", "资源需求", "时间安排", "评估方式", "总结与下一步"}
		pick := append(append([]string{}, heads[:n-1]...), heads[len(heads)-1])
		for i, h := range pick {
			s := docSection{Heading: h, Paragraphs: []string{"演示段落：" + topic + "。平台引擎上线后，这里会按你的要点写成完整段落。"}, Bullets: []string{"演示要点一", "演示要点二"}}
			if i%2 == 0 && i < n-1 {
				s.ImagePrompt = "demo illustration for " + h
			}
			p.Sections = append(p.Sections, s)
		}
		return p
	}
	p.Title = "演示文稿：" + topic
	middle := []string{"title_bullets", "image_left", "image_right", "full_image", "quote", "title_bullets", "image_left", "image_right", "title_bullets", "full_image"}
	layouts := append(append([]string{"cover"}, middle[:n-2]...), "closing")
	for i, l := range layouts {
		s := docSlide{Layout: l, Title: fmt.Sprintf("第 %d 页 · %s", i+1, docLayoutLabels[l])}
		switch l {
		case "cover":
			s.Title, s.Subtitle = topic, "演示模式 · 平台引擎上线后按你的要点生成"
		case "closing":
			s.Title, s.Subtitle = "谢谢", "欢迎交流"
		case "quote":
			s.Title, s.Subtitle = "演示引言", "来源"
		default:
			s.Bullets = []string{"演示要点一", "演示要点二", "演示要点三"}
		}
		s.Notes = "演示备注"
		if !docTextOnly[l] {
			s.ImagePrompt = "demo image for slide " + strconv.Itoa(i+1)
		}
		p.Slides = append(p.Slides, s)
	}
	return p
}

// saveMockDocImage is a demo-mode illustration: PNG with a palette tint and simple
// shapes (or the first product reference on the tint); no text, no purple.
func (e *Engine) saveMockDocImage(ctx context.Context, userID, projectID int64, productURL, aspect string, idx int) persistedImage {
	w, h := mockDims(aspect)
	tints := []color.NRGBA{{0xE6, 0xF0, 0xF7, 255}, {0xE7, 0xF4, 0xF1, 255}, {0xFA, 0xF1, 0xE2, 255}, {0xF1, 0xF1, 0xEF, 255}}
	shapes := []color.NRGBA{{0x0E, 0xA5, 0xE9, 255}, {0x0F, 0x76, 0x6E, 255}, {0xF5, 0x9E, 0x0B, 255}, {0x33, 0x41, 0x55, 255}}
	bg := tints[idx%len(tints)]
	var out *image.RGBA
	if productURL != "" {
		if img, err := e.Storage.LoadImage(productURL); err == nil {
			out, _, _ = storage.FitCanvasImage(img, storage.FitOptions{Width: w, Height: h, Fill: 0.6, Background: bg})
		}
	}
	if out == nil {
		out = image.NewRGBA(image.Rect(0, 0, w, h))
		xdraw.Draw(out, out.Rect, &image.Uniform{C: bg}, image.Point{}, xdraw.Src)
		c := shapes[idx%len(shapes)]
		cx, cy, r := w*(3+idx%3)/8, h/2, min(w, h)/4
		for y := cy - r; y < cy+r; y++ {
			for x := cx - r; x < cx+r; x++ {
				if dx, dy := x-cx, y-cy; dx*dx+dy*dy <= r*r && x >= 0 && y >= 0 && x < w && y < h {
					out.Set(x, y, c)
				}
			}
		}
		xdraw.Draw(out, image.Rect(w/10, h*3/4, w*9/10, h*3/4+h/40), &image.Uniform{C: shapes[(idx+1)%len(shapes)]}, image.Point{}, xdraw.Src)
	}
	var buf bytes.Buffer
	if png.Encode(&buf, out) != nil {
		return persistedImage{}
	}
	sf, err := e.Storage.SaveBytes(buf.Bytes(), "png", "image/png", fmt.Sprintf("demo_doc_%d.png", idx), "generated")
	if err != nil {
		return persistedImage{}
	}
	e.insertAsset(ctx, userID, projectID, sf, 0)
	return persistedImage{Local: sf.URL, W: sf.Width, H: sf.Height}
}

// chatJSONPlan asks a text / vision model for a JSON object, retrying once in strict JSON mode.
func (e *Engine) chatJSONPlan(ctx context.Context, apiKey, model, system, user string, images []string, maxTokens int, label string) (map[string]any, float64, error) {
	call := func(strict bool) (*rustai.ChatResult, error) {
		var content any = user
		if len(images) > 0 {
			parts := []map[string]any{{"type": "text", "text": user}}
			for _, u := range images {
				parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]any{"url": u}})
			}
			content = parts
		}
		temp, maxTok := 0.6, maxTokens
		r := rustai.ChatRequest{
			Model:       model,
			Messages:    []rustai.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: content}},
			Temperature: &temp,
			MaxTokens:   &maxTok,
		}
		if strict {
			temp = 0.2
			r.Messages[0].Content = system + "\n\nIMPORTANT: reply with ONE minified JSON object only — no markdown, no comments, no text before or after it."
			r.ResponseFormat = map[string]any{"type": "json_object"}
		}
		return e.RustAI.ChatCompletion(ctx, apiKey, r, nil)
	}
	res, err := call(false)
	if err != nil {
		return nil, 0, err
	}
	cost := res.CostUSD
	obj, perr := parseJSONObject(res.Text)
	if perr != nil {
		log.Printf("[agent] %s plan from %s is not JSON, retrying strict: %q", label, model, truncateText(res.Text, 300))
		if res, err = call(true); err != nil {
			return nil, cost, err
		}
		cost += res.CostUSD
		if obj, perr = parseJSONObject(res.Text); perr != nil {
			return nil, cost, errors.New("文档规划返回格式不正确，请重试")
		}
	}
	return obj, cost, nil
}

func docLanguage(v string) string {
	v = strings.TrimSpace(v)
	switch strings.ToLower(v) {
	case "", "auto", "中文", "zh", "zh-cn", "chinese", "简体", "简体中文":
		return "简体中文"
	case "en", "english", "英文", "英语":
		return "English"
	case "繁体", "繁體中文", "zh-tw", "zh-hk":
		return "繁體中文"
	}
	return v
}

func (e *Engine) toolComposeDocument(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	brief := firstNonEmpty(strArg(args, "prompt"), strArg(args, "brief"))
	refs := e.resolveRefList(req, args["reference_images"])
	if r, ok := e.firstRefArg(req, args, "reference_image"); ok {
		refs = appendUniqueRef(refs, r)
	}
	if len(refs) == 0 && req.Source != "node" && req.Surface == "board" {
		for _, r := range req.generationRefs() {
			refs = appendUniqueRef(refs, resolvedRef{URL: firstNonEmpty(r.URL, r.RemoteURL), Remote: r.RemoteURL, ID: r.ID})
		}
	}
	if brief == "" && len(refs) == 0 {
		return nil, errors.New("请填写文档的主题和要点，或连接参考图")
	}
	brief = withBrandTone(brief, args)
	format := strArg(args, "format")
	if format != "doc" {
		format = "slides"
	}
	n := clampInt(intArg(args, "count", 6), 4, 12)
	unit, kindZh := "页", "演示文稿"
	if format == "doc" {
		n = clampInt(intArg(args, "count", 5), 3, 10)
		unit, kindZh = "节", "图文文档"
	}
	style := strArg(args, "style")
	if _, ok := docStyles[style]; !ok {
		style = "business"
	}
	language := docLanguage(strArg(args, "language"))
	withImages := boolArg(args, "with_images", true)
	model := pickModel(strArg(args, "model"), req.Preferences.ImageModel, e.Cfg.RustAIImageModel, "image/default")
	mkey := e.modelKey(model)
	aspect := clampAspect(firstNonEmpty(strArg(args, "aspect_ratio"), "16:9"), mkey)
	resolution := clampImageResolution(normImageResolution(firstNonEmpty(resolutionArg(args), req.Preferences.Resolution)), mkey)
	if limit := e.maxRefsFor(model); len(refs) > limit {
		refs = refs[:limit]
	}
	mock := e.isMock(apiKey)
	textModel := pickModel(strArg(args, "text_model"), req.Preferences.TextModel, req.Preferences.AgentModel, e.Cfg.RustAITextModel, "auto")
	if len(refs) > 0 {
		textModel = pickModel(strArg(args, "text_model"), req.Preferences.VisionModel, e.Cfg.RustAIVisionModel, "vision/default")
	}

	planOnly := boolArg(args, "plan_only", false)

	// Reuse an edited or approved cached plan while inputs are unchanged.
	// The plan determines the final page or section count.
	key := docPlanKey(brief, format, style, language, n, refs)
	var cost float64
	plan, cached := docPlanFrom(args["plan"], format, style, docMaxItems(format))
	cached = cached && strArg(args, "plan_key") == key
	switch {
	case cached:
	case mock:
		plan = mockDocPlan(format, style, brief, n)
	default:
		stream.ToolCallProgress(tcID, "正在规划"+kindZh+"…", 6)
		var images []string
		for _, r := range refs[:min(3, len(refs))] {
			if u, err := e.visionImage(r, 768); err == nil {
				images = append(images, u)
			}
		}
		system := docSlidesSystem
		if format == "doc" {
			system = docDocSystem
		}
		user := fmt.Sprintf("需求 / 简报：%s\n格式：%s，正好 %d %s\n风格：%s — %s\n文字语言：%s",
			firstNonEmpty(brief, "（见参考图）"), kindZh, n, unit, docStyles[style].zh, docStyles[style].look, language)
		if len(images) > 0 {
			user += "\n附上的图片是商品 / 品牌参考图：配图里出现商品时要和它一致；只描述图里确实能看到的内容。"
		}
		obj, c, err := e.chatJSONPlan(ctx, apiKey, textModel, system, user, images, 6000, "compose_document")
		cost += c
		if err != nil {
			return nil, err
		}
		var ok bool
		if plan, ok = docPlanFrom(obj, format, style, n); !ok {
			return nil, errors.New("文档规划没有返回任何内容，请补充主题和要点后重试")
		}
	}

	if planOnly {
		// For approval, return the editable plan first. Resume with the cached plan and plan_key after confirmation.
		count := len(plan.Slides)
		if format == "doc" {
			count = len(plan.Sections)
		}
		next := "确认后出图"
		if !withImages {
			next = "确认后生成文档"
		}
		items := make([]map[string]any, 0, count)
		if format == "doc" {
			for i, sc := range plan.Sections {
				items = append(items, map[string]any{"index": i + 1, "heading": sc.Heading, "paragraphs": nonNilStrings(sc.Paragraphs), "bullets": nonNilStrings(sc.Bullets), "image_prompt": sc.ImagePrompt})
			}
		} else {
			for i, sl := range plan.Slides {
				items = append(items, map[string]any{"index": i + 1, "layout": sl.Layout, "layout_label": docLayoutLabels[sl.Layout], "title": sl.Title, "subtitle": sl.Subtitle,
					"bullets": nonNilStrings(sl.Bullets), "notes": sl.Notes, "image_prompt": sl.ImagePrompt})
			}
		}
		result := planOnlyResult("compose_document", plan, key, cost, fmt.Sprintf("已规划 %d %s文案，%s", count, unit, next), plan.outline(format))
		result["format"], result["title"], result["items"] = format, firstNonEmpty(plan.Title, kindZh), items
		result["theme"] = map[string]any{"palette": plan.Palette, "font_style": plan.FontStyle, "style": style}
		result["style"], result["language"], result["with_images"] = style, language, withImages
		result["model"], result["model_label"], result["text_model"] = textModel, e.RustAI.ModelLabel(textModel), textModel
		result["prompt"], result["user_prompt"], result["source_ids"] = brief, brief, nonNilStrings(refIDs(refs))
		if cached {
			result["reused"] = true
		}
		return result, nil
	}

	targets := []docImageTarget{}
	if withImages {
		targets = plan.imageTargets(format)
	}
	type shot struct {
		img   persistedImage
		model string
		cost  float64
		err   error
		ok    bool
	}
	shots := make([]shot, len(targets))
	if len(targets) > 0 {
		var refImgs []string
		if !mock {
			for _, r := range refs {
				in, err := e.engineImage(r)
				if err != nil {
					return nil, fmt.Errorf("读取参考图失败：%w", err)
				}
				refImgs = append(refImgs, in)
			}
		}
		preamble := refRolePreamble(req, refs, 0)
		if preamble == "" && len(refs) > 0 {
			nums := make([]int, len(refs))
			for i := range nums {
				nums[i] = i + 1
			}
			preamble = imageNumbers(nums) + " show the product: whenever the product appears, reproduce its exact shape, proportions, materials, colours, logos and printed text.\n"
			if len(refs) == 1 {
				preamble = "Image 1 is the product reference: whenever the product appears, reproduce its exact shape, proportions, materials, colours, logos and printed text.\n"
			}
		}
		noText := "Absolutely no text, letters, numbers, captions, labels, logos, watermarks, borders or UI elements in the image."
		if len(refs) > 0 {
			noText = "No added text, captions, labels, watermarks, borders or UI elements (keep only the markings physically printed on the product)."
		}
		what := "presentation slide"
		if format == "doc" {
			what = "illustrated document section"
		}
		stream.ToolCallProgress(tcID, fmt.Sprintf("正在生成 %d 张配图…", len(targets)), 20)
		sem := make(chan struct{}, 3)
		var wg sync.WaitGroup
		var mu sync.Mutex
		done := 0
		for i, tg := range targets {
			wg.Add(1)
			go func(i int, tg docImageTarget) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				defer func() {
					mu.Lock()
					done++
					stream.ToolCallProgress(tcID, fmt.Sprintf("配图 %d/%d", done, len(targets)), 20+75*done/len(targets))
					mu.Unlock()
				}()
				if mock {
					productURL := ""
					if len(refs) > 0 {
						productURL = refs[0].URL
					}
					if p := e.saveMockDocImage(ctx, userID, req.ProjectID.Int64(), productURL, aspect, tg.index); p.Local != "" {
						shots[i] = shot{img: p, model: model, ok: true}
					}
					return
				}
				prompt := fmt.Sprintf("%sImage for a %s %s: %s\nShared look: %s. Colour palette: %s.", preamble, docStyles[style].en, what, tg.prompt, docStyles[style].look, strings.Join(plan.Palette, ", "))
				switch tg.layout {
				case "cover", "full_image":
					prompt += "\nFull-bleed background image: keep calm negative space where a title will be overlaid."
				case "image_left", "image_right":
					prompt += "\nThe image fills one half of the slide: keep the subject centred with simple surroundings."
				}
				prompt += "\nPolished, high-quality commercial imagery. " + noText
				imgs, used, c, err := e.generateScreen(ctx, userID, req.ProjectID.Int64(), apiKey, rustai.ImageRequest{
					Model: model, Prompt: prompt, AspectRatio: aspect, Resolution: resolution, N: 1,
					Async: e.Cfg.RustAIImageAsync, ReferenceImages: refImgs,
				})
				shots[i] = shot{model: used, cost: c, err: err}
				if err == nil && len(imgs) > 0 {
					shots[i].img, shots[i].ok = imgs[0], true
				}
			}(i, tg)
		}
		wg.Wait()
	}

	// Keep illustrations in page order. Omit image_url on sections without an image.
	byItem := map[int]persistedImage{}
	usedModel := ""
	var firstErr error
	failed := 0
	for i, s := range shots {
		cost += s.cost
		if !s.ok {
			failed++
			if s.err != nil {
				log.Printf("[agent] compose_document image %d (%s) failed on %s: %v", targets[i].index+1, targets[i].layout, s.model, s.err)
				if firstErr == nil {
					firstErr = s.err
				}
			}
			continue
		}
		byItem[targets[i].index] = s.img
		if s.model != "" {
			usedModel = s.model
		}
	}
	items := []map[string]any{}
	locals, remotes, sizes := []string{}, []string{}, [][2]int{}
	attach := func(it map[string]any, i int) {
		if img, ok := byItem[i]; ok {
			it["image_url"], it["image_width"], it["image_height"] = img.Local, img.W, img.H
			if img.Remote != "" {
				it["image_remote_url"] = img.Remote
			}
			locals, remotes, sizes = append(locals, img.Local), append(remotes, img.Remote), append(sizes, [2]int{img.W, img.H})
		}
	}
	if format == "doc" {
		for i, s := range plan.Sections {
			it := map[string]any{"index": i + 1, "heading": s.Heading, "paragraphs": nonNilStrings(s.Paragraphs), "bullets": nonNilStrings(s.Bullets), "image_prompt": s.ImagePrompt}
			attach(it, i)
			items = append(items, it)
		}
	} else {
		for i, s := range plan.Slides {
			it := map[string]any{"index": i + 1, "layout": s.Layout, "layout_label": docLayoutLabels[s.Layout], "title": s.Title, "subtitle": s.Subtitle,
				"bullets": nonNilStrings(s.Bullets), "notes": s.Notes, "image_prompt": s.ImagePrompt}
			attach(it, i)
			items = append(items, it)
		}
	}

	title := firstNonEmpty(plan.Title, kindZh)
	summary := fmt.Sprintf("%d %s%s", len(items), unit, kindZh)
	switch {
	case len(targets) == 0:
	case failed == 0:
		summary += fmt.Sprintf(" · %d 张配图", len(targets))
	case failed == len(targets):
		summary += fmt.Sprintf("，%d 张配图全部生成失败", len(targets))
		if firstErr != nil {
			summary += "：" + e.errText(firstErr)
		}
	default:
		summary += fmt.Sprintf("，%d 张配图里有 %d 张生成失败", len(targets), failed)
		if firstErr != nil {
			summary += "：" + e.errText(firstErr)
		}
	}
	if cached {
		summary += "（复用了节点里保存的规划）"
	}
	if usedModel == "" {
		usedModel = model
		if len(targets) == 0 {
			usedModel = textModel
		}
	}
	result := map[string]any{
		"kind": "document", "op": "compose_document", "format": format, "title": title,
		"theme":  map[string]any{"palette": plan.Palette, "font_style": plan.FontStyle, "style": style},
		"items":  items,
		"images": locals, "remote_urls": remotes, "sizes": sizes,
		"cost_usd": cost, "summary": summary, "text": plan.outline(format),
		"style": style, "language": language, "aspect_ratio": aspect, "resolution": resolution,
		"model": usedModel, "model_label": e.RustAI.ModelLabel(usedModel), "text_model": textModel,
		"prompt": brief, "user_prompt": brief, "source_ids": nonNilStrings(refIDs(refs)),
	}
	if len(locals) > 0 {
		result["url"], result["width"], result["height"] = locals[0], sizes[0][0], sizes[0][1]
	}
	if !mock && !cached {
		// Reuse the plan on retry. Invalidate it when the topic, length, style, language or references change.
		if raw, err := json.Marshal(plan); err == nil {
			result["cache"] = map[string]any{"plan": string(raw), "plan_key": key}
		}
	}
	return result, nil
}
