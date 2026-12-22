package flowrun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/rustai"
)

// ToolFunc executes one tool call (agent.Engine.RunHeadless in production, a
// fake in tests). refs carry the step's own inputs only.
type ToolFunc func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(text string, pct int)) (map[string]any, error)

// Step is the record of one node execution inside an item.
type Step struct {
	Ref        string         `json:"ref"`
	Tool       string         `json:"tool"`
	Name       string         `json:"name,omitempty"`
	Status     string         `json:"status"` // done | failed
	Attempt    int            `json:"attempt"`
	Args       map[string]any `json:"args,omitempty"`
	Outputs    []Value        `json:"outputs,omitempty"`
	Text       string         `json:"text,omitempty"`
	Result     map[string]any `json:"result,omitempty"`
	Cost       float64        `json:"cost_usd"`
	Error      string         `json:"error,omitempty"`
	StartedAt  time.Time      `json:"started_at"`
	FinishedAt time.Time      `json:"finished_at"`
}

// Hooks let the caller persist progress and stop a run (cancel, budget, consent).
type Hooks struct {
	// Before runs before every step; an error stops the item (status from the error, see ErrStop).
	Before        func(ctx context.Context, n *Node) error
	Progress      func(Progress)
	VideoProgress bool
	Done          func(s *Step)
}

// ErrStop wraps a reason that ends an item without counting as a tool failure.
type ErrStop struct {
	Status string // cancelled | budget | interrupted
	Reason string
}

func (e *ErrStop) Error() string { return e.Reason }

// ItemResult is the outcome of one item.
type ItemResult struct {
	Status string           `json:"status"` // done | needs_review | failed | cancelled | budget | interrupted
	Error  string           `json:"error,omitempty"`
	Steps  map[string]*Step `json:"steps"`
	Final  []Value          `json:"final,omitempty"`
	QA     map[string]any   `json:"qa,omitempty"`
	Cost   float64          `json:"cost_usd"`
}

// Runner executes graphs item by item.
type Runner struct {
	Tool    ToolFunc
	Limiter *Limiter
}

// RunItem executes the graph for one item. prior holds steps that already
// succeeded (resume / rerun from a step); they are reused, not executed again.
// overrides patch node args (keyed by node ref), e.g. a user's tweak before a rerun.
func (r *Runner) RunItem(ctx context.Context, g *Graph, inputs map[string][]Value, prior map[string]*Step, overrides map[string]map[string]any, h Hooks) *ItemResult {
	res := &ItemResult{Steps: map[string]*Step{}}
	done := map[string]*Step{}
	for ref, s := range prior {
		if s != nil && s.Status == "done" && g.node(ref) != nil {
			done[ref] = s
			res.Steps[ref] = s
		}
	}
	retries := map[string]int{}
	runs := map[string]int{}
	for ref, s := range prior {
		if s != nil {
			runs[ref] = s.Attempt
		}
	}
	argPatch := map[string]map[string]any{}
	for ref, p := range overrides {
		argPatch[ref] = p
	}
	needsReview := false
	links, err := g.directorLinks(overrides)
	if err != nil {
		res.Status, res.Error = "failed", err.Error()
		return res
	}
	directed := g.directorJoin() != nil
	rawCont := g.directEditContinuationJoin() != nil
	if directed || rawCont {
		if in := inputs["ref_video"]; len(in) != 1 || in[0].Kind != "video" || in[0].URL == "" {
			res.Status, res.Error = "failed", errViralJoin.Error()
			return res
		}
		if directed {
			ctx = agent.WithVideoDirector(ctx)
		}
	}
	chapters := g.directorChapters(links)
	preview := g.previewJoin()
	if preview != nil {
		if len(preview.Inputs) < 2 {
			res.Status, res.Error = "failed", errViralPreview.Error()
			return res
		}
		if value, approved := overrides[preview.Ref][approveFirst]; approved {
			token, _ := value.(string)
			if !g.validFirst(preview, done, token, false) {
				res.Status, res.Error = "failed", errViralApproval.Error()
				return res
			}
			var err error
			links, err = continuations(preview, overrides[preview.Ref])
			if err != nil {
				res.Status, res.Error = "failed", err.Error()
				return res
			}
			preview = nil
		}
	}

	reset := func(from string) {
		for ref := range g.descendants(from) {
			delete(done, ref)
		}
	}

	for {
		if preview != nil && done[firstTake(preview)] != nil {
			g.previewCheckpoint(preview, done, res)
			return res
		}
		var ready []*Node
		for i := range g.Nodes {
			n := &g.Nodes[i]
			if done[n.Ref] != nil {
				continue
			}
			ok := true
			for _, d := range n.deps() {
				if done[d] == nil {
					ok = false
					break
				}
			}
			if ok {
				ready = append(ready, n)
			}
		}
		if len(ready) == 0 {
			break
		}
		var err error
		ready, err = g.checkViralRenders(ready, inputs, done, argPatch)
		if err != nil {
			res.Status, res.Error = "failed", err.Error()
			return res
		}
		if preview != nil {
			// Filter after validating the entire set of plans, before Before
			// can reserve or launch a later take. Join order is film order.
			ready = slices.DeleteFunc(ready, func(n *Node) bool {
				return n.Tool == "generate_video" && n.Ref != firstTake(preview)
			})
			if len(ready) == 0 {
				res.Status, res.Error = "failed", errViralPreview.Error()
				return res
			}
		}
		// Keep all plans in the upfront product check. Serialize only linked
		// takes and reuse completed siblings on a targeted repair.
		if len(links) > 0 {
			ready = slices.DeleteFunc(ready, func(n *Node) bool {
				if previous := chapters[n.Ref].previous; previous != "" && done[previous] == nil {
					return true
				}
				link, ok := links[n.Ref]
				return ok && done[link.previous] == nil
			})
			if len(ready) == 0 {
				res.Status, res.Error = "failed", errContinuation.Error()
				return res
			}
		}
		steps := make([]*Step, len(ready))
		var stop error
		finished := make(chan int, len(ready))
		launched := 0
		for i, n := range ready {
			if err := ctx.Err(); err != nil {
				stop = &ErrStop{Status: "cancelled", Reason: "已取消"}
				break
			}
			stepCtx := ctx
			if directed && n.Tool == "concat_video" {
				stepCtx = withDirectorReels(ctx, g, done, links)
			}
			if chapter, ok := chapters[n.Ref]; ok {
				stepCtx = chapter.prepare(ctx, done)
			}
			if directed && n.Tool == "analyze_video" {
				stepCtx = withDirectorActions(stepCtx, n)
			}
			if link, ok := links[n.Ref]; ok {
				previous := done[link.previous]
				if n.Tool != "generate_video" || previous.Tool != "generate_video" || len(previous.Outputs) != 1 || previous.Outputs[0].Kind != "video" || previous.Outputs[0].URL == "" {
					stop = &ErrStop{Status: "failed", Reason: errContinuation.Error()}
					break
				}
				input := continuationInput{takeContinuation: link, url: previous.Outputs[0].URL}
				if directed || rawCont {
					input.source = inputs["ref_video"][0].URL
				}
				stepCtx = context.WithValue(ctx, continuationContext{}, input)
			}
			if h.Before != nil {
				if err := h.Before(ctx, n); err != nil {
					stop = err
					break
				}
			}
			runs[n.Ref]++
			launched++
			go func(i int, n *Node, attempt int) {
				steps[i] = r.runStep(stepCtx, n, inputs, done, argPatch[n.Ref], attempt, h)
				finished <- i
			}(i, n, runs[n.Ref])
		}
		// Persist finished siblings immediately, serializing accounting on the
		// coordinator. Process retries, gates and final output in graph order.
		for range launched {
			s := steps[<-finished]
			res.Steps[s.Ref] = s
			if h.Done != nil {
				h.Done(s)
			}
			res.Cost += s.Cost
		}
		if stop != nil {
			var es *ErrStop
			if errors.As(stop, &es) {
				res.Status, res.Error = es.Status, es.Reason
			} else {
				res.Status, res.Error = "failed", stop.Error()
			}
			return res
		}
		for i, s := range steps {
			n := ready[i]
			if s.Status != "done" {
				if ctx.Err() != nil {
					res.Status, res.Error = "cancelled", "已取消"
					return res
				}
				if n.Retry != nil && !rustai.IsContentRejection(s.Error) && retries[n.Ref] < max(1, n.Retry.Max) {
					retries[n.Ref]++
					reset(n.Retry.From)
					continue
				}
				// Preserve successful siblings in res.Final so paid results remain available after partial failure.
				for j, other := range steps {
					if other.Status == "done" {
						done[ready[j].Ref] = other
					}
				}
				for _, ref := range outputRefs(g.Outputs["final"]) {
					if d := done[ref]; d != nil {
						res.Final = append(res.Final, d.Outputs...)
					}
				}
				res.Status, res.Error = "failed", fmt.Sprintf("%s：%s", firstNonEmpty(n.Name, n.Tool), s.Error)
				return res
			}
			// Merge cached tool data such as product descriptions and masks into the parameters for retries.
			if cache, ok := s.Result["cache"].(map[string]any); ok && len(cache) > 0 {
				p := map[string]any{}
				for k, v := range argPatch[n.Ref] {
					p[k] = v
				}
				for k, v := range cache {
					p[k] = v
				}
				argPatch[n.Ref] = p
			}
			done[n.Ref] = s
			if n.Gate != nil && !gatePass(s, n.Gate) {
				if retries[n.Ref] < max(1, n.Gate.Max) {
					retries[n.Ref]++
					reset(n.Gate.RerunFrom)
					continue
				}
				needsReview = true
			}
		}
	}

	res.Status = "done"
	if needsReview {
		res.Status = "needs_review"
	}
	// Concatenate the final nodes in the listed order, including outputs from parallel branches.
	// Skip nodes that did not run or returned no result.
	for _, ref := range outputRefs(g.Outputs["final"]) {
		if d := done[ref]; d != nil {
			res.Final = append(res.Final, d.Outputs...)
			// A completed video with a measured discrepancy is still available
			// for review. Never put this behind a gate that could bill a retry.
			if review, ok := d.Result["viral_review"].(map[string]any); ok && review["status"] == "attention" {
				res.Status = "needs_review"
			}
		}
	}
	if k, ref := parseFrom(g.Outputs["qa"]); k == "node" && done[ref] != nil {
		res.QA = done[ref].Result
	}
	return res
}

func gatePass(s *Step, g *Gate) bool {
	if p, ok := s.Result["pass"].(bool); ok && g.Min == 0 {
		return p
	}
	field := firstNonEmpty(g.Field, "overall")
	v, ok := s.Result[field].(float64)
	if !ok {
		if p, ok := s.Result["pass"].(bool); ok {
			return p
		}
		return true
	}
	return v >= g.Min
}

func (r *Runner) runStep(ctx context.Context, n *Node, inputs map[string][]Value, done map[string]*Step, patch map[string]any, attempt int, h Hooks) *Step {
	s := &Step{Ref: n.Ref, Tool: n.Tool, Name: n.Name, Attempt: attempt, StartedAt: time.Now()}
	fail := func(err error) *Step {
		s.Status, s.Error, s.FinishedAt = "failed", err.Error(), time.Now()
		return s
	}
	args, refs, texts, err := buildArgs(n, inputs, done, patch)
	if err != nil {
		return fail(err)
	}
	s.Args = args

	if n.Tool == "prompt_template" {
		out, err := renderText(args, texts)
		if err != nil {
			return fail(err)
		}
		if strings.TrimSpace(out) == "" {
			return fail(errors.New("模板是空的：填写模板，或连入文本"))
		}
		s.Text, s.Outputs = out, []Value{{Kind: "text", Text: out}}
		s.Status, s.FinishedAt = "done", time.Now()
		return s
	}

	if r.Limiter != nil {
		release, err := r.Limiter.Acquire(ctx, n.Tool)
		if err != nil {
			return fail(err)
		}
		defer release()
	}
	// Only publish active steps after acquiring capacity, even for silent tools.
	s.StartedAt = time.Now()
	publish := func(update agent.VideoProgress) {
		if h.Progress != nil {
			p := Progress{Ref: n.Ref, Text: update.Text, Pct: update.Percent, Attempt: attempt, StartedAt: s.StartedAt, DraftScript: update.DraftScript}
			if update.Provider {
				p.PctSource = "provider"
			}
			h.Progress(p)
		}
	}
	progress := func(text string, pct int) {
		publish(agent.VideoProgress{Text: text, Percent: pct})
	}
	if h.VideoProgress && h.Progress != nil {
		ctx = agent.WithVideoProgress(ctx, publish)
	}
	progress("执行中", 0)
	if n.Tool == "concat_video" || n.Tool == "generate_video" {
		ctx = withViralObservations(ctx, done)
	}
	out, err := r.Tool(ctx, n.Tool, args, refs, progress)
	if err != nil {
		return fail(err)
	}
	s.Result = jsonMap(out)
	s.Outputs, s.Text, s.Cost = extract(out)
	s.Status, s.FinishedAt = "done", time.Now()
	return s
}

// buildArgs turns a node's inputs into tool args: images become references
// with step-local ids (so roles / identity groups survive), texts are filled
// into the node's text arg.
func buildArgs(n *Node, inputs map[string][]Value, done map[string]*Step, patch map[string]any) (map[string]any, []agent.Reference, []string, error) {
	args := map[string]any{}
	for k, v := range n.Args {
		args[k] = v
	}
	for k, v := range patch {
		args[k] = v
	}
	var refs []agent.Reference
	var texts, sourceTexts []string
	assigned := map[string]bool{}
	// A saved role corresponds to a wire. A talent pack can yield fewer
	// views than requested. Bind exactly the images it returned in this run.
	csv, _ := args["reference_roles"].(string)
	csv = strings.TrimSpace(csv)
	roles := strings.Split(csv, ",")
	var expanded []string
	wire := 0
	for i, in := range n.Inputs {
		var vals []Value
		switch k, key := parseFrom(in.From); k {
		case "slot":
			vals = inputs[key]
		case "node":
			up := done[key]
			if up == nil {
				return nil, nil, nil, fmt.Errorf("上游 %s 还没有结果", key)
			}
			vals = pick(up, in)
		}
		if textArgs[in.Arg] {
			for _, v := range vals {
				t := v.Text
				if strings.TrimSpace(t) == "" {
					continue
				}
				if in.Arg == "source_text" {
					sourceTexts = append(sourceTexts, t)
				} else {
					texts = append(texts, t)
				}
			}
			continue
		}
		var ids []string
		for j, v := range vals {
			if v.URL == "" {
				continue
			}
			id := fmt.Sprintf("%s_%d_%d", n.Ref, i, j)
			refs = append(refs, agent.Reference{
				ID: id, Label: v.Label, Kind: firstNonEmpty(v.Kind, "image"), URL: v.URL, RemoteURL: v.RemoteURL,
				Width: v.Width, Height: v.Height, Role: firstNonEmpty(in.Role, v.Role),
				Group: v.Group, View: v.View, TalentID: v.TalentID,
			})
			ids = append(ids, id)
		}
		if csv != "" && in.Arg == "reference_images" {
			if wire >= len(roles) || len(ids) == 0 {
				return nil, nil, nil, agent.ErrVideoSourceOrder
			}
			role := strings.TrimSpace(roles[wire])
			if len(ids) > 1 {
				_, key := parseFrom(in.From)
				if !in.Multi || role != "presenter" || done[key] == nil || done[key].Tool != "talent_pack" {
					return nil, nil, nil, agent.ErrVideoSourceOrder
				}
			}
			for range ids {
				expanded = append(expanded, role)
			}
			wire++
		}
		if len(ids) == 0 {
			continue
		}
		if in.Multi {
			prev, _ := args[in.Arg].([]string)
			if !assigned[in.Arg] {
				prev = nil // Keep static parameter values separate from connected inputs.
			}
			args[in.Arg] = append(prev, ids...)
			assigned[in.Arg] = true
		} else if !assigned[in.Arg] {
			args[in.Arg] = ids[0]
			assigned[in.Arg] = true
		}
	}
	if csv != "" && wire > 0 {
		if wire != len(roles) {
			return nil, nil, nil, agent.ErrVideoSourceOrder
		}
		args["reference_roles"] = strings.Join(expanded, ",")
	}
	if len(sourceTexts) > 0 {
		args["source_text"] = strings.Join(sourceTexts, "\n\n")
	}
	if len(texts) > 0 && n.Tool != "prompt_template" {
		key := firstNonEmpty(n.TextKey, "prompt")
		cur, _ := args[key].(string)
		var filled string
		// Only the first marker belongs to this hand-off. Later occurrences
		// may be the user's literal copy, e.g. a numbered substitution field.
		if len(texts) == 1 && args["market_app"] == "product_detail" && (args["detail_review"] == true || args["market_stage"] == "detail_direction") && strings.Contains(cur, "{1}") {
			filled = strings.Replace(cur, "{1}", texts[0], 1)
		} else {
			filled = FillTemplate(cur, texts)
		}
		if screen, ok := args["market_screen"].(float64); ok && n.Tool == "generate_image" {
			filled = agent.MarketPrompt(filled, int(screen))
		}
		args[key] = filled
	}
	if n.Skill != nil && n.Skill.Instructions != "" {
		switch n.Tool {
		case "generate_image", "edit_image", "generate_text", "generate_video":
			key := firstNonEmpty(n.TextKey, "prompt")
			if key == "prompt" || key == "instruction" {
				cur, _ := args[key].(string)
				args[key] = strings.TrimSpace(cur + "\n\n" + n.Skill.Instructions)
			}
		}
	}
	return args, refs, texts, nil
}

func pick(up *Step, in Input) []Value {
	images := make([]Value, 0, len(up.Outputs))
	for _, v := range up.Outputs {
		if v.Kind != "text" {
			images = append(images, v)
		}
	}
	switch in.Pick {
	case "text":
		if up.Text == "" {
			return nil
		}
		return []Value{{Kind: "text", Text: up.Text}}
	case "images":
		return images
	default:
		if in.Pick != "" && up.Result != nil {
			if s, ok := up.Result[in.Pick].(string); ok && strings.TrimSpace(s) != "" {
				return []Value{{Kind: "text", Text: s}}
			}
		}
	}
	if textArgs[in.Arg] {
		if up.Text != "" {
			return []Value{{Kind: "text", Text: up.Text}}
		}
		return nil
	}
	if len(images) == 0 {
		return nil
	}
	if in.Multi {
		return images
	}
	return images[:1]
}

func jsonMap(m map[string]any) map[string]any {
	var out map[string]any
	if b, err := json.Marshal(m); err == nil {
		_ = json.Unmarshal(b, &out)
	}
	return out
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}

// Limiter bounds work before reference preparation. The shared gateway client
// separately counts each actual model call, including fan-out inside a node.
type Limiter struct {
	image, video, concat chan struct{}
}

func NewLimiter(image, video int) *Limiter {
	return &Limiter{image: make(chan struct{}, max(1, image)), video: make(chan struct{}, max(1, video)), concat: make(chan struct{}, 2)}
}

var imageTools = map[string]bool{"generate_image": true, "edit_image": true, "reference_transfer": true, "split_layers": true, "storyboard": true, "detail_page": true, "compose_document": true}

// FFmpeg uses its own CPU budget independent of network concurrency.
func (l *Limiter) Acquire(ctx context.Context, tool string) (func(), error) {
	var ch chan struct{}
	switch {
	case tool == "concat_video":
		ch = l.concat
	case tool == "generate_video":
		ch = l.video
	case imageTools[tool]:
		ch = l.image
	default:
		return func() {}, nil
	}
	select {
	case ch <- struct{}{}:
		return func() { <-ch }, nil
	case <-ctx.Done():
		return nil, &ErrStop{Status: "cancelled", Reason: "已取消"}
	}
}
