package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/mediatools"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/skills"
	"creator-backend/internal/storage"
	"creator-backend/internal/workflow"
)

type Attachment struct {
	Kind string `json:"kind"` // image | video | text
	Name string `json:"name,omitempty"`
	URL  string `json:"url"`
}

type CanvasNodeSummary struct {
	NodeKey  string         `json:"node_key"`
	Type     string         `json:"type"`
	Label    string         `json:"label,omitempty"`
	Status   string         `json:"status,omitempty"`
	Text     string         `json:"text,omitempty"`
	ImageURL string         `json:"image_url,omitempty"`
	VideoURL string         `json:"video_url,omitempty"`
	Config   map[string]any `json:"config,omitempty"`
}

type CanvasContext struct {
	WorkflowID       pubid.ID            `json:"workflow_id,omitempty"`
	SelectedNodeKeys []string            `json:"selected_node_keys,omitempty"`
	Nodes            []CanvasNodeSummary `json:"nodes,omitempty"`
}

type Preferences struct {
	TextModel     string   `json:"text_model,omitempty"`
	ImageModel    string   `json:"image_model,omitempty"`
	VideoModel    string   `json:"video_model,omitempty"`
	VisionModel   string   `json:"vision_model,omitempty"`
	AgentModel    string   `json:"agent_model,omitempty"`
	Models        []string `json:"models,omitempty"` // multi-model compare list (direct image/video modes)
	EnhancePrompt bool     `json:"enhance_prompt,omitempty"`
	AspectRatio   string   `json:"aspect_ratio,omitempty"`
	Resolution    string   `json:"resolution,omitempty"`
	Count         int      `json:"count,omitempty"`
	Duration      int      `json:"duration,omitempty"`
	GenerateAudio *bool    `json:"generate_audio,omitempty"`
	// Prefer these video settings when the agent receives separate image and video options.
	VideoAspectRatio string `json:"video_aspect_ratio,omitempty"`
	VideoResolution  string `json:"video_resolution,omitempty"`
	// Default camera movement and motion strength for generate_video.
	VideoCamera string `json:"video_camera,omitempty"`
	VideoMotion string `json:"video_motion,omitempty"`
}

type HistoryMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type StreamRequest struct {
	ThreadID      string           `json:"thread_id"`
	ProjectID     pubid.ID         `json:"project_id"` // Public ID with support for legacy numeric IDs
	Messages      []HistoryMessage `json:"messages"`
	Attachments   []Attachment     `json:"attachments,omitempty"`
	CanvasContext CanvasContext    `json:"canvas_context,omitempty"`
	ControlMode   string           `json:"control_mode,omitempty"` // "auto" | "confirm"
	Preferences   Preferences      `json:"preferences,omitempty"`
	ModeHint      string           `json:"mode_hint,omitempty"` // image | video | text | workflow | auto
	Surface       string           `json:"surface,omitempty"`   // "board" | "workflow" (default)
	References    []Reference      `json:"references,omitempty"`
	// SkillIDs lists explicitly selected public IDs. Merge slash commands, always-on skills and automatic matches.
	SkillIDs []pubid.ID `json:"skill_ids,omitempty"`
	// Source "node" executes the exact canvas parameters without rewriting the requested operation.
	Source string `json:"source,omitempty"`

	// activeSkills caches the resolved skills and discovery catalog for this turn. Exclude it from serialization.
	activeSkills *skills.TurnSkills
}

type DirectToolRequest struct {
	Continuation  string         `json:"continuation,omitempty"`
	ThreadID      string         `json:"thread_id"`
	ProjectID     pubid.ID       `json:"project_id"`
	ToolCallID    string         `json:"tool_call_id,omitempty"`
	ToolName      string         `json:"tool_name"`
	Args          map[string]any `json:"args"`
	Attachments   []Attachment   `json:"attachments,omitempty"`
	CanvasContext CanvasContext  `json:"canvas_context,omitempty"`
	Preferences   Preferences    `json:"preferences,omitempty"`
	Surface       string         `json:"surface,omitempty"`
	References    []Reference    `json:"references,omitempty"`
	Source        string         `json:"source,omitempty"`
}

// Engine runs the multi-modal AG-UI 1.0 streaming creative agent on top of the AI compute engine.
type Engine struct {
	Cfg      *config.Config
	DB       *sql.DB
	Storage  *storage.Service
	RustAI   *rustai.Client
	Executor *workflow.Executor
	// Credits is the optional ledger. See credits.go for reservations and settlement.
	Credits *billing.Service

	approvals    boardApprovals
	mockVideoMu  sync.Mutex
	mockVideoURL string
}

func NewEngine(cfg *config.Config, db *sql.DB, store *storage.Service, rustClient *rustai.Client, exec *workflow.Executor) *Engine {
	return &Engine{
		Cfg:      cfg,
		DB:       db,
		Storage:  store,
		RustAI:   rustClient,
		Executor: exec,
	}
}

// StreamRun executes a full AG-UI 1.0 SSE turn.
//
// CRITICAL ARCHITECTURE FIX:
//  1. Explicit modality modes (`image`, `video`, `text`, `workflow`) route DIRECTLY
//     to the exact Rust AI gateway endpoint (`/v1/images/generations`, `/v1/videos/generations`,
//     streaming `/v1/chat/completions`) with ZERO wasted intermediary LLM chat calls!
//  2. In `auto` (Smart Agent) mode, tool-planning calls `POST /v1/chat/completions` with
//     `stream: false` + `tools` because the hosted gateway's streaming path strips `tool_calls`
//     while non-streaming returns full native OpenAI `choices[0].message.tool_calls`!
//  3. After tool execution, final prose streams cleanly via `stream: true` (no tools).
func (e *Engine) StreamRun(ctx context.Context, stream *AGUIStream, userID int64, req *StreamRequest) {
	if req.ThreadID == "" {
		req.ThreadID = fmt.Sprintf("thread_%d", time.Now().UnixMilli())
	}
	runID := fmt.Sprintf("run_%d", time.Now().UnixMilli())
	stream.RunStarted(req.ThreadID, runID)
	defer stream.RunFinished(req.ThreadID, runID)
	// Load the talent description and reject disabled profiles or expired consent.
	if err := e.prepareRefs(ctx, userID, req); err != nil {
		stream.RunError(err.Error(), "talent_unavailable")
		return
	}

	// Resolve explicit choices, slash commands, always-on skills, keyword matches and the discovery catalog.
	e.resolveTurnSkills(ctx, stream, userID, req)

	apiKey := e.Executor.ResolveRustAIKey(ctx, userID)

	if req.Surface == "board" {
		e.persistInlineReferences(ctx, userID, req)
		e.streamBoard(ctx, stream, userID, apiKey, req)
		return
	}

	// Persist any pasted/dropped data:image attachments immediately so tools & canvas share stable URLs
	for i := range req.Attachments {
		if strings.HasPrefix(req.Attachments[i].URL, "data:") {
			if sf, err := e.Storage.SaveBase64(req.Attachments[i].URL, "", "uploads"); err == nil {
				req.Attachments[i].URL = sf.URL
				e.insertAsset(ctx, userID, req.ProjectID.Int64(), sf, 0)
			}
		}
	}

	// Zero-config local demo mode when no engine API key is bound & AI_PROVIDER=mock
	if apiKey == "" && e.Cfg.AIProvider == "mock" {
		e.runSmartMockAgent(ctx, stream, userID, req)
		return
	}

	if apiKey == "" {
		e.emitMissingKey(stream)
		return
	}

	lastUser := lastUserMessage(req)
	hint := strings.ToLower(strings.TrimSpace(req.ModeHint))

	// ---- DIRECT DETERMINISTIC MODES (100% accurate, zero wasted gpt-5-mini chat!) ----
	switch hint {
	case "image":
		e.runDirectImageMode(ctx, stream, userID, apiKey, req, lastUser)
		return
	case "video":
		e.runDirectVideoMode(ctx, stream, userID, apiKey, req, lastUser)
		return
	case "text":
		e.runDirectTextMode(ctx, stream, userID, apiKey, req, lastUser)
		return
	case "workflow":
		e.runDirectWorkflowMode(ctx, stream, userID, apiKey, req, lastUser)
		return
	}

	// ---- SMART AGENT AUTO MODE (Multi-Step Native Function Calling via stream:false) ----
	e.runAutoAgentLoop(ctx, stream, userID, apiKey, req, lastUser)
}

func (e *Engine) runDirectImageMode(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, prompt string) {
	refImg := firstAttachmentImage(req)
	srcKey := ""
	if refImg == "" {
		// If user selected a single image node on canvas and asks to edit it, use it!
		if len(req.CanvasContext.SelectedNodeKeys) > 0 {
			refImg = firstCanvasImage(req)
			srcKey = firstSelectedCanvasNodeKey(req)
		}
	}

	isEdit := refImg != "" && isEditIntent(prompt)
	toolName := "generate_image"
	args := map[string]any{
		"prompt":          prompt,
		"aspect_ratio":    firstNonEmpty(req.Preferences.AspectRatio, "1:1"),
		"resolution":      firstNonEmpty(req.Preferences.Resolution, "2K"),
		"count":           maxInt(req.Preferences.Count, 1),
		"model":           firstNonEmpty(req.Preferences.ImageModel, e.Cfg.RustAIImageModel, "image/default"),
		"reference_image": refImg,
		"source_node_key": srcKey,
	}
	if isEdit {
		toolName = "edit_image"
		mode := detectEditMode(prompt)
		args = map[string]any{
			"mode":            mode,
			"image_url":       refImg,
			"instruction":     prompt,
			"aspect_ratio":    firstNonEmpty(req.Preferences.AspectRatio, "1:1"),
			"resolution":      firstNonEmpty(req.Preferences.Resolution, "2K"),
			"model":           firstNonEmpty(req.Preferences.ImageModel, e.Cfg.RustAIImageModel, "image/default"),
			"source_node_key": srcKey,
		}
	}

	if req.ControlMode == "confirm" {
		tcID := fmt.Sprintf("confirm_%d", time.Now().UnixMilli())
		stream.ConfirmationRequired(tcID, toolName, ToolDisplayTitle(toolName), describePlannedTool(toolName, args), args)
		return
	}

	tcID := fmt.Sprintf("tc_img_%d", time.Now().UnixMilli())
	stream.ToolCallStart(tcID, toolName, ToolDisplayTitle(toolName))
	stream.ToolCallArgs(tcID, mustJSON(args))
	res, err := e.ExecuteTool(ctx, stream, req, userID, apiKey, tcID, toolName, args)
	if err != nil {
		e.toolFailure(stream, tcID, toolName, err)
		stream.ToolCallEnd(tcID)
		return
	}
	stream.ToolCallResult(tcID, toolName, res, "")
	stream.ToolCallEnd(tcID)
}

func (e *Engine) runDirectVideoMode(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, prompt string) {
	imgURL := firstAttachmentImage(req)
	srcKey := ""
	if imgURL == "" && len(req.CanvasContext.SelectedNodeKeys) > 0 {
		imgURL = firstCanvasImage(req)
		srcKey = firstSelectedCanvasNodeKey(req)
	}
	dur := req.Preferences.Duration
	if dur < 4 || dur > 12 {
		dur = 5
	}
	genAudio := true
	if req.Preferences.GenerateAudio != nil {
		genAudio = *req.Preferences.GenerateAudio
	}
	args := map[string]any{
		"prompt":          prompt,
		"image_url":       imgURL,
		"aspect_ratio":    firstNonEmpty(req.Preferences.AspectRatio, "16:9"),
		"duration":        dur,
		"resolution":      firstNonEmpty(req.Preferences.Resolution, "720p"),
		"generate_audio":  genAudio,
		"model":           firstNonEmpty(req.Preferences.VideoModel, e.Cfg.RustAIVideoModel, "video/default"),
		"source_node_key": srcKey,
	}

	if req.ControlMode == "confirm" {
		tcID := fmt.Sprintf("confirm_%d", time.Now().UnixMilli())
		stream.ConfirmationRequired(tcID, "generate_video", ToolDisplayTitle("generate_video"), describePlannedTool("generate_video", args), args)
		return
	}

	tcID := fmt.Sprintf("tc_vid_%d", time.Now().UnixMilli())
	stream.ToolCallStart(tcID, "generate_video", ToolDisplayTitle("generate_video"))
	stream.ToolCallArgs(tcID, mustJSON(args))
	res, err := e.ExecuteTool(ctx, stream, req, userID, apiKey, tcID, "generate_video", args)
	if err != nil {
		e.toolFailure(stream, tcID, "generate_video", err)
		stream.ToolCallEnd(tcID)
		return
	}
	stream.ToolCallResult(tcID, "generate_video", res, "")
	stream.ToolCallEnd(tcID)
}

func (e *Engine) runDirectTextMode(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, prompt string) {
	msgID := fmt.Sprintf("msg_%d", time.Now().UnixMilli())
	model := firstNonEmpty(req.Preferences.TextModel, e.Cfg.RustAITextModel, "auto")

	msgs := []rustai.ChatMessage{
		{Role: "system", Content: "你是顶级创意文案与视觉策划总监。直接输出高质量、排版清晰、可直接使用的中文文案、脚本或英文生图提示词。"},
	}
	for _, m := range req.Messages {
		role := m.Role
		if role != "user" && role != "assistant" {
			role = "user"
		}
		msgs = append(msgs, rustai.ChatMessage{Role: role, Content: m.Content})
	}

	stream.TextStart(msgID)
	res, err := BilledChat(ctx, e.Credits, userID, "文本对话", e.RustAI, apiKey, rustai.ChatRequest{
		Model:    model,
		Messages: msgs,
	}, &rustai.ChatStreamCallbacks{
		OnText: func(delta string) {
			stream.TextContent(msgID, delta)
		},
	})
	stream.TextEnd(msgID)
	if err != nil {
		stream.RunError(e.errText(err), "text_error")
		return
	}

	// Sync text output as a reusable canvas node + tool card
	if res != nil && strings.TrimSpace(res.Text) != "" {
		nodeKey := fmt.Sprintf("rust_ai_llm_%d", time.Now().UnixMilli()%1000000)
		stream.StateDelta([]map[string]any{
			{
				"op": "add_node",
				"node": map[string]any{
					"node_key":    nodeKey,
					"type":        "rust_ai_llm",
					"config_json": map[string]any{"model": res.Model, "prompt": prompt},
					"status":      "success",
					"result":      map[string]any{"text": res.Text, "json": map[string]any{"text": res.Text, "model": res.Model}},
				},
			},
		})
	}
}

func (e *Engine) runDirectWorkflowMode(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, prompt string) {
	tcID := fmt.Sprintf("tc_wf_%d", time.Now().UnixMilli())
	args := map[string]any{
		"title": "多模态自动化工作流",
		"nodes": []any{
			map[string]any{"key": "brief_1", "type": "text_prompt", "config": map[string]any{"text": prompt}},
			map[string]any{"key": "llm_1", "type": "rust_ai_llm", "config": map[string]any{"model": firstNonEmpty(req.Preferences.TextModel, "auto"), "system_prompt": "将用户需求扩写为高精度商业摄影英文提示词"}},
			map[string]any{"key": "img_1", "type": "rust_ai_image", "config": map[string]any{"model": firstNonEmpty(req.Preferences.ImageModel, "image/default"), "aspect": firstNonEmpty(req.Preferences.AspectRatio, "3:4"), "resolution": firstNonEmpty(req.Preferences.Resolution, "2K"), "count": 1}},
			map[string]any{"key": "qa_1", "type": "rust_ai_qa", "config": map[string]any{"model": "vision/default"}},
		},
		"edges": []any{
			map[string]any{"source": "brief_1", "target": "llm_1", "source_handle": "text", "target_handle": "prompt"},
			map[string]any{"source": "llm_1", "target": "img_1", "source_handle": "text", "target_handle": "prompt"},
			map[string]any{"source": "img_1", "target": "qa_1", "source_handle": "image", "target_handle": "image"},
		},
	}
	stream.ToolCallStart(tcID, "build_workflow", ToolDisplayTitle("build_workflow"))
	stream.ToolCallArgs(tcID, mustJSON(args))
	res, err := e.ExecuteTool(ctx, stream, req, userID, apiKey, tcID, "build_workflow", args)
	if err != nil {
		e.toolFailure(stream, tcID, "build_workflow", err)
	} else {
		stream.ToolCallResult(tcID, "build_workflow", res, "")
	}
	stream.ToolCallEnd(tcID)
}

func (e *Engine) runAutoAgentLoop(ctx context.Context, stream *AGUIStream, userID int64, apiKey string, req *StreamRequest, lastUser string) {
	chatMsgs := e.buildChatMessages(req)
	tools := ToolSchemasFor("workflow")
	textModel := firstNonEmpty(req.Preferences.TextModel, e.Cfg.RustAITextModel, "auto")

	const maxSteps = 4
	didCallTool := false

	for step := 1; step <= maxSteps; step++ {
		if ctx.Err() != nil {
			return
		}
		stepName := fmt.Sprintf("agent_step_%d", step)
		stream.StepStarted(stepName)

		msgID := fmt.Sprintf("msg_%d_%d", time.Now().UnixMilli(), step)
		stream.ReasoningStart(msgID)
		stream.ReasoningContent(msgID, fmt.Sprintf("正在规划第 %d 步创作执行方案…", step))

		// CRITICAL: Use stream:false when passing `tools` so rust-engine returns native `res.ToolCalls`!
		res, err := BilledChat(ctx, e.Credits, userID, "智能体规划", e.RustAI, apiKey, rustai.ChatRequest{
			Model:    textModel,
			Messages: chatMsgs,
			Tools:    tools,
		}, nil)
		if err != nil {
			stream.ReasoningEnd(msgID)
			stream.StepFinished(stepName)
			stream.RunError(e.errText(err), "llm_error")
			return
		}

		if res.Reasoning != "" {
			stream.ReasoningContent(msgID, "\n"+res.Reasoning)
		}
		stream.ReasoningEnd(msgID)

		// Bulletproof Intent Guard: if step 1 returned 0 tool calls even though user clearly
		// requested image/video generation or editing, synthesize the exact tool call so it NEVER
		// degenerates into a text-only response!
		if len(res.ToolCalls) == 0 && !didCallTool {
			if fallback := detectFallbackMediaTool(req, lastUser); fallback != nil {
				res.ToolCalls = []rustai.ToolCall{*fallback}
			}
		}

		// No tool calls -> emit assistant prose cleanly and finish
		if len(res.ToolCalls) == 0 {
			if strings.TrimSpace(res.Text) != "" {
				stream.TextStart(msgID)
				stream.TextContent(msgID, res.Text)
				stream.TextEnd(msgID)
			}
			stream.StepFinished(stepName)
			return
		}

		didCallTool = true
		chatMsgs = append(chatMsgs, rustai.ChatMessage{
			Role:      "assistant",
			Content:   res.Text,
			ToolCalls: res.ToolCalls,
		})

		// Human-in-the-Loop approval pause in confirm mode
		if req.ControlMode == "confirm" {
			for i, tc := range res.ToolCalls {
				args := parseJSONArgs(tc.Function.Arguments)
				tcID := firstNonEmpty(tc.ID, fmt.Sprintf("confirm_%d_%d", time.Now().UnixMilli(), i))
				stream.ConfirmationRequired(tcID, tc.Function.Name, ToolDisplayTitle(tc.Function.Name), describePlannedTool(tc.Function.Name, args), args)
			}
			stream.StepFinished(stepName)
			return
		}

		// Execute every tool call (calling REAL /v1/images/generations, /v1/videos/generations, etc.!)
		for i, tc := range res.ToolCalls {
			tcID := firstNonEmpty(tc.ID, fmt.Sprintf("tc_%d_%d", step, i))
			args := parseJSONArgs(tc.Function.Arguments)
			stream.ToolCallStart(tcID, tc.Function.Name, ToolDisplayTitle(tc.Function.Name))
			stream.ToolCallArgs(tcID, mustJSON(args))

			toolResult, tErr := e.ExecuteTool(ctx, stream, req, userID, apiKey, tcID, tc.Function.Name, args)
			if tErr != nil {
				msg := e.toolFailure(stream, tcID, tc.Function.Name, tErr)
				stream.ToolCallEnd(tcID)
				chatMsgs = append(chatMsgs, rustai.ChatMessage{
					Role:       "tool",
					ToolCallID: tcID,
					Name:       tc.Function.Name,
					Content:    mustJSON(map[string]any{"error": msg}),
				})
				continue
			}

			stream.ToolCallResult(tcID, tc.Function.Name, toolResult, "")
			stream.ToolCallEnd(tcID)
			chatMsgs = append(chatMsgs, rustai.ChatMessage{
				Role:       "tool",
				ToolCallID: tcID,
				Name:       tc.Function.Name,
				Content:    mustJSON(toolResult),
			})
		}
		stream.StepFinished(stepName)
	}
}

// StreamDirectTool executes a single tool directly over AG-UI SSE (used for
// 1-click magic edit pills, Human-in-the-Loop approvals, and parameter tweaks).
func (e *Engine) StreamDirectTool(ctx context.Context, stream *AGUIStream, userID int64, req *DirectToolRequest) {
	threadID := firstNonEmpty(req.ThreadID, fmt.Sprintf("thread_%d", time.Now().UnixMilli()))
	runID := fmt.Sprintf("run_tool_%d", time.Now().UnixMilli())
	tcID := firstNonEmpty(req.ToolCallID, fmt.Sprintf("tc_%d", time.Now().UnixMilli()))

	stream.RunStarted(threadID, runID)
	defer stream.RunFinished(threadID, runID)

	apiKey := e.Executor.ResolveRustAIKey(ctx, userID)
	if req.Continuation != "" {
		e.resumeBoard(ctx, stream, userID, apiKey, req)
		return
	}
	proxyReq := &StreamRequest{
		ThreadID:      threadID,
		ProjectID:     req.ProjectID,
		Attachments:   req.Attachments,
		CanvasContext: req.CanvasContext,
		Preferences:   req.Preferences,
		Surface:       req.Surface,
		References:    req.References,
		Source:        req.Source,
	}
	if err := e.prepareRefs(ctx, userID, proxyReq); err != nil {
		stream.ToolCallStart(tcID, req.ToolName, toolCardTitle(req.ToolName, req.Args))
		e.toolFailure(stream, tcID, req.ToolName, err)
		stream.ToolCallEnd(tcID)
		return
	}
	if proxyReq.Surface == "board" {
		e.persistInlineReferences(ctx, userID, proxyReq)
		if req.ToolName == "update_plan" {
			e.toolUpdatePlan(stream, req.Args)
			return
		}
	}

	// Direct canvas calls bypass flow preparation. Resolve the same defaults
	// for saved nodes with empty fields, before showing the card or reserving.
	if req.Source == "node" && e.DB != nil && apiKey != "" && !UsesMediaRoute(req.ToolName, req.Args) {
		if req.Args == nil {
			req.Args = map[string]any{}
		}
		catalog, err := mediatools.Allowed(ctx, e.DB, e.CatalogForKey(ctx, apiKey))
		if err == nil {
			var calls []ModelCall
			calls, err = e.ModelCalls(ctx, userID, catalog, nil)
			if err == nil {
				ApplyNodeModels(calls, req.ToolName, req.Args, false)
			}
		}
		if err != nil {
			stream.ToolCallStart(tcID, req.ToolName, toolCardTitle(req.ToolName, req.Args))
			stream.ToolCallResult(tcID, req.ToolName, nil, "无法读取模型配置，请稍后重试")
			stream.ToolCallEnd(tcID)
			return
		}
	}
	_, _ = e.runToolCard(ctx, stream, proxyReq, userID, apiKey, tcID, req.ToolName, req.Args, nil)
}

func (e *Engine) buildChatMessages(req *StreamRequest) []rustai.ChatMessage {
	var ctxBuf strings.Builder
	ctxBuf.WriteString(`你是 **Creator Studio** 的顶级多模态创作总监。
你必须通过调用工具来真正生成或编辑作品，严禁只口头描述而不调用工具！

核心规则：
1. 用户要求画图/生图/海报/主图/封面 → 必须调用 generate_image（将 prompt 转为高精度英文商业摄影提示词）。
2. 用户要求改图/换背景/去背/抠图/放大/风格迁移 → 必须调用 edit_image。
3. 用户要求做视频/生成视频/图生视频/运镜 → 必须调用 generate_video。
4. 用户要求写文案/小红书/脚本/润色 → 调用 generate_text。
5. 用户要求分析图片/质检/反推提示词 → 调用 analyze_image。
6. 用户要求“既写文案又出图再转视频” → 连续多步调用工具，把上一步生成的图片 url 传给下一步！
7. 工具全部完成后，用 1 句简短中文总结即可。`)

	if req.Preferences.AspectRatio != "" || req.Preferences.ImageModel != "" || req.Preferences.VideoModel != "" {
		ctxBuf.WriteString(fmt.Sprintf("\n\n用户当前参数设置：aspect_ratio=%s, resolution=%s, count=%d, duration=%ds, image_model=%s, video_model=%s",
			firstNonEmpty(req.Preferences.AspectRatio, "1:1"),
			firstNonEmpty(req.Preferences.Resolution, "2K"),
			maxInt(req.Preferences.Count, 1),
			maxInt(req.Preferences.Duration, 5),
			firstNonEmpty(req.Preferences.ImageModel, "image/default"),
			firstNonEmpty(req.Preferences.VideoModel, "video/default"),
		))
	}

	if len(req.CanvasContext.Nodes) > 0 {
		ctxBuf.WriteString("\n\n【当前作品/画布上下文】\n")
		if len(req.CanvasContext.SelectedNodeKeys) > 0 {
			ctxBuf.WriteString("当前选中节点：" + strings.Join(req.CanvasContext.SelectedNodeKeys, ", ") + "\n")
		}
		limit := len(req.CanvasContext.Nodes)
		if limit > 20 {
			limit = 20
		}
		for i := 0; i < limit; i++ {
			n := req.CanvasContext.Nodes[i]
			line := fmt.Sprintf("- @%s (%s)", n.NodeKey, n.Type)
			if n.ImageURL != "" {
				line += " image_url=" + n.ImageURL
			}
			if n.VideoURL != "" {
				line += " video_url=" + n.VideoURL
			}
			if n.Text != "" {
				t := n.Text
				if len([]rune(t)) > 100 {
					t = string([]rune(t)[:100]) + "…"
				}
				line += " text=" + fmt.Sprintf("%q", t)
			}
			ctxBuf.WriteString(line + "\n")
		}
	}

	if len(req.Attachments) > 0 {
		ctxBuf.WriteString("\n【本轮用户上传参考图】\n")
		for i, att := range req.Attachments {
			ctxBuf.WriteString(fmt.Sprintf("- 附件%d (%s): %s\n", i+1, att.Kind, att.URL))
		}
	}
	if req.activeSkills != nil {
		if sec := req.activeSkills.BuildPromptSection(false); sec != "" {
			ctxBuf.WriteString(sec)
		}
	}

	msgs := make([]rustai.ChatMessage, 0, len(req.Messages)+1)
	msgs = append(msgs, rustai.ChatMessage{Role: "system", Content: ctxBuf.String()})
	for _, m := range req.Messages {
		role := m.Role
		if role != "user" && role != "assistant" {
			role = "user"
		}
		msgs = append(msgs, rustai.ChatMessage{Role: role, Content: m.Content})
	}
	return msgs
}

// runSmartMockAgent provides zero-config demo mode when AI_PROVIDER=mock and no key is bound.
func (e *Engine) runSmartMockAgent(ctx context.Context, stream *AGUIStream, userID int64, req *StreamRequest) {
	lastUser := lastUserMessage(req)
	msgID := fmt.Sprintf("msg_%d", time.Now().UnixMilli())
	stream.StepStarted("mock_planning")

	stream.ReasoningStart(msgID)
	stream.ReasoningContent(msgID, "正在解析创作意图并匹配最优工具链… ")
	time.Sleep(100 * time.Millisecond)

	lower := strings.ToLower(lastUser)
	hint := strings.ToLower(req.ModeHint)
	hasImg := firstAttachmentImage(req) != "" || firstCanvasImage(req) != ""

	type plannedCall struct {
		name string
		args map[string]any
	}
	var calls []plannedCall

	switch {
	case hint == "workflow" || strings.Contains(lastUser, "工作流") || strings.Contains(lastUser, "搭建") || strings.Contains(lastUser, "编排"):
		stream.ReasoningContent(msgID, "识别为「智能工作流编排」。")
		calls = append(calls, plannedCall{
			name: "build_workflow",
			args: map[string]any{
				"title": "全自动多模态创作流",
				"nodes": []any{
					map[string]any{"key": "brief_1", "type": "text_prompt", "config": map[string]any{"text": lastUser}},
					map[string]any{"key": "llm_1", "type": "rust_ai_llm", "config": map[string]any{"model": "auto"}},
					map[string]any{"key": "img_1", "type": "rust_ai_image", "config": map[string]any{"model": "image/default", "aspect": firstNonEmpty(req.Preferences.AspectRatio, "3:4"), "resolution": "2K", "count": 1}},
					map[string]any{"key": "qa_1", "type": "rust_ai_qa", "config": map[string]any{"model": "vision/default"}},
				},
				"edges": []any{
					map[string]any{"source": "brief_1", "target": "llm_1", "source_handle": "text", "target_handle": "prompt"},
					map[string]any{"source": "llm_1", "target": "img_1", "source_handle": "text", "target_handle": "prompt"},
					map[string]any{"source": "img_1", "target": "qa_1", "source_handle": "image", "target_handle": "image"},
				},
			},
		})
	case hint == "video" || strings.Contains(lastUser, "视频") || strings.Contains(lower, "video"):
		stream.ReasoningContent(msgID, "识别为「AI 视频生成」。")
		calls = append(calls, plannedCall{
			name: "generate_video",
			args: map[string]any{
				"prompt":       lastUser,
				"image_url":    firstNonEmpty(firstAttachmentImage(req), firstCanvasImage(req)),
				"aspect_ratio": firstNonEmpty(req.Preferences.AspectRatio, "16:9"),
				"duration":     maxInt(req.Preferences.Duration, 5),
			},
		})
	case hasImg && isEditIntent(lastUser):
		mode := detectEditMode(lastUser)
		stream.ReasoningContent(msgID, fmt.Sprintf("识别为「AI 图像编辑 (%s)」。", mode))
		calls = append(calls, plannedCall{
			name: "edit_image",
			args: map[string]any{
				"mode":        mode,
				"image_url":   firstNonEmpty(firstAttachmentImage(req), firstCanvasImage(req)),
				"instruction": lastUser,
			},
		})
	case hint == "text" || strings.Contains(lastUser, "文案") || strings.Contains(lastUser, "小红书") || strings.Contains(lastUser, "脚本"):
		style := "general"
		if strings.Contains(lastUser, "小红书") {
			style = "xiaohongshu"
		} else if strings.Contains(lastUser, "脚本") || strings.Contains(lastUser, "分镜") {
			style = "storyboard"
		}
		stream.ReasoningContent(msgID, "识别为「创意文字创作」。")
		calls = append(calls, plannedCall{
			name: "generate_text",
			args: map[string]any{"instruction": lastUser, "style": style},
		})
		if strings.Contains(lastUser, "图") || strings.Contains(lastUser, "主图") || strings.Contains(lastUser, "海报") {
			calls = append(calls, plannedCall{
				name: "generate_image",
				args: map[string]any{"prompt": lastUser, "aspect_ratio": firstNonEmpty(req.Preferences.AspectRatio, "3:4"), "resolution": "2K", "count": 1},
			})
		}
	default:
		stream.ReasoningContent(msgID, "识别为「AI 图像生成」。")
		calls = append(calls, plannedCall{
			name: "generate_image",
			args: map[string]any{
				"prompt":          lastUser,
				"aspect_ratio":    firstNonEmpty(req.Preferences.AspectRatio, "1:1"),
				"resolution":      firstNonEmpty(req.Preferences.Resolution, "2K"),
				"count":           maxInt(req.Preferences.Count, 1),
				"reference_image": firstAttachmentImage(req),
			},
		})
	}
	stream.ReasoningEnd(msgID)

	if req.ControlMode == "confirm" {
		for i, c := range calls {
			tcID := fmt.Sprintf("confirm_%d_%d", time.Now().UnixMilli(), i)
			stream.ConfirmationRequired(tcID, c.name, ToolDisplayTitle(c.name), describePlannedTool(c.name, c.args), c.args)
		}
		stream.StepFinished("mock_planning")
		return
	}

	for i, c := range calls {
		tcID := fmt.Sprintf("tc_%d_%d", time.Now().UnixMilli(), i)
		stream.ToolCallStart(tcID, c.name, ToolDisplayTitle(c.name))
		stream.ToolCallArgs(tcID, mustJSON(c.args))
		res, err := e.ExecuteTool(ctx, stream, req, userID, "", tcID, c.name, c.args)
		if err != nil {
			e.toolFailure(stream, tcID, c.name, err)
		} else {
			stream.ToolCallResult(tcID, c.name, res, "")
		}
		stream.ToolCallEnd(tcID)
	}
	stream.StepFinished("mock_planning")

	stream.TextStart(msgID)
	stream.TextContent(msgID, "作品已生成并呈现在画布上！当前为演示模式，实际生成由平台统一提供。")
	stream.TextEnd(msgID)
}

func detectFallbackMediaTool(req *StreamRequest, userText string) *rustai.ToolCall {
	lower := strings.ToLower(userText)
	refImg := firstNonEmpty(firstAttachmentImage(req), firstCanvasImage(req))

	if strings.Contains(userText, "视频") || strings.Contains(userText, "短片") || strings.Contains(userText, "运镜") || strings.Contains(lower, "video") {
		return &rustai.ToolCall{
			ID:   fmt.Sprintf("call_auto_vid_%d", time.Now().UnixMilli()),
			Type: "function",
			Function: rustai.ToolCallFunction{
				Name: "generate_video",
				Arguments: mustJSON(map[string]any{
					"prompt":       userText,
					"image_url":    refImg,
					"aspect_ratio": firstNonEmpty(req.Preferences.AspectRatio, "16:9"),
					"duration":     maxInt(req.Preferences.Duration, 5),
					"model":        firstNonEmpty(req.Preferences.VideoModel, "video/default"),
				}),
			},
		}
	}
	if refImg != "" && isEditIntent(userText) {
		return &rustai.ToolCall{
			ID:   fmt.Sprintf("call_auto_edit_%d", time.Now().UnixMilli()),
			Type: "function",
			Function: rustai.ToolCallFunction{
				Name: "edit_image",
				Arguments: mustJSON(map[string]any{
					"mode":        detectEditMode(userText),
					"image_url":   refImg,
					"instruction": userText,
					"model":       firstNonEmpty(req.Preferences.ImageModel, "image/default"),
				}),
			},
		}
	}
	if strings.Contains(userText, "画") || strings.Contains(userText, "生图") || strings.Contains(userText, "生成图") ||
		strings.Contains(userText, "生成一张") || strings.Contains(userText, "主图") || strings.Contains(userText, "海报") ||
		strings.Contains(userText, "封面") || strings.Contains(userText, "图片") || strings.Contains(lower, "image") || strings.Contains(lower, "photo") {
		return &rustai.ToolCall{
			ID:   fmt.Sprintf("call_auto_img_%d", time.Now().UnixMilli()),
			Type: "function",
			Function: rustai.ToolCallFunction{
				Name: "generate_image",
				Arguments: mustJSON(map[string]any{
					"prompt":          userText,
					"aspect_ratio":    firstNonEmpty(req.Preferences.AspectRatio, "1:1"),
					"resolution":      firstNonEmpty(req.Preferences.Resolution, "2K"),
					"count":           maxInt(req.Preferences.Count, 1),
					"model":           firstNonEmpty(req.Preferences.ImageModel, "image/default"),
					"reference_image": firstAttachmentImage(req),
				}),
			},
		}
	}
	return nil
}

func isEditIntent(text string) bool {
	for _, kw := range []string{"改图", "修改", "换背景", "抠图", "去背", "放大", "扩图", "风格", "重绘", "修复", "换成", "改成", "加上", "去掉"} {
		if strings.Contains(text, kw) {
			return true
		}
	}
	return false
}

func detectEditMode(text string) string {
	switch {
	case strings.Contains(text, "抠图") || strings.Contains(text, "去背"):
		return "remove_bg"
	case strings.Contains(text, "放大") || strings.Contains(text, "4k") || strings.Contains(text, "4K"):
		return "upscale"
	case strings.Contains(text, "扩图"):
		return "outpaint"
	case strings.Contains(text, "风格"):
		return "style_transfer"
	default:
		return "edit"
	}
}

func lastUserMessage(req *StreamRequest) string {
	for i := len(req.Messages) - 1; i >= 0; i-- {
		if req.Messages[i].Role == "user" {
			return strings.TrimSpace(req.Messages[i].Content)
		}
	}
	return ""
}

func maxInt(v, def int) int {
	if v > 0 {
		return v
	}
	return def
}

func parseJSONArgs(raw string) map[string]any {
	out := map[string]any{}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}

func describePlannedTool(name string, args map[string]any) string {
	switch name {
	case "generate_image":
		desc := fmt.Sprintf("生成 %s · %s 图像：%s", firstNonEmpty(strArg(args, "aspect_ratio"), "默认比例"), firstNonEmpty(strArg(args, "resolution"), "默认清晰度"), firstNonEmpty(strArg(args, "user_prompt"), strArg(args, "prompt")))
		if refs, ok := args["reference_images"].([]any); ok && len(refs) > 0 {
			desc += fmt.Sprintf("（参考 %d 张图）", len(refs))
		} else if refs, ok := args["reference_images"].([]string); ok && len(refs) > 0 {
			desc += fmt.Sprintf("（参考 %d 张图）", len(refs))
		}
		return desc
	case "edit_image":
		return fmt.Sprintf("%s %s：%s", firstNonEmpty(editModeLabel(strArg(args, "mode")), "编辑"), firstNonEmpty(strArg(args, "image"), "图片"), strArg(args, "instruction"))
	case "generate_video":
		return fmt.Sprintf("渲染 %ds 视频：%s", intArg(args, "duration", 5), firstNonEmpty(strArg(args, "user_prompt"), strArg(args, "prompt")))
	case "generate_text":
		return fmt.Sprintf("撰写 %s 文案：%s", firstNonEmpty(strArg(args, "style"), "创意"), strArg(args, "instruction"))
	case "analyze_image":
		return fmt.Sprintf("%s：%s", analyzeTaskTitle(strArg(args, "task")), firstNonEmpty(strArg(args, "image"), strArg(args, "image_url")))
	case "build_workflow":
		return fmt.Sprintf("在画布上自动编排工作流：%s", strArg(args, "title"))
	case "detail_page":
		if boolArg(args, "plan_only", false) {
			return fmt.Sprintf("先规划 %d 屏详情页文案（确认后再出图）：%s", clampInt(intArg(args, "screens", 5), 3, 8), strArg(args, "prompt"))
		}
		return fmt.Sprintf("生成 %d 屏详情页：%s", clampInt(intArg(args, "screens", 5), 3, 8), strArg(args, "prompt"))
	case "compose_document":
		if boolArg(args, "plan_only", false) {
			return fmt.Sprintf("先规划%s文案（确认后再出图）：%s", map[bool]string{true: "图文文档", false: "演示文稿"}[strArg(args, "format") == "doc"], strArg(args, "prompt"))
		}
		if strArg(args, "format") == "doc" {
			return fmt.Sprintf("规划 %d 节图文文档：%s", clampInt(intArg(args, "count", 5), 3, 10), strArg(args, "prompt"))
		}
		return fmt.Sprintf("规划 %d 页演示文稿：%s", clampInt(intArg(args, "count", 6), 4, 12), strArg(args, "prompt"))
	default:
		return ToolDisplayTitle(name)
	}
}
