package agent

import (
	"context"
	"errors"
	"log"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/rustai"
)

// ExecuteTool handles billing for chat, canvas actions and standalone headless calls.
// Reserve the estimate, settle cost_usd and release the remainder. Refund failures and cancellations in full.
// Local pixel edits, planning and board operations cost zero and skip the ledger.
// billing.MarkCovered tells tools that the workflow already reserved their credits.
// Keep estimates consistent with frontend/src/lib/cost.ts.

// ExecuteTool runs one tool with credits: reserve the estimate → run → settle the
// actual cost and refund the rest (failure / cancel / panic: refund everything).
// Successful results carry `credits: {reserved, charged, refunded, balance, available}`.
func (e *Engine) ExecuteTool(
	ctx context.Context,
	stream *AGUIStream,
	req *StreamRequest,
	userID int64,
	apiKey string,
	toolCallID, toolName string,
	args map[string]any,
) (map[string]any, error) {
	if args == nil {
		args = map[string]any{}
	}
	if isPixelOp(toolName) || toolName == "transform_image" {
		release, err := acquirePixels(ctx)
		if err != nil {
			return nil, err
		}
		defer release()
	} else if weight := e.inlineWeight(req); weight > 0 {
		if err := inlineBytes.Acquire(ctx, weight); err != nil {
			return nil, err
		}
		defer inlineBytes.Release(weight)
	}
	if mediaID(toolName, args) != "" {
		if e.isMock(apiKey) {
			return nil, errors.New("平台媒体工具暂不可用，请联系管理员")
		} else {
			p, err := e.MediaPlan(ctx, toolName, args, e.CatalogForKey(ctx, apiKey))
			if err != nil {
				return nil, err
			}
			if p != nil {
				ctx = context.WithValue(ctx, plannedMedia{}, makeBudget(p, toolName, args))
				return e.withCredits(ctx, stream, req, userID, toolCallID, toolName, args, func(ctx context.Context) (map[string]any, error) {
					return e.runMedia(ctx, stream, req, userID, apiKey, toolCallID, toolName, args, p)
				})
			}
		}
	}
	return e.withCredits(ctx, stream, req, userID, toolCallID, toolName, args, func(ctx context.Context) (map[string]any, error) {
		return e.dispatchTool(ctx, stream, req, userID, apiKey, toolCallID, toolName, args)
	})
}

// withCredits wraps one tool execution (run) in a reservation.
func (e *Engine) withCredits(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, toolCallID, toolName string, args map[string]any, run func(context.Context) (map[string]any, error)) (res map[string]any, err error) {
	led := e.Credits
	if led.Enforcing() && userID <= 0 {
		return nil, errors.New("积分账户不可用")
	}
	if !led.Enabled() || billing.IsCovered(ctx) || userID <= 0 {
		return run(ctx)
	}
	prices, err := led.Prices(ctx, 0)
	if err != nil {
		return nil, err
	}
	factor := e.ToolFactor(prices, req, toolName, args, budget(ctx).plan)
	ref := billing.Ref{Type: "tool_call", Key: toolCallID, Label: toolCardTitle(toolName, args)}
	estimate := budget(ctx).total
	if estimate == 0 {
		estimate = e.EstimateWithCatalog(req, toolName, args, nil)
		if estimate > 0 {
			estimate = e.EstimateWithCatalog(req, toolName, args, e.UserCatalog(ctx, userID))
		}
	}
	hold, rerr := led.Reserve(ctx, userID, ref, led.ToCredits(estimate*factor))
	if rerr != nil {
		var ie *billing.InsufficientError
		if errors.As(rerr, &ie) {
			if stream != nil {
				stream.Custom("credits", map[string]any{
					"code": billing.ErrCodeInsufficient, "tool_call_id": toolCallID, "tool": toolName,
					"need": ie.Need, "available": ie.Available, "message": ie.Error(),
				})
			}
			return nil, ie
		}
		if led.Enforcing() {
			return nil, errors.New("积分预留失败，请稍后重试")
		}
		log.Printf("[credits] reserve %s for user %d: %v", toolName, userID, rerr)
	}
	usage := &billing.Usage{Kind: usageKind(toolName), Details: map[string]any{"tool": toolName, "tool_call_id": toolCallID, "price_version": prices.Revision, "factor": factor}}
	settled := false
	defer func() {
		if settled {
			return
		}
		if r := recover(); r != nil {
			_, _ = led.Finish(context.WithoutCancel(ctx), userID, hold, 0, false, usage)
			panic(r)
		}
	}()
	res, err = run(billing.WithHold(ctx, hold))
	settled = true
	actual := 0.0
	if err == nil && res != nil {
		actual = floatArg(res, "cost_usd", 0)
		usage.Details["cost_usd"] = actual
		res["cost_usd"] = led.BillableUSD(actual * factor)
	}
	out, ferr := led.Finish(context.WithoutCancel(ctx), userID, hold, led.ToCredits(actual*factor), err == nil, usage)
	if ferr != nil {
		log.Printf("[credits] settle %s for user %d: %v", toolName, userID, ferr)
	}
	if err == nil && res != nil && out != nil {
		res["credits"] = out.Map()
	}
	return res, err
}

// Standalone text/vision calls do not have a parent tool reservation. Reserve
// before contacting the gateway and always release on error or cancellation.
func beginDirect(ctx context.Context, led *billing.Service, uid int64, label, model string, vision ...bool) (context.Context, func(float64, bool) float64, error) {
	if !led.Enabled() || billing.IsCovered(ctx) {
		return ctx, func(cost float64, _ bool) float64 { return cost }, nil
	}
	prices, err := led.Prices(ctx, 0)
	if err != nil {
		return ctx, nil, err
	}
	role := "text"
	if len(vision) > 0 && vision[0] {
		role = "vision"
	}
	factor := prices.Factor(role, model, "")
	ref := billing.Ref{Type: "chat", Key: newID("chat"), Label: label}
	hold, err := led.Reserve(ctx, uid, ref, led.ToCredits(fallbackUSD[role]*factor))
	if err != nil {
		return ctx, nil, err
	}
	return billing.WithHold(ctx, hold), func(usd float64, success bool) float64 {
		usage := &billing.Usage{Kind: "llm", Details: map[string]any{"model": model, "cost_usd": usd, "price_version": prices.Revision, "factor": factor}}
		if _, err := led.Finish(context.WithoutCancel(ctx), uid, hold, led.ToCredits(usd*factor), success, usage); err != nil {
			log.Printf("[credits] settle %s for user %d: %v", label, uid, err)
		}
		return led.BillableUSD(usd * factor)
	}, nil
}

// BilledChat is the standalone entry point. Nested tools settle with their enclosing run.
func BilledChat(ctx context.Context, led *billing.Service, uid int64, label string, client *rustai.Client, key string, in rustai.ChatRequest, cb *rustai.ChatStreamCallbacks) (result *rustai.ChatResult, err error) {
	vision := false
	for _, msg := range in.Messages {
		if _, ok := msg.Content.(string); !ok && msg.Content != nil {
			vision = true
			break
		}
	}
	ctx, finish, err := beginDirect(ctx, led, uid, label, in.Model, vision)
	if err != nil {
		return nil, err
	}
	defer func() {
		if result != nil && err == nil {
			result.CostUSD = finish(result.CostUSD, true)
		} else {
			finish(0, false)
		}
	}()
	if cb != nil {
		return client.ChatCompletionStream(ctx, key, in, *cb)
	}
	return client.ChatCompletion(ctx, key, in, nil)
}

func usageKind(tool string) string {
	switch tool {
	case "generate_video":
		return "video_gen"
	case "generate_text", "enhance_prompt", "analyze_image", "analyze_video", "qa_check", "rank_candidates", "talent_pack":
		return "llm"
	default:
		return "image_gen"
	}
}

// hasPlanRefs: the call carries product / reference images (planning then uses the vision model).
func hasPlanRefs(args map[string]any) bool {
	return len(stringList(args["reference_images"])) > 0 || strArg(args, "reference_image") != "" || strArg(args, "image") != ""
}

// fallbackUSD matches the client's conservative per-call price when the catalog omits one.
var fallbackUSD = map[string]float64{"image": 0.045, "video": 0.98, "text": 0.01, "vision": 0.01}

// Fetch once per credential via the gateway cache. Never use another user's price list.
func (e *Engine) UserCatalog(ctx context.Context, uid int64) []rustai.ModelInfo {
	if e == nil || e.RustAI == nil || e.Executor == nil {
		return nil
	}
	return e.CatalogForKey(ctx, e.ResolveKey(ctx, uid))
}
func (e *Engine) CatalogForKey(ctx context.Context, key string) []rustai.ModelInfo {
	if e.RustAI == nil || e.isMock(key) {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	models, _ := e.RustAI.ListModels(ctx, key, false)
	return models
}

func (e *Engine) cfgModel(modality string) string {
	if e.Cfg == nil {
		return ""
	}
	switch modality {
	case "image":
		return e.Cfg.RustAIImageModel
	case "video":
		return e.Cfg.RustAIVideoModel
	case "vision":
		return e.Cfg.RustAIVisionModel
	default:
		return e.Cfg.RustAITextModel
	}
}

// EstimateToolUSD estimates what one tool call will cost at engine catalog prices
// (0 = local processing). Mirrors frontend lib/cost.ts estimateTool.
func (e *Engine) EstimateToolUSD(req *StreamRequest, tool string, args map[string]any) float64 {
	var models []rustai.ModelInfo
	if e.RustAI != nil {
		models = e.RustAI.CachedModels()
	}
	return e.EstimateWithCatalog(req, tool, args, models)
}
func (e *Engine) EstimateWithCatalog(req *StreamRequest, tool string, args map[string]any, models []rustai.ModelInfo) float64 {
	if req == nil {
		req = &StreamRequest{}
	}
	if args == nil {
		args = map[string]any{}
	}
	p := req.Preferences
	callPrice := func(role, code string) float64 {
		res := firstNonEmpty(strArg(args, "resolution"), p.Resolution)
		seconds := durationArg(args, p.Duration)
		if seconds <= 0 {
			seconds = 5
		}
		if role == "video" {
			res = firstNonEmpty(strArg(args, "resolution"), p.VideoResolution, p.Resolution)
		}
		for _, m := range models {
			// Explicit vision-capable text models are selectable for image analysis.
			if m.Modality != role && !(isConcreteModel(code) && supportsModelRole(m, role)) {
				continue
			}
			if (isConcreteModel(code) && (m.Code == code || m.ID == code)) || (!isConcreteModel(code) && m.IsDefault) {
				var v float64
				if role == "video" {
					refSec := floatArg(args, "reference_video_seconds", 0)
					if interval, err := parseVideoInterval(args); err == nil && interval != nil {
						refSec = interval.seconds()
					} else if strArg(args, "reference_roles") != "" {
						// A fixed-duration rerun can change the output length or the
						// model. Recompute its opening from the uncut source length.
						source := floatArg(args, "reference_source_seconds", refSec)
						if source <= 0 {
							source = float64(seconds)
						}
						// QuoteVideo applies the selected model's own cap after rounding.
						if opening, err := referenceOpening(source, seconds, 15); err == nil {
							refSec = opening.seconds()
						}
					}
					if refSec <= 0 && (len(stringList(args["reference_videos"])) > 0 || strArg(args, "reference_video") != "") {
						refSec = float64(seconds)
					}
					v = m.QuoteVideo(res, seconds, refSec)
				} else {
					v = m.Quote(res, seconds)
				}
				if v > 0 {
					if role == "image" && m.Pricing.PerRef > 0 {
						if tool == "generate_image" {
							v += float64(len(e.imageRefs(req, args, m.Code))) * m.Pricing.PerRef
						}
						if tool == "edit_image" {
							v += float64(1+len(stringList(args["reference_images"]))) * m.Pricing.PerRef
						}
					}
					return v
				}
			}
		}
		if role == "video" {
			return fallbackUSD[role] * float64(clampInt(seconds, 4, 15)) / 5
		}
		return fallbackUSD[role]
	}
	img := func() float64 {
		return callPrice("image", pickModel(strArg(args, "model"), p.ImageModel, e.cfgModel("image"), "image/default"))
	}
	edit := func() float64 { return callPrice("image", e.editModel(req, args)) }
	vis := func() float64 { return callPrice("vision", e.qaModel(req, args)) }
	txt := func(keys ...string) float64 {
		vals := make([]string, 0, len(keys)+4)
		for _, k := range keys {
			vals = append(vals, strArg(args, k))
		}
		vals = append(vals, p.TextModel, p.AgentModel, e.cfgModel("text"), "auto")
		return callPrice("text", pickModel(vals...))
	}

	plan := func() float64 {
		if hasPlanRefs(args) {
			return callPrice("vision", pickModel(strArg(args, "text_model"), p.VisionModel, e.cfgModel("vision"), "vision/default"))
		}
		return txt("text_model")
	}
	if (tool == "detail_page" || tool == "compose_document") && boolArg(args, "plan_only", false) {
		return plan()
	}
	switch tool {
	case "generate_image":
		count := clampInt(intArg(args, "count", maxInt(p.Count, 1)), 1, 4)
		return img() * float64(count)
	case "edit_image":
		if editOp(firstNonEmpty(strArg(args, "mode"), "edit")) == "model_swap" {
			// The first pass identifies the product, extracts a mask and inpaints. Cache hits only need inpainting.
			edits := 2.0
			if strArg(args, "lock_mask_url") != "" || !boolArg(args, "lock", true) {
				edits = 1
			}
			usd := edit() * edits
			if strArg(args, "keep_spec") == "" {
				usd += vis()
			}
			return usd
		}
		return edit()
	case "reference_transfer":
		targets := stringList(args["targets"])
		if t := strArg(args, "target"); t != "" && !containsStr(targets, t) {
			targets = append(targets, t)
		}
		n := clampInt(len(targets), 1, 8)
		models := e.transferModels(req, args)
		per := clampInt(intArg(args, "candidates", 1), 1, 4)
		if len(models)*per > 8 {
			per = max(1, 8/len(models))
		}
		var perTarget float64
		for _, m := range models {
			perTarget += callPrice("image", m) * float64(per)
		}
		usd := perTarget * float64(n)
		if strArg(args, "attribute_spec") == "" {
			usd += vis() // Analyze once for the whole batch.
		}
		if boolArg(args, "qa", false) {
			usd += vis() * float64(clampInt(intArg(args, "max_rounds", 2), 1, 3)) * float64(n)
		}
		return usd
	case "generate_video":
		return callPrice("video", pickModel(strArg(args, "model"), p.VideoModel, e.cfgModel("video"), "video/default"))
	case "storyboard":
		shots := clampInt(intArg(args, "shots", 4), 2, 6)
		return txt("text_model") + img()*float64(shots)
	case "detail_page":
		screens := clampInt(intArg(args, "screens", 5), 3, 8)
		usd := img() * float64(screens)
		if args["plan"] == nil {
			usd += plan()
		}
		return usd
	case "compose_document":
		// Reserve one uncached plan and up to one image per page. Release unused image credits later.
		n := clampInt(intArg(args, "count", 6), 4, 12)
		if strArg(args, "format") == "doc" {
			n = clampInt(intArg(args, "count", 5), 3, 10)
		}
		usd := 0.0
		if args["plan"] == nil {
			usd += plan()
		}
		if boolArg(args, "with_images", true) {
			usd += img() * float64(n)
		}
		return usd
	case "split_layers":
		if !boolArg(args, "subject", true) {
			return vis() + edit()
		}
		return vis() + edit()*2
	case "analyze_image", "analyze_video":
		return callPrice("vision", pickModel(strArg(args, "model"), p.VisionModel, e.cfgModel("vision"), "vision/default"))
	case "qa_check", "rank_candidates", "talent_pack":
		return vis()
	case "generate_text", "enhance_prompt":
		return callPrice("text", pickModel(strArg(args, "model"), p.TextModel, e.cfgModel("text"), "auto"))
	default:
		// Local image transforms and plan or board operations never call a model.
		// Estimate unregistered tools at zero and charge any actual cost at settlement.
		return 0
	}
}
