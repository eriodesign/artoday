package agent

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"creator-backend/internal/rustai"
)

// Swap the person while preserving the original pixels of the wig, garment or other product.
// 1. Cache a detailed product description from the vision model on the node.
// 2. Request the identity edit and isolate the product on a solid backdrop for a reusable mask.
// 3. Erode and feather the mask, then restore the original pixels. Only the edges need blending.

type keepTarget struct {
	zh       string
	en       string
	preserve string
	lock     string
}

var keepTargets = map[string]keepTarget{
	"hair": {"头发", "hair (a wig)",
		"identical colour and colour placement, root shade, highlights / lowlights, length, layers, parting, volume, curl / wave pattern, strand texture and shine",
		"the hair (the wig) only — no face, no skin, no clothing"},
	"outfit": {"服装", "outfit",
		"identical fabric, colour, print / pattern, fit, folds, seams, buttons and every detail",
		"the clothing only — no face, no hair, no skin"},
	"hair_outfit": {"头发和服装", "hair (a wig) and the outfit",
		"identical hair colour, roots, highlights, length, layers, volume, wave pattern and strand texture, and identical clothing fabric, colour, pattern, fit and details",
		"the hair and the clothing only — no face, no skin"},
	"product": {"商品", "product the model is showing",
		"identical shape, proportions, materials, colours, logos and printed text",
		"the product only"},
}

func keepSpecPrompt(k keepTarget) string {
	return fmt.Sprintf(`Describe the %s in this photo so precisely that an image model can reproduce it exactly (it is the product being sold). Cover: %s.
Return JSON only: {"spec":"one dense English paragraph"}`, k.en, k.preserve)
}

// swapPrompt requests a local edit to keep the original camera angle, pose and background.
// A reframed result would no longer align with the product pixels.
func swapPrompt(k keepTarget, desc, spec string, faces int, strict bool) string {
	var b strings.Builder
	if strict {
		b.WriteString("IMPORTANT: the previous attempt re-drew the whole photo with a different pose and framing — that is wrong. ")
	}
	b.WriteString("Edit this exact photo in place; do not create a new photo. Change ONLY the person's face and visible skin so that the model becomes: " + desc + ".\n")
	if faces > 0 {
		b.WriteString(faceLine(2, faces) + "\n")
	}
	b.WriteString("Keep EXACTLY as in image 1: head position, head angle and size, pose, arms and hands, body position, camera framing and crop, background, lighting and clothing. " +
		"The face stays in the same place and is covered by the hair exactly as in the original.\n")
	b.WriteString(fmt.Sprintf("The %s is the product being sold and must stay pixel-identical: %s. Do not restyle, smooth, recolour or re-render it.\n", k.en, k.preserve))
	if spec != "" {
		b.WriteString("Exact product details: " + spec + "\n")
	}
	b.WriteString("Only skin tone, facial features and makeup change, photorealistic and natural, with a hairline that sits naturally under the hair. No text, no watermark.")
	return b.String()
}

// faceLine groups reference views of the replacement person by talent profile.
func faceLine(first, n int) string {
	if n == 1 {
		return fmt.Sprintf("Image %d shows the new model — use that person's face and identity.", first)
	}
	return fmt.Sprintf("Images %d–%d show the new model: the SAME person from different angles, not several people — use that face and identity.", first, first+n-1)
}

// fillPrompt keeps the product in place in image one. Fill only the backdrop with the new person and original setting.
func fillPrompt(k keepTarget, desc, screen string, faces int, strict bool) string {
	col := "green"
	if screen == "blue" {
		col = "blue"
	}
	var b strings.Builder
	if strict {
		b.WriteString("IMPORTANT: keep every non-" + col + " pixel exactly where it is — the previous attempt moved things. ")
	}
	b.WriteString(fmt.Sprintf("Image 1 is image 2 with only the %s kept in place and everything else replaced by flat %s. "+
		"Repaint ALL the %s areas to complete the photo: a new model — %s — wearing this exact %s, ", k.en, col, col, desc, k.en))
	b.WriteString("with the same head angle, pose, body and hand positions and framing as the person in image 2, her face exactly where the original face is, " +
		"and the same background and lighting as image 2. ")
	if faces > 0 {
		b.WriteString(faceLine(3, faces) + " ")
	}
	b.WriteString(fmt.Sprintf("Do not change, move, restyle or recolour any non-%s pixel. Natural, photorealistic skin, seamless blending at the edges, no %s left anywhere, no text.", col, col))
	return b.String()
}

// alignedThreshold is the minimum normalized cross-correlation in the product region for a matching composition.
const alignedThreshold = 0.6

func (e *Engine) toolModelSwap(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	src, ok := e.sourceImage(req, args, "image", "image_url", "source_image")
	if !ok {
		return nil, errors.New("请先选中或 @ 一张要换模特的商品图")
	}
	keepKey := firstNonEmpty(strArg(args, "keep"), "hair_outfit")
	keep, ok := keepTargets[keepKey]
	if !ok {
		keepKey, keep = "hair_outfit", keepTargets["hair_outfit"]
	}
	desc := firstNonEmpty(strArg(args, "model_desc"), strArg(args, "instruction"), "a different professional model of similar age")
	lock := boolArg(args, "lock", true)
	model := e.editModel(req, args)
	mkey := e.modelKey(model)
	w, h := e.refDims(req, src)
	aspect := firstNonEmpty(nearestAspectIn(w, h, aspectsFor(mkey)), "1:1")
	size := normImageResolution(firstNonEmpty(resolutionArg(args), req.Preferences.Resolution))
	resolution, sizeErr := renderSize(e.CatalogForKey(ctx, apiKey), model, mkey, size, resolutionArg(args) != "")
	if sizeErr != nil {
		return nil, sizeErr
	}
	faceRefs := e.resolveRefList(req, args["reference_images"])
	if strArg(args, "model_desc") == "" && strArg(args, "instruction") == "" {
		// Use the identity description stored with the talent profile.
		for _, p := range refPeople(req, faceRefs) {
			if p.identity != "" {
				desc = "the model shown in the reference images (" + strings.TrimSpace(p.identity) + ")"
				break
			}
		}
	}

	if e.isMock(apiKey) {
		p := e.saveMockArtwork(ctx, userID, req.ProjectID.Int64(), "换模特："+desc, aspect, 1)
		res := e.imageResult("model_swap", []persistedImage{p}, desc, desc, "mock-preview", aspect, resolution, 0, refIDs(append([]resolvedRef{src}, faceRefs...)))
		res["mode"], res["mode_label"] = "model_swap", "换模特"
		return res, nil
	}

	srcImg, err := e.engineImage(src)
	if err != nil {
		return nil, fmt.Errorf("读取原图失败：%w", err)
	}
	var cost float64

	// 1. Isolate the product against a solid color in the original composition to build the lock mask.
	maskURL := strArg(args, "lock_mask_url")
	screen := e.Storage.ScreenColorFor(src.URL)
	note := ""
	if lock && maskURL == "" && w > 0 && h > 0 {
		stream.ToolCallProgress(tcID, fmt.Sprintf("正在从原图里取出%s…", keep.zh), 12)
		// Verify alignment before accepting the mask. Retry once if the reference appears to have been dropped.
		for attempt := 0; attempt < 2 && maskURL == ""; attempt++ {
			imgs, _, c, err := e.generateEdit(ctx, userID, req.ProjectID.Int64(), apiKey, rustai.ImageRequest{
				Model: model, Prompt: cutoutPrompt(screen, keep.lock, ""), AspectRatio: aspect, Resolution: resolution, N: 1,
				Async: e.Cfg.RustAIImageAsync, ReferenceImages: []string{srcImg},
			}, nil)
			cost += c
			if err != nil {
				break
			}
			if cut, err := e.Storage.KeyToCutout(imgs[0].Local, w, h, false, "masks"); err == nil {
				if sc, _ := e.Storage.Alignment(src.URL, imgs[0].Local, cut.File.URL); sc >= alignedThreshold {
					maskURL = cut.File.URL
				}
			}
		}
		if maskURL == "" {
			note = fmt.Sprintf("没能从原图里准确取出%s，这次没做像素锁定", keep.zh)
		}
	}

	spec := strArg(args, "keep_spec")
	if spec == "" && maskURL == "" && boolArg(args, "analyze", true) {
		// Use the detailed product description when pixel locking is unavailable.
		stream.ToolCallProgress(tcID, fmt.Sprintf("正在记录%s细节…", keep.zh), 20)
		if thumb, err := e.visionImage(src, 1024); err == nil {
			obj, c, err := e.visionJSON(ctx, apiKey, e.qaModel(req, args), keepSpecPrompt(keep), []string{thumb})
			cost += c
			if err == nil {
				spec = strings.TrimSpace(strArg(obj, "spec"))
			}
		}
	}

	var refImgs []string
	for _, r := range faceRefs {
		if in, err := e.engineImage(r); err == nil {
			refImgs = append(refImgs, in)
		}
	}
	// 2. With a mask, fill the solid area around the fixed product with the new face, skin and original background.
	var screenImg string
	if maskURL != "" {
		if sf, err := e.Storage.OnScreen(src.URL, maskURL, w, h, screen, "masks"); err == nil {
			screenImg, _ = e.engineImage(resolvedRef{URL: sf.URL})
		}
	}
	usedModel := model
	generate := func(strict bool, pct int) (persistedImage, string, error) {
		var p string
		refs := []string{srcImg}
		if screenImg != "" {
			p = fillPrompt(keep, desc, screen, len(refImgs), strict)
			refs = []string{screenImg, srcImg}
		} else {
			p = swapPrompt(keep, desc, spec, len(refImgs), strict)
		}
		imgs, m, c, err := e.generateEdit(ctx, userID, req.ProjectID.Int64(), apiKey, rustai.ImageRequest{
			Model: model, Prompt: p, AspectRatio: aspect, Resolution: resolution, N: 1,
			Async: e.Cfg.RustAIImageAsync, ReferenceImages: append(refs, refImgs...),
		}, func(msg string) { stream.ToolCallProgress(tcID, msg, pct) })
		cost += c
		if err != nil {
			return persistedImage{}, p, err
		}
		usedModel = m
		return imgs[0], p, nil
	}

	stream.ToolCallProgress(tcID, fmt.Sprintf("正在换模特（%s 保持不变）…", keep.zh), 40)
	img, prompt, err := generate(false, 60)
	if err != nil {
		return nil, err
	}
	if maskURL == "" {
		// Without a mask, check that the result still matches the source pose and framing.
		score, _ := e.Storage.Alignment(src.URL, img.Local, "")
		if score < 0.25 {
			stream.ToolCallProgress(tcID, "模型改动了构图，正在按原构图重新生成…", 72)
			img2, p2, err := generate(true, 78)
			if err == nil {
				if s2, _ := e.Storage.Alignment(src.URL, img2.Local, ""); s2 > score {
					img, prompt, score = img2, p2, s2
				}
			}
			if score < 0.15 {
				return nil, errRefDropped
			}
		}
	}

	// 3. Restore product pixels only after alignment. Retry a changed composition once with stricter instructions.
	locked := false
	if maskURL != "" {
		score, _ := e.Storage.Alignment(src.URL, img.Local, maskURL)
		if score < alignedThreshold {
			stream.ToolCallProgress(tcID, "模型改动了构图，正在按原构图重新生成…", 72)
			if img2, p2, err := generate(true, 78); err == nil {
				if s2, _ := e.Storage.Alignment(src.URL, img2.Local, maskURL); s2 > score {
					img, prompt, score = img2, p2, s2
				}
			}
		}
		if score >= alignedThreshold {
			stream.ToolCallProgress(tcID, fmt.Sprintf("正在把原图的%s像素贴回…", keep.zh), 90)
			if sf, err := e.Storage.CompositeLocked(img.Local, src.URL, maskURL, w, h, "generated"); err == nil {
				e.insertAsset(ctx, userID, req.ProjectID.Int64(), sf, 0)
				img = persistedImage{Local: sf.URL, W: sf.Width, H: sf.Height}
				locked = true
			} else {
				note = "锁定失败（" + err.Error() + "），结果未贴回原图像素"
			}
		} else {
			note = fmt.Sprintf("模型重画了构图（对齐度 %.0f%%），没法贴回原图%s像素；这张%s可能有变化，建议重试或换一个模型", score*100, keep.zh, keep.zh)
		}
	}
	imgs := []persistedImage{img}

	result := e.imageResult("model_swap", imgs, prompt, desc, usedModel, aspect, resolution, cost, refIDs(append([]resolvedRef{src}, faceRefs...)))
	result["mode"], result["mode_label"] = "model_swap", "换模特"
	result["locked"] = locked
	// Persist the description and mask on the node for reuse.
	result["cache"] = map[string]any{"keep_spec": spec, "lock_mask_url": maskURL}
	if locked {
		result["summary"] = fmt.Sprintf("%s已锁定为原图像素，只换了模特", keep.zh)
	} else if note != "" {
		result["summary"] = note
	}
	e.workflowImageNode(stream, req, args, result, firstNonEmpty(strArg(args, "source_node_key"), firstSelectedCanvasNodeKey(req)))
	return result, nil
}

var swapIntentRe = regexp.MustCompile(`(换|換|替换|替換)(一个|一個|个|個|成|为|為)?[^，。,.]{0,10}(模特|人物|model)|(换|換)(个|個)人|model swap`)

// modelSwapIntent detects a person replacement as distinct from transferring a reference attribute.
func modelSwapIntent(text string) bool {
	return swapIntentRe.MatchString(strings.ToLower(text))
}

// inferKeep identifies the product the user wants to preserve.
func inferKeep(text string) string {
	hair := strings.ContainsAny(text, "发髮") || strings.Contains(strings.ToLower(text), "wig")
	cloth := strings.Contains(text, "衣") || strings.Contains(text, "服") || strings.Contains(text, "裙") || strings.Contains(text, "裤")
	switch {
	case hair && !cloth:
		return "hair"
	case cloth && !hair:
		return "outfit"
	default:
		return "hair_outfit"
	}
}
