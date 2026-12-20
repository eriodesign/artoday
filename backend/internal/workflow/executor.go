package workflow

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/redisx"
	"creator-backend/internal/rustai"
	"creator-backend/internal/security"
	"creator-backend/internal/storage"
	"creator-backend/internal/ws"
)

// Executor orchestrates workflow DAG runs concurrently in Go goroutines,
// executing AI nodes natively against Suanxi AI Compute Hub and
// streaming live token/job progress over the WebSocket hub.
type Executor struct {
	Cfg     *config.Config
	DB      *sql.DB
	RDB     *redisx.Client
	Hub     *ws.Hub
	Storage *storage.Service
	Billing *billing.Service
	RustAI  *rustai.Client

	jobs    sync.WaitGroup
	mu      sync.Mutex
	cancels map[int64]context.CancelFunc

	keyMu       sync.RWMutex
	cachedKey   string
	cachedKeyAt time.Time
}

func NewExecutor(cfg *config.Config, sqlDB *sql.DB, rdb *redisx.Client, hub *ws.Hub, store *storage.Service, bill *billing.Service, rustClient *rustai.Client) *Executor {
	return &Executor{
		Cfg:     cfg,
		DB:      sqlDB,
		RDB:     rdb,
		Hub:     hub,
		Storage: store,
		Billing: bill,
		RustAI:  rustClient,
		cancels: make(map[int64]context.CancelFunc),
	}
}

// StartRun creates a new ai_workflow_runs row + per-node ai_workflow_node_runs rows
// and immediately launches concurrent DAG execution in the background.
// When targetNodeKey != "", scope is "single" and upstream cached outputs are reused
// (or executed if not yet cached).
func (e *Executor) StartRun(ctx context.Context, workflowID, projectID, userID int64, targetNodeKey string) (int64, error) {
	nodes, edges, err := e.loadGraph(ctx, workflowID)
	if err != nil {
		return 0, err
	}
	if len(nodes) == 0 {
		return 0, errors.New("workflow has no nodes")
	}

	nodeMap := make(map[string]NodeRow, len(nodes))
	for _, n := range nodes {
		nodeMap[n.NodeKey] = n
	}

	scope := "full"
	selectedKeys := make(map[string]bool, len(nodes))
	cachedOutputs := map[string]map[string]any{}

	if targetNodeKey != "" {
		if _, ok := nodeMap[targetNodeKey]; !ok {
			return 0, fmt.Errorf("node %s not found in workflow", targetNodeKey)
		}
		scope = "single"
		// Collect target + all ancestors
		ancestors := collectAncestors(targetNodeKey, edges)
		latestOut := e.loadLatestSuccessOutputs(ctx, workflowID)
		selectedKeys[targetNodeKey] = true
		for ak := range ancestors {
			if out, ok := latestOut[ak]; ok && len(out) > 0 {
				cachedOutputs[ak] = out
			} else {
				// Missing cached ancestor -> include it in execution automatically!
				selectedKeys[ak] = true
			}
		}
	} else {
		for _, n := range nodes {
			selectedKeys[n.NodeKey] = true
		}
	}

	// Verify acyclic graph on selected subset
	if err := checkAcyclic(selectedKeys, edges); err != nil {
		return 0, err
	}

	now := db.NowSQL()
	res, err := e.DB.ExecContext(ctx,
		`INSERT INTO ai_workflow_runs (workflow_id, project_id, triggered_by, scope, status, started_at)
		 VALUES (?, ?, ?, ?, 'running', ?)`,
		workflowID, projectID, userID, scope, now,
	)
	if err != nil {
		return 0, err
	}
	runID, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}

	// Create node_run rows
	for _, n := range nodes {
		if !selectedKeys[n.NodeKey] {
			continue
		}
		_, err := e.DB.ExecContext(ctx,
			`INSERT INTO ai_workflow_node_runs (run_id, workflow_id, node_key, node_type, status)
			 VALUES (?, ?, ?, ?, 'pending')`,
			runID, workflowID, n.NodeKey, n.Type,
		)
		if err != nil {
			return 0, err
		}
	}

	runCtx, cancel := context.WithCancel(context.Background())
	e.mu.Lock()
	e.cancels[runID] = cancel
	e.mu.Unlock()

	e.jobs.Add(1)
	go func() {
		defer e.jobs.Done()
		e.executeDAG(runCtx, runID, workflowID, projectID, userID, nodeMap, edges, selectedKeys, cachedOutputs)
	}()
	return runID, nil
}

func (e *Executor) WaitJobs() { e.jobs.Wait() }

func (e *Executor) Running(id int64) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.cancels[id] != nil
}

// CancelRun cancels an active run and marks pending/running nodes as skipped/canceled.
func (e *Executor) CancelRun(ctx context.Context, runID int64) error {
	e.mu.Lock()
	if cancel, ok := e.cancels[runID]; ok {
		cancel()
		delete(e.cancels, runID)
	}
	e.mu.Unlock()

	now := db.NowSQL()
	_, err := e.DB.ExecContext(ctx,
		`UPDATE ai_workflow_runs SET status = 'canceled', finished_at = ? WHERE id = ? AND status IN ('queued','running')`,
		now, runID,
	)
	_, _ = e.DB.ExecContext(ctx,
		`UPDATE ai_workflow_node_runs SET status = 'skipped', finished_at = ? WHERE run_id = ? AND status IN ('pending','queued','running')`,
		now, runID,
	)
	e.broadcastRunUpdate(runID, "canceled", "", "", now)
	return err
}

func (e *Executor) executeDAG(
	ctx context.Context,
	runID, workflowID, projectID, userID int64,
	nodeMap map[string]NodeRow,
	edges []EdgeRow,
	selected map[string]bool,
	cachedOutputs map[string]map[string]any,
) {
	defer func() {
		e.mu.Lock()
		delete(e.cancels, runID)
		e.mu.Unlock()
	}()

	room := fmt.Sprintf("workflow:%d", runID)
	runStarted := db.NowSQL()
	e.Hub.Broadcast(room, map[string]any{
		"type":       "wf_run_update",
		"run_id":     pubid.Of(runID),
		"status":     "running",
		"started_at": runStarted,
	})

	// Build in-degree and adjacency list for selected nodes
	inDeg := make(map[string]int, len(selected))
	children := make(map[string][]string, len(selected))
	for k := range selected {
		inDeg[k] = 0
	}
	for _, ed := range edges {
		if selected[ed.SourceNodeKey] && selected[ed.TargetNodeKey] {
			children[ed.SourceNodeKey] = append(children[ed.SourceNodeKey], ed.TargetNodeKey)
			inDeg[ed.TargetNodeKey]++
		}
	}

	var mu sync.Mutex
	outputs := make(map[string]map[string]any, len(selected)+len(cachedOutputs))
	for k, v := range cachedOutputs {
		outputs[k] = v
	}
	failed := make(map[string]bool)
	skipped := make(map[string]bool)
	completed := 0
	total := len(selected)

	readyCh := make(chan string, total+4)
	doneCh := make(chan nodeExecResult, total+4)

	for k, deg := range inDeg {
		if deg == 0 {
			readyCh <- k
		}
	}

	// Limit concurrent AI calls per run to 6 for stability
	sem := make(chan struct{}, 6)
	active := 0

	launch := func(nodeKey string) {
		active++
		go func(nk string) {
			sem <- struct{}{}
			defer func() { <-sem }()

			mu.Lock()
			isSkipped := skipped[nk]
			// Snapshot outputs for resolver
			outSnap := make(map[string]map[string]any, len(outputs))
			for okKey, okVal := range outputs {
				outSnap[okKey] = okVal
			}
			mu.Unlock()

			if isSkipped || ctx.Err() != nil {
				e.markNodeSkipped(runID, nk)
				doneCh <- nodeExecResult{nodeKey: nk, status: "skipped"}
				return
			}

			node := nodeMap[nk]
			resolved := ResolveInputs(nk, edges, outSnap)
			out, err := e.executeSingleNode(ctx, runID, workflowID, projectID, userID, node, resolved)
			if err != nil {
				doneCh <- nodeExecResult{nodeKey: nk, status: "failed", err: err}
				return
			}
			doneCh <- nodeExecResult{nodeKey: nk, status: "success", output: out}
		}(nodeKey)
	}

	// Drain initial ready queue
	for len(readyCh) > 0 {
		launch(<-readyCh)
	}

	var firstErr string
	for completed < total {
		select {
		case res := <-doneCh:
			active--
			completed++
			mu.Lock()
			switch res.status {
			case "success":
				outputs[res.nodeKey] = res.output
			case "failed":
				failed[res.nodeKey] = true
				if firstErr == "" && res.err != nil {
					firstErr = fmt.Sprintf("[%s] %s", res.nodeKey, res.err.Error())
				}
				// Mark downstream dependents skipped
				markDownstreamSkipped(res.nodeKey, children, skipped)
			case "skipped":
				skipped[res.nodeKey] = true
				markDownstreamSkipped(res.nodeKey, children, skipped)
			}
			for _, ch := range children[res.nodeKey] {
				inDeg[ch]--
				if inDeg[ch] == 0 {
					readyCh <- ch
				}
			}
			mu.Unlock()

			for len(readyCh) > 0 {
				launch(<-readyCh)
			}

			if active == 0 && completed < total {
				break
			}
		}
		if active == 0 && len(readyCh) == 0 && completed < total {
			break
		}
	}

	// Determine final run status
	finalStatus := "success"
	if ctx.Err() != nil {
		finalStatus = "canceled"
	} else if len(failed) > 0 {
		if len(failed) == total {
			finalStatus = "failed"
		} else {
			finalStatus = "partial_failed"
		}
	}

	finishedAt := db.NowSQL()
	_, _ = e.DB.ExecContext(context.Background(),
		`UPDATE ai_workflow_runs SET status = ?, finished_at = ?, error_text = ? WHERE id = ? AND status != 'canceled'`,
		finalStatus, finishedAt, nullableStr(firstErr), runID,
	)
	e.broadcastRunUpdate(runID, finalStatus, firstErr, runStarted, finishedAt)
}

type nodeExecResult struct {
	nodeKey string
	status  string
	output  map[string]any
	err     error
}

func (e *Executor) executeSingleNode(
	ctx context.Context,
	runID, workflowID, projectID, userID int64,
	node NodeRow,
	in *ResolvedInputs,
) (map[string]any, error) {
	started := time.Now()
	startedSQL := started.Format("2006-01-02 15:04:05")
	inJSON, _ := json.Marshal(in.ToMap())

	var nodeRunID int64
	_ = e.DB.QueryRowContext(ctx, `SELECT id FROM ai_workflow_node_runs WHERE run_id = ? AND node_key = ?`, runID, node.NodeKey).Scan(&nodeRunID)

	_, _ = e.DB.ExecContext(ctx,
		`UPDATE ai_workflow_node_runs SET status = 'running', input_json = ?, started_at = ? WHERE run_id = ? AND node_key = ?`,
		string(inJSON), startedSQL, runID, node.NodeKey,
	)
	e.broadcastNodeUpdate(runID, node.NodeKey, "running", nil, "", startedSQL, "", 0)

	var out map[string]any
	var err error

	if IsInlineNode(node.Type) {
		out, err = RunInline(ctx, e.DB, e.Storage, userID, projectID, node, in)
	} else {
		out, err = e.runAINodeWithRustAI(ctx, runID, nodeRunID, projectID, userID, node, in)
	}

	finished := time.Now()
	finishedSQL := finished.Format("2006-01-02 15:04:05")
	durMS := int(finished.Sub(started).Milliseconds())

	if err != nil {
		errText := err.Error()
		_, _ = e.DB.ExecContext(context.Background(),
			`UPDATE ai_workflow_node_runs SET status = 'failed', error_text = ?, finished_at = ?, duration_ms = ? WHERE run_id = ? AND node_key = ?`,
			errText, finishedSQL, durMS, runID, node.NodeKey,
		)
		e.broadcastNodeUpdate(runID, node.NodeKey, "failed", nil, errText, startedSQL, finishedSQL, durMS)
		return nil, err
	}

	outJSON, _ := json.Marshal(out)
	_, _ = e.DB.ExecContext(context.Background(),
		`UPDATE ai_workflow_node_runs SET status = 'success', output_json = ?, finished_at = ?, duration_ms = ? WHERE run_id = ? AND node_key = ?`,
		string(outJSON), finishedSQL, durMS, runID, node.NodeKey,
	)
	e.broadcastNodeUpdate(runID, node.NodeKey, "success", out, "", startedSQL, finishedSQL, durMS)
	return out, nil
}

// runAINodeWithRustAI executes any LLM / Vision / Image / Video node directly against
// the production Suanxi AI Compute Hub (https://api.suanxi.app).
func (e *Executor) runAINodeWithRustAI(
	ctx context.Context,
	runID, nodeRunID, projectID, userID int64,
	node NodeRow,
	in *ResolvedInputs,
) (map[string]any, error) {
	cfg := node.Config
	if cfg == nil {
		cfg = map[string]any{}
	}
	nt := strings.ToLower(strings.TrimSpace(node.Type))
	apiKey := e.ResolveRustAIKey(ctx, userID)

	if apiKey == "" && e.Cfg.AIProvider == "mock" {
		return e.mockNodeOutput(ctx, projectID, userID, nt, cfg, in), nil
	}
	callStart := time.Now()
	modality := classifyAIModality(nt, in)
	model := resolveRustAIModel(nt, modality, cfg, e.Cfg)
	var hold billing.Hold
	var tariff billing.Pricing
	factor := 1.0
	if e.Billing.Enforcing() && userID <= 0 {
		return nil, errors.New("积分账户不可用")
	}
	if e.Billing.Enabled() && userID > 0 {
		var priceErr error
		tariff, priceErr = e.Billing.Prices(ctx, 0)
		if priceErr != nil {
			return nil, priceErr
		}
		factor = tariff.Factor(modality, model, "")
		estimate := billing.EstimateNodeCredits(nt, cfg)
		catalogCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		list, _ := e.RustAI.ListModels(catalogCtx, apiKey, false)
		cancel()
		for _, m := range list {
			if m.Modality != modality || !(model == m.ID || model == m.Code || (m.IsDefault && (model == "auto" || strings.HasSuffix(model, "/default")))) {
				continue
			}
			amount := m.Quote(strField(cfg, "resolution"), int(floatCfg(cfg, "duration", floatCfg(cfg, "duration_s", 5))))
			if modality == "image" {
				amount = (amount + m.Pricing.PerRef*float64(len(in.Images))) * float64(min(4, max(1, int(floatCfg(cfg, "count", floatCfg(cfg, "n", 1))))))
			}
			if amount > 0 {
				estimate = e.Billing.ToCredits(amount)
			}
			break
		}
		var reserveErr error
		hold, reserveErr = e.Billing.Reserve(ctx, userID, billing.Ref{Type: "node_run", Key: fmt.Sprint(nodeRunID), Label: nt}, estimate*factor)
		if reserveErr != nil {
			return nil, reserveErr
		}
		ctx = billing.WithHold(ctx, hold)
	}
	var out map[string]any
	var err error
	var costUSD float64

	switch modality {
	case "vision", "text":
		out, costUSD, err = e.execRustAIChat(ctx, runID, node.NodeKey, apiKey, nt, modality, model, cfg, in)
	case "image":
		out, costUSD, err = e.execRustAIImage(ctx, runID, projectID, userID, node.NodeKey, apiKey, nt, model, cfg, in)
	case "video":
		out, costUSD, err = e.execRustAIVideo(ctx, runID, projectID, userID, node.NodeKey, apiKey, nt, model, cfg, in)
	default:
		out, costUSD, err = e.execRustAIChat(ctx, runID, node.NodeKey, apiKey, nt, "text", model, cfg, in)
	}

	latencyMS := int(time.Since(callStart).Milliseconds())
	status := "success"
	errStr := ""
	if err != nil {
		status = "failed"
		errStr = err.Error()
	}
	actual := 0.0
	if e.Billing.Enabled() && userID > 0 {
		if err == nil {
			actual = billing.SettleAmount(e.Billing.ToCredits(costUSD * factor))
		}
		settlement, settleErr := e.Billing.Finish(context.WithoutCancel(ctx), userID, hold, actual, err == nil, &billing.Usage{Kind: billing.NodeUsageKind(nt), Details: map[string]any{"price_version": tariff.Revision, "factor": factor, "run_id": runID, "node_run_id": nodeRunID, "model": model, "cost_usd": costUSD}})
		if settleErr != nil {
			return nil, settleErr
		}
		if settlement != nil {
			actual = settlement.Charged
		}
		if actual > 0 {
			_, _ = e.DB.ExecContext(context.WithoutCancel(ctx), "UPDATE ai_workflow_runs SET total_credits_used=total_credits_used+? WHERE id=?", actual, runID)
		}
	}
	_, _ = e.DB.ExecContext(context.Background(),
		`INSERT INTO ai_provider_calls (user_id, run_id, node_run_id, provider, model, capability, status, latency_ms, credits_used, error_text)
		 VALUES (?, ?, ?, 'ifashop_rust_ai', ?, ?, ?, ?, ?, ?)`,
		userID, runID, nodeRunID, model, modality, status, latencyMS, actual, nullableStr(truncate(errStr, 500)),
	)

	if err != nil {
		// Surface engine errors without upstream vendor names / hosts.
		return out, errors.New(e.RustAI.FriendlyError(err))
	}
	return out, nil
}

func (e *Executor) execRustAIChat(
	ctx context.Context,
	runID int64,
	nodeKey, apiKey, nt, modality, model string,
	cfg map[string]any,
	in *ResolvedInputs,
) (map[string]any, float64, error) {
	sysPrompt := strField(cfg, "system_prompt")
	if sysPrompt == "" {
		switch nt {
		case "llm_prompt_expand", "prompt_enhancer":
			sysPrompt = "You are an expert commercial photography and AI art prompt engineer. Expand the user's brief into a vivid, detailed, production-ready English image generation prompt. Output only the expanded prompt."
		case "llm_copywriter":
			sysPrompt = "你是资深电商营销文案总监，请输出高转化的标题、卖点文案与社交标签。"
		case "image_describer", "rust_ai_vision":
			sysPrompt = "You are a professional visual art director. Analyze the input image in detail (composition, lighting, materials, palette, mood) and produce an actionable description/prompt."
		case "rust_ai_qa":
			sysPrompt = "你是严谨的商业视觉质检专家，请对输入图片从主体清晰度、构图美观度、光影真实感、瑕疵检测四个维度打分(0-10)并给出改进建议。"
		}
	}

	userPrompt := in.CombinedPrompt(firstNonEmpty(strField(cfg, "prompt"), strField(cfg, "text")))
	if userPrompt == "" {
		if len(in.Images) > 0 {
			userPrompt = "请详细分析这张图片的视觉内容与风格。"
		} else {
			return nil, 0, errors.New("缺少提示词输入")
		}
	}

	msgs := make([]rustai.ChatMessage, 0, 2)
	if sysPrompt != "" {
		msgs = append(msgs, rustai.ChatMessage{Role: "system", Content: sysPrompt})
	}

	if len(in.Images) > 0 {
		parts := []map[string]any{
			{"type": "text", "text": userPrompt},
		}
		for _, imgRef := range in.Images {
			norm, err := e.Storage.NormalizeImageForRustAI(imgRef)
			if err != nil {
				log.Printf("[workflow] warn normalize image %s: %v", imgRef, err)
				continue
			}
			parts = append(parts, map[string]any{
				"type":      "image_url",
				"image_url": map[string]any{"url": norm},
			})
		}
		msgs = append(msgs, rustai.ChatMessage{Role: "user", Content: parts})
	} else {
		msgs = append(msgs, rustai.ChatMessage{Role: "user", Content: userPrompt})
	}

	req := rustai.ChatRequest{
		Model:    model,
		Messages: msgs,
	}
	if t := floatCfg(cfg, "temperature", -1); t >= 0 {
		req.Temperature = &t
	}
	if mt := int(floatCfg(cfg, "max_tokens", 0)); mt > 0 {
		req.MaxTokens = &mt
	}
	if boolCfg(cfg, "json_mode", false) {
		req.ResponseFormat = map[string]any{"type": "json_object"}
	}

	// Stream partial tokens over WebSocket throttled every 80ms
	var acc strings.Builder
	lastFlush := time.Now()
	room := fmt.Sprintf("workflow:%d", runID)
	onDelta := func(chunk string) {
		acc.WriteString(chunk)
		if time.Since(lastFlush) >= 80*time.Millisecond {
			lastFlush = time.Now()
			e.Hub.Broadcast(room, map[string]any{
				"type":         "wf_node_progress",
				"run_id":       pubid.Of(runID),
				"node_key":     nodeKey,
				"partial_text": acc.String(),
			})
		}
	}

	res, err := e.RustAI.ChatCompletion(ctx, apiKey, req, onDelta)
	if err != nil {
		return nil, 0, err
	}
	// Final partial flush
	if acc.Len() > 0 {
		e.Hub.Broadcast(room, map[string]any{
			"type":         "wf_node_progress",
			"run_id":       pubid.Of(runID),
			"node_key":     nodeKey,
			"partial_text": res.Text,
		})
	}

	out := map[string]any{
		"text":          res.Text,
		"prompt":        res.Text,
		"model":         res.Model,
		"provider":      "ifashop_rust_ai",
		"input_tokens":  res.InputTokens,
		"output_tokens": res.OutputTokens,
		"cost_usd":      res.CostUSD,
	}
	if nt == "rust_ai_qa" && in.FirstImage() != "" {
		out["image_url"] = in.FirstImage()
		out["images"] = in.Images
	}
	return out, res.CostUSD, nil
}

func (e *Executor) execRustAIImage(
	ctx context.Context,
	runID, projectID, userID int64,
	nodeKey, apiKey, nt, model string,
	cfg map[string]any,
	in *ResolvedInputs,
) (map[string]any, float64, error) {
	prompt := in.CombinedPrompt(firstNonEmpty(strField(cfg, "prompt"), strField(cfg, "text")))
	if prompt == "" {
		switch nt {
		case "remove_bg":
			prompt = "Remove background completely, isolate the main subject cleanly on a pure transparent/white background, preserve all sharp details."
		case "upscale":
			prompt = "Upscale and enhance image resolution, restore crisp micro-textures and studio clarity while preserving exact composition."
		case "outpaint":
			prompt = "Seamlessly extend the scene outward with consistent lighting, perspective and style."
		default:
			prompt = "High quality studio commercial photography"
		}
	}

	aspect := firstNonEmpty(strField(cfg, "aspect"), strField(cfg, "aspect_ratio"))
	if aspect == "" {
		w := int(floatCfg(cfg, "width", 0))
		h := int(floatCfg(cfg, "height", 0))
		aspect = aspectFromDims(w, h)
	}
	count := int(floatCfg(cfg, "count", floatCfg(cfg, "n", 1)))
	if count < 1 {
		count = 1
	}
	if count > 4 {
		count = 4
	}

	req := rustai.ImageRequest{
		Model:          model,
		Prompt:         prompt,
		NegativePrompt: strField(cfg, "negative_prompt"),
		AspectRatio:    aspect,
		Resolution:     firstNonEmpty(strField(cfg, "resolution"), "2K"),
		N:              count,
		Async:          e.Cfg.RustAIImageAsync,
	}

	if seed := extractSeed(cfg); seed != nil {
		req.Seed = seed
	}

	// Normalize reference images & mask for Rust AI gateway
	if len(in.Images) > 0 {
		normList := make([]string, 0, len(in.Images))
		for _, imgRef := range in.Images {
			if norm, err := e.Storage.NormalizeImageForRustAI(imgRef); err == nil {
				normList = append(normList, norm)
			}
		}
		if len(normList) > 0 {
			req.ImageURL = normList[0]
			if len(normList) > 1 {
				req.ImageURLs = normList
			}
		}
	}
	if m := in.FirstMask(); m != "" {
		if norm, err := e.Storage.NormalizeImageForRustAI(m); err == nil {
			req.MaskURL = norm
		}
	}

	room := fmt.Sprintf("workflow:%d", runID)
	onProgress := func(msg string) {
		e.Hub.Broadcast(room, map[string]any{
			"type":         "wf_node_progress",
			"run_id":       pubid.Of(runID),
			"node_key":     nodeKey,
			"partial_text": msg,
		})
	}

	res, err := e.RustAI.GenerateImage(ctx, apiKey, req, onProgress)
	if err != nil {
		return nil, 0, err
	}

	var savedURLs []string
	var firstAssetID int64
	var width, height int

	persist := func(sf *storage.StoredFile) {
		savedURLs = append(savedURLs, sf.URL)
		if width == 0 {
			width, height = sf.Width, sf.Height
		}
		if e.DB != nil {
			r, err := e.DB.ExecContext(context.Background(),
				`INSERT INTO ai_assets (user_id, project_id, type, source, filename, mime_type, file_size, width, height, url)
				 VALUES (?, ?, 'image', 'ai_generated', ?, ?, ?, ?, ?, ?)`,
				userID, nullableID(projectID), sf.Filename, sf.MimeType, sf.FileSize, sf.Width, sf.Height, sf.URL,
			)
			if err == nil && firstAssetID == 0 {
				firstAssetID, _ = r.LastInsertId()
			}
		}
	}

	for _, b64 := range res.B64s {
		if sf, err := e.Storage.SaveBase64(b64, "png", "generated"); err == nil {
			persist(sf)
		}
	}
	for _, u := range res.URLs {
		if sf, err := e.Storage.GeneratedImage(u, "png"); err == nil {
			persist(sf)
		} else {
			// Fall back to keeping remote URL if download fails
			savedURLs = append(savedURLs, u)
		}
	}
	if len(savedURLs) == 0 {
		return nil, res.BillableUSD(), errors.New("图像生成成功但未返回图像地址")
	}

	return map[string]any{
		"asset_id":  pubid.Of(firstAssetID),
		"url":       savedURLs[0],
		"image_url": savedURLs[0],
		"images":    savedURLs,
		"width":     width,
		"height":    height,
		"type":      "image",
		"model":     res.Model,
		"provider":  "ifashop_rust_ai",
		"cost_usd":  res.BillableUSD(),
	}, res.BillableUSD(), nil
}

func (e *Executor) execRustAIVideo(
	ctx context.Context,
	runID, projectID, userID int64,
	nodeKey, apiKey, nt, model string,
	cfg map[string]any,
	in *ResolvedInputs,
) (map[string]any, float64, error) {
	prompt := in.CombinedPrompt(firstNonEmpty(strField(cfg, "prompt"), strField(cfg, "text")))
	if prompt == "" {
		prompt = "Smooth cinematic camera movement, realistic lighting, high quality commercial film"
	}

	dur := int(floatCfg(cfg, "duration", floatCfg(cfg, "duration_s", 5)))
	if dur < 3 {
		dur = 5
	}

	req := rustai.VideoRequest{
		Model:          model,
		Prompt:         prompt,
		NegativePrompt: strField(cfg, "negative_prompt"),
		AspectRatio:    firstNonEmpty(strField(cfg, "aspect"), strField(cfg, "aspect_ratio"), "16:9"),
		Duration:       dur,
		Resolution:     firstNonEmpty(strField(cfg, "resolution"), "720p"),
	}
	if genAudio, ok := cfg["generate_audio"].(bool); ok {
		req.GenerateAudio = &genAudio
	}
	if rustai.MuseSourceVideo(model) || rustai.SeedanceSource(model) {
		if len(in.Videos) != 1 || !strings.HasPrefix(in.Videos[0], "https://") {
			return nil, 0, fmt.Errorf("请选择一段 HTTPS 原视频")
		}
		req.ReferenceVideos = in.Videos
	}
	if rustai.ReferenceGeneration(model) {
		for _, clip := range in.Videos {
			if !strings.HasPrefix(clip, "https://") {
				return nil, 0, fmt.Errorf("请使用 HTTPS 参考视频")
			}
			req.ReferenceVideos = append(req.ReferenceVideos, clip)
		}
	}
	multi := rustai.MuseVideo(model) || rustai.SeedanceSource(model) || (rustai.ReferenceGeneration(model) && (!rustai.Seedance26(model) || len(in.Videos) > 0 || len(in.Images) > 2))
	if multi {
		for _, img := range in.Images {
			norm, err := e.Storage.NormalizeImageForRustAI(img)
			if err != nil {
				return nil, 0, err
			}
			req.ReferenceImages = append(req.ReferenceImages, norm)
		}
	} else if firstImg := in.FirstImage(); firstImg != "" {
		if norm, err := e.Storage.NormalizeImageForRustAI(firstImg); err == nil {
			req.ImageURL = norm
			req.FirstFrameURL = norm
		}
	}
	if !multi && len(in.Images) > 1 {
		if norm, err := e.Storage.NormalizeImageForRustAI(in.Images[1]); err == nil {
			req.LastFrameURL = norm
		}
	}

	room := fmt.Sprintf("workflow:%d", runID)
	onProgress := func(msg string) {
		e.Hub.Broadcast(room, map[string]any{
			"type":         "wf_node_progress",
			"run_id":       pubid.Of(runID),
			"node_key":     nodeKey,
			"partial_text": msg,
		})
	}

	res, err := e.RustAI.GenerateVideo(ctx, apiKey, req, onProgress)
	if err != nil {
		return nil, 0, err
	}

	finalURL := res.URL
	var assetID int64
	if sf, err := e.Storage.DownloadAndSave(res.URL, "generated", "mp4"); err == nil {
		finalURL = sf.URL
		if e.DB != nil {
			r, err := e.DB.ExecContext(context.Background(),
				`INSERT INTO ai_assets (user_id, project_id, type, source, filename, mime_type, file_size, duration, url)
				 VALUES (?, ?, 'video', 'ai_generated', ?, ?, ?, ?, ?)`,
				userID, nullableID(projectID), sf.Filename, sf.MimeType, sf.FileSize, dur, sf.URL,
			)
			if err == nil {
				assetID, _ = r.LastInsertId()
			}
		}
	}

	return map[string]any{
		"asset_id":  pubid.Of(assetID),
		"url":       finalURL,
		"video_url": finalURL,
		"type":      "video",
		"duration":  dur,
		"model":     res.Model,
		"provider":  "ifashop_rust_ai",
		"cost_usd":  res.CostUSD,
	}, res.CostUSD, nil
}

const platformKeyCacheTTL = 60 * time.Second

// InvalidateRustAIKey clears the cached platform engine key after an admin
// updates or deletes the active credential.
func (e *Executor) InvalidateRustAIKey() {
	if e == nil {
		return
	}
	e.keyMu.Lock()
	e.cachedKey = ""
	e.cachedKeyAt = time.Time{}
	e.keyMu.Unlock()
}

// ResolveRustAIKey is platform-wide. User IDs only select the Creator credit
// ledger. Personal provider rows are never eligible for routing or quoting.
func (e *Executor) ResolveRustAIKey(ctx context.Context, _ int64) string {
	if e.Cfg.GatewayMode == config.GatewayInproc {
		return e.Cfg.RustAIAPIKey // the built-in gateway's per-process token
	}
	if e.DB != nil && e.Cfg.AppKey != "" {
		e.keyMu.RLock()
		if e.cachedKey != "" && time.Since(e.cachedKeyAt) < platformKeyCacheTTL {
			key := e.cachedKey
			e.keyMu.RUnlock()
			return key
		}
		e.keyMu.RUnlock()

		var enc string
		err := e.DB.QueryRowContext(ctx, `SELECT c.cred_json_encrypted
            FROM ai_provider_credentials c JOIN ai_providers p ON p.id=c.provider_id
            WHERE p.name='ifashop_rust_ai' AND c.status='active' AND c.kind='api_key'
            AND c.team_id IS NULL AND c.owner_id IS NULL ORDER BY c.id DESC LIMIT 1`).Scan(&enc)
		if err == nil {
			plain, decryptErr := security.Decrypt(e.Cfg.AppKey, enc)
			var credential struct {
				Key string `json:"api_key"`
			}
			if decryptErr != nil || json.Unmarshal([]byte(plain), &credential) != nil {
				return ""
			}
			key := strings.TrimSpace(credential.Key)
			if key != "" {
				e.keyMu.Lock()
				e.cachedKey = key
				e.cachedKeyAt = time.Now()
				e.keyMu.Unlock()
			}
			return key
		}
		if err != sql.ErrNoRows {
			return ""
		}
		if e.Cfg.RustAIAPIKey != "" {
			e.keyMu.Lock()
			e.cachedKey = e.Cfg.RustAIAPIKey
			e.cachedKeyAt = time.Now()
			e.keyMu.Unlock()
		}
	}
	return e.Cfg.RustAIAPIKey
}

// OnNodeDone handles external worker callbacks (POST /api/internal/workflow/node-done)
// for backward compatibility with Python worker deployments.
func (e *Executor) OnNodeDone(ctx context.Context, runID int64, nodeKey, status string, output map[string]any, errText string) error {
	now := db.NowSQL()
	outJSON, _ := json.Marshal(output)
	_, err := e.DB.ExecContext(ctx,
		`UPDATE ai_workflow_node_runs SET status = ?, output_json = ?, error_text = ?, finished_at = ?
		 WHERE run_id = ? AND node_key = ?`,
		status, string(outJSON), nullableStr(errText), now, runID, nodeKey,
	)
	e.broadcastNodeUpdate(runID, nodeKey, status, output, errText, "", now, 0)
	return err
}

// OnNodeProgress pushes streaming token deltas from external workers to WS.
func (e *Executor) OnNodeProgress(runID int64, nodeKey, partialText string) {
	e.Hub.Broadcast(fmt.Sprintf("workflow:%d", runID), map[string]any{
		"type":         "wf_node_progress",
		"run_id":       pubid.Of(runID),
		"node_key":     nodeKey,
		"partial_text": partialText,
	})
}

func (e *Executor) mockNodeOutput(ctx context.Context, projectID, userID int64, nt string, cfg map[string]any, in *ResolvedInputs) map[string]any {
	mod := classifyAIModality(nt, in)
	prompt := in.CombinedPrompt(firstNonEmpty(strField(cfg, "prompt"), strField(cfg, "text")))
	switch mod {
	case "text", "vision":
		return map[string]any{
			"text":     fmt.Sprintf("[Mock %s] 已处理提示词：%s", nt, prompt),
			"prompt":   fmt.Sprintf("[Mock %s] %s", nt, prompt),
			"provider": "mock",
		}
	case "video":
		return map[string]any{
			"url":       "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4",
			"video_url": "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4",
			"type":      "video",
			"provider":  "mock",
		}
	default:
		// Save a tiny SVG placeholder image locally
		svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="768" height="768"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%%" stop-color="#0ea5e9"/><stop offset="100%%" stop-color="#14b8a6"/></linearGradient></defs><rect width="768" height="768" fill="url(#g)"/><text x="50%%" y="48%%" fill="#fff" font-size="28" font-family="sans-serif" text-anchor="middle">Mock %s</text><text x="50%%" y="55%%" fill="rgba(255,255,255,0.85)" font-size="16" font-family="sans-serif" text-anchor="middle">平台引擎上线后使用真实模型</text></svg>`, nt)
		url := ""
		if sf, err := e.Storage.SaveBytes([]byte(svg), "svg", "image/svg+xml", "mock.svg", "generated"); err == nil {
			url = sf.URL
		}
		return map[string]any{
			"url":       url,
			"image_url": url,
			"images":    []string{url},
			"type":      "image",
			"provider":  "mock",
		}
	}
}

func (e *Executor) loadGraph(ctx context.Context, workflowID int64) ([]NodeRow, []EdgeRow, error) {
	rows, err := e.DB.QueryContext(ctx,
		`SELECT id, node_key, type, position_x, position_y, group_id, config_json
		 FROM ai_workflow_nodes WHERE workflow_id = ? ORDER BY id ASC`, workflowID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var nodes []NodeRow
	for rows.Next() {
		var n NodeRow
		var gid sql.NullInt64
		var cfgStr sql.NullString
		if err := rows.Scan(&n.ID, &n.NodeKey, &n.Type, &n.PositionX, &n.PositionY, &gid, &cfgStr); err != nil {
			return nil, nil, err
		}
		if gid.Valid {
			v := gid.Int64
			n.GroupID = &v
		}
		n.Config = map[string]any{}
		if cfgStr.Valid && cfgStr.String != "" {
			_ = json.Unmarshal([]byte(cfgStr.String), &n.Config)
		}
		nodes = append(nodes, n)
	}

	erows, err := e.DB.QueryContext(ctx,
		`SELECT id, source_node_key, target_node_key, source_handle, target_handle
		 FROM ai_workflow_edges WHERE workflow_id = ? ORDER BY id ASC`, workflowID)
	if err != nil {
		return nil, nil, err
	}
	defer erows.Close()
	var edges []EdgeRow
	for erows.Next() {
		var ed EdgeRow
		var sh, th sql.NullString
		if err := erows.Scan(&ed.ID, &ed.SourceNodeKey, &ed.TargetNodeKey, &sh, &th); err != nil {
			return nil, nil, err
		}
		ed.SourceHandle = sh.String
		ed.TargetHandle = th.String
		edges = append(edges, ed)
	}
	return nodes, edges, nil
}

func (e *Executor) loadLatestSuccessOutputs(ctx context.Context, workflowID int64) map[string]map[string]any {
	out := map[string]map[string]any{}
	rows, err := e.DB.QueryContext(ctx,
		`SELECT node_key, output_json
		 FROM ai_workflow_node_runs
		 WHERE workflow_id = ? AND status = 'success' AND output_json IS NOT NULL
		 ORDER BY id DESC LIMIT 200`, workflowID)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var nk, oj string
		if err := rows.Scan(&nk, &oj); err != nil {
			continue
		}
		if _, exists := out[nk]; exists {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(oj), &m); err == nil {
			out[nk] = m
		}
	}
	return out
}

func (e *Executor) markNodeSkipped(runID int64, nodeKey string) {
	now := db.NowSQL()
	_, _ = e.DB.ExecContext(context.Background(),
		`UPDATE ai_workflow_node_runs SET status = 'skipped', finished_at = ? WHERE run_id = ? AND node_key = ?`,
		now, runID, nodeKey,
	)
	e.broadcastNodeUpdate(runID, nodeKey, "skipped", nil, "", "", now, 0)
}

func (e *Executor) broadcastNodeUpdate(runID int64, nodeKey, status string, output map[string]any, errText, startedAt, finishedAt string, durationMS int) {
	e.Hub.Broadcast(fmt.Sprintf("workflow:%d", runID), map[string]any{
		"type":        "wf_node_update",
		"run_id":      pubid.Of(runID),
		"node_key":    nodeKey,
		"status":      status,
		"output":      output,
		"error_text":  nullableStr(errText),
		"started_at":  nullableStr(startedAt),
		"finished_at": nullableStr(finishedAt),
		"duration_ms": durationMS,
	})
}

func (e *Executor) broadcastRunUpdate(runID int64, status, errText, startedAt, finishedAt string) {
	e.Hub.Broadcast(fmt.Sprintf("workflow:%d", runID), map[string]any{
		"type":        "wf_run_update",
		"run_id":      pubid.Of(runID),
		"status":      status,
		"error_text":  nullableStr(errText),
		"started_at":  nullableStr(startedAt),
		"finished_at": nullableStr(finishedAt),
	})
}

func classifyAIModality(nt string, in *ResolvedInputs) string {
	switch {
	case nt == "rust_ai_video" || nt == "video_gen" || nt == "t2v" || nt == "i2v" ||
		nt == "model_kling" || nt == "model_veo" || nt == "model_sora" || nt == "model_luma" || nt == "model_seedance" ||
		strings.Contains(nt, "video"):
		return "video"
	case nt == "rust_ai_vision" || nt == "rust_ai_qa" || nt == "image_describer":
		return "vision"
	case nt == "rust_ai_llm" || nt == "llm_prompt_expand" || nt == "llm_copywriter" || nt == "run_any_llm" || nt == "prompt_enhancer" || strings.HasPrefix(nt, "llm_"):
		if len(in.Images) > 0 {
			return "vision"
		}
		return "text"
	default:
		return "image"
	}
}

func resolveRustAIModel(nt, modality string, cfg map[string]any, appCfg *config.Config) string {
	if m := strField(cfg, "model"); m != "" && m != "default" {
		return m
	}
	switch nt {
	case "model_nano_banana":
		return "argolink-image-nano-banana-pro"
	case "model_kling":
		return "wavespeed-video-kling26-pro"
	}
	switch modality {
	case "video":
		return appCfg.RustAIVideoModel
	case "vision":
		return appCfg.RustAIVisionModel
	case "image":
		return appCfg.RustAIImageModel
	default:
		return appCfg.RustAITextModel
	}
}

func collectAncestors(target string, edges []EdgeRow) map[string]bool {
	parents := map[string][]string{}
	for _, ed := range edges {
		parents[ed.TargetNodeKey] = append(parents[ed.TargetNodeKey], ed.SourceNodeKey)
	}
	visited := map[string]bool{}
	queue := []string{target}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, p := range parents[cur] {
			if !visited[p] {
				visited[p] = true
				queue = append(queue, p)
			}
		}
	}
	return visited
}

func checkAcyclic(selected map[string]bool, edges []EdgeRow) error {
	inDeg := make(map[string]int, len(selected))
	adj := make(map[string][]string, len(selected))
	for k := range selected {
		inDeg[k] = 0
	}
	for _, ed := range edges {
		if selected[ed.SourceNodeKey] && selected[ed.TargetNodeKey] {
			adj[ed.SourceNodeKey] = append(adj[ed.SourceNodeKey], ed.TargetNodeKey)
			inDeg[ed.TargetNodeKey]++
		}
	}
	q := []string{}
	for k, d := range inDeg {
		if d == 0 {
			q = append(q, k)
		}
	}
	seen := 0
	for len(q) > 0 {
		u := q[0]
		q = q[1:]
		seen++
		for _, v := range adj[u] {
			inDeg[v]--
			if inDeg[v] == 0 {
				q = append(q, v)
			}
		}
	}
	if seen != len(selected) {
		return errors.New("workflow graph contains a cycle")
	}
	return nil
}

func markDownstreamSkipped(root string, children map[string][]string, skipped map[string]bool) {
	q := append([]string{}, children[root]...)
	for len(q) > 0 {
		u := q[0]
		q = q[1:]
		if !skipped[u] {
			skipped[u] = true
			q = append(q, children[u]...)
		}
	}
}

func aspectFromDims(w, h int) string {
	if w <= 0 || h <= 0 {
		return "1:1"
	}
	r := float64(w) / float64(h)
	switch {
	case r > 1.6:
		return "16:9"
	case r > 1.2:
		return "4:3"
	case r < 0.65:
		return "9:16"
	case r < 0.85:
		return "3:4"
	default:
		return "1:1"
	}
}

func extractSeed(cfg map[string]any) *int64 {
	if cfg == nil {
		return nil
	}
	switch v := cfg["seed"].(type) {
	case float64:
		s := int64(v)
		if s > 0 {
			return &s
		}
	case map[string]any:
		if rnd, ok := v["random"].(bool); ok && rnd {
			return nil
		}
		if val, ok := v["value"].(float64); ok && val > 0 {
			s := int64(val)
			return &s
		}
	}
	return nil
}

func nullableStr(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}
