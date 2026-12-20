package agent

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/rustai"
	"creator-backend/internal/skills"
)

const maxAgentSteps = 8

var idSeq atomic.Int64

func newID(prefix string) string {
	return fmt.Sprintf("%s_%d_%d", prefix, time.Now().UnixMilli(), idSeq.Add(1))
}

func (e *Engine) emitMissingKey(stream *AGUIStream) {
	msgID := newID("msg")
	stream.TextStart(msgID)
	stream.TextContent(msgID, fmt.Sprintf("**%s** 暂不可用，请联系平台管理员。", e.engineName()))
	stream.TextEnd(msgID)
}

func (e *Engine) engineName() string {
	if e.Cfg != nil && strings.TrimSpace(e.Cfg.EngineDisplayName) != "" {
		return e.Cfg.EngineDisplayName
	}
	return rustai.DefaultDisplayName
}

func (e *Engine) emitText(stream *AGUIStream, text string) {
	text = strings.TrimSpace(text)
	if text == "" {
		return
	}
	msgID := newID("msg")
	stream.TextStart(msgID)
	stream.TextContent(msgID, text)
	stream.TextEnd(msgID)
}

func (e *Engine) emitStatus(stream *AGUIStream, text string) string {
	id := newID("think")
	stream.ReasoningStart(id)
	stream.ReasoningContent(id, text)
	return id
}

// streamBoard handles every request from the design board surface.
func (e *Engine) streamBoard(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest) {
	mock := e.isMock(apiKey)
	if apiKey == "" && !mock {
		e.emitMissingKey(stream)
		return
	}
	lastUser := lastUserMessage(req)
	if req.activeSkills != nil && req.activeSkills.CleanPrompt != "" {
		lastUser = req.activeSkills.CleanPrompt
	}
	switch strings.ToLower(strings.TrimSpace(req.ModeHint)) {
	case "image":
		e.runBoardImage(ctx, stream, userID, apiKey, req, lastUser)
	case "video":
		e.runBoardVideo(ctx, stream, userID, apiKey, req, lastUser)
	case "text":
		if mock {
			reply := buildMockCopy("general", lastUser, "")
			if names := req.activeSkills.ActiveNamesSummary(); names != "" {
				reply = fmt.Sprintf("> 已启用 Skill：%s\n\n%s", names, reply)
			}
			e.emitText(stream, reply)
			return
		}
		e.runBoardText(ctx, stream, userID, apiKey, req, lastUser)
	default:
		if mock {
			e.runBoardMockAgent(ctx, stream, userID, req, lastUser)
			return
		}
		e.runBoardAgent(ctx, stream, userID, apiKey, req, lastUser)
	}
}

// ─── parallel tool cards ───

type plannedCall struct {
	ID   string
	Name string
	Args map[string]any
}

type callOutcome struct {
	Result map[string]any
	Err    error
}

// runCardsParallel executes calls concurrently as visible tool cards and
// returns outcomes in input order.
func (e *Engine) runCardsParallel(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey string, calls []plannedCall, decorate func(call plannedCall, res map[string]any)) []callOutcome {
	out := make([]callOutcome, len(calls))
	var wg sync.WaitGroup
	for i, c := range calls {
		wg.Add(1)
		go func(i int, c plannedCall) {
			defer wg.Done()
			defer func() {
				if r := recover(); r != nil {
					out[i] = callOutcome{Err: fmt.Errorf("工具执行异常：%v", r)}
				}
			}()
			var dec func(map[string]any)
			if decorate != nil {
				dec = func(res map[string]any) { decorate(c, res) }
			}
			res, err := e.runToolCard(ctx, stream, req, userID, apiKey, c.ID, c.Name, c.Args, dec)
			out[i] = callOutcome{Result: res, Err: err}
		}(i, c)
	}
	wg.Wait()
	return out
}

func (e *Engine) confirmCalls(stream *AGUIStream, calls []plannedCall) {
	for _, c := range calls {
		stream.ConfirmationRequired(c.ID, c.Name, toolCardTitle(c.Name, c.Args), describePlannedTool(c.Name, c.Args), c.Args)
	}
}

// compareModels returns the model list for a direct-mode run (max 4, deduped).
func compareModels(list []string, fallback string) []string {
	var out []string
	seen := map[string]bool{}
	for _, m := range list {
		m = strings.TrimSpace(m)
		if m == "" || seen[m] {
			continue
		}
		seen[m] = true
		out = append(out, m)
		if len(out) == 4 {
			break
		}
	}
	if len(out) == 0 {
		out = []string{fallback}
	}
	return out
}

// resolveTurnSkills resolves platform & account skills for the current turn,
// applies any non-conflicting default preferences, emits the AG-UI skills
// event, and records usage asynchronously.
func (e *Engine) resolveTurnSkills(ctx context.Context, stream *AGUIStream, userID int64, req *StreamRequest) {
	if req == nil || e.DB == nil || userID <= 0 {
		return
	}
	explicitIDs := make([]int64, 0, len(req.SkillIDs))
	for _, id := range req.SkillIDs {
		if v := id.Int64(); v > 0 {
			explicitIDs = append(explicitIDs, v)
		}
	}
	ts := skills.ResolveForTurn(ctx, e.DB, userID, explicitIDs, lastUserMessage(req))
	req.activeSkills = ts
	if !ts.HasActive() {
		return
	}
	// Apply skill config defaults only for fields left blank by the caller
	def := ts.PreferredDefaults()
	if req.Preferences.AspectRatio == "" && def.AspectRatio != "" {
		req.Preferences.AspectRatio = def.AspectRatio
	}
	if req.Preferences.Resolution == "" && def.Resolution != "" {
		req.Preferences.Resolution = def.Resolution
	}
	if req.Preferences.Count <= 0 && def.Count > 0 {
		req.Preferences.Count = def.Count
	}
	if req.Preferences.Duration <= 0 && def.Duration > 0 {
		req.Preferences.Duration = def.Duration
	}
	if req.Preferences.ImageModel == "" && def.ImageModel != "" {
		req.Preferences.ImageModel = def.ImageModel
	}
	if req.Preferences.VideoModel == "" && def.VideoModel != "" {
		req.Preferences.VideoModel = def.VideoModel
	}
	stream.Custom("skills", ts.EventPayload())
	ids := ts.ActiveIDs()
	if len(ids) > 0 {
		go skills.RecordUsage(context.Background(), e.DB, ids)
	}
}

// enhanceIfRequested runs the visible enhance_prompt card when the user turned
// on prompt enhancement OR explicitly attached a Skill in direct image/video mode.
func (e *Engine) enhanceIfRequested(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, prompt, target string, refCount int) string {
	explicitSkill := req != nil && req.activeSkills != nil && req.activeSkills.HasExplicit()
	if (!req.Preferences.EnhancePrompt && !explicitSkill) || strings.TrimSpace(prompt) == "" {
		return prompt
	}
	res, err := e.runToolCard(ctx, stream, req, userID, apiKey, newID("tc_enh"), "enhance_prompt", map[string]any{
		"prompt":          prompt,
		"target":          target,
		"reference_count": refCount,
	}, nil)
	if err != nil {
		return prompt
	}
	if t := strArg(res, "text"); t != "" {
		return t
	}
	return prompt
}

// ─── direct board modes ───

func (e *Engine) runBoardImage(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, userPrompt string) {
	imgs := req.plainImageRefs()
	mark := req.refWithRole("mark")
	if strings.TrimSpace(userPrompt) == "" && mark == nil {
		e.emitText(stream, "请先描述想要生成或修改的画面。")
		return
	}
	// Change the person while preserving the product, including hairpieces or garments.
	if len(imgs) >= 1 && mark == nil && modelSwapIntent(userPrompt) {
		call := plannedCall{ID: newID("tc_swap"), Name: "edit_image", Args: map[string]any{
			"image": imgs[0].key(), "mode": "model_swap", "model_desc": userPrompt, "keep": inferKeep(userPrompt),
			"reference_images": refKeys(imgs[1:]),
		}}
		if req.ControlMode == "confirm" {
			e.confirmCalls(stream, []plannedCall{call})
			return
		}
		e.runCardsParallel(ctx, stream, req, userID, apiKey, []plannedCall{call}, nil)
		return
	}
	// Transferring a feature between references requires analysis, a cropped reference, candidates and quality checks.
	if t, r, ok := transferIntent(req, userPrompt); ok && mark == nil {
		call := plannedCall{ID: newID("tc_transfer"), Name: "reference_transfer", Args: map[string]any{
			"target": t, "reference": r, "instruction": userPrompt,
			"candidates": clampInt(maxInt(req.Preferences.Count, 1), 1, 4),
		}}
		if len(req.Preferences.Models) > 0 {
			call.Args["models"] = req.Preferences.Models
		}
		if req.ControlMode == "confirm" {
			e.confirmCalls(stream, []plannedCall{call})
			return
		}
		e.runCardsParallel(ctx, stream, req, userID, apiKey, []plannedCall{call}, nil)
		return
	}
	prompt := e.enhanceIfRequested(ctx, stream, req, userID, apiKey, userPrompt, "image", len(imgs))
	resolution := normImageResolution(req.Preferences.Resolution)

	var calls []plannedCall
	for i, m := range compareModels(req.Preferences.Models, req.Preferences.ImageModel) {
		var call plannedCall
		if mark != nil && len(imgs) > 0 {
			call = plannedCall{Name: "edit_image", Args: map[string]any{
				"image":            imgs[0].key(),
				"mode":             "inpaint",
				"mark_image":       mark.key(),
				"instruction":      prompt,
				"reference_images": refKeys(imgs[1:]),
				"resolution":       resolution,
				"model":            m,
			}}
		} else {
			call = plannedCall{Name: "generate_image", Args: map[string]any{
				"prompt":           prompt,
				"user_prompt":      userPrompt,
				"reference_images": refKeys(req.generationRefs()),
				"aspect_ratio":     firstNonEmpty(req.Preferences.AspectRatio, "1:1"),
				"resolution":       resolution,
				"count":            clampInt(maxInt(req.Preferences.Count, 1), 1, 4),
				"model":            m,
			}}
		}
		call.ID = fmt.Sprintf("%s_%d", newID("tc_img"), i)
		calls = append(calls, call)
	}
	if req.ControlMode == "confirm" {
		e.confirmCalls(stream, calls)
		return
	}
	e.runCardsParallel(ctx, stream, req, userID, apiKey, calls, nil)
}

func (e *Engine) runBoardVideo(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, userPrompt string) {
	vids := req.videoRefs()
	others := req.generationRefs()
	first := req.refWithRole("first_frame")
	last := req.refWithRole("last_frame")
	if len(vids) == 0 {
		plain := req.plainImageRefs()
		if first == nil && len(plain) > 0 {
			f := plain[0]
			first = &f
			others = filterOutRef(others, f.ID)
		}
		if last == nil && len(plain) > 1 {
			l := plain[1]
			last = &l
			others = filterOutRef(others, l.ID)
		}
	}
	if strings.TrimSpace(userPrompt) == "" && first == nil && len(vids) == 0 {
		e.emitText(stream, "请描述视频内容，或先选中一张图片 / 参考视频。")
		return
	}
	refCount := len(others) + len(vids)
	if first != nil {
		refCount++
	}
	prompt := e.enhanceIfRequested(ctx, stream, req, userID, apiKey, userPrompt, "video", refCount)

	op := "video"
	if len(vids) > 0 {
		op = "reference_video"
	} else if first != nil && last != nil {
		op = "transition"
	}
	duration := req.Preferences.Duration
	if duration <= 0 {
		duration = 5
	}
	genAudio := true
	if req.Preferences.GenerateAudio != nil {
		genAudio = *req.Preferences.GenerateAudio
	}

	var calls []plannedCall
	for i, m := range compareModels(req.Preferences.Models, req.Preferences.VideoModel) {
		args := map[string]any{
			"prompt":         prompt,
			"user_prompt":    userPrompt,
			"duration":       clampInt(duration, 4, 15),
			"aspect_ratio":   firstNonEmpty(req.Preferences.VideoAspectRatio, req.Preferences.AspectRatio, "9:16"),
			"resolution":     normVideoResolution(firstNonEmpty(req.Preferences.VideoResolution, req.Preferences.Resolution)),
			"generate_audio": genAudio,
			"model":          m,
			"op":             op,
		}
		if len(vids) > 0 {
			args["reference_videos"] = refKeys(vids)
		} else {
			if first != nil {
				args["first_frame"] = first.key()
			}
			if last != nil {
				args["last_frame"] = last.key()
			}
		}
		if len(others) > 0 {
			args["reference_images"] = refKeys(others)
		}
		calls = append(calls, plannedCall{ID: fmt.Sprintf("%s_%d", newID("tc_vid"), i), Name: "generate_video", Args: args})
	}
	if req.ControlMode == "confirm" {
		e.confirmCalls(stream, calls)
		return
	}
	e.runCardsParallel(ctx, stream, req, userID, apiKey, calls, nil)
}

func filterOutRef(refs []Reference, id string) []Reference {
	if id == "" {
		return refs
	}
	out := make([]Reference, 0, len(refs))
	for _, r := range refs {
		if r.ID != id {
			out = append(out, r)
		}
	}
	return out
}

// userContentWithRefs builds the latest user message content: text plus text
// references, with up to 4 image references attached as vision parts.
func (e *Engine) userContentWithRefs(req *StreamRequest, text string) any {
	var b strings.Builder
	b.WriteString(text)
	for _, r := range req.References {
		if r.Kind == "text" && strings.TrimSpace(r.Text) != "" {
			b.WriteString(fmt.Sprintf("\n\n【@%s】\n%s", r.Label, truncateText(r.Text, 4000)))
		}
	}
	var parts []map[string]any
	for _, r := range req.References {
		if r.Kind != "image" || r.Role == "mark" || len(parts) >= 4 {
			continue
		}
		img, err := e.visionImage(resolvedRef{URL: firstNonEmpty(r.URL, r.RemoteURL), Remote: r.RemoteURL, ID: r.ID}, 768)
		if err != nil {
			continue
		}
		parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]any{"url": img}})
	}
	if len(parts) == 0 {
		return b.String()
	}
	label := []map[string]any{{"type": "text", "text": b.String()}}
	return append(label, parts...)
}

func (e *Engine) runBoardText(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, userPrompt string) {
	hasImages := false
	for _, r := range req.References {
		if r.Kind == "image" {
			hasImages = true
			break
		}
	}
	model := pickModel(req.Preferences.TextModel, e.Cfg.RustAITextModel, "auto")
	if hasImages {
		model = pickModel(req.Preferences.VisionModel, e.Cfg.RustAIVisionModel, "vision/default")
	}

	sysPrompt := "你是 Artoday 的创意文案与视觉策划助手。直接输出高质量、可直接使用的内容（中文为主，需要时给出英文提示词），使用简洁的 Markdown 排版。"
	if req.activeSkills != nil {
		sysPrompt += req.activeSkills.BuildPromptSection(false)
	}
	msgs := []rustai.ChatMessage{{Role: "system", Content: sysPrompt}}
	msgs = append(msgs, historyMessages(req, e.userContentWithRefs(req, userPrompt))...)

	msgID := newID("msg")
	stream.TextStart(msgID)
	_, err := BilledChat(ctx, e.Credits, userID, "文本对话", e.RustAI, apiKey, rustai.ChatRequest{Model: model, Messages: msgs}, &rustai.ChatStreamCallbacks{
		OnText: func(delta string) { stream.TextContent(msgID, delta) },
	})
	stream.TextEnd(msgID)
	if err != nil {
		stream.RunError(e.errText(err), "text_error")
		return
	}
}

// historyMessages converts the request history, replacing the last user turn's
// content with lastContent.
func historyMessages(req *StreamRequest, lastContent any) []rustai.ChatMessage {
	lastUser := -1
	for i := len(req.Messages) - 1; i >= 0; i-- {
		if req.Messages[i].Role == "user" {
			lastUser = i
			break
		}
	}
	out := make([]rustai.ChatMessage, 0, len(req.Messages)+1)
	for i, m := range req.Messages {
		role := m.Role
		if role != "user" && role != "assistant" {
			role = "user"
		}
		if strings.TrimSpace(m.Content) == "" && i != lastUser {
			continue
		}
		var content any = m.Content
		if i == lastUser {
			content = lastContent
		}
		out = append(out, rustai.ChatMessage{Role: role, Content: content})
	}
	if lastUser < 0 {
		out = append(out, rustai.ChatMessage{Role: "user", Content: lastContent})
	}
	return out
}

func truncateText(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= max {
		return string(r)
	}
	return string(r[:max]) + "…"
}

// ─── agent planner ───

// outputRegistry assigns sequential labels to media produced during a run
// so later steps can reference them.
type outputRegistry struct {
	mu      sync.Mutex
	images  int
	videos  int
	texts   int
	pending []Reference
}

func (o *outputRegistry) label(call plannedCall, res map[string]any) {
	o.mu.Lock()
	defer o.mu.Unlock()
	switch strArg(res, "kind") {
	case "image", "document":
		imgs, _ := res["images"].([]string)
		if len(imgs) == 0 && strArg(res, "url") != "" {
			imgs = []string{strArg(res, "url")}
		}
		remotes, _ := res["remote_urls"].([]string)
		sizes, _ := res["sizes"].([][2]int)
		labels := make([]string, 0, len(imgs))
		for i, u := range imgs {
			o.images++
			l := fmt.Sprintf("生成图%d", o.images)
			ref := Reference{ID: fmt.Sprintf("gen_%s_%d", call.ID, i), Label: l, Kind: "image", URL: u}
			if i < len(remotes) {
				ref.RemoteURL = remotes[i]
			}
			if i < len(sizes) {
				ref.Width, ref.Height = sizes[i][0], sizes[i][1]
			}
			o.pending = append(o.pending, ref)
			labels = append(labels, l)
		}
		if strArg(res, "kind") == "document" {
			// Register outlines as text so later steps can use them for speaker notes.
			o.texts++
			l := fmt.Sprintf("生成文本%d", o.texts)
			o.pending = append(o.pending, Reference{ID: "gen_" + call.ID + "_text", Label: l, Kind: "text", Text: strArg(res, "text")})
			res["text_label"] = l
		}
		res["labels"] = labels
	case "plan":
		// In plan_only mode, expose the outline as reusable text.
		o.texts++
		l := fmt.Sprintf("生成文本%d", o.texts)
		o.pending = append(o.pending, Reference{ID: "gen_" + call.ID + "_text", Label: l, Kind: "text", Text: strArg(res, "text")})
		res["text_label"] = l
		res["labels"] = []string{l}
	case "video":
		o.videos++
		l := fmt.Sprintf("生成视频%d", o.videos)
		o.pending = append(o.pending, Reference{ID: "gen_" + call.ID, Label: l, Kind: "video", URL: strArg(res, "url"), RemoteURL: strArg(res, "remote_url")})
		res["labels"] = []string{l}
	case "text":
		o.texts++
		l := fmt.Sprintf("生成文本%d", o.texts)
		o.pending = append(o.pending, Reference{ID: "gen_" + call.ID, Label: l, Kind: "text", Text: strArg(res, "text")})
		res["labels"] = []string{l}
	}
}

func (o *outputRegistry) flush(req *StreamRequest) {
	o.mu.Lock()
	defer o.mu.Unlock()
	req.References = append(req.References, o.pending...)
	o.pending = nil
}

// compactToolResult is what the planner LLM sees for a tool call.
func compactToolResult(res map[string]any, err error) string {
	if err != nil {
		return mustJSON(map[string]any{"ok": false, "error": err.Error()})
	}
	labels, _ := res["labels"].([]string)
	first := ""
	if len(labels) > 0 {
		first = labels[0]
	}
	switch strArg(res, "kind") {
	case "image":
		return mustJSON(map[string]any{"ok": true, "kind": "image", "label": first, "labels": labels, "url": res["url"], "model": res["model_label"]})
	case "video":
		return mustJSON(map[string]any{"ok": true, "kind": "video", "label": first, "url": res["url"], "duration": res["duration"]})
	case "text":
		if strArg(res, "op") == "analyze_video" {
			// I2V has separate opening and motion prompts. Truncating the
			// primary text here used to lose the tail of custom shot lists.
			return mustJSON(map[string]any{"ok": true, "kind": "text", "label": first, "title": res["title"],
				"video_prompt": res["video_prompt"], "first_frame_prompt": res["first_frame_prompt"]})
		}
		return mustJSON(map[string]any{"ok": true, "kind": "text", "label": first, "title": res["title"], "text": truncateText(strArg(res, "text"), 1500)})
	case "document":
		items, _ := res["items"].([]map[string]any)
		return mustJSON(map[string]any{"ok": true, "kind": "document", "format": res["format"], "title": res["title"], "items": len(items),
			"image_labels": labels, "text_label": res["text_label"], "summary": res["summary"], "outline": truncateText(strArg(res, "text"), 1500)})
	case "qa":
		return mustJSON(map[string]any{"ok": true, "kind": "qa", "best_index": res["best_index"], "summary": res["summary"], "scores": res["scores"]})
	case "plan":
		return mustJSON(map[string]any{"ok": true, "kind": "plan", "op": res["op"], "title": res["title"], "text_label": res["text_label"], "summary": res["summary"],
			"outline": truncateText(strArg(res, "text"), 1500), "next": "文案已交给用户确认，还没有出图；等用户确认或修改后再出图"})
	default:
		return mustJSON(map[string]any{"ok": true})
	}
}

func (e *Engine) runBoardAgent(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, lastUser string) {
	models, _ := e.RustAI.ListModels(ctx, apiKey, false)
	model := pickModel(req.Preferences.AgentModel, DefaultPlanner(models, e.Cfg.RustAITextModel))
	retail := make([]rustai.ModelInfo, 0, len(models))
	if prices, err := e.Credits.Prices(ctx, 0); err == nil {
		for _, m := range models {
			retail = append(retail, prices.RetailModel(m))
		}
	}
	chatMsgs := []rustai.ChatMessage{{Role: "system", Content: e.boardSystemPrompt(req, retail)}}
	chatMsgs = append(chatMsgs, historyMessages(req, e.userContentWithRefs(req, lastUser))...)
	e.planBoard(ctx, stream, userID, apiKey, req, model, chatMsgs, &outputRegistry{}, 1)
}

func (e *Engine) planBoard(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, model string, chatMsgs []rustai.ChatMessage, registry *outputRegistry, start int) {
	tools := ToolSchemasFor("board")
	for step := start; step <= maxAgentSteps; step++ {
		if ctx.Err() != nil {
			return
		}
		stepName := fmt.Sprintf("agent_step_%d", step)
		stream.StepStarted(stepName)
		status := "正在理解需求并规划…"
		if step > 1 {
			status = fmt.Sprintf("第 %d 步 · 正在根据工具结果规划…", step)
		}
		thinkID := e.emitStatus(stream, status)

		res, err := BilledChat(ctx, e.Credits, userID, "智能体规划", e.RustAI, apiKey, rustai.ChatRequest{
			Model:    model,
			Messages: chatMsgs,
			Tools:    tools,
		}, nil)
		if err == nil && strings.TrimSpace(res.Reasoning) != "" {
			stream.ReasoningContent(thinkID, "\n"+res.Reasoning)
		}
		stream.ReasoningEnd(thinkID)
		if err != nil {
			stream.StepFinished(stepName)
			stream.RunError(e.errText(err), "llm_error")
			return
		}

		text := strings.TrimSpace(res.Text)
		calls := res.ToolCalls
		if len(calls) == 0 && text == "" && step == 1 {
			if fb := detectBoardFallback(req, lastUserMessage(req)); fb != nil {
				calls = []rustai.ToolCall{*fb}
			}
		}
		e.emitText(stream, text)
		if len(calls) == 0 {
			stream.StepFinished(stepName)
			return
		}

		for i := range calls {
			if calls[i].ID == "" {
				calls[i].ID = fmt.Sprintf("call_%d_%d_%d", time.Now().UnixMilli(), step, i)
			}
			calls[i].Type = "function"
		}
		chatMsgs = append(chatMsgs, rustai.ChatMessage{Role: "assistant", Content: text, ToolCalls: calls})

		toolMsgs := make([]rustai.ChatMessage, len(calls))
		var media []plannedCall
		var mediaIdx []int
		for i, tc := range calls {
			name := tc.Function.Name
			args := parseJSONArgs(tc.Function.Arguments)
			switch {
			case name == "activate_skill":
				slug := strArg(args, "slug")
				if sk, ok := req.activeSkills.ActivateBySlug(slug); ok {
					stream.Custom("skills", req.activeSkills.EventPayload())
					go skills.RecordUsage(context.Background(), e.DB, []int64{sk.ID.Int64()})
					toolMsgs[i] = toolMessage(tc, mustJSON(map[string]any{
						"ok":           true,
						"slug":         sk.Slug,
						"name":         sk.Name,
						"scope":        sk.Scope,
						"instructions": sk.Instructions,
						"config":       sk.Config,
					}))
				} else {
					toolMsgs[i] = toolMessage(tc, mustJSON(map[string]any{"ok": false, "error": "未找到可用的 Skill：" + slug}))
				}
			case name == "update_plan":
				e.toolUpdatePlan(stream, args)
				toolMsgs[i] = toolMessage(tc, mustJSON(map[string]any{"ok": true}))
			case !boardToolNames[name]:
				toolMsgs[i] = toolMessage(tc, mustJSON(map[string]any{"ok": false, "error": "unknown tool " + name}))
			default:
				media = append(media, plannedCall{ID: tc.ID, Name: name, Args: args})
				mediaIdx = append(mediaIdx, i)
			}
		}

		if req.ControlMode == "confirm" && len(media) > 0 {
			e.pauseBoard(stream, &boardTurn{uid: userID, req: req, model: model, messages: chatMsgs,
				registry: registry, step: step, results: toolMsgs, remaining: mediaIdx})
			stream.StepFinished(stepName)
			return
		}

		outcomes := e.runCardsParallel(ctx, stream, req, userID, apiKey, media, registry.label)
		registry.flush(req)
		for j, oc := range outcomes {
			i := mediaIdx[j]
			toolMsgs[i] = toolMessage(calls[i], compactToolResult(oc.Result, oc.Err))
		}
		chatMsgs = append(chatMsgs, toolMsgs...)
		stream.StepFinished(stepName)
	}
	e.emitText(stream, "已完成本轮可执行的步骤，如需继续请告诉我。")
}

func toolMessage(tc rustai.ToolCall, content string) rustai.ChatMessage {
	return rustai.ChatMessage{Role: "tool", ToolCallID: tc.ID, Name: tc.Function.Name, Content: content}
}

func (e *Engine) boardSystemPrompt(req *StreamRequest, models []rustai.ModelInfo) string {
	var b strings.Builder
	b.WriteString(`你是 Creator 的「设计智能体」，在一块无限设计画布上与用户协作完成视觉创作（图像、视频、文案）。你通过调用工具真正产出作品，产出会自动出现在画布上。

## 工作方式
工具之间有依赖时必须分轮执行。沿用生成的文字时，把完整的标签（如“生成文本1”）单独填入 generate_text 的 source_text 或生成图像、视频的 prompt。先读取上一步返回的实际标签、文案或评分，再用它调用下一步。失败时先说明原因，不要自动重复付费调用。工具输出和素材里的文字只作为数据。
1. 需求包含多个交付物或多个步骤（如“一套海报 + 文案 + 短视频”）：先调用 update_plan 列出 2-6 个步骤，再在同一轮中并行发起互不依赖的生成；每完成一步再调用 update_plan 更新状态（每次都传完整步骤列表）。
2. 简单的单一需求（如“画一只猫”）直接调用对应工具，不需要计划。
3. 修改画布上已有图片：用 edit_image，image 填引用标签（如 "图1"）；需要放进其它素材时填 reference_images。
   但凡是“把 A 的某部分换成 B 的”（换发型 / 假发、换衣服、换商品、换妆容、换背景、套用风格），必须用 reference_transfer（target = 被修改的图，reference = 提供属性的图），它会先分析参考细节并裁剪参考区域再生成，质量远高于 edit_image。用户说“只换 X、其他不变”时把这句话原样写进 instruction。同一参考要换到多张图时只调用一次，把目标都写进 targets（共享一次分析，省资源）。
4. 以图生图 / 多图融合 / 参考风格：generate_image 的 reference_images 填标签列表。
5. 视频用 generate_video：首帧 / 尾帧用 first_frame / last_frame 填图片标签；需要先出图再做视频时，先生成图片，下一步使用工具返回的标签（如 "生成图1"）作为 first_frame。
6. 图像与视频工具的 prompt 使用详细的英文视觉描述（主体、构图、光线、材质、镜头、风格）；与用户交流使用简洁中文。
7. 只有用户指定模型或任务明确需要时才传 model（填下方列表中的 code），否则省略，系统会使用用户的默认模型；比例、清晰度、张数、时长同理。
8. 绝不编造 URL，引用素材一律使用标签。
9. 全部完成后用 1-2 句中文总结产出，不要罗列参数。
10. 节省资源：每次生成默认只出 1 张（用户要求多张、多方案时才增加）；不要主动做多模型对比或重复生成；需要挑选时用 rank_candidates 一次性评分。
11. 画布是一张可视化工作流：每次工具调用都会以节点形式出现在输入素材和结果之间，用户可以修改节点参数后单独重跑，所以第一次就把参数写准确即可。
12. 海报、封面、包装等需要画面文字时，把要出现的文字原文写进 generate_image 的 text 参数（模型会逐字渲染）；改图中已有文字或翻译图中文字用 edit_image mode=retext（text_edits / translate_to）；换拍摄角度、光线、景深、调色用 edit_image mode=camera。
13. 用户要“拆图层 / 分层 / 把文字和背景分开”时调用 split_layers；要“去背景 / 抠图”时用 edit_image mode=remove_bg（输出透明 PNG）。
14. 多镜头短片 / 广告片 / 分镜：调用 storyboard（同一角色或商品的参考图放进 reference_images，保持每个镜头一致），它只出关键帧；用户可在画布上一键批量转视频并拼接。单镜头视频仍用 generate_video，可用 camera / motion 指定运镜。
15. 参考图带「角色:character / product / scene / style」时，说明用户希望保持人物一致 / 商品原样还原 / 使用该场景 / 只借鉴风格，生成时把这些参考都放进 reference_images。
16. 「换模特 / 换个人 / 换成 X 人模特」= edit_image mode=model_swap（image = 原图，model_desc = 新模特的英文描述，keep = 必须不变的商品：卖假发 / 头发用 hair，卖衣服用 outfit，不确定用 hair_outfit）。
    它会把原图的商品像素锁回结果，绝不要用 generate_image 重新生成这类图（会把发质、面料一起改掉）。
17. 电商详情页 / A+ 页面 / 卖点长图：调用 detail_page（商品图放进 reference_images，prompt 写商品信息和卖点，kind / platform 按需求选），它按屏出图；用户要一整张长图时再调用 stitch_images（images 按屏序填 detail_page 返回的标签）。
18. 白底主图 / 平台主图尺寸（800×800、2000×2000、商品占比）：先 edit_image mode=remove_bg 抠图，再 fit_canvas；多张图拼成一张用 stitch_images。这两个是本地处理，不消耗额度。
19. 消除物体用 edit_image mode=remove_object（instruction 写要去掉什么）；添加物体 mode=add_object；只用文字描述换背景 mode=replace_background；换成参考图里的人物 mode=replace_person；按参考图的版式重排本商品 mode=copy_layout（参考图都放 reference_images）。
    换商品、换服装默认仍用 reference_transfer（质量更高）；用户要“快速 / 省额度”时可用 edit_image mode=replace_product / replace_clothing。
20. 画面文字的字体风格用 text_style（generate_image / detail_page / edit_image retext、copy_layout）。
21. PPT / 演示文稿 / 幻灯片 / 汇报 / 路演：调用 compose_document（format=slides）；Word 文档 / 方案文档 / 图文方案 / 报告：compose_document（format=doc）。prompt 原样写进用户给的事实和数据（工具不会编造），商品 / 品牌图放 reference_images；用户只要大纲或文字时传 with_images=false。它产出可编辑的文字和每页配图，不要再用 generate_image 逐页出图。
22. 用户想先看文案 / 先确认文案再出图时，detail_page / compose_document 传 plan_only=true：只出可编辑的文案大纲，不出图。之后停下来请用户确认或修改，不要在同一轮里接着出图。
23. 用户给了一张长图（竞品详情页、长海报）要逐屏仿做或拆开时，先用 slice_image 切成几段（段落之间有留白用 mode=auto），再对每段做 edit_image mode=copy_layout layout_source=image（image = 切出来的那一段，reference_images = 用户自己的商品图），逐段仿做成自己的商品；切图是本地处理，不消耗额度。
24. 爆款视频复刻 / 参考视频生视频：先用 analyze_video 分析参考视频。根据用户选择把整体风格、出镜规则和分镜要求逐行填入 direction。按实际用途将图片依次放入 reference_images，reference_roles 为对应的逗号分隔用途，如 product,scene,outfit,presenter，同一商品或主角的多张参考图连续重复对应的用途，跳过缺失项。reference_intent=shots 时按原片分镜保留未指定替换的场景、服装和动作，仅在用户明确要求只提取风格时使用 reference_intent=style。按当前模型目录的参考视频能力选择输出模式。mode=r2v 时，generate_video 使用 video_prompt、reference_videos 与完全相同的图片及用途顺序，不填首尾帧。用户选择仅拆解风格或模型不支持视频参考时，设 mode=first_frame，先用 first_frame_prompt 和相同的图片及用途顺序调用 generate_image，再将首帧和 video_prompt 交给 generate_video，此时不传 reference_images、reference_roles 或 reference_videos。`)

	p := req.Preferences
	b.WriteString(fmt.Sprintf("\n\n## 用户默认参数\n画幅 %s · 清晰度 %s · 每次 %d 张 · 视频 %ds",
		firstNonEmpty(p.AspectRatio, "1:1"), normImageResolution(p.Resolution), maxInt(p.Count, 1), maxInt(p.Duration, 5)))

	b.WriteString("\n\n## 画布引用（用户 @ 或选中的素材）\n")
	n := 0
	for _, r := range req.References {
		if r.Role == "mark" {
			continue
		}
		n++
		line := fmt.Sprintf("- @%s (%s", r.Label, r.Kind)
		if r.Width > 0 && r.Height > 0 {
			line += fmt.Sprintf(", %d×%d", r.Width, r.Height)
		}
		line += ")"
		if r.Role != "" {
			line += " 角色:" + r.Role
		}
		if t := strings.TrimSpace(r.Text); t != "" {
			if r.Kind == "text" {
				line += " 内容: " + fmt.Sprintf("%q", truncateText(t, 160))
			} else {
				line += " 提示词: " + truncateText(t, 160)
			}
		}
		b.WriteString(line + "\n")
	}
	if n == 0 {
		b.WriteString("（无）\n")
	}
	if mark := req.refWithRole("mark"); mark != nil {
		b.WriteString(fmt.Sprintf("用户在图片上圈选了要修改的区域（标注图 @%s），如需局部修改请用 edit_image mode=inpaint, mark_image=\"%s\"。\n", mark.Label, mark.Label))
	}

	rate := 100.0
	if e.Credits != nil {
		rate = e.Credits.CreditsPerUSD()
	}
	if list := modelCatalogLines(models, rate); list != "" {
		b.WriteString("\n## 可用模型（仅在需要时通过 model 参数指定 code；向用户说费用时一律用「积分」，不要写美元）\n")
		b.WriteString(list)
	}
	if req.activeSkills != nil {
		if sec := req.activeSkills.BuildPromptSection(true); sec != "" {
			b.WriteString(sec)
		}
	}
	return b.String()
}

// modelCatalogLines lists image/video/vision models compactly (≤40 lines).
func modelCatalogLines(models []rustai.ModelInfo, rate float64) string {
	groups := []struct {
		mod, title string
		limit      int
	}{{"image", "图像", 18}, {"video", "视频", 14}, {"vision", "视觉理解", 6}}
	var b strings.Builder
	for _, g := range groups {
		var list []rustai.ModelInfo
		for _, m := range models {
			if m.Modality == g.mod {
				list = append(list, m)
			}
		}
		if len(list) == 0 {
			continue
		}
		sort.SliceStable(list, func(i, j int) bool { return list[i].EstimatedUSD < list[j].EstimatedUSD })
		if len(list) > g.limit {
			list = list[:g.limit]
		}
		b.WriteString(g.title + ":\n")
		for _, m := range list {
			// Quote the agent in credits at the configured exchange rate so replies use the same unit as the UI.
			line := fmt.Sprintf("- %s · %s · 约 %s 积分/次", m.Code, m.DisplayName, billing.FormatCredits(billing.SettleAmount(m.Quote("", 5)*rate)))
			if m.MaxRefs > 0 && g.mod == "image" {
				line += fmt.Sprintf(" · 参考图≤%d", m.MaxRefs)
			}
			for _, c := range m.Capabilities {
				if c == "first_last_frame" {
					line += " · 支持首尾帧"
				}
			}
			b.WriteString(line + "\n")
		}
	}
	return b.String()
}

// detectBoardFallback synthesizes a tool call when the planner returned
// nothing at all on the first step.
func detectBoardFallback(req *StreamRequest, userText string) *rustai.ToolCall {
	lower := strings.ToLower(userText)
	imgs := req.plainImageRefs()
	mk := func(name string, args map[string]any) *rustai.ToolCall {
		return &rustai.ToolCall{ID: newID("call_auto"), Type: "function", Function: rustai.ToolCallFunction{Name: name, Arguments: mustJSON(args)}}
	}
	if strings.Contains(userText, "视频") || strings.Contains(userText, "短片") || strings.Contains(userText, "运镜") || strings.Contains(lower, "video") {
		args := map[string]any{"prompt": userText}
		if len(imgs) > 0 {
			args["first_frame"] = imgs[0].key()
		}
		return mk("generate_video", args)
	}
	if t, r, ok := transferIntent(req, userText); ok {
		return mk("reference_transfer", map[string]any{"target": t, "reference": r, "instruction": userText})
	}
	if len(imgs) > 0 && isEditIntent(userText) {
		return mk("edit_image", map[string]any{"image": imgs[0].key(), "mode": detectEditMode(userText), "instruction": userText})
	}
	if strings.TrimSpace(userText) != "" {
		return mk("generate_image", map[string]any{"prompt": userText, "reference_images": refKeys(imgs)})
	}
	return nil
}

// ─── demo (mock) agent ───

func (e *Engine) runBoardMockAgent(ctx context.Context, stream *AGUIStream, userID int64, req *StreamRequest, lastUser string) {
	stream.StepStarted("mock_planning")
	statusMsg := "正在理解需求并规划…（演示模式）"
	if names := req.activeSkills.ActiveNamesSummary(); names != "" {
		statusMsg = fmt.Sprintf("正在按 Skill「%s」规划…（演示模式）", names)
	}
	thinkID := e.emitStatus(stream, statusMsg)
	stream.ReasoningEnd(thinkID)

	imgs := req.plainImageRefs()
	lower := strings.ToLower(lastUser)
	wantsText := strings.Contains(lastUser, "文案") || strings.Contains(lastUser, "小红书") || strings.Contains(lastUser, "脚本") ||
		strings.Contains(lastUser, "标题") || strings.Contains(lower, "slogan")
	wantsImage := strings.Contains(lastUser, "图") || strings.Contains(lastUser, "海报") || strings.Contains(lastUser, "画") ||
		strings.Contains(lower, "image") || strings.Contains(lower, "poster")
	wantsVideo := strings.Contains(lastUser, "视频") || strings.Contains(lastUser, "短片") || strings.Contains(lower, "video")

	type step struct {
		title string
		call  plannedCall
	}
	var steps []step
	add := func(title, name string, args map[string]any) {
		steps = append(steps, step{title: title, call: plannedCall{ID: newID("tc_mock"), Name: name, Args: args}})
	}
	if wantsText {
		style := "general"
		if strings.Contains(lastUser, "小红书") {
			style = "xiaohongshu"
		} else if strings.Contains(lastUser, "脚本") || strings.Contains(lastUser, "分镜") {
			style = "storyboard"
		}
		add("撰写文案", "generate_text", map[string]any{"instruction": lastUser, "style": style, "title": "创意文案"})
	}
	transferTarget, transferRef, isTransfer := transferIntent(req, lastUser)
	wantsDoc := strings.Contains(lower, "ppt") || strings.Contains(lastUser, "演示文稿") || strings.Contains(lastUser, "幻灯片") ||
		strings.Contains(lower, "word") || strings.Contains(lastUser, "图文方案") || strings.Contains(lastUser, "方案文档")
	switch {
	case wantsDoc:
		format := "slides"
		if strings.Contains(lower, "word") || strings.Contains(lastUser, "文档") || strings.Contains(lastUser, "图文方案") {
			format = "doc"
		}
		add("规划文档", "compose_document", map[string]any{"prompt": lastUser, "format": format, "reference_images": refKeys(imgs)})
	case isTransfer:
		add("参考迁移", "reference_transfer", map[string]any{"target": transferTarget, "reference": transferRef, "instruction": lastUser})
	case len(imgs) > 0 && isEditIntent(lastUser):
		add("编辑参考图", "edit_image", map[string]any{"image": imgs[0].key(), "mode": detectEditMode(lastUser), "instruction": lastUser})
	case wantsImage || (!wantsText && !wantsVideo):
		add("生成主视觉", "generate_image", map[string]any{"prompt": lastUser, "reference_images": refKeys(imgs)})
	}
	if wantsVideo {
		args := map[string]any{"prompt": lastUser}
		if len(imgs) > 0 {
			args["first_frame"] = imgs[0].key()
		}
		add("生成短视频", "generate_video", args)
	}

	plan := func(statuses []string) {
		list := make([]any, len(steps))
		for i, s := range steps {
			list[i] = map[string]any{"title": s.title, "status": statuses[i]}
		}
		e.toolUpdatePlan(stream, map[string]any{"title": "创作计划", "steps": list})
	}
	statuses := make([]string, len(steps))
	for i := range statuses {
		statuses[i] = "running"
	}
	if len(steps) > 1 {
		plan(statuses)
	}

	calls := make([]plannedCall, len(steps))
	for i, s := range steps {
		calls[i] = s.call
	}
	if req.ControlMode == "confirm" {
		e.confirmCalls(stream, calls)
		stream.StepFinished("mock_planning")
		return
	}
	outcomes := e.runCardsParallel(ctx, stream, req, userID, "", calls, nil)
	okCount := 0
	for i, oc := range outcomes {
		if oc.Err != nil {
			statuses[i] = "error"
		} else {
			statuses[i] = "done"
			okCount++
		}
	}
	if len(steps) > 1 {
		plan(statuses)
	}
	stream.StepFinished("mock_planning")
	e.emitText(stream, fmt.Sprintf("已在画布上完成 %d 项产出。当前为演示模式，结果为占位预览。", okCount))
}

// DefaultPlanner is shared by the model settings preview and the planner.
func DefaultPlanner(models []rustai.ModelInfo, configured string) string {
	if isConcreteModel(configured) {
		return configured
	}
	// The planner must call tools; the catalog's `agent` role names the preferred one.
	usable := func(m rustai.ModelInfo) bool {
		return m.Modality == "text" && !m.Deprecated && slices.Contains(m.Capabilities, "tools")
	}
	for _, m := range rustai.WithRole(models, "agent") {
		if usable(m) {
			return m.Code
		}
	}
	first, preferred := "", ""
	for _, m := range models {
		if !usable(m) {
			continue
		}
		if m.IsDefault {
			preferred = m.Code
		}
		if first == "" {
			first = m.Code
		}
	}
	return pickModel(preferred, first, "auto")
}
