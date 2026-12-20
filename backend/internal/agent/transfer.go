package agent

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	"creator-backend/internal/rustai"
)

// reference_transfer handles hair, clothing, product, makeup, background and style transfer.
//
// A basic two-image edit can lose color layers, roots, curls or texture.
// Break transfer into verifiable stages.
// 1. Identify the attribute, protected details in the target and a reference bounding box.
// 2. Crop the reference to exclude unrelated faces, text and watermarks.
// 3. Generate candidates across models in parallel.
// 4. Score attribute fidelity, subject preservation and realism.
// 5. If the best score is too low, incorporate review feedback and try again.
// 6. Return candidates in score order so the client can highlight the best.

type transferAspect struct {
	zh   string
	en   string
	spec string // Details required in the analysis
}

var transferAspects = map[string]transferAspect{
	"hair":       {"发型", "hairstyle", "base color, root color and how far the root shadow extends, highlight / balayage placement and thickness, ends color, overall length relative to chin / shoulders / collarbone, layering and cut shape, face-framing pieces, part position, bangs, wave or curl pattern per section (roots / mid-lengths / ends, flipped or tucked ends), strand thickness and texture (fine / coarse, silky / matte), density, volume at the crown, shine"},
	"outfit":     {"服装", "outfit", "garment types, silhouette and cut, fit, fabric and texture, exact colors, patterns and prints, seams, buttons, trims and other details"},
	"product":    {"商品", "product", "exact shape and proportions, materials and finish, colors, logo / label layout and text, small details"},
	"makeup":     {"妆容", "makeup", "brow shape and color, eye shadow placement and colors, liner, lashes, blush, contour, highlighter, lip color and finish, skin finish"},
	"background": {"背景", "background", "scene, objects, materials, depth, light direction and quality, color grading"},
	"style":      {"风格", "visual style", "color palette, lighting, contrast, film / grain look, texture, rendering style"},
	"custom":     {"指定元素", "referenced element", "every visual detail of the element the user wants transferred"},
}

func inferTransferAspect(instr string) string {
	low := strings.ToLower(instr)
	has := func(words ...string) bool {
		for _, w := range words {
			if strings.Contains(instr, w) || strings.Contains(low, w) {
				return true
			}
		}
		return false
	}
	switch {
	case has("发", "髮", "hair", "wig"):
		return "hair"
	case has("妆", "口红", "眼影", "makeup", "lipstick"):
		return "makeup"
	case has("衣", "服", "裙", "裤", "外套", "outfit", "dress", "shirt", "jacket"):
		return "outfit"
	case has("背景", "场景", "場景", "background"):
		return "background"
	case has("风格", "風格", "色调", "色調", "质感", "質感", "style"):
		return "style"
	case has("商品", "产品", "產品", "product"):
		return "product"
	}
	return "custom"
}

var transferLabelRe = regexp.MustCompile(`[图圖]\s*(\d+)`)

// transferIntent detects requests to copy a specific attribute between images and returns the
// target / reference keys in the order the user mentioned them.
func transferIntent(req *StreamRequest, text string) (target, reference string, ok bool) {
	if !strings.ContainsAny(text, "换換") && !strings.Contains(strings.ToLower(text), "replace") && !strings.Contains(strings.ToLower(text), "swap") {
		return "", "", false
	}
	imgs := req.plainImageRefs()
	if len(imgs) < 2 {
		return "", "", false
	}
	var ordered []string
	for _, m := range transferLabelRe.FindAllStringSubmatch(text, -1) {
		label := "图" + m[1]
		for _, r := range imgs {
			if r.Label == label && !slices.Contains(ordered, r.key()) {
				ordered = append(ordered, r.key())
			}
		}
	}
	for _, r := range imgs {
		if len(ordered) >= 2 {
			break
		}
		if !slices.Contains(ordered, r.key()) {
			ordered = append(ordered, r.key())
		}
	}
	return ordered[0], ordered[1], true
}

func stringList(v any) []string {
	var out []string
	switch x := v.(type) {
	case []any:
		for _, it := range x {
			if s, ok := it.(string); ok && strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
	case []string:
		for _, s := range x {
			if strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
	case string:
		if strings.TrimSpace(x) != "" {
			out = append(out, strings.TrimSpace(x))
		}
	}
	return out
}

func (e *Engine) firstAvailable(prefs []string, modality string) string {
	for _, code := range prefs {
		for _, m := range e.RustAI.CachedModels() {
			if m.Code == code && (modality == "" || m.Modality == modality) {
				return code
			}
		}
	}
	return ""
}

func (e *Engine) transferModels(req *StreamRequest, args map[string]any) []string {
	pick := func(list []string) []string {
		var out []string
		for _, c := range list {
			if isConcreteModel(c) && len(out) < 3 {
				out = append(out, c)
			}
		}
		return out
	}
	if m := strArg(args, "model"); isConcreteModel(m) {
		return []string{m}
	}
	raw, explicit := args["models"]
	if l := pick(stringList(raw)); len(l) > 0 {
		return l
	}
	// An explicit empty list requests recommendations and overrides the composer's default model.
	if !explicit {
		if l := pick(req.Preferences.Models); len(l) > 0 {
			return l
		}
		if isConcreteModel(req.Preferences.ImageModel) {
			return []string{req.Preferences.ImageModel}
		}
	}
	if e.RustAI.HasImagePolicy() {
		return []string{pickModel(e.cfgModel("image"), "image/default")}
	}
	var out []string
	// Use transfer models in catalog order, highest editing fidelity first.
	for _, code := range rustai.RoleCodes(e.RustAI.CachedModels(), "transfer", "image") {
		if c := e.firstAvailable([]string{code}, "image"); c != "" {
			out = append(out, c)
		}
		if len(out) == 1 {
			break
		}
	}
	if len(out) == 0 {
		out = []string{pickModel(e.Cfg.RustAIImageModel, "image/default")}
	}
	return out
}

func (e *Engine) qaModel(req *StreamRequest, args map[string]any) string {
	if m := strArg(args, "qa_model"); isConcreteModel(m) {
		return m
	}
	if isConcreteModel(req.Preferences.VisionModel) {
		return req.Preferences.VisionModel
	}
	// Use the qa role for visual analysis and reliable bounding boxes.
	if m := e.firstAvailable(rustai.RoleCodes(e.RustAI.CachedModels(), "qa", ""), ""); m != "" {
		return m
	}
	return pickModel(e.Cfg.RustAIVisionModel, "vision/default")
}

// visionJSON asks a vision model for a JSON object and parses it leniently.
// If the reply still is not JSON it retries once in strict JSON mode
// (response_format json_object, low temperature, explicit "JSON only").
func (e *Engine) visionJSON(ctx context.Context, apiKey, model, prompt string, images []string) (map[string]any, float64, error) {
	return e.visionJSONWithScript(ctx, apiKey, model, prompt, images, nil)
}

func (e *Engine) visionJSONWithScript(ctx context.Context, apiKey, model, prompt string, images []string, report func(VideoProgress)) (map[string]any, float64, error) {
	call := func(text string, strict bool) (*rustai.ChatResult, error) {
		parts := []map[string]any{{"type": "text", "text": text}}
		for _, u := range images {
			parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]any{"url": u}})
		}
		temp := 0.2
		if strict {
			temp = 0
		}
		maxTok := 2048
		req := rustai.ChatRequest{
			Model:       model,
			Messages:    []rustai.ChatMessage{{Role: "user", Content: parts}},
			Temperature: &temp,
			MaxTokens:   &maxTok,
		}
		if strict {
			req.ResponseFormat = map[string]any{"type": "json_object"}
		}
		return e.RustAI.ChatCompletion(ctx, apiKey, req, videoScriptDeltas(report))
	}
	res, err := call(prompt, false)
	if err != nil {
		return nil, 0, err
	}
	cost := res.CostUSD
	if obj, perr := parseJSONObject(res.Text); perr == nil {
		return obj, cost, nil
	}
	log.Printf("[agent] vision %s returned non-JSON, retrying strict: %q", model, truncateText(res.Text, 300))
	if report != nil {
		report(VideoProgress{Text: "脚本格式有误，正在重新解析…", Percent: 55})
	}
	res, err = call(prompt+"\n\nIMPORTANT: reply with ONE minified JSON object only — no markdown, no comments, no text before or after it.", true)
	if err != nil {
		return nil, cost, err
	}
	cost += res.CostUSD
	obj, perr := parseJSONObject(res.Text)
	if perr != nil {
		log.Printf("[agent] vision %s strict retry still non-JSON: %q", model, truncateText(res.Text, 300))
	}
	return obj, cost, perr
}

// normBox converts a [x1,y1,x2,y2] box in 0-1000 (or 0-1) to 0..1, rejecting
// boxes that are degenerate or cover almost the whole image.
func normBox(v any) ([4]float64, bool) {
	var box [4]float64
	arr, ok := v.([]any)
	if !ok || len(arr) != 4 {
		return box, false
	}
	maxv := 0.0
	for i, it := range arr {
		f, ok := it.(float64)
		if !ok {
			return box, false
		}
		box[i] = f
		maxv = math.Max(maxv, f)
	}
	scale := 1000.0
	if maxv <= 1.0 {
		scale = 1
	}
	for i := range box {
		box[i] = math.Min(1, math.Max(0, box[i]/scale))
	}
	area := math.Abs(box[2]-box[0]) * math.Abs(box[3]-box[1])
	if area < 0.03 || area > 0.92 {
		return box, false
	}
	return box, true
}

type transferCandidate struct {
	img     persistedImage
	model   string
	round   int
	cost    float64
	scored  bool
	fid     float64
	ident   float64
	real    float64
	overall float64
	issues  []string
	fix     string
}

func scoreWeights(aspect string) (float64, float64, float64) {
	switch aspect {
	case "hair", "outfit", "makeup":
		return 0.55, 0.3, 0.15
	case "product":
		return 0.6, 0.25, 0.15
	default:
		return 0.5, 0.3, 0.2
	}
}

func buildTransferPrompt(a transferAspect, attrSpec, preserve, ignore, instruction string, cropped bool, corrections string) string {
	var b strings.Builder
	b.WriteString("Image 1 is the photo to edit. ")
	if cropped {
		b.WriteString(fmt.Sprintf("Image 2 is a close-up crop of the reference %s", a.en))
	} else {
		b.WriteString(fmt.Sprintf("Image 2 is the reference image that contains the target %s", a.en))
	}
	b.WriteString(" (it may show a different person — never copy that person's face, skin, body or anything else).\n")
	b.WriteString(fmt.Sprintf("Task: replace ONLY the %s in image 1 with exactly the %s from image 2. Reproduce it faithfully, do not reinterpret or beautify it.\n", a.en, a.en))
	if attrSpec != "" {
		b.WriteString("Exact target " + a.en + ": " + attrSpec + "\n")
	}
	if preserve != "" {
		b.WriteString("Keep identical to image 1: " + preserve + "\n")
	} else {
		b.WriteString("Keep everything else in image 1 identical: face identity, skin tone, expression, pose, hands, clothing, background, lighting and framing.\n")
	}
	if a.en == "hairstyle" {
		b.WriteString("Fit the new hair naturally to the head shape and hairline of image 1, with realistic individual strands, matching the scene lighting and correct occlusion with shoulders, hands and clothing. Remove any of the original hair that would no longer be visible and fill the background behind it seamlessly.\n")
	}
	if ignore != "" {
		b.WriteString("Do not copy from image 2: " + ignore + "\n")
	}
	b.WriteString("Never add text, logos or watermarks. Photorealistic, high detail.\n")
	if strings.TrimSpace(instruction) != "" {
		b.WriteString("User request: " + strings.TrimSpace(instruction) + "\n")
	}
	if corrections != "" {
		b.WriteString("IMPORTANT corrections from quality review of the previous attempt: " + corrections + "\n")
	}
	return b.String()
}

// toolReferenceTransfer analyzes and crops the reference once for a batch of targets.
// Reuse the attribute details but replace first-target preservation notes with generic guidance on later targets.
func (e *Engine) toolReferenceTransfer(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	targets := stringList(args["targets"])
	if t := strArg(args, "target"); t != "" && !containsStr(targets, t) {
		targets = append([]string{t}, targets...)
	}
	if len(targets) <= 1 {
		if len(targets) == 1 {
			args["target"] = targets[0]
		}
		return e.transferOne(ctx, stream, req, userID, apiKey, tcID, args)
	}
	if len(targets) > 8 {
		targets = targets[:8]
	}
	var merged map[string]any
	var errs []string
	shared := map[string]any{}
	for i, t := range targets {
		one := make(map[string]any, len(args)+4)
		for k, v := range args {
			one[k] = v
		}
		delete(one, "targets")
		one["target"] = t
		for k, v := range shared {
			if strArg(one, k) == "" {
				one[k] = v
			}
		}
		stream.ToolCallProgress(tcID, fmt.Sprintf("批量 %d/%d：处理 %s…", i+1, len(targets), t), 5+90*i/len(targets))
		res, err := e.transferOne(ctx, stream, req, userID, apiKey, tcID, one)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s：%v", t, err))
			continue
		}
		if a, ok := res["analysis"].(map[string]any); ok && len(shared) == 0 {
			shared["attribute_spec"] = strArg(a, "attribute_spec")
			shared["ignore"] = strArg(a, "ignore")
			shared["reference_crop_url"] = strArg(res, "reference_crop_url")
		}
		if merged == nil {
			merged = res
			continue
		}
		merged["images"] = append(stringList(merged["images"]), stringList(res["images"])...)
		merged["remote_urls"] = append(stringList(merged["remote_urls"]), stringList(res["remote_urls"])...)
		if c, ok := res["candidates"].([]map[string]any); ok {
			prev, _ := merged["candidates"].([]map[string]any)
			merged["candidates"] = append(prev, c...)
		}
		merged["cost_usd"] = floatArg(merged, "cost_usd", 0) + floatArg(res, "cost_usd", 0)
		for _, id := range stringList(res["source_ids"]) {
			if !containsStr(stringList(merged["source_ids"]), id) {
				merged["source_ids"] = append(stringList(merged["source_ids"]), id)
			}
		}
	}
	if merged == nil {
		return nil, errors.New(strings.Join(errs, "；"))
	}
	merged["batch"] = len(targets)
	if len(errs) > 0 {
		merged["batch_errors"] = errs
	}
	return merged, nil
}

func containsStr(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

func (e *Engine) transferOne(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	target, ok := e.firstRefArg(req, args, "target", "image")
	if !ok {
		return nil, errors.New("请指定要修改的目标图（例如 @图5）")
	}
	ref, ok := e.firstRefArg(req, args, "reference")
	if !ok {
		for _, r := range e.resolveRefList(req, args["reference_images"]) {
			if r.ID != target.ID || r.URL != target.URL {
				ref, ok = r, true
				break
			}
		}
	}
	if !ok {
		return nil, errors.New("请指定参考图（例如 @图1）")
	}
	instruction := firstNonEmpty(strArg(args, "instruction"), strArg(args, "prompt"))
	aspectKey := strArg(args, "aspect")
	if _, known := transferAspects[aspectKey]; !known {
		aspectKey = inferTransferAspect(instruction)
	}
	aspect := transferAspects[aspectKey]
	// Default to one model and one candidate without review. Use rank_candidates for batch scoring on request.
	candidatesPer := clampInt(intArg(args, "candidates", 1), 1, 4)
	qa := boolArg(args, "qa", false)
	maxRounds := 1
	if qa {
		maxRounds = clampInt(intArg(args, "max_rounds", 2), 1, 3)
	}
	threshold := floatArg(args, "threshold", 7.5)
	models := e.transferModels(req, args)
	if len(models)*candidatesPer > 8 {
		candidatesPer = max(1, 8/len(models))
	}
	qaModel := e.qaModel(req, args)
	tw, th := e.refDims(req, target)
	ratio := firstNonEmpty(strArg(args, "aspect_ratio"), nearestAspect(tw, th), "3:4")
	resolution := normImageResolution(firstNonEmpty(strArg(args, "resolution"), req.Preferences.Resolution))
	sourceIDs := refIDs([]resolvedRef{target, ref})

	if e.isMock(apiKey) {
		return e.mockTransfer(ctx, req, userID, aspectKey, aspect, models, candidatesPer, ratio, resolution, instruction, sourceIDs)
	}

	var totalCost float64
	var costMu sync.Mutex
	addCost := func(c float64) {
		costMu.Lock()
		totalCost += c
		costMu.Unlock()
	}

	// 1. Analyze the reference
	stream.ToolCallProgress(tcID, fmt.Sprintf("正在分析参考%s的细节…", aspect.zh), 8)
	targetThumb, err := e.visionImage(target, 1024)
	if err != nil {
		return nil, fmt.Errorf("读取目标图失败：%w", err)
	}
	refThumb, err := e.visionImage(ref, 1024)
	if err != nil {
		return nil, fmt.Errorf("读取参考图失败：%w", err)
	}
	analysisPrompt := fmt.Sprintf(`You are a senior photo retoucher preparing a precise reference-transfer edit.
Image 1 = TARGET photo to edit. Image 2 = REFERENCE that contains the %[1]s to transfer.
Goal: put exactly the %[1]s of image 2 onto the subject of image 1. User note: %[2]q
Return ONLY a JSON object with these keys:
{
 "summary_zh": "不超过60字的中文：参考%[3]s的关键特征 + 必须保持的内容",
 "attribute_spec": "very detailed English description of the %[1]s in image 2 so a generator can reproduce it exactly. Cover: %[4]s",
 "preserve_spec": "English list of everything in image 1 that must remain identical",
 "ignore": "things in image 2 that must NOT be copied (other person's face, text, watermarks, background, etc.)",
 "reference_box": [x1, y1, x2, y2],
 "target_box": [x1, y1, x2, y2]
}
reference_box is a tight box around the %[1]s in image 2 and target_box is the region of image 1 that will change; coordinates normalized to 0-1000 (x to the right, y down).`, aspect.en, instruction, aspect.zh, aspect.spec)

	var analysis map[string]any
	var aerr error
	// Reuse cached or manually edited details to avoid billing for another analysis.
	if cached := strArg(args, "attribute_spec"); cached != "" {
		analysis = map[string]any{
			"attribute_spec": cached,
			"preserve_spec":  strArg(args, "preserve_spec"),
			"ignore":         strArg(args, "ignore"),
			"summary_zh":     "复用节点里的属性细节",
		}
		stream.ToolCallProgress(tcID, "复用已有的属性细节，跳过分析…", 12)
	} else if boolArg(args, "analyze", true) {
		var cost float64
		analysis, cost, aerr = e.visionJSON(ctx, apiKey, qaModel, analysisPrompt, []string{targetThumb, refThumb})
		addCost(cost)
	} else {
		aerr = errors.New("analysis disabled")
	}
	if aerr != nil {
		// Continue with the user's instructions alone if analysis fails.
		analysis = map[string]any{}
		if boolArg(args, "analyze", true) {
			stream.ToolCallProgress(tcID, "参考分析未返回结构化结果，按原图直接迁移…", 15)
		}
	}
	attrSpec := strArg(analysis, "attribute_spec")
	preserve := strArg(analysis, "preserve_spec")
	ignore := strArg(analysis, "ignore")

	// 2. Crop the reference
	refForGen := ref
	cropURL := ""
	if cached := strArg(args, "reference_crop_url"); cached != "" {
		if r, ok := e.resolveRefArg(req, cached); ok {
			refForGen = r
			cropURL = cached
		}
	}
	if box, ok := normBox(analysis["reference_box"]); ok && cropURL == "" && boolArg(args, "crop_reference", true) {
		if sf, err := e.Storage.CropToFile(firstNonEmpty(ref.URL, ref.Remote), box[0], box[1], box[2], box[3], 0.08, "references"); err == nil {
			refForGen = resolvedRef{URL: sf.URL}
			cropURL = sf.URL
			stream.ToolCallProgress(tcID, fmt.Sprintf("已裁出参考%s区域，准备生成…", aspect.zh), 18)
		}
	}
	targetIn, err := e.engineImage(target)
	if err != nil {
		return nil, fmt.Errorf("读取目标图失败：%w", err)
	}
	refIn, err := e.engineImage(refForGen)
	if err != nil {
		return nil, fmt.Errorf("读取参考图失败：%w", err)
	}
	refQA := refThumb
	if cropURL != "" {
		if t, err := e.Storage.ThumbnailDataURL(cropURL, 1024); err == nil {
			refQA = t
		}
	}

	basePrompt := buildTransferPrompt(aspect, attrSpec, preserve, ignore, instruction, cropURL != "", "")
	var all []*transferCandidate
	corrections := ""
	roundModels := models
	roundCount := candidatesPer
	rounds := 0

	for round := 1; round <= maxRounds; round++ {
		rounds = round
		prompt := basePrompt
		if corrections != "" {
			prompt = buildTransferPrompt(aspect, attrSpec, preserve, ignore, instruction, cropURL != "", corrections)
		}
		total := len(roundModels) * roundCount
		stream.ToolCallProgress(tcID, fmt.Sprintf("第 %d 轮：%d 个模型并行生成 %d 张候选…", round, len(roundModels), total), 25+(round-1)*30)

		var done int32
		var wg sync.WaitGroup
		var mu sync.Mutex
		var fresh []*transferCandidate
		var lastErr error
		for _, model := range roundModels {
			wg.Add(1)
			go func(model string) {
				defer wg.Done()
				res, err := e.RustAI.GenerateImage(ctx, apiKey, rustai.ImageRequest{
					Model:           model,
					Prompt:          prompt,
					AspectRatio:     ratio,
					Resolution:      resolution,
					N:               roundCount,
					ReferenceImages: []string{targetIn, refIn},
					Async:           e.Cfg.RustAIImageAsync,
				}, nil)
				if err != nil {
					mu.Lock()
					lastErr = err
					mu.Unlock()
					return
				}
				addCost(res.BillableUSD())
				if !isConcreteModel(model) && res.Model != "" {
					model = res.Model
				}
				imgs := e.persistGeneratedImages(ctx, userID, req.ProjectID.Int64(), res)
				n := atomic.AddInt32(&done, int32(len(imgs)))
				stream.ToolCallProgress(tcID, fmt.Sprintf("第 %d 轮：已生成 %d/%d 张候选…", round, n, total), 30+(round-1)*30+int(n)*20/max(1, total))
				mu.Lock()
				for _, im := range imgs {
					fresh = append(fresh, &transferCandidate{img: im, model: model, round: round, cost: res.BillableUSD() / float64(max(1, len(imgs)))})
				}
				mu.Unlock()
			}(model)
		}
		wg.Wait()
		if len(fresh) == 0 {
			if len(all) > 0 {
				break
			}
			if lastErr != nil {
				return nil, lastErr
			}
			return nil, errors.New("候选生成失败")
		}
		all = append(all, fresh...)
		if !qa {
			break
		}

		// 4. Score the candidates
		stream.ToolCallProgress(tcID, fmt.Sprintf("第 %d 轮：正在质检 %d 张候选…", round, len(fresh)), 55+(round-1)*30)
		qaPrompt := fmt.Sprintf(`You are a strict quality reviewer for a reference-transfer edit (%[1]s).
Image 1 = REFERENCE %[1]s (ground truth). Image 2 = CANDIDATE result. Image 3 = ORIGINAL target photo.
Required %[1]s: %[2]s
Must stay identical to the original: %[3]s
Score each 0-10 (decimals allowed). Be harsh: 10 means indistinguishable from the reference, 7 means clearly similar but with visible differences.
- attribute_fidelity: how exactly the candidate's %[1]s matches image 1 (%[4]s)
- identity_preservation: face identity, skin tone, expression, pose, clothing and background of image 3 unchanged
- realism: photorealism, natural blending, no artifacts, no text or watermark
Return ONLY JSON: {"attribute_fidelity": n, "identity_preservation": n, "realism": n, "issues": ["简短中文问题", "..."], "fix": "concise English instructions that would fix the issues in the next attempt"}`,
			aspect.en, firstNonEmpty(attrSpec, "as shown in image 1"), firstNonEmpty(preserve, "everything except the "+aspect.en), aspect.spec)
		wf, wi, wr := scoreWeights(aspectKey)
		var qwg sync.WaitGroup
		for _, c := range fresh {
			qwg.Add(1)
			go func(c *transferCandidate) {
				defer qwg.Done()
				candThumb, err := e.Storage.ThumbnailDataURL(c.img.Local, 1024)
				if err != nil {
					candThumb = firstNonEmpty(c.img.Remote, c.img.Local)
				}
				obj, cost, err := e.visionJSON(ctx, apiKey, qaModel, qaPrompt, []string{refQA, candThumb, targetThumb})
				addCost(cost)
				if err != nil || obj == nil {
					return
				}
				c.fid = clampScore(floatArg(obj, "attribute_fidelity", 0))
				c.ident = clampScore(floatArg(obj, "identity_preservation", 0))
				c.real = clampScore(floatArg(obj, "realism", 0))
				c.overall = math.Round((c.fid*wf+c.ident*wi+c.real*wr)*10) / 10
				c.issues = stringList(obj["issues"])
				c.fix = strArg(obj, "fix")
				c.scored = true
			}(c)
		}
		qwg.Wait()

		best := bestCandidate(all)
		if best == nil || !best.scored || best.overall >= threshold || round == maxRounds {
			break
		}
		// 5. Retry below-threshold results on the best model with the review feedback
		corrections = firstNonEmpty(best.fix, strings.Join(best.issues, "; "))
		roundModels = []string{best.model}
		roundCount = 2
		stream.ToolCallProgress(tcID, fmt.Sprintf("最高分 %.1f 低于 %.1f，按质检意见修正后重试…", best.overall, threshold), 60+(round-1)*30)
	}

	// 6. Rank and return results
	sort.SliceStable(all, func(i, j int) bool {
		if all[i].scored != all[j].scored {
			return all[i].scored
		}
		return all[i].overall > all[j].overall
	})
	imgs := make([]persistedImage, 0, len(all))
	cands := make([]map[string]any, 0, len(all))
	for _, c := range all {
		imgs = append(imgs, c.img)
		item := map[string]any{
			"url":         c.img.Local,
			"model":       c.model,
			"model_label": e.RustAI.ModelLabel(c.model),
			"round":       c.round,
			"scored":      c.scored,
		}
		if c.scored {
			item["overall"] = c.overall
			item["attribute_fidelity"] = c.fid
			item["identity_preservation"] = c.ident
			item["realism"] = c.real
			item["issues"] = nonNilStrings(c.issues)
		}
		cands = append(cands, item)
	}
	best := all[0]
	result := e.imageResult("transfer", imgs, basePrompt, instruction, best.model, ratio, resolution, totalCost, sourceIDs)
	result["candidates"] = cands
	result["best_index"] = 0
	result["aspect"] = aspectKey
	result["aspect_label"] = aspect.zh
	result["rounds"] = rounds
	result["threshold"] = threshold
	result["qa"] = qa
	result["qa_model_label"] = e.RustAI.ModelLabel(qaModel)
	result["reference_crop_url"] = cropURL
	result["analysis"] = map[string]any{
		"summary_zh":     strArg(analysis, "summary_zh"),
		"attribute_spec": attrSpec,
		"preserve_spec":  preserve,
		"ignore":         ignore,
	}
	return result, nil
}

func clampScore(v float64) float64 {
	return math.Max(0, math.Min(10, v))
}

func bestCandidate(list []*transferCandidate) *transferCandidate {
	var best *transferCandidate
	for _, c := range list {
		if best == nil || (c.scored && (!best.scored || c.overall > best.overall)) {
			best = c
		}
	}
	return best
}

func (e *Engine) mockTransfer(ctx context.Context, req *StreamRequest, userID int64, aspectKey string, aspect transferAspect, models []string, per int, ratio, resolution, instruction string, sourceIDs []string) (map[string]any, error) {
	n := min(4, max(1, len(models)*per))
	var imgs []persistedImage
	cands := make([]map[string]any, 0, n)
	for i := 0; i < n; i++ {
		p := e.saveMockArtwork(ctx, userID, req.ProjectID.Int64(), fmt.Sprintf("参考迁移·%s 候选 %d", aspect.zh, i+1), ratio, i+1)
		if p.Local == "" {
			continue
		}
		imgs = append(imgs, p)
		score := 8.8 - float64(i)*0.6
		cands = append(cands, map[string]any{
			"url": p.Local, "model": "mock-preview", "model_label": "演示模型", "round": 1, "scored": true,
			"overall": score, "attribute_fidelity": score, "identity_preservation": 9.0, "realism": 8.5,
			"issues": []string{"演示模式：未进行真实质检"},
		})
	}
	if len(imgs) == 0 {
		return nil, errors.New("演示候选生成失败")
	}
	result := e.imageResult("transfer", imgs, "mock transfer", instruction, "mock-preview", ratio, resolution, 0, sourceIDs)
	result["candidates"] = cands
	result["best_index"] = 0
	result["aspect"] = aspectKey
	result["aspect_label"] = aspect.zh
	result["rounds"] = 1
	result["threshold"] = 7.5
	result["qa"] = true
	result["qa_model_label"] = "演示模型"
	result["reference_crop_url"] = ""
	result["analysis"] = map[string]any{"summary_zh": "演示模式：平台引擎上线后会自动分析参考细节、裁剪参考区域并质检打分。"}
	return result, nil
}
