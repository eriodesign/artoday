package agent

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"maps"
	"math"
	"strings"
	"sync"

	"creator-backend/internal/mediatools"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

type plannedMedia struct{}

func makeBudget(p *mediatools.Plan, tool string, args map[string]any) mediaBudget {
	calls := 1
	if tool == "generate_image" {
		calls = clampInt(intArg(args, "count", 1), 1, 4)
	}
	return mediaBudget{plan: p, total: p.USD, perCall: int64(math.Round(p.USD * 1e6 / float64(calls)))}
}

type mediaBudget struct {
	plan    *mediatools.Plan
	total   float64
	perCall int64
}

func budget(ctx context.Context) mediaBudget {
	b, _ := ctx.Value(plannedMedia{}).(mediaBudget)
	return b
}

func mediaID(tool string, args map[string]any) string {
	if tool != "edit_image" && tool != "generate_video" && tool != "generate_image" {
		return ""
	}
	if id := strArg(args, "media_tool"); id != "" {
		return id
	}
	// Old canvases persisted a market preset, not a workbench route.
	// Never reinterpret an ordinary edit, a manually selected model or
	// instructions a single-purpose endpoint cannot implement.
	if tool != "edit_image" || isConcreteModel(strArg(args, "model")) ||
		strArg(args, "mask") != "" || strArg(args, "subject") != "" ||
		boolArg(args, "custom_instruction", false) || len(stringList(args["reference_images"])) > 0 {
		return ""
	}
	fields, _ := args["market_fields"].(map[string]any)
	for k, v := range fields {
		value, ok := v.(string)
		if !ok || !(strings.TrimSpace(value) == "" || value == "auto" && (k == "position" || k == "markType" || k == "focusArea" || k == "cutoutType") || value == "natural" && (k == "strength" || k == "edge")) {
			return ""
		}
	}
	switch strArg(args, "market_app") + "/" + strArg(args, "mode") {
	case "remove_watermark/remove_object":
		return "watermark"
	case "batch_upscale/upscale":
		return "upscale"
	case "batch_cutout/remove_bg":
		return "cutout"
	}
	return ""
}

func (e *Engine) MediaPlan(ctx context.Context, tool string, args map[string]any, models []rustai.ModelInfo) (*mediatools.Plan, error) {
	return e.MediaPlanner(ctx, models)(tool, args)
}

// MediaPlanner snapshots route settings and exclusions once for a quote. Execution
// gets a new planner so changes to permissions apply even to queued work.
func (e *Engine) MediaPlanner(ctx context.Context, models []rustai.ModelInfo) func(string, map[string]any) (*mediatools.Plan, error) {
	var routes []mediatools.Route
	load := sync.OnceValue(func() error {
		var err error
		routes, err = mediatools.Read(ctx, e.DB)
		if err != nil {
			return errors.New("读取媒体配置失败，请检查数据库迁移")
		}
		models, err = mediatools.Allowed(ctx, e.DB, models)
		if err != nil {
			return errors.New("无法读取线路权限")
		}
		return nil
	})
	return func(tool string, args map[string]any) (*mediatools.Plan, error) {
		id := mediaID(tool, args)
		if id == "" {
			return nil, nil
		}
		if err := load(); err != nil {
			return nil, err
		}
		return resolveMedia(id, tool, args, routes, models)
	}
}

func mediaAspect(args map[string]any) string {
	choice := strArg(args, "output_aspect")
	if choice == "" && IsAppStep(args) {
		choice = strArg(args, "aspect_ratio")
		if choice == "auto" {
			choice = ""
		}
	}
	if choice == "" {
		choice = "original"
	}
	return choice
}

func resolveMedia(id, tool string, args map[string]any, routes []mediatools.Route, models []rustai.ModelInfo) (*mediatools.Plan, error) {
	if _, err := storage.ToolAspect(mediaAspect(args), image.Point{}); err != nil {
		return nil, err
	}
	for _, r := range routes {
		if r.ID != id {
			continue
		}
		if r.Video() != (tool == "generate_video") || tool == "generate_image" {
			return nil, errors.New("工具类型不匹配")
		}
		if ceiling := intArg(args, "_media_quote_micro", 0); ceiling > 0 {
			usd := float64(ceiling) / 1e6
			if r.Limit == 0 || r.Limit > usd {
				r.Limit = usd
			}
		}
		refs := len(stringList(args["reference_images"]))
		if tool == "edit_image" {
			refs++
		}
		res := strArg(args, "resolution")
		if strings.EqualFold(res, "auto") {
			res = ""
		}
		p, err := r.Resolve(models, res, intArg(args, "duration", 0), refs)
		if err != nil {
			return nil, err
		}
		return &p, nil
	}
	return nil, errors.New("未知媒体工具")
}

func (e *Engine) runMedia(ctx context.Context, stream *AGUIStream, req *StreamRequest, uid int64, key, tc, tool string, args map[string]any, p *mediatools.Plan) (map[string]any, error) {

	args = maps.Clone(args)
	args["resolution"] = p.Resolution
	var err error
	for i, m := range p.Candidates {
		if i > 0 {
			stream.ToolCallProgress(tc, "主线路已明确失败，正在使用备用线路…", 0)
		}
		args["model"] = m.Code
		var result map[string]any
		result, err = e.nativeMedia(ctx, stream, req, uid, key, tc, args, p, m)
		if err == nil {
			return result, nil
		}
		// Never resubmit a possibly live job, or bypass moderation, authorization or quota.
		if !mediaCanSwitch(ctx, err) {
			break
		}
	}
	return nil, err
}

func mediaCanSwitch(ctx context.Context, err error) bool {
	var gw *rustai.GatewayError
	if ctx.Err() != nil || !errors.As(err, &gw) || rustai.IsContentRejection(err.Error()) {
		return false
	}
	if gw.Code == "model_not_found" {
		return gw.Status == 404 || gw.Status == 400
	}
	if !gw.Terminal || gw.Status < 500 {
		return false
	}
	switch gw.Code {
	case "ai_provider_error", "ai_provider_rate_limited", "generation_failed", "upstream_error", "upstream_failed", "provider_error":
		return true
	}
	return false
}

func (e *Engine) nativeMedia(ctx context.Context, stream *AGUIStream, req *StreamRequest, uid int64, key, tc string, args map[string]any, p *mediatools.Plan, m rustai.ModelInfo) (map[string]any, error) {
	r := p.Route
	project := req.ProjectID.Int64()
	progress := func(msg string) { stream.ToolCallProgress(tc, msg, 0) }
	// Only accept bound, owned assets. Never fetch arbitrary paths/URLs from node arguments.
	lookup := func(id string) (resolvedRef, error) {
		ref := req.refByID(id)
		if id == "" || ref == nil || ref.URL == "" {
			return resolvedRef{}, errors.New("请先连接所需的素材")
		}
		var one int
		if !strings.HasPrefix(ref.URL, "/storage/") && !storage.IsImageCDN(ref.URL) {
			return resolvedRef{}, errors.New("工具需要已保存的本地或 CDN 素材")
		}
		if e.DB == nil || e.DB.QueryRowContext(ctx, "SELECT 1 FROM ai_assets WHERE user_id=? AND url=? AND BINARY url=? LIMIT 1", uid, ref.URL, ref.URL).Scan(&one) != nil {
			return resolvedRef{}, errors.New("请选择自己的已上传素材")
		}
		return resolvedRef{URL: ref.URL, ID: id}, nil
	}
	source, err := lookup(strArg(args, "image"))
	if err != nil {
		return nil, err
	}
	prompt := strings.TrimSpace(r.Prompt + "\n" + strArg(args, "prompt"))
	if r.ID == "watermark" && m.MediaTool == "" {
		prompt += "\nRemove only the overlaid watermark. Preserve product logos, packaging, typography and surrounding pixels."
	}
	if r.ID == "translate" {
		lang := strArg(args, "target_language")
		if lang == "" || len(lang) > 48 {
			return nil, errors.New("请选择目标语言")
		}
		prompt += "\nTarget language: " + lang
	}
	var mask, maskURL string
	if s := strArg(args, "mask"); s != "" {
		if r.ID != "fill" && r.ID != "erase" && r.ID != "video_erase" {
			return nil, errors.New("该操作不支持遮罩")
		}
		ref, err := lookup(s)
		if err != nil {
			return nil, err
		}
		mask = ref.URL
		maskURL, err = e.Storage.ToolMask(mask)
		if err != nil {
			return nil, err
		}
	}
	if (r.ID == "fill" || r.ID == "erase") && mask == "" {
		return nil, errors.New("请先涂抹要处理的区域")
	}
	if (r.ID == "fill" || r.ID == "video_erase" && mask == "") && prompt == "" {
		return nil, errors.New("请填写处理说明")
	}
	choice := mediaAspect(args)
	if r.Video() {
		duration := intArg(args, "duration", 0)
		data, _, err := e.Storage.ReadBytes(source.URL)
		if err != nil || len(data) > 20<<20 || len(data) < 12 || string(data[4:8]) != "ftyp" {
			return nil, errors.New("请上传不超过 20 MB 的 MP4")
		}
		frame, err := storage.VideoAspect(ctx, choice, data)
		if err != nil {
			return nil, err
		}
		v := rustai.VideoRequest{MaxCostMicro: budget(ctx).perCall, Video: "data:video/mp4;base64," + base64.StdEncoding.EncodeToString(data), Model: m.Code, EditOperation: m.MediaTool, MaskURL: maskURL, Prompt: prompt, Duration: duration, Resolution: p.Resolution}
		if id := strArg(args, "background"); id != "" {
			bg, err := lookup(id)
			if err != nil {
				return nil, err
			}
			v.Background, err = e.engineImage(bg)
			if err != nil {
				return nil, err
			}
		}
		res, err := e.RustAI.GenerateVideo(ctx, key, v, progress)
		if err != nil {
			return nil, err
		}
		url := res.URL
		if sf, err := e.Storage.DownloadAndSave(res.URL, "generated", "mp4"); err == nil {
			if frame.X > 0 {
				if err := videoTransforms.Acquire(ctx, 1); err != nil {
					return nil, err
				}
				defer videoTransforms.Release(1)
				fitted, fitErr := e.Storage.FitToolVideo(ctx, sf, frame)
				if fitErr != nil {
					return nil, fitErr
				}
				if fitted.URL != sf.URL {
					e.Storage.DeleteByURL(sf.URL)
				}
				sf = fitted
			}
			url = sf.URL
			e.insertAsset(ctx, uid, project, sf, duration)
		} else if frame.X > 0 {
			return nil, err
		}
		return map[string]any{"kind": "video", "url": url, "op": r.ID, "duration": duration, "model": m.Code, "cost_usd": res.CostUSD, "resolution": p.Resolution}, nil
	}
	refs := []resolvedRef{source}
	for _, id := range stringList(args["reference_images"]) {
		ref, err := lookup(id)
		if err != nil {
			return nil, err
		}
		refs = append(refs, ref)
	}
	if r.ID == "try_on" && (len(refs) < 2 || len(refs) > 4) || r.ID != "try_on" && len(refs) > 1 {
		return nil, errors.New("试衣需要另加 1 到 3 张服饰图，其他工具仅需原图")
	}
	w, h := e.Storage.ImageSize(source.URL)
	aspect := nearestAspect(w, h)
	var frame image.Point
	if choice != "" {
		frame, err = storage.ToolAspect(choice, image.Pt(w, h))
		if err != nil {
			return nil, err
		}
		if frame.X <= 0 || frame.Y <= 0 {
			return nil, errors.New("无法读取原图比例")
		}
		aspect = nearestAspect(frame.X, frame.Y)
	}
	in := rustai.ImageRequest{MaxCostMicro: budget(ctx).perCall, Model: m.Code, EditOperation: m.MediaTool, Prompt: prompt, MaskURL: maskURL, Resolution: p.Resolution, N: 1, Async: true, TargetLanguage: strArg(args, "target_language")}
	var protect storage.EditFrame
	if m.MediaTool == "" {
		// Keep the original and mask in the same coordinate system. Apply the
		// user's selected delivery frame only after editing and compositing.
		aspect = nearestAspectIn(w, h, aspectsFor(e.modelKey(m.Code)))
		protect = storage.EditFrame{Source: image.Pt(w, h), Output: image.Pt(w, h), Model: ratioPoint(aspect)}
		if protect.Padded() && maskURL != "" {
			in.MaskURL, err = e.Storage.PadEdit(maskURL, protect, true)
			if err != nil {
				return nil, err
			}
		}
		in.AspectRatio = aspect
	}
	for index, ref := range refs {
		var image string
		if index == 0 && protect.Padded() {
			image, err = e.Storage.PadEdit(ref.URL, protect, false)
		} else {
			image, err = e.Storage.ToolImage(ref.URL)
		}
		if err != nil {
			return nil, err
		}
		in.ReferenceImages = append(in.ReferenceImages, image)
	}
	if r.ID == "color" || r.ID == "standard" {
		if !validColor(strArg(args, "color")) {
			return nil, errors.New("背景色无效")
		}
	}
	res, err := e.RustAI.GenerateImage(ctx, key, in, progress)
	if err != nil {
		return nil, err
	}
	var imgs []persistedImage
	if r.Native == "cutout" || mask != "" || frame.X > 0 {
		release, err := acquirePixels(ctx)
		if err != nil {
			return nil, err
		}
		defer release()
		// Only publish the validated, composited result in the user's library.
		var raw string
		if len(res.B64s) > 0 {
			raw = res.B64s[0]
			if !strings.HasPrefix(raw, "data:") {
				raw = "data:image/png;base64," + raw
			}
		} else if len(res.URLs) > 0 {
			raw = res.URLs[0]
		}
		if raw == "" {
			return nil, errors.New("未收到处理结果")
		}
		if protect.Padded() {
			bytes, _, readErr := e.Storage.ReadBytes(raw)
			if readErr != nil {
				return nil, readErr
			}
			restored, restoreErr := protect.Restore(bytes)
			if restoreErr != nil {
				return nil, restoreErr
			}
			raw = "data:image/png;base64," + base64.StdEncoding.EncodeToString(restored)
		}
		sf, err := e.Storage.FinishToolFrame(r.ID, source.URL, raw, mask, strArg(args, "color"), intArg(args, "side", 1600), intArg(args, "padding", 8), frame)
		if err != nil {
			return nil, fmt.Errorf("合成失败：%w", err)
		}
		imgs = []persistedImage{{Local: sf.URL, W: sf.Width, H: sf.Height}}
		e.insertAsset(ctx, uid, project, sf, 0)
	} else {
		imgs = e.persistGeneratedImages(ctx, uid, project, res)
	}
	if len(imgs) == 0 {
		return nil, errors.New("未收到处理结果")
	}
	if frame.X > 0 {
		x, y := frame.X, frame.Y
		for y != 0 {
			x, y = y, x%y
		}
		aspect = fmt.Sprintf("%d:%d", frame.X/x, frame.Y/x)
	}
	out := e.imageResult(r.ID, imgs, prompt, prompt, m.Code, aspect, p.Resolution, res.CostUSD, refIDs(refs))
	out["transparent"] = r.ID == "cutout"
	out["mode_label"] = r.Name
	out["source_url"] = source.URL
	e.workflowImageNode(stream, req, args, out, firstNonEmpty(strArg(args, "source_node_key"), firstSelectedCanvasNodeKey(req)))
	return out, nil
}

func validColor(s string) bool {
	return len(s) == 7 && s[0] == '#' && strings.Trim(s[1:], "abcdefABCDEF0123456789") == ""
}
