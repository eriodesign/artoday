package flowrun

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/mediatools"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Validate, estimate and limit each run. Execute items concurrently and persist each step for polling.
// Runs survive a closed tab. Preserve completed steps after interruption and resume recent runs automatically.

var allowedTools = map[string]bool{
	"concat_video":   true,
	"generate_image": true, "edit_image": true, "reference_transfer": true, "generate_video": true,
	"split_layers": true, "storyboard": true,
	"analyze_image": true, "analyze_video": true, "generate_text": true, "rank_candidates": true, "transform_image": true,
	"key_mask": true, "mask_adjust": true, "mask_combine": true, "shape_mask": true, "place_on_screen": true, "composite": true,
	"qa_check": true, "talent_pack": true,
	"detail_page": true, "stitch_images": true, "fit_canvas": true,
	"compose_document": true, "slice_image": true,
}

// AllowedTool reports whether a tool may appear in a server-side flow.
func AllowedTool(tool string) bool { return allowedTools[tool] }

var (
	errShutdown = errors.New("服务重启，运行已中断，可继续")
	errCancel   = errors.New("已取消")
)

// Progress identifies one running node attempt within an item.
type Progress struct {
	Attempt     int       `json:"attempt"`
	Ref         string    `json:"ref"`
	Text        string    `json:"text"`
	Pct         int       `json:"pct"`
	PctSource   string    `json:"pct_source,omitempty"`
	StartedAt   time.Time `json:"started_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	DraftScript string    `json:"draft_script,omitempty"`
}

// Service owns server-side runs.
type Service struct {
	DB      *sql.DB
	Engine  *agent.Engine
	Storage *storage.Service
	Runner  *Runner

	MaxActivePerUser int
	// MaxQueuedPerUser caps the backlog. Start the next waiting run as soon as a slot opens.
	MaxQueuedPerUser int
	ItemConcurrency  int
	// AfterItem runs when an item finishes (e.g. save talent views into the library,
	// record talent usage). Must not block for long.
	AfterItem func(ctx context.Context, run RunInfo, index int, inputs map[string][]Value, res *ItemResult)
	// OnRunFinished handles terminal states, including interruption and budget stops, for tasks such as webhooks.
	// Run the callback in a separate goroutine to keep scheduling responsive.
	OnRunFinished func(runID int64, status string)
	// KeyFunc resolves the engine key for a user (tests return "" to force demo mode).
	KeyFunc func(ctx context.Context, uid int64) string
	// Instance names this server process (host:port). A run belongs to the
	// instance that started it; Start only recovers its own runs.
	Instance string
	// During a rolling deployment both slots share the per-account queue,
	// but each process only executes its own rows.
	Peer  string
	hooks sync.WaitGroup
	// Credits is the optional ledger for run holds, step charges and final refunds.
	Credits *billing.Service

	root       context.Context
	mu         sync.Mutex
	active     map[int64]context.CancelCauseFunc
	activeUser map[int64]int64 // Map run IDs to owners to count active runs per user.
	activeWG   sync.WaitGroup
	progress   map[int64]map[int]map[string]Progress
	events     map[int64]map[int][]Progress
	watchers   map[int64]map[chan ProgressUpdate]struct{}
	dispatchMu [64]sync.Mutex // Keep one account’s dispatches ordered while others can query in parallel.
}

func NewService(db *sql.DB, eng *agent.Engine, store *storage.Service) *Service {
	s := &Service{
		DB: db, Engine: eng, Storage: store,
		MaxActivePerUser: 2, MaxQueuedPerUser: 10, ItemConcurrency: 3,
		active:     map[int64]context.CancelCauseFunc{},
		activeUser: map[int64]int64{},
		progress:   map[int64]map[int]map[string]Progress{},
		events:     map[int64]map[int][]Progress{},
		watchers:   map[int64]map[chan ProgressUpdate]struct{}{},
	}
	limit := config.DefaultMediaConcurrency
	if eng != nil && eng.RustAI != nil {
		limit = eng.RustAI.MediaConcurrency()
	}
	s.Runner = &Runner{Limiter: NewLimiter(limit, limit), Tool: s.callTool}
	return s
}

func (s *Service) engineKey(ctx context.Context, uid int64) string {
	if s.KeyFunc != nil {
		return s.KeyFunc(ctx, uid)
	}
	if s.Engine == nil {
		return ""
	}
	return s.Engine.ResolveKey(ctx, uid)
}

// Check before quoting/reserving and again at execution in case the platform
// key is removed while the job is queued.
func (s *Service) checkAppEngine(ctx context.Context, uid int64, g *Graph) error {
	for _, node := range g.Nodes {
		if agent.IsAppStep(node.Args) {
			if s.engineKey(ctx, uid) == "" {
				return agent.ErrAppEngineUnavailable
			}
			break
		}
	}
	return nil
}

// callTool runs a tool headless as the run's user (user id travels in ctx).
func (s *Service) callTool(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
	uid, _ := ctx.Value(ctxUser{}).(int64)
	if tool == "concat_video" {
		clipRefs, audioRef := splitJoinRefs(args, refs)
		joinCtx := ctx
		if mode, _ := args["audio_mode"].(string); mode != "" && mode != "generated" {
			if mode != "source" && mode != "mute" {
				return nil, errViralJoin
			}
			joinCtx = context.WithValue(joinCtx, joinAudioKey{}, joinAudioSpec{mode: mode, source: audioRef})
		}
		if raw, ok := args["viral_durations"]; ok {
			lengths, err := viralDurations(raw, len(clipRefs))
			if err != nil {
				return nil, err
			}
			transitions, err := viralTransitions(args["viral_transitions"], len(clipRefs)-1)
			if err != nil {
				return nil, err
			}
			if len(transitions) > 0 {
				joinCtx = context.WithValue(joinCtx, joinTransitionsKey{}, transitions)
			}
			omit, err := viralOmissions(args["viral_omit"], lengths)
			if err != nil {
				return nil, err
			}
			return s.joinVideo(joinCtx, uid, clipRefs, lengths, omit, viralFPS(args), progress)
		}
		if raw, ok := args["viral_shot_durations"]; ok {
			lengths, err := viralShotDurations(raw, len(clipRefs))
			if err != nil {
				return nil, err
			}
			// Only an explicit generated track needs room for the final syllables.
			return s.joinVideo(context.WithValue(joinCtx, exactCutKey{}, args["audio_mode"] != "generated"), uid, clipRefs, lengths, nil, viralFPS(args), progress)
		}
		if raw, ok := args["drama_timeline"]; ok {
			return s.concatEpisode(ctx, uid, clipRefs, raw, progress)
		}
		return s.joinVideo(joinCtx, uid, clipRefs, nil, nil, 30, progress)
	}
	link, linked := ctx.Value(continuationContext{}).(continuationInput)
	var anchorSec float64
	var skipped string
	if linked && tool == "generate_video" && link.source != "" {
		ctx, anchorSec, skipped = s.autoContinuationFrame(ctx, uid, link, args)
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	} else if linked && tool == "generate_video" {
		var err error
		ctx, anchorSec, err = s.continuationFrame(ctx, uid, link)
		if err != nil {
			return nil, err
		}
	}
	key := s.engineKey(ctx, uid)
	if key == "" && agent.IsAppStep(args) {
		return nil, agent.ErrAppEngineUnavailable
	}
	out, err := s.Engine.RunHeadless(ctx, uid, key, &agent.StreamRequest{References: refs, ProjectID: pubid.ID(projectFromCtx(ctx))}, tool, args, progress)
	if err == nil && tool == "generate_video" {
		if skipped != "" {
			out["continuation_skipped"] = skipped
		} else if linked {
			out["continuation"] = map[string]any{"from": link.previous, "at": anchorSec}
		}
		s.alignSingle(ctx, uid, out, numArg(args["duration"]), progress)
	}
	return out, err
}

type ctxUser struct{}
type ctxProject struct{}

func projectFromCtx(ctx context.Context) int64 { p, _ := ctx.Value(ctxProject{}).(int64); return p }

// Start recovers runs left over from a previous process and keeps the root
// context for new runs (cancelled on shutdown → items go back to queued).
func (s *Service) Start(root context.Context) {
	s.root = root
	if _, err := s.DB.ExecContext(root, `SELECT 1 FROM ai_flow_runs LIMIT 1`); err != nil {
		log.Printf("[flowrun] tables missing (%v) — server-side runs disabled until migration 000023 applies", err)
		return
	}
	_, _ = s.DB.ExecContext(root, `UPDATE ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id SET i.status='queued' WHERE i.status='running' AND r.runner=?`, s.Instance)
	rows, err := s.DB.QueryContext(root, `SELECT id, user_id, created_at > NOW() - INTERVAL 1 HOUR, started_at IS NOT NULL FROM ai_flow_runs WHERE status IN ('running','queued') AND runner=?`, s.Instance)
	if err != nil {
		return
	}
	type rr struct {
		id, uid        int64
		fresh, started bool
	}
	var list []rr
	for rows.Next() {
		var r rr
		if rows.Scan(&r.id, &r.uid, &r.fresh, &r.started) == nil {
			list = append(list, r)
		}
	}
	rows.Close()
	queuedUsers := map[int64]bool{}
	for _, r := range list {
		if r.fresh && r.started {
			log.Printf("[flowrun] resuming run %d after restart", r.id)
			s.launch(r.id, r.uid)
			continue
		}
		if r.fresh || !r.started {
			// Restore never-started runs in queue order after a restart.
			queuedUsers[r.uid] = true
			continue
		}
		_, _ = s.DB.ExecContext(root, `UPDATE ai_flow_runs SET status='interrupted', error=? WHERE id=?`, errShutdown.Error(), r.id)
		s.releaseRun(r.id, "中断退回")
	}
	for uid := range queuedUsers {
		s.dispatch(uid)
	}
}

// RunInfo identifies a run for hooks.
type RunInfo struct {
	ID     int64
	UserID int64
	AppID  string
	Meta   map[string]any
}

// CreateRequest starts a run.
type CreateRequest struct {
	WorkID          pubid.ID                        `json:"work_id"`
	InstanceID      pubid.ID                        `json:"instance_id"`
	ParentRunID     pubid.ID                        `json:"parent_run_id"`
	TargetOutputID  pubid.ID                        `json:"target_output_id"`
	TargetVersionID pubid.ID                        `json:"target_version_id"`
	DraftRevision   int64                           `json:"draft_revision"`
	Proposal        bool                            `json:"proposal"`
	ClientRequestID string                          `json:"client_request_id"`
	LinkWork        func(*sql.Tx, int64, int) error `json:"-"`
	// Exact, server-authorized media for this submission only.
	ConfirmationOwner int64              `json:"-"` // Authorized by the work service. Never used for billing.
	TargetRow         int                `json:"-"`
	TargetValue       int                `json:"-"`
	WorkAssets        map[string]string  `json:"-"`
	AppID             string             `json:"app_id"`
	Title             string             `json:"title"`
	ProjectID         pubid.ID           `json:"project_id"`
	Graph             Graph              `json:"graph"`
	Bindings          map[string][]Value `json:"bindings"`
	Meta              map[string]any     `json:"meta"`
	MaxCost           float64            `json:"max_cost_usd"`
	MaxCredits        *float64           `json:"max_credits,omitempty"`
	DryRun            bool               `json:"dry_run"`
	// ItemOverrides maps node references to the corresponding expanded row's settings, such as title and platform.
	// Merge overrides at execution using the same overrides_json as edited retries.
	ItemOverrides []map[string]map[string]any `json:"item_overrides"`
}

// Estimate is the server-side cost / time estimate shown before a run starts.
type Estimate struct {
	ViralRetakeOnce   bool      `json:"viral_retake_once,omitempty"`
	ViralDirector     bool      `json:"viral_director,omitempty"`
	ViralPreviewFirst bool      `json:"viral_preview_first,omitempty"`
	Items             int       `json:"items"`
	PerItemUSD        float64   `json:"per_item_usd"`
	ItemUSD           []float64 `json:"item_usd,omitempty"`
	TotalUSD          float64   `json:"total_usd"`
	MaxCostUSD        float64   `json:"max_cost_usd"`
	Minutes           float64   `json:"minutes"`
	// Credits is the reservation obtained by converting TotalUSD and rounding up.
	Credits float64 `json:"credits"`
}

func numArg(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case int:
		return float64(x)
	case int64:
		return float64(x)
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(x), 64); err == nil {
			return f
		}
	case json.Number:
		if f, err := x.Float64(); err == nil {
			return f
		}
	}
	return 0
}

// toolCost is a rough per-call price used for estimates and the budget guard.
func toolCost(n *Node) (usd, seconds float64) {
	if n.Tool == "concat_video" {
		return 0, 30
	}
	if po, _ := n.Args["plan_only"].(bool); po && (n.Tool == "detail_page" || n.Tool == "compose_document") {
		// A copy-only plan requires one text or vision call and no images.
		return 0.01, 15
	}
	switch n.Tool {
	case "generate_image", "edit_image":
		usd, seconds = 0.045, 85
		if c := numArg(n.Args["count"]); c > 1 {
			usd *= c
		}
	case "reference_transfer", "split_layers":
		usd, seconds = 0.1, 120
	case "storyboard":
		shots := 4.0
		if v := numArg(n.Args["shots"]); v > 0 {
			shots = min(6, max(2, float64(int(v))))
		}
		usd, seconds = 0.01+shots*0.045, 12+math.Ceil(shots/3)*85
	case "generate_video":
		// Estimate $0.20 per second from a five-second Seedance 2.5 sample costing $0.98 on 2026-12-10.
		d := numArg(n.Args["duration"])
		usd, seconds = 0.2*max(5, d), 180
	case "detail_page":
		// Reserve one text or vision plan and one image per panel, with three parallel requests.
		screens := 5.0
		if v := numArg(n.Args["screens"]); v > 0 {
			screens = min(8, max(3, float64(int(v))))
		}
		usd, seconds = 0.01+screens*0.045, 12+math.Ceil(screens/3)*85
	case "compose_document":
		// Budget at most one illustration per section, three at once. Text layouts skip images and with_images=false only plans.
		images := 6.0
		lo, hi := 4.0, 12.0
		if f, _ := n.Args["format"].(string); f == "doc" {
			images, lo, hi = 5, 3, 10
		}
		if v := numArg(n.Args["count"]); v > 0 {
			images = min(hi, max(lo, float64(int(v))))
		}
		if w, ok := n.Args["with_images"].(bool); ok && !w {
			images = 0
		}
		usd, seconds = 0.01+images*0.045, 15+math.Ceil(images/3)*85
	case "qa_check", "talent_pack", "analyze_image", "analyze_video", "rank_candidates", "generate_text":
		usd, seconds = 0.01, 12
	case "transform_image", "stitch_images", "fit_canvas", "slice_image":
		// Process pixels locally without calling a model.
		usd, seconds = 0, 2
	}
	return
}

// EstimatedSeconds uses the same baseline as the initial quote, without a
// catalogue request or an assumption about the provider's queue.
func (n *Node) EstimatedSeconds() float64 {
	_, seconds := toolCost(n)
	return seconds
}

// EstimateGraph sums per-node prices along the item's critical path for time.
func EstimateGraph(g *Graph, items, concurrency int) Estimate {
	return estimateGraph(g, items, concurrency, toolCost)
}

// Initial estimates and rerun reservations use the same row-specific arguments.
func rowQuoteNode(n *Node, inputs map[string][]Value, overrides map[string]map[string]any) *Node {
	var refs []string
	for _, in := range n.Inputs {
		kind, key := parseFrom(in.From)
		if kind == "node" && key == "screen1" && in.Arg == "reference_images" && n.Args["market_refs"] != nil {
			// Quote the future anchor for per-reference pricing. This URL is
			// only counted by imageRefs and never written to the run graph.
			refs = append(refs, "/storage/quote/screen1")
		}
		if kind == "node" && in.Arg == "reference_images" && (n.Args["reference_roles"] != nil ||
			n.Tool == "generate_image" && n.Args["raw"] == true && n.Args["market_refs"] == nil) {
			// Include future single-view talent and approved-frame dependencies.
			refs = append(refs, "/storage/quote/video-"+key)
		}
		if kind == "slot" && in.Arg == "reference_images" {
			for _, v := range inputs[key] {
				if v.URL != "" {
					refs = append(refs, v.URL)
				}
			}
		}
	}
	segmented := n.Tool == "generate_video" && n.Args["reference_end"] != nil
	if len(refs) == 0 && len(overrides[n.Ref]) == 0 && !segmented {
		return n
	}
	node := *n
	node.Args = map[string]any{}
	maps.Copy(node.Args, n.Args)
	maps.Copy(node.Args, overrides[n.Ref])
	if n.Tool == "generate_video" && node.Args["reference_end"] != nil {
		// Quote only this source window, even when the inputs share a long original.
		length := numArg(node.Args["reference_end"]) - numArg(node.Args["reference_start"])
		node.Args["reference_video_seconds"] = min(15., math.Ceil(length-1e-6))
	}
	if len(refs) > 0 {
		node.Args["reference_images"] = refs
	}
	return &node
}

// Keep the catalog and template immutable while quoting row-specific parameters.
func estimateRows(g *Graph, items []map[string][]Value, concurrency int, quote func(*Node) (float64, float64), rows []map[string]map[string]any) Estimate {
	count := len(items)
	if count == 0 {
		return estimateGraph(g, count, concurrency, quote)
	}
	result := Estimate{Items: count, ItemUSD: make([]float64, count)}
	var slowest float64
	for i := 0; i < count; i++ {
		var overrides map[string]map[string]any
		if i < len(rows) {
			overrides = rows[i]
		}
		row := estimateGraph(g, 1, 1, func(n *Node) (float64, float64) {
			return quote(rowQuoteNode(n, items[i], overrides))
		})
		result.ItemUSD[i] = row.TotalUSD
		result.TotalUSD += row.TotalUSD
		slowest = max(slowest, row.Minutes)
	}
	result.TotalUSD = math.Round(result.TotalUSD*1e6) / 1e6
	result.PerItemUSD = math.Round(result.TotalUSD*1e6/float64(count)) / 1e6
	result.MaxCostUSD = round4(max(0.05, result.TotalUSD*1.5))
	result.Minutes = round4(math.Ceil(float64(count)/float64(max(1, concurrency))) * slowest)
	return result
}

func estimateGraph(g *Graph, items, concurrency int, quote func(*Node) (float64, float64)) Estimate {
	var usd float64
	finish := map[string]float64{}
	var longest float64
	links, _ := g.directorLinks(nil)
	// The runner checks every plan before releasing the first renderer.
	// Include that barrier and spoken handoffs in wall time, never price.
	chapters := g.directorChapters(links)
	for ref, c := range chapters {
		if c.previous != "" {
			links[ref] = takeContinuation{previous: c.previous}
		}
	}
	for _, ref := range topo(g, links, chapters) {
		n := g.node(ref)
		c, sec := quote(n)
		usd += c
		start := 0.0
		for _, d := range n.deps() {
			start = max(start, finish[d])
		}
		if link, ok := links[ref]; ok {
			start = max(start, finish[link.previous])
		}
		if n.Tool == "generate_video" {
			for plan := range chapters {
				start = max(start, finish[plan])
			}
		}
		finish[ref] = start + sec
		longest = max(longest, finish[ref])
	}
	rounds := float64((items + max(1, concurrency) - 1) / max(1, concurrency))
	total := usd * float64(items)
	return Estimate{Items: items, PerItemUSD: math.Round(usd*1e6) / 1e6, TotalUSD: math.Round(total*1e6) / 1e6, MaxCostUSD: round4(max(0.05, total*1.5)), Minutes: round4(rounds * longest / 60)}
}

func topo(g *Graph, links map[string]takeContinuation, chapters map[string]directorChapter) []string {
	var out []string
	seen := map[string]bool{}
	var visit func(string)
	visit = func(ref string) {
		if seen[ref] {
			return
		}
		seen[ref] = true
		if g.node(ref).Tool == "generate_video" {
			for plan := range chapters {
				visit(plan)
			}
		}
		for _, d := range g.node(ref).deps() {
			visit(d)
		}
		if link, ok := links[ref]; ok {
			visit(link.previous)
		}
		out = append(out, ref)
	}
	for _, n := range g.Nodes {
		visit(n.Ref)
	}
	return out
}

// parseDBTime reads a MySQL DATETIME (the DSN uses parseTime=false).
func parseDBTime(v string) time.Time {
	t, _ := time.ParseInLocation("2006-01-02 15:04:05", v, time.Local)
	return t
}

func round4(v float64) float64 { return float64(int64(v*10000+0.5)) / 10000 }

// A planner's image numbers are only valid for the same ordered inputs.
// Catch a changed model, missing source or swapped wire before analysis is billed.
func (g *Graph) checkVideoSources(catalog []rustai.ModelInfo, overrides map[string]map[string]any) error {
	links, err := g.directorLinks(overrides)
	if err != nil {
		return err
	}
	if join := g.previewJoin(); join != nil {
		var err error
		links, err = continuations(join, overrides[join.Ref])
		if err != nil {
			return err
		}
	}
	effective := func(n *Node) map[string]any {
		if len(overrides[n.Ref]) > 0 {
			return rowQuoteNode(n, nil, overrides).Args
		}
		return n.Args
	}
	sources := func(node *Node, arg string) []string {
		var from []string
		for _, in := range node.Inputs {
			if in.Arg == arg {
				from = append(from, in.From)
			}
		}
		return from
	}
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if n.Tool == "concat_video" {
			if err := g.checkViralJoin(n, effective); err != nil {
				return err
			}
		}
		if n.Tool != "generate_video" && n.Tool != "generate_image" && n.Tool != "analyze_video" {
			continue
		}
		args := effective(n)
		csv, _ := args["reference_roles"].(string)
		csv = strings.TrimSpace(csv)
		from := sources(n, "reference_images")
		if args["reference_roles"] != nil {
			if err := agent.CheckVideoSources(n.Tool, args, len(from), catalog); err != nil {
				return err
			}
			if csv != "" {
				// Check the largest possible pack before reserving credits.
				roles := strings.Split(csv, ",")
				for i, src := range from {
					kind, key := parseFrom(src)
					if kind != "node" {
						continue
					}
					up := g.node(key)
					if up == nil || up.Tool != "talent_pack" {
						continue
					}
					views := agent.TalentViewLimit(effective(up))
					if views <= 1 {
						continue
					}
					if strings.TrimSpace(roles[i]) != "presenter" || n.Tool == "generate_image" {
						return agent.ErrVideoSourceOrder
					}
					roles[i] += strings.Repeat(",presenter", views-1)
				}
				full := strings.Join(roles, ",")
				if _, linked := links[n.Ref]; linked {
					model, _ := args["model"].(string)
					if err := agent.CheckVideoContinuation(model, strings.Count(full, ",")+1, catalog); err != nil {
						return err
					}
				}
				if full != csv {
					expanded := maps.Clone(args)
					expanded["reference_roles"] = full
					if err := agent.CheckVideoSources(n.Tool, expanded, strings.Count(full, ",")+1, catalog); err != nil {
						return err
					}
				}
			}
		} else if n.Tool == "generate_video" {
			if _, linked := links[n.Ref]; linked {
				totalRefs := len(from)
				for _, src := range from {
					kind, key := parseFrom(src)
					if kind != "node" {
						continue
					}
					if up := g.node(key); up != nil && up.Tool == "talent_pack" {
						if views := agent.TalentViewLimit(effective(up)); views > 1 {
							totalRefs += views - 1
						}
					}
				}
				model, _ := args["model"].(string)
				if err := agent.CheckRawVideoContinuation(model, totalRefs, catalog); err != nil {
					return err
				}
			}
		}
		for _, in := range n.Inputs {
			k, key := parseFrom(in.From)
			if k != "node" || in.Arg != "prompt_in" {
				continue
			}
			up := g.node(key)
			if up == nil || up.Tool != "analyze_video" {
				continue
			}
			plan := effective(up)
			expected, _ := plan["reference_roles"].(string)
			expected = strings.TrimSpace(expected)
			if expected == "" {
				continue
			}
			if n.Tool == "generate_video" {
				// Fixed-duration clips have no join node to validate the plan.
				// Check the effective row again after overrides, before reserving.
				if numArg(args["duration"]) != numArg(plan["duration"]) {
					return errors.New("请将拆解节点的目标时长与视频时长设为一致")
				}
				clips := sources(n, "reference_videos")
				if plan["mode"] == "first_frame" {
					if csv != "" || len(from) != 0 || len(clips) != 0 {
						return agent.ErrVideoSourceOrder
					}
					continue
				}
				if len(clips) != 1 || !slices.Equal(sources(up, "video"), clips) ||
					len(sources(n, "first_frame")) != 0 || len(sources(n, "last_frame")) != 0 ||
					(plan["reference_end"] == nil) != (args["reference_end"] == nil) {
					return agent.ErrVideoSourceOrder
				}
			}
			if expected != csv || !slices.Equal(sources(up, "reference_images"), from) {
				return agent.ErrVideoSourceOrder
			}
		}
	}
	return nil
}

// Create validates, estimates and (unless dry run) starts a run.
func (s *Service) Create(ctx context.Context, uid int64, req *CreateRequest) (int64, Estimate, error) {
	if req.WorkID > 0 && req.LinkWork == nil {
		return 0, Estimate{}, errors.New("缺少工作权限")
	}
	if req.WorkAssets != nil {
		ctx = context.WithValue(ctx, workAssetsKey{}, req.WorkAssets)
	}
	if err := validateMarket(req); err != nil {
		return 0, Estimate{}, err
	}
	normalizeIDs(req) // Resolve public IDs before persistence.
	g := &req.Graph
	if err := g.Validate(AllowedTool); err != nil {
		return 0, Estimate{}, err
	}
	if err := req.selectWorkOutput(); err != nil {
		return 0, Estimate{}, err
	}
	if err := s.checkAppEngine(ctx, uid, g); err != nil {
		return 0, Estimate{}, err
	}
	for slot, vals := range req.Bindings {
		for i, v := range vals {
			if v.Kind == "text" {
				continue
			}
			if v.Kind == "video" && req.WorkAssets[v.URL] == "video" {
				vals[i].RemoteURL = ""
				continue
			}
			if v.Kind == "video" && storage.IsImageCDN(v.URL) {
				var one int
				if s.DB.QueryRowContext(ctx, "SELECT 1 FROM ai_assets WHERE user_id=? AND type='video' AND url=? AND BINARY url=? LIMIT 1", uid, v.URL, v.URL).Scan(&one) != nil &&
					!s.isPublicCommunityAsset(ctx, v.URL, "video") {
					return 0, Estimate{}, fmt.Errorf("输入 %s 的第 %d 项不可用：只能使用本人已保存的视频", slot, i+1)
				}
			} else if err := s.checkRef(ctx, uid, v.URL); err != nil {
				return 0, Estimate{}, fmt.Errorf("输入 %s 的第 %d 项不可用：%w", slot, i+1, err)
			}
			vals[i].RemoteURL = "" // Use only the primary URL whose ownership was verified above.
		}
	}
	for _, n := range g.Nodes {
		if raw, ok := n.Args["drama_timeline"]; ok && n.Tool == "concat_video" {
			if _, err := parseEpisode(raw); err != nil {
				return 0, Estimate{}, err
			}
		}
		if err := s.checkArgsRefs(ctx, uid, n.Args); err != nil {
			return 0, Estimate{}, fmt.Errorf("步骤 %s 的素材引用不可用：%w", n.Ref, err)
		}
	}
	items, err := g.Items(req.Bindings)
	if err != nil {
		return 0, Estimate{}, err
	}
	if err := req.checkViralPreview(len(items)); err != nil {
		return 0, Estimate{}, err
	}
	if req.TargetOutputID > 0 && (len(items) != 1 || strings.Contains(g.Outputs["final"], ",")) {
		return 0, Estimate{}, errors.New("单项重做只能提交一个结果")
	}
	if len(req.ItemOverrides) > len(items) {
		return 0, Estimate{}, fmt.Errorf("每项参数有 %d 组，但只展开出 %d 项", len(req.ItemOverrides), len(items))
	}
	refs := map[string]bool{}
	for _, n := range g.Nodes {
		refs[n.Ref] = true
	}
	for i, ov := range req.ItemOverrides {
		for ref, patch := range ov {
			if !refs[ref] {
				return 0, Estimate{}, fmt.Errorf("第 %d 项的参数指向不存在的步骤 %s", i+1, ref)
			}
			if err := s.checkArgsRefs(ctx, uid, patch); err != nil {
				return 0, Estimate{}, fmt.Errorf("第 %d 项步骤 %s 的素材引用不可用：%w", i+1, ref, err)
			}
			internalTalentIDs(patch)
		}
	}
	for _, n := range g.Nodes {
		if n.Tool == "talent_pack" {
			tid := pubid.FromAny(n.Args["talent_id"]) // Public ID or legacy number
			if _, err := s.Engine.LoadTalent(ctx, uid, tid); err != nil {
				return 0, Estimate{}, err
			}
		}
	}
	prices, err := s.Credits.Prices(ctx, 0)
	if err != nil {
		return 0, Estimate{}, err
	}
	g.PriceVersion = prices.Revision
	// Snapshot configured node models before both quoting and queueing. An
	// application ID must never override an explicit node/field selection.
	list := s.catalog(ctx, uid)
	if len(list) > 0 && (strings.HasPrefix(req.AppID, "market:") || strings.HasPrefix(req.AppID, "tpl:") || req.AppID == "set-model-swap") {
		catalog, err := mediatools.Allowed(ctx, s.DB, list)
		if err != nil {
			return 0, Estimate{}, err
		}
		calls, err := s.Engine.ModelCalls(ctx, uid, catalog, nil)
		if err != nil {
			return 0, Estimate{}, err
		}
		for i := range g.Nodes {
			n := &g.Nodes[i]
			if n.Args == nil {
				n.Args = map[string]any{}
			}
			wired := slices.ContainsFunc(n.Inputs, func(in Input) bool { return in.Arg == "reference_images" })
			automatic := !agent.HasImageModel(n.Args)
			agent.ApplyNodeModels(calls, n.Tool, n.Args, wired)
			if automatic {
				refs := 0
				for _, in := range n.Inputs {
					if in.Arg == "image" || in.Arg == "reference_images" {
						refs++
					}
				}
				if err := agent.FitImageNode(catalog, n.Tool, n.Args, true, refs); err != nil {
					return 0, Estimate{}, err
				}
			}
		}
	}
	for j := range items {
		var overrides map[string]map[string]any
		if j < len(req.ItemOverrides) {
			overrides = req.ItemOverrides[j]
		}
		if err := g.checkVideoSources(list, overrides); err != nil {
			return 0, Estimate{}, err
		}
	}
	quote, planMedia, _ := s.catalogPricing(ctx, list, prices)
	if planMedia != nil {
		for i := range g.Nodes {
			n := &g.Nodes[i]
			for j, item := range items {
				var overrides map[string]map[string]any
				if j < len(req.ItemOverrides) {
					overrides = req.ItemOverrides[j]
				}
				args := rowQuoteNode(n, item, overrides).Args
				if !agent.UsesMediaRoute(n.Tool, args) {
					if err := agent.FitImageNode(list, n.Tool, args, false, 0); err != nil {
						return 0, Estimate{}, fmt.Errorf("第 %d 项：%w", j+1, err)
					}
					continue
				}
				plan, err := planMedia(n.Tool, args)
				if err != nil {
					return 0, Estimate{}, err
				}
				if plan != nil && !req.DryRun {
					// Persist this item's approved ceiling across queueing and restarts.
					for len(req.ItemOverrides) <= j {
						req.ItemOverrides = append(req.ItemOverrides, nil)
					}
					if overrides == nil {
						overrides = map[string]map[string]any{}
						req.ItemOverrides[j] = overrides
					}
					if overrides[n.Ref] == nil {
						overrides[n.Ref] = map[string]any{}
					}
					overrides[n.Ref]["_media_quote_micro"] = int64(math.Round(plan.USD * 1e6))
				}
			}
		}
	}
	est := estimateRows(g, items, s.ItemConcurrency, quote, req.ItemOverrides)
	est.ViralPreviewFirst = g.previewJoin() != nil
	est.ViralDirector = g.directorJoin() != nil
	if err := quoteDirectorRetake(req, &est, items, quote); err != nil {
		return 0, Estimate{}, err
	}
	if req.MaxCost > 0 {
		est.MaxCostUSD = round4(req.MaxCost)
		if strings.HasPrefix(req.AppID, "media:") {
			if est.TotalUSD > req.MaxCost+0.0000005 {
				return 0, Estimate{}, errors.New("价格已变更，请重新预估")
			}
			est.MaxCostUSD = math.Ceil(req.MaxCost*1e4-1e-9) / 1e4
		}
	}
	est.Credits = s.creditsFor(est.TotalUSD)
	if req.DryRun {
		return 0, est, nil
	}
	personalDirector := est.ViralDirector && req.WorkID == 0 && req.AppID == "viral-video" && req.ClientRequestID != ""
	if personalDirector {
		if !directorRequestID.MatchString(req.ClientRequestID) {
			return 0, est, errors.New("生成请求标识无效")
		}
		if id, err := existingDirectorRun(ctx, s.DB, uid, req); err != nil || id != 0 {
			return id, est, err
		}
	}
	if req.MaxCredits != nil && est.Credits > *req.MaxCredits {
		return 0, est, errors.New("价格已变更，请重新预估")
	}
	if s.creditsOn() {
		if err := s.Credits.Check(ctx, uid, runRef(0, req.Title), s.Credits.ToCredits(est.TotalUSD)); err != nil {
			return 0, est, err
		}
	}
	var pending int
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_flow_runs WHERE user_id=? AND status IN ('queued','running')`, uid).Scan(&pending)
	if pending >= s.MaxActivePerUser+s.MaxQueuedPerUser {
		return 0, est, fmt.Errorf("队列已满：%d 个在运行、%d 个在排队，等前面的跑完再加", s.MaxActivePerUser, s.MaxQueuedPerUser)
	}
	graphJSON, _ := json.Marshal(g)
	inputsJSON, _ := json.Marshal(req.Bindings)
	metaJSON, _ := json.Marshal(req.Meta)
	var pid any
	if req.ProjectID > 0 {
		pid = req.ProjectID.Int64()
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, est, err
	}
	defer tx.Rollback()
	if personalDirector {
		// The team unique key permits duplicate NULL team IDs. Serialize on the
		// user before the first consistent read, then recheck after any wait.
		var locked int64
		if err := tx.QueryRowContext(ctx, "SELECT id FROM users WHERE id=? FOR UPDATE", uid).Scan(&locked); err != nil {
			return 0, est, err
		}
		if id, err := existingDirectorRun(ctx, tx, uid, req); err != nil || id != 0 {
			return id, est, err
		}
	}
	confirmationOwner := uid
	if req.WorkID > 0 && req.LinkWork != nil && req.ConfirmationOwner > 0 {
		confirmationOwner = req.ConfirmationOwner
	}
	if parent, _ := req.Meta["confirmedFrom"].(string); parent != "" {
		changed, e := tx.ExecContext(ctx, `UPDATE ai_flow_runs SET status='done' WHERE id=? AND user_id=? AND app_id=? AND status='awaiting_copy'`, pubid.FromAny(parent), confirmationOwner, req.AppID)
		if e != nil {
			return 0, est, e
		}
		if rows, _ := changed.RowsAffected(); rows != 1 {
			return 0, est, errors.New("文案已经提交或不可用")
		}
	}
	r, err := tx.ExecContext(ctx, `INSERT INTO ai_flow_runs (user_id, runner, project_id, app_id, title, graph_json, inputs_json, meta_json, status, total, estimate_usd, max_cost_usd)
		VALUES (?,?,?,?,?,?,?,?,'queued',?,?,?)`, uid, s.Instance, pid, req.AppID, truncate(req.Title, 180), graphJSON, inputsJSON, metaJSON, len(items), est.TotalUSD, est.MaxCostUSD)
	if err != nil {
		return 0, est, err
	}
	runID, err := r.LastInsertId()
	if err != nil {
		return 0, est, err
	}
	if personalDirector {
		if _, err := tx.ExecContext(ctx, "UPDATE ai_flow_runs SET client_request_id=? WHERE id=?", req.ClientRequestID, runID); err != nil {
			return 0, est, err
		}
	}
	for i, it := range items {
		b, _ := json.Marshal(it)
		var ov any
		if i < len(req.ItemOverrides) && len(req.ItemOverrides[i]) > 0 {
			ob, _ := json.Marshal(req.ItemOverrides[i])
			ov = string(ob)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO ai_flow_run_items (run_id, item_index, inputs_json, overrides_json) VALUES (?,?,?,?)`, runID, i, b, ov); err != nil {
			return 0, est, err
		}
	}
	if req.LinkWork != nil {
		if err := req.LinkWork(tx, runID, len(items)); err != nil {
			return 0, est, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, est, err
	}
	// Reserve the whole run on confirmation. If concurrent requests consume the budget, fail this run and restore the parent's confirmation state.
	if err := s.reserveRun(ctx, uid, runID, truncate(req.Title, 180), est.TotalUSD); err != nil {
		var ie *billing.InsufficientError
		if errors.As(err, &ie) || s.Credits.Enforcing() {
			bg := context.Background()
			if parent, _ := req.Meta["confirmedFrom"].(string); parent != "" {
				_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_runs SET status='awaiting_copy' WHERE id=? AND user_id=? AND app_id=? AND status='done'`, pubid.FromAny(parent), confirmationOwner, req.AppID)
			}
			_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_run_items SET status='cancelled' WHERE run_id=?`, runID)
			_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_runs SET status='failed', error=?, finished_at=NOW() WHERE id=?`, err.Error(), runID)
			return 0, est, err
		}
		log.Printf("[flowrun] reserve credits for run %d: %v", runID, err)
	}
	s.dispatch(uid)
	return runID, est, nil
}

// dispatch starts the user's oldest queued runs while they have free slots
// (MaxActivePerUser). Called on create, when a run ends and after a restart.
func (s *Service) dispatch(uid int64) {
	mu := &s.dispatchMu[uint64(uid)%uint64(len(s.dispatchMu))]
	mu.Lock()
	defer mu.Unlock()
	if s.root == nil {
		return
	}
	for {
		s.mu.Lock()
		running := map[int64]bool{}
		for id, u := range s.activeUser {
			if u == uid {
				running[id] = true
			}
		}
		s.mu.Unlock()
		if len(running) >= s.MaxActivePerUser {
			return
		}
		rows, err := s.DB.QueryContext(s.root, `SELECT id, runner, status FROM ai_flow_runs
			WHERE user_id=? AND (runner=? OR (?<>'' AND runner=?)) AND status IN ('running','queued')
			ORDER BY status='running' DESC, id LIMIT ?`, uid, s.Instance, s.Peer, s.Peer, s.MaxActivePerUser)
		if err != nil {
			return
		}
		var next int64
		for rows.Next() {
			var id int64
			var owner, status string
			if rows.Scan(&id, &owner, &status) == nil && owner == s.Instance && status == "queued" && !running[id] {
				next = id
				break
			}
		}
		rows.Close()
		if next == 0 {
			return
		}
		s.launch(next, uid)
	}
}

// QueuePosition is 1 for the next run to start, 0 when the run is not waiting.
func (s *Service) QueuePosition(ctx context.Context, uid, runID int64) int {
	return s.QueuePositions(ctx, uid)[runID]
}

// QueuePositions reads an account's pending positions once per task-list poll.
func (s *Service) QueuePositions(ctx context.Context, uid int64) map[int64]int {
	s.mu.Lock()
	running := map[int64]bool{}
	for id, user := range s.activeUser {
		if user == uid {
			running[id] = true
		}
	}
	s.mu.Unlock()
	rows, err := s.DB.QueryContext(ctx, `SELECT id FROM ai_flow_runs WHERE user_id=? AND status='queued' ORDER BY id`, uid)
	if err != nil {
		return nil
	}
	defer rows.Close()
	positions := map[int64]int{}
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil && !running[id] {
			positions[id] = len(positions) + 1
		}
	}
	return positions
}

type workAssetsKey struct{}

// checkRef accepts personal uploads and the exact authorized team references.
func (s *Service) checkRef(ctx context.Context, uid int64, u string) error {
	if refs, ok := ctx.Value(workAssetsKey{}).(map[string]string); ok && refs[u] != "" {
		return nil
	}
	if storage.IsImageCDN(u) {
		var one int
		if err := s.DB.QueryRowContext(ctx, "SELECT 1 FROM ai_assets WHERE user_id=? AND type='image' AND url=? AND BINARY url=? LIMIT 1", uid, u, u).Scan(&one); err != nil {
			return errors.New("找不到这张图片，请重新选择自己的素材")
		}
		return nil
	}
	p := u
	if i := strings.IndexAny(p, "?#"); i >= 0 {
		p = p[:i]
	}
	if !strings.HasPrefix(p, "/storage/") || strings.Contains(p, "..") {
		return errors.New("只能使用已上传到本平台的图片")
	}
	if strings.HasPrefix(p, storage.TalentURLPrefix) {
		// Private talent files use public ID directories or legacy numeric directories.
		tid, _ := storage.TalentIDFromPrivatePath(p)
		if _, err := s.Engine.LoadTalent(ctx, uid, tid); err != nil {
			return err
		}
		return nil
	}
	if strings.HasPrefix(p, "/storage/private/") {
		return errors.New("没有权限使用这个文件")
	}
	var one int
	if err := s.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_assets WHERE user_id=? AND url=? LIMIT 1`, uid, p).Scan(&one); err != nil {
		if s.isPublicCommunityAsset(ctx, p, "") {
			return nil
		}
		return errors.New("找不到这张图片，请重新上传")
	}
	return nil
}

// isPublicCommunityAsset permits non-removed public community showcase media as flow inputs.
func (s *Service) isPublicCommunityAsset(ctx context.Context, u, kind string) bool {
	if s.DB == nil || u == "" {
		return false
	}
	var one int
	if kind != "" {
		return s.DB.QueryRowContext(ctx,
			`SELECT 1 FROM ai_community_assets a JOIN ai_community_posts p ON p.id=a.post_id WHERE p.removed_at IS NULL AND a.type=? AND BINARY a.url=? LIMIT 1`,
			kind, u,
		).Scan(&one) == nil
	}
	return s.DB.QueryRowContext(ctx,
		`SELECT 1 FROM ai_community_assets a JOIN ai_community_posts p ON p.id=a.post_id WHERE p.removed_at IS NULL AND BINARY a.url=? LIMIT 1`,
		u,
	).Scan(&one) == nil
}

// mediaArgKeys lists node argument keys that may carry media URLs or storage paths.
var mediaArgKeys = map[string]bool{
	"image": true, "image_url": true, "source_image": true,
	"reference_images": true, "reference_image": true, "reference": true,
	"reference_videos": true, "reference_video": true, "reference_audios": true, "reference_audio": true,
	"mark_image": true, "mask_image": true, "mark": true, "mask": true, "mask_a": true, "mask_b": true,
	"first_frame": true, "last_frame": true, "video": true, "video_url": true,
	"images": true, "videos": true, "foreground": true, "background": true,
	"lock_mask_url": true, "reference_crop_url": true,
}

func looksLikeMediaRef(s string) bool {
	s = strings.TrimSpace(s)
	return strings.HasPrefix(s, "/") || strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "data:")
}

// checkArgsRefs blocks SSRF and cross-user storage reads via literal node args / overrides.
func (s *Service) checkArgsRefs(ctx context.Context, uid int64, args map[string]any) error {
	for k, v := range args {
		if !mediaArgKeys[k] {
			continue
		}
		checkOne := func(raw string) error {
			raw = strings.TrimSpace(raw)
			if raw == "" || !looksLikeMediaRef(raw) {
				return nil
			}
			if k == "lock_mask_url" || k == "reference_crop_url" {
				p := raw
				if i := strings.IndexAny(p, "?#"); i >= 0 {
					p = p[:i]
				}
				if strings.HasPrefix(p, "/storage/masks/") && !strings.Contains(p, "..") {
					return nil
				}
			}
			return s.checkRef(ctx, uid, raw)
		}
		switch x := v.(type) {
		case string:
			if err := checkOne(x); err != nil {
				return err
			}
		case []string:
			for _, item := range x {
				if err := checkOne(item); err != nil {
					return err
				}
			}
		case []any:
			for _, item := range x {
				if str, ok := item.(string); ok {
					if err := checkOne(str); err != nil {
						return err
					}
				}
			}
		}
	}
	return nil
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// launch runs the queued items of a run in the background.
func (s *Service) launch(runID, uid int64) {
	s.mu.Lock()
	if _, busy := s.active[runID]; busy || s.root == nil {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancelCause(s.root)
	s.active[runID] = cancel
	s.activeUser[runID] = uid
	s.activeWG.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.activeWG.Done()
		defer func() {
			s.mu.Lock()
			delete(s.active, runID)
			delete(s.activeUser, runID)
			delete(s.progress, runID)
			delete(s.events, runID)
			s.refreshWatchers(runID)
			s.mu.Unlock()
			cancel(nil)
			// Start the next queued run when a slot opens.
			// Keep the current worker counted until its successor is registered.
			s.dispatch(uid)
		}()
		s.execute(context.WithValue(ctx, ctxUser{}, uid), runID)
	}()
}

type runRow struct {
	prices           billing.Pricing
	id, uid, project int64
	graph            Graph
	maxCost          float64
	appID            string
	title            string
	meta             map[string]any
}

// A join-only retry must not reserve the already charged generators a second
// time. Check every queued row, using the same successful steps as priorSteps.
// On a missing step or a query failure, keep the normal reservation checks.
func (s *Service) onlyJoinsLeft(ctx context.Context, runID int64, g *Graph, statuses string) bool {
	args := []any{runID}
	var marks []string
	for _, node := range g.Nodes {
		if node.Tool != "concat_video" {
			args = append(args, node.Ref)
			marks = append(marks, "?")
		}
	}
	if len(marks) == len(g.Nodes) {
		return false
	}
	if len(marks) == 0 {
		return true
	}
	var pending int
	q := `SELECT COUNT(*) FROM ai_flow_run_items i WHERE i.run_id=? AND i.status IN (` + statuses + `)
		AND (SELECT COUNT(DISTINCT st.ref) FROM ai_flow_run_steps st WHERE st.item_id=i.id
		    AND st.status='done' AND st.superseded=0 AND st.ref IN (` + strings.Join(marks, ",") + `)) < ?`
	return s.DB.QueryRowContext(ctx, q, append(args, len(marks))...).Scan(&pending) == nil && pending == 0
}

func (s *Service) execute(ctx context.Context, runID int64) {
	// launch registers a cancellable worker before the first database read.
	// A cancellation during startup therefore belongs to this worker too.
	stopStartup := func(err error) {
		switch {
		case errors.Is(context.Cause(ctx), errCancel):
			s.finishCancelled(runID)
		case ctx.Err() != nil:
			s.finishRun(runID, "interrupted", errShutdown.Error())
		case !errors.Is(err, sql.ErrNoRows):
			log.Printf("[flowrun] start run %d: %v", runID, err)
			s.finishRun(runID, "interrupted", "未能加载运行任务，请稍后继续")
		}
	}
	var rr runRow
	var graphJSON, metaJSON []byte
	var project sql.NullInt64
	if err := s.DB.QueryRowContext(ctx, `SELECT id, user_id, project_id, graph_json, max_cost_usd, app_id, title, meta_json FROM ai_flow_runs WHERE id=?`, runID).
		Scan(&rr.id, &rr.uid, &project, &graphJSON, &rr.maxCost, &rr.appID, &rr.title, &metaJSON); err != nil {
		stopStartup(err)
		return
	}
	rr.project = project.Int64
	_ = json.Unmarshal(metaJSON, &rr.meta)
	if json.Unmarshal(graphJSON, &rr.graph) != nil {
		s.finishRun(runID, "failed", "流程数据损坏")
		return
	}
	if rr.graph.directorJoin() != nil {
		var recovering bool
		if err := s.DB.QueryRowContext(ctx, "SELECT status='running' FROM ai_flow_runs WHERE id=?", runID).Scan(&recovering); err != nil {
			stopStartup(err)
			return
		}
		if recovering {
			if err := s.guardDirectorRecovery(ctx, rr.uid, runID, &rr.graph, nil); err != nil {
				s.finishRun(runID, "interrupted", err.Error())
				return
			}
		}
	}
	prices, priceErr := s.Credits.Prices(ctx, max(1, rr.graph.PriceVersion))
	if priceErr != nil {
		if ctx.Err() != nil {
			stopStartup(priceErr)
		} else {
			s.finishRun(runID, "interrupted", priceErr.Error())
		}
		return
	}
	rr.prices = prices
	ctx = context.WithValue(ctx, ctxProject{}, rr.project)
	if s.creditsOn() {
		// Settle tools against the run's existing reservation.
		ctx = billing.WithRun(ctx, rr.uid, runRef(rr.id, rr.title))
		if !s.onlyJoinsLeft(ctx, runID, &rr.graph, "'queued'") {
			if err := s.ensureRunHold(ctx, &rr, rr.title); err != nil {
				if ctx.Err() != nil {
					stopStartup(err)
				} else {
					s.finishRun(runID, "interrupted", err.Error())
				}
				return
			}
		}
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE ai_flow_runs SET status='running', error=NULL, started_at=COALESCE(started_at, NOW()), finished_at=NULL
		WHERE id=? AND status IN ('queued','running')`, runID)
	if err != nil {
		stopStartup(err)
		return
	}
	// A recovered running row can be unchanged. A concurrent cancellation
	// must never be overwritten or converted to an empty successful run.
	if changed, _ := res.RowsAffected(); changed == 0 {
		var current string
		if err := s.DB.QueryRowContext(ctx, `SELECT status FROM ai_flow_runs WHERE id=?`, runID).Scan(&current); err != nil {
			stopStartup(err)
			return
		}
		if current == "cancelled" {
			s.finishCancelled(runID)
		}
		if current != "running" {
			return
		}
	}

	type itemRow struct {
		id    int64
		index int
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id, item_index FROM ai_flow_run_items WHERE run_id=? AND status='queued' ORDER BY item_index`, runID)
	if err != nil {
		stopStartup(err)
		return
	}
	var queue []itemRow
	for rows.Next() {
		var it itemRow
		if err := rows.Scan(&it.id, &it.index); err != nil {
			rows.Close()
			stopStartup(err)
			return
		}
		queue = append(queue, it)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		stopStartup(err)
		return
	}

	ch := make(chan itemRow)
	var wg sync.WaitGroup
	var stopMu sync.Mutex
	stopStatus := ""
	stopReason := ""
	for w := 0; w < max(1, s.ItemConcurrency); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for it := range ch {
				if st, reason := s.runItem(ctx, &rr, it.id, it.index); st == "budget" || st == "cancelled" {
					stopMu.Lock()
					if stopStatus == "" {
						stopStatus = st
						stopReason = reason
					}
					stopMu.Unlock()
				}
			}
		}()
	}
	for _, it := range queue {
		ch <- it
	}
	close(ch)
	wg.Wait()

	switch {
	case errors.Is(context.Cause(ctx), errShutdown):
		s.finishRun(runID, "interrupted", errShutdown.Error())
	case errors.Is(context.Cause(ctx), errCancel) || stopStatus == "cancelled":
		s.finishCancelled(runID)
	case stopStatus == "budget":
		msg := stopReason
		if msg == "" || msg == "已达到费用上限" {
			msg = "已达到本次运行的费用上限，提高上限后可继续"
		}
		s.finishRun(runID, "budget", msg)
	default:
		var total, failed int
		_ = s.DB.QueryRowContext(context.Background(), `SELECT COUNT(*), SUM(status='failed') FROM ai_flow_run_items WHERE run_id=?`, runID).Scan(&total, &failed)
		if total > 0 && failed == total {
			s.finishRun(runID, "failed", "全部失败")
		} else {
			if set, _ := rr.meta["set_qa"].(bool); set {
				s.setQA(ctx, &rr)
			}
			status := "done"
			if rr.meta["stage"] == "review" && strings.HasPrefix(rr.appID, "market:") {
				status = "awaiting_copy"
			}
			s.finishRun(runID, status, "")
		}
	}
}

// setQA compares the whole set of results (same person, same outfit) and stores
// the verdict in the run's meta (meta.set_qa_result).
func (s *Service) setQA(ctx context.Context, rr *runRow) {
	rows, err := s.DB.QueryContext(ctx, `SELECT final_json FROM ai_flow_run_items WHERE run_id=? AND status IN ('done','needs_review') ORDER BY item_index`, rr.id)
	if err != nil {
		return
	}
	var refs []agent.Reference
	var ids []string
	for rows.Next() {
		var b []byte
		var vals []Value
		if rows.Scan(&b) == nil && json.Unmarshal(b, &vals) == nil && len(vals) > 0 {
			id := fmt.Sprintf("set_%d", len(refs))
			refs = append(refs, agent.Reference{ID: id, Kind: "image", URL: vals[0].URL, Width: vals[0].Width, Height: vals[0].Height})
			ids = append(ids, id)
		}
	}
	rows.Close()
	if len(refs) < 2 {
		return
	}
	res, err := s.Runner.Tool(ctx, "qa_check", map[string]any{"mode": "set", "candidates": ids, "threshold": 7.0}, refs, func(string, int) {})
	if err != nil {
		log.Printf("[flowrun] set QA for run %d: %v", rr.id, err)
		return
	}
	if rr.meta == nil {
		rr.meta = map[string]any{}
	}
	factor := s.Engine.ToolFactor(rr.prices, nil, "qa_check", nil, nil)
	procurement, _ := res["cost_usd"].(float64)
	if procurement > 0 {
		res["cost_usd"] = s.Credits.BillableUSD(procurement * factor)
	}
	rr.meta["set_qa_result"] = jsonMap(res)
	b, _ := json.Marshal(rr.meta)
	_, _ = s.DB.ExecContext(context.Background(), `UPDATE ai_flow_runs SET meta_json=? WHERE id=?`, b, rr.id)
	if c, ok := res["cost_usd"].(float64); ok && c > 0 {
		_, _ = s.DB.ExecContext(context.Background(), `UPDATE ai_flow_runs SET cost_usd=cost_usd+? WHERE id=?`, c, rr.id)
		s.settleStep(rr, "set-qa/"+fmt.Sprint(rr.id), rr.title, "整组质检", "qa_check", c, factor, procurement)
	}
}

func (s *Service) finishRun(runID int64, status, msg string) {
	var errv any
	if msg != "" {
		errv = msg
	}
	// Another instance can cancel while the local worker is finishing the
	// final encode. Do not overwrite that terminal state with a late result.
	updated, err := s.DB.ExecContext(context.Background(), `UPDATE ai_flow_runs SET status=?, error=?, finished_at=NOW(),
		done_count=(SELECT COUNT(*) FROM ai_flow_run_items WHERE run_id=? AND status IN ('done','needs_review')),
		failed_count=(SELECT COUNT(*) FROM ai_flow_run_items WHERE run_id=? AND status='failed') WHERE id=? AND (status<>'cancelled' OR ?='cancelled')`, status, errv, runID, runID, runID, status)
	if err == nil && status != "cancelled" {
		if n, _ := updated.RowsAffected(); n == 0 {
			var current string
			if s.DB.QueryRow("SELECT status FROM ai_flow_runs WHERE id=?", runID).Scan(&current) == nil && current == "cancelled" {
				return
			}
		}
	}
	// Release unused credits at the end of the run.
	why := "退回"
	switch status {
	case "failed":
		why = "失败退回"
	case "cancelled":
		why = "取消退回"
	case "interrupted":
		why = "中断退回"
	case "budget":
		why = "达到上限退回"
	}
	s.releaseRun(runID, why)
	if s.OnRunFinished != nil {
		s.hooks.Add(1)
		go func() {
			defer s.hooks.Done()
			s.OnRunFinished(runID, status)
		}()
	}
}

func overRunBudget(spent, estimate, limit float64, joinsOnly bool) bool {
	// A parallel batch can finish above its estimate. Its local, zero-cost
	// assembly must still run, without relaxing the cap for any other tool.
	return !(joinsOnly && estimate == 0) && limit > 0 && spent+estimate > limit+0.0000005
}

// runItem executes one item and persists every step. Returns the item status and stop reason.
func (s *Service) runItem(ctx context.Context, rr *runRow, itemID int64, index int) (string, string) {
	bg := context.Background()
	var inputsJSON []byte
	var overridesJSON sql.NullString
	if err := s.DB.QueryRowContext(bg, `SELECT inputs_json, overrides_json FROM ai_flow_run_items WHERE id=?`, itemID).Scan(&inputsJSON, &overridesJSON); err != nil {
		return "failed", ""
	}
	var inputs map[string][]Value
	_ = json.Unmarshal(inputsJSON, &inputs)
	var overrides map[string]map[string]any
	if overridesJSON.Valid {
		_ = json.Unmarshal([]byte(overridesJSON.String), &overrides)
	}
	prior, err := s.priorSteps(bg, itemID)
	if err != nil {
		// A missing history must never turn a local rejoin into a paid full rerun.
		log.Printf("[flowrun] read steps for item %d: %v", itemID, err)
		_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_run_items SET status='failed', error=?, finished_at=NOW() WHERE id=?`, "未能加载运行任务，请稍后继续", itemID)
		return "failed", ""
	}
	_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_run_items SET status='running', error=NULL, attempts=attempts+1, started_at=NOW(), finished_at=NULL WHERE id=?`, itemID)

	quote, _, factorFor := s.runPricing(ctx, rr.uid, rr.prices)
	// Before/Done are serialized by Runner, even for parallel nodes.
	versions := newDirectorVersions()
	factors := map[string]float64{}
	hooks := Hooks{
		VideoProgress: rr.appID == "viral-video",
		Before: func(ctx context.Context, n *Node) error {
			rowNode := rowQuoteNode(n, inputs, overrides)
			factors[n.Ref] = factorFor(rowNode)
			c, _ := quote(rowNode)
			var status string
			var cost, maxCost float64
			if err := s.DB.QueryRowContext(bg, `SELECT status, cost_usd, max_cost_usd FROM ai_flow_runs WHERE id=?`, rr.id).Scan(&status, &cost, &maxCost); err == nil {
				if status == "cancelled" {
					return &ErrStop{Status: "cancelled", Reason: "已取消"}
				}
				if overRunBudget(cost, c, maxCost, n.Tool == "concat_video") {
					return &ErrStop{Status: "budget", Reason: "已达到费用上限"}
				}
			}
			if err := s.stepGuard(ctx, rr, rr.title, c); err != nil {
				var ie *billing.InsufficientError
				if errors.As(err, &ie) {
					return &ErrStop{Status: "budget", Reason: ie.Error()}
				}
				if s.Credits.Enforcing() {
					return &ErrStop{Status: "budget", Reason: "积分预留失败，请稍后重试"}
				}
				log.Printf("[flowrun] credits guard for run %d: %v", rr.id, err)
			}
			return nil
		},
		Progress: func(p Progress) {
			s.recordProgress(rr.id, index, p, rr.appID == "viral-video")
		},
		Done: func(st *Step) {
			factor := factors[st.Ref]
			if factor <= 0 {
				factor = 1
			}
			procurement := st.Cost
			st.Cost = s.Credits.BillableUSD(procurement * factor)
			// Settle the optional retake within its authorized allowance. Keep
			// the supplier cost separate even if it went above the quote.
			if versions.alternative {
				st.Cost = min(st.Cost, versions.allowance)
				versions.allowance -= st.Cost
			}
			if st.Result != nil && (st.Cost > 0 || procurement > 0) {
				st.Result["cost_usd"] = st.Cost
			}
			versions.record(st.Ref, s.saveStep(bg, rr.id, itemID, st, versions.alternative))
			s.mu.Lock()
			delete(s.progress[rr.id][index], st.Ref)
			s.refreshWatchers(rr.id)
			s.mu.Unlock()
			if st.Cost > 0 {
				_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_runs SET cost_usd=cost_usd+? WHERE id=?`, st.Cost, rr.id)
				_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_run_items SET cost_usd=cost_usd+? WHERE id=?`, st.Cost, itemID)
				s.settleStep(rr, fmt.Sprintf("%d/%s/%d/%d", itemID, st.Ref, st.Attempt, st.StartedAt.UnixNano()), rr.title, st.Name, st.Tool, st.Cost, factor, procurement)
			}
		},
	}
	ctx = s.withViralEdit(ctx, rr, inputs)
	if len(overrides) == 0 {
		ctx = s.planDirectorActions(ctx, rr.uid, &rr.graph, prior)
	}
	if rr.graph.directorJoin() != nil && len(prior) > 0 && len(overrides) == 0 {
		// Keep one earlier candidate from this item for automatic repairs.
		// A prompt/model override is a creative change, never mix it back.
		ctx = context.WithValue(ctx, backupKey{}, directorBackups(&rr.graph, s.loadSteps(ctx, itemID, true)))
	}
	res := s.Runner.RunItem(ctx, &rr.graph, inputs, prior, overrides, hooks)
	if rr.appID == "viral-video" && len(prior) == 0 && len(overrides) == 0 && rr.graph.directorJoin() != nil && ctx.Err() == nil {
		res = s.retakeOnce(ctx, rr, itemID, inputs, res, hooks, versions, quote)
	}
	status := res.Status
	if status == "cancelled" && errors.Is(context.Cause(ctx), errShutdown) {
		_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_run_items SET status='queued' WHERE id=?`, itemID)
		return "interrupted", ""
	}
	if status == "budget" {
		_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_run_items SET status='queued', error=? WHERE id=?`, res.Error, itemID)
		return status, res.Error
	}
	finalJSON, _ := json.Marshal(res.Final)
	qaJSON, _ := json.Marshal(res.QA)
	var errv any
	if res.Error != "" {
		errv = res.Error
	}
	_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_run_items SET status=?, error=?, final_json=?, qa_json=?, finished_at=NOW() WHERE id=?`,
		status, errv, finalJSON, nullIfEmpty(qaJSON), itemID)
	if s.AfterItem != nil {
		s.AfterItem(bg, RunInfo{ID: rr.id, UserID: rr.uid, AppID: rr.appID, Meta: rr.meta}, index, inputs, res)
	}
	_, _ = s.DB.ExecContext(bg, `UPDATE ai_flow_runs SET
		done_count=(SELECT COUNT(*) FROM ai_flow_run_items WHERE run_id=? AND status IN ('done','needs_review')),
		failed_count=(SELECT COUNT(*) FROM ai_flow_run_items WHERE run_id=? AND status='failed') WHERE id=?`, rr.id, rr.id, rr.id)
	return status, res.Error
}

func nullIfEmpty(b []byte) any {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	return b
}

func (s *Service) saveStep(ctx context.Context, runID, itemID int64, st *Step, superseded bool) int64 {
	argsJSON, _ := json.Marshal(st.Args)
	outJSON, _ := json.Marshal(st.Outputs)
	resJSON, _ := json.Marshal(st.Result)
	var errv any
	if st.Error != "" {
		errv = st.Error
	}
	inserted, err := s.DB.ExecContext(ctx, `INSERT INTO ai_flow_run_steps (run_id, item_id, ref, tool, name, status, attempt, args_json, outputs_json, text, result_json, cost_usd, error, started_at, finished_at, superseded)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, runID, itemID, st.Ref, st.Tool, truncate(st.Name, 180), st.Status, st.Attempt,
		argsJSON, outJSON, st.Text, nullIfEmpty(resJSON), st.Cost, errv, st.StartedAt, st.FinishedAt, superseded)
	if err != nil {
		log.Printf("flowrun: save step %d/%s: %v", itemID, st.Ref, err)
		return 0
	}
	id, _ := inserted.LastInsertId()
	return id
}

// priorSteps returns the latest non-superseded successful step per node.
func (s *Service) priorSteps(ctx context.Context, itemID int64) (map[string]*Step, error) {
	steps, err := s.readSteps(ctx, "item_id=?", itemID, false)
	if err != nil {
		return nil, err
	}
	out := map[string]*Step{}
	for _, st := range steps[itemID] {
		if st.Status == "done" {
			out[st.Ref] = st
		} else {
			delete(out, st.Ref)
		}
	}
	return out, nil
}

func (s *Service) loadSteps(ctx context.Context, itemID int64, includeSuperseded bool) []*Step {
	grouped, _ := s.readSteps(ctx, "item_id=?", itemID, includeSuperseded)
	return grouped[itemID]
}

// StepsByItem reads all current steps of one authorized run in one query.
// A detail poll never has to borrow a second connection while iterating items.
func (s *Service) StepsByItem(ctx context.Context, runID int64) (map[int64][]*Step, error) {
	return s.readSteps(ctx, "run_id=?", runID, false)
}

func (s *Service) readSteps(ctx context.Context, filter string, id int64, includeSuperseded bool) (map[int64][]*Step, error) {
	q := `SELECT item_id, ref, tool, name, status, attempt, args_json, outputs_json, COALESCE(text,''), result_json, cost_usd, COALESCE(error,''), started_at, finished_at
		FROM ai_flow_run_steps WHERE ` + filter
	if !includeSuperseded {
		q += ` AND superseded=0`
	}
	rows, err := s.DB.QueryContext(ctx, q+` ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]*Step{}
	for rows.Next() {
		st := &Step{}
		var args, outs, res []byte
		var started, finished sql.NullString
		var itemID int64
		if err := rows.Scan(&itemID, &st.Ref, &st.Tool, &st.Name, &st.Status, &st.Attempt, &args, &outs, &st.Text, &res, &st.Cost, &st.Error, &started, &finished); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(args, &st.Args)
		_ = json.Unmarshal(outs, &st.Outputs)
		_ = json.Unmarshal(res, &st.Result)
		st.StartedAt, st.FinishedAt = parseDBTime(started.String), parseDBTime(finished.String)
		out[itemID] = append(out[itemID], st)
	}
	return out, rows.Err()
}

func (s *Service) owns(ctx context.Context, uid, runID int64) bool {
	var one int
	return s.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_flow_runs WHERE id=? AND user_id=?`, runID, uid).Scan(&one) == nil
}

// ErrNotFound means the run does not exist or belongs to someone else.
var ErrNotFound = errors.New("not_found")

func (s *Service) finishCancelled(runID int64) {
	_, _ = s.DB.ExecContext(context.Background(), `UPDATE ai_flow_run_items SET status='cancelled' WHERE run_id=? AND status='queued'`, runID)
	s.finishRun(runID, "cancelled", "")
}

// Cancel stops a run (checked through the DB so it also works across instances).
func (s *Service) Cancel(ctx context.Context, uid, runID int64) error {
	if !s.owns(ctx, uid, runID) {
		return ErrNotFound
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE ai_flow_runs SET status='cancelled' WHERE id=? AND status IN ('queued','running')`, runID)
	if err != nil {
		return err
	}
	changed, err := res.RowsAffected()
	if err != nil {
		return err
	}
	s.mu.Lock()
	cancel := s.active[runID]
	s.mu.Unlock()
	if cancel != nil {
		cancel(errCancel)
	} else if changed > 0 {
		s.finishCancelled(runID)
	}
	return nil
}

// Resume continues unfinished or failed items (after a restart, a budget stop, a failure or a cancel); maxCost > 0 raises the cap.
func (s *Service) Resume(ctx context.Context, uid, runID int64, maxCost float64) error {
	if !s.owns(ctx, uid, runID) {
		return ErrNotFound
	}
	var curStatus string
	if err := s.DB.QueryRowContext(ctx, `SELECT status FROM ai_flow_runs WHERE id=?`, runID).Scan(&curStatus); err != nil {
		return ErrNotFound
	}
	switch curStatus {
	case "done", "awaiting_copy":
		return errors.New("当前任务已完成，无需继续")
	case "running", "queued":
		return errors.New("当前任务正在运行或排队中")
	}
	g, title, err := loadGraph(ctx, s.DB, runID)
	if err != nil {
		return err
	}
	if curStatus == "interrupted" {
		if err := s.guardDirectorRecovery(ctx, uid, runID, g, nil); err != nil {
			return err
		}
	}
	if err := s.checkAppEngine(ctx, uid, g); err != nil {
		return err
	}
	const requeueStatuses = `'queued','running','cancelled','failed'`
	if s.creditsOn() && !s.onlyJoinsLeft(ctx, runID, g, requeueStatuses) {
		// Reserve remaining items again on resume. In enforce mode, require sufficient funds.
		prices, err := s.Credits.Prices(ctx, max(1, g.PriceVersion))
		if err != nil {
			return err
		}
		if err := s.reserveRun(ctx, uid, runID, title, s.remainingUSD(ctx, uid, runID, g, prices, requeueStatuses)); err != nil {
			var ie *billing.InsufficientError
			if errors.As(err, &ie) {
				return ie
			}
			if s.Credits.Enforcing() {
				return err
			}
			log.Printf("[flowrun] reserve credits for resumed run %d: %v", runID, err)
		}
	}
	if maxCost > 0 && maxCost < 1e6 {
		_, _ = s.DB.ExecContext(ctx, `UPDATE ai_flow_runs SET max_cost_usd=? WHERE id=?`, round4(maxCost), runID)
	}
	_, _ = s.DB.ExecContext(ctx, `UPDATE ai_flow_run_items SET status='queued', error=NULL WHERE run_id=? AND status IN (`+requeueStatuses+`)`, runID)
	_, _ = s.DB.ExecContext(ctx, `UPDATE ai_flow_runs SET status='queued', work_synced_at=NULL, error=NULL, runner=? WHERE id=?`, s.Instance, runID)
	s.dispatch(uid)
	return nil
}

// RerunItem reruns one item from a node (from == "" → from scratch), with
// optional arg overrides per node ref.
func (s *Service) RerunItem(ctx context.Context, uid, runID int64, index int, from string, overrides map[string]map[string]any) error {
	_, err := s.RerunWithEstimate(ctx, uid, runID, index, RerunRequest{From: from, Overrides: overrides}, false)
	return err
}

type RerunRequest struct {
	From       string                    `json:"from"`
	Overrides  map[string]map[string]any `json:"overrides"`
	MaxCredits *float64                  `json:"max_credits,omitempty"`
}

// RerunWithEstimate shares ownership, input, model and downstream cost checks.
// Estimate mode stops before any reservation, invalidation or queue update.
func (s *Service) RerunWithEstimate(ctx context.Context, uid, runID int64, index int, body RerunRequest, estimate bool) (float64, error) {
	from, overrides := body.From, body.Overrides
	if !s.owns(ctx, uid, runID) {
		return 0, ErrNotFound
	}
	s.mu.Lock()
	_, busy := s.active[runID]
	s.mu.Unlock()
	if busy {
		return 0, errors.New("任务正在运行中，请等待本轮完成后再重跑单项")
	}
	var itemID int64
	var runStatus string
	var spent, limit float64
	var graphJSON, inputsJSON []byte
	var cur sql.NullString
	if err := s.DB.QueryRowContext(ctx, `SELECT i.id, r.status, r.graph_json, i.inputs_json, i.overrides_json, r.cost_usd, r.max_cost_usd FROM ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id
		WHERE i.run_id=? AND i.item_index=?`, runID, index).Scan(&itemID, &runStatus, &graphJSON, &inputsJSON, &cur, &spent, &limit); err != nil {
		return 0, ErrNotFound
	}
	if runStatus == "running" || runStatus == "queued" {
		return 0, errors.New("任务正在运行或排队中，请等待本轮完成后再重跑单项")
	}
	var g Graph
	if err := json.Unmarshal(graphJSON, &g); err != nil {
		return 0, err
	}
	if err := s.checkAppEngine(ctx, uid, &g); err != nil {
		return 0, err
	}
	prices, err := s.Credits.Prices(ctx, 0)
	if err != nil {
		return 0, err
	}
	if prices.Revision > 0 && max(1, g.PriceVersion) != prices.Revision {
		return 0, errors.New("积分价格已更新，请按最新报价新建任务")
	}
	if from != "" && g.node(from) == nil {
		return 0, fmt.Errorf("没有这个步骤：%s", from)
	}
	reset := map[string]bool{}
	if from == "" {
		for _, n := range g.Nodes {
			reset[n.Ref] = true
		}
	} else {
		reset = g.descendants(from)
	}
	for ref, patch := range overrides {
		if g.node(ref) == nil {
			return 0, fmt.Errorf("没有这个步骤：%s", ref)
		}
		if err := s.checkArgsRefs(ctx, uid, patch); err != nil {
			return 0, fmt.Errorf("步骤 %s 的素材引用不可用：%w", ref, err)
		}
		for d := range g.descendants(ref) {
			reset[d] = true
		}
	}
	expanded, err := g.expandDirectorReset(reset)
	if err != nil {
		return 0, err
	}
	if expanded && !estimate && body.MaxCredits == nil {
		return 0, errors.New("接续片段需要一起重做，请先确认总积分")
	}
	// RunItem resumes every unfinished branch. One failed analysis can leave
	// sibling generators unstarted, outside the requested node's descendants.
	// Include them in the quote without superseding their previous attempts.
	pending := maps.Clone(reset)
	var prior map[string]*Step
	if len(reset) < len(g.Nodes) || g.previewJoin() != nil {
		prior, err = s.priorSteps(ctx, itemID)
		if err != nil {
			return 0, errors.New("未能加载运行任务，请稍后继续")
		}
		for _, n := range g.Nodes {
			if prior[n.Ref] == nil {
				pending[n.Ref] = true
			}
		}
	}
	if runStatus == "interrupted" {
		if err := s.guardDirectorRecovery(ctx, uid, runID, &g, pending); err != nil {
			return 0, err
		}
	}
	merged := map[string]map[string]any{}
	if cur.Valid {
		if err := json.Unmarshal([]byte(cur.String), &merged); err != nil {
			return 0, err
		}
		if merged == nil {
			merged = map[string]map[string]any{}
		}
	}
	approval, err := s.checkViralRerun(ctx, uid, runID, itemID, &g, body, estimate, prior, merged, reset)
	if err != nil {
		return 0, err
	}
	for ref, patch := range overrides {
		internalTalentIDs(patch)
		if merged[ref] == nil {
			merged[ref] = map[string]any{}
		}
		for k, v := range patch {
			merged[ref][k] = v
		}
	}
	// Omitted intervals belong to the previous takes only.
	if slices.ContainsFunc(g.Nodes, func(n Node) bool { return pending[n.Ref] && n.Tool == "generate_video" }) {
		for _, n := range g.Nodes {
			if n.Tool == "concat_video" && pending[n.Ref] {
				delete(merged[n.Ref], "viral_omit")
			}
		}
	}
	list := s.catalog(ctx, uid)
	if err := g.checkVideoSources(list, merged); err != nil {
		return 0, err
	}
	for ref := range pending {
		if n := g.node(ref); n != nil {
			if err := agent.FitImageNode(list, n.Tool, rowQuoteNode(n, nil, merged).Args, false, 0); err != nil {
				return 0, err
			}
		}
	}
	// Check all affected branches together, before reserving credits or
	// superseding any previous result, even with the credit ledger disabled.
	var inputs map[string][]Value
	if err := json.Unmarshal(inputsJSON, &inputs); err != nil {
		return 0, err
	}
	quote, _, _ := s.catalogPricing(ctx, list, prices)
	var usd float64
	joinsOnly := len(pending) > 0
	for ref := range pending {
		n := g.node(ref)
		c, _ := quote(rowQuoteNode(n, inputs, merged))
		usd += c
		joinsOnly = joinsOnly && n.Tool == "concat_video"
	}
	if overRunBudget(spent, usd, limit, joinsOnly) {
		return 0, errors.New("已达到费用上限")
	}
	var credits float64
	if s.creditsOn() {
		credits = billing.ReserveAmount(s.Credits.ToCredits(usd))
	}
	if estimate {
		return credits, nil
	}
	if body.MaxCredits != nil && credits > *body.MaxCredits {
		return 0, errors.New("积分估算已更新，请重新确认")
	}
	if approval != "" {
		return credits, s.continueViralPreview(ctx, uid, runID, itemID, approval, merged, usd)
	}
	if s.creditsOn() && usd > 0 {
		var title string
		_ = s.DB.QueryRowContext(ctx, `SELECT title FROM ai_flow_runs WHERE id=?`, runID).Scan(&title)
		if err := s.reserveRun(ctx, uid, runID, title, usd); err != nil {
			var ie *billing.InsufficientError
			if errors.As(err, &ie) {
				return 0, ie
			}
			if s.Credits.Enforcing() {
				return 0, err
			}
			log.Printf("[flowrun] reserve credits for rerun of run %d: %v", runID, err)
		}
	}
	refs := make([]any, 0, len(reset)+1)
	refs = append(refs, itemID)
	marks := make([]string, 0, len(reset))
	for ref := range reset {
		refs = append(refs, ref)
		marks = append(marks, "?")
	}
	if len(marks) > 0 {
		_, _ = s.DB.ExecContext(ctx, `UPDATE ai_flow_run_steps SET superseded=1 WHERE item_id=? AND ref IN (`+strings.Join(marks, ",")+`)`, refs...)
	}
	oj, _ := json.Marshal(merged)
	_, _ = s.DB.ExecContext(ctx, `UPDATE ai_flow_run_items SET status='queued', review_status='pending', error=NULL, overrides_json=? WHERE id=?`, oj, itemID)
	_, _ = s.DB.ExecContext(ctx, `UPDATE ai_flow_runs SET status='queued', error=NULL, runner=? WHERE id=? AND status NOT IN ('queued','running')`, s.Instance, runID)
	s.dispatch(uid)
	return credits, nil
}

// Review records the human decision on an item.
func (s *Service) Review(ctx context.Context, uid, runID int64, index int, status string) error {
	if status != "approved" && status != "rejected" && status != "pending" {
		return errors.New("审核状态只能是 approved / rejected / pending")
	}
	if !s.owns(ctx, uid, runID) {
		return ErrNotFound
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE ai_flow_run_items SET review_status=? WHERE run_id=? AND item_index=?`, status, runID, index)
	return err
}

// Steps returns the step history of an item (current steps first-class, superseded marked).
func (s *Service) Steps(ctx context.Context, itemID int64) []*Step {
	return s.loadSteps(ctx, itemID, false)
}

// AllSteps includes superseded attempts (history).
func (s *Service) AllSteps(ctx context.Context, itemID int64) []*Step {
	return s.loadSteps(ctx, itemID, true)
}

// Shutdown cancels every active run as interrupted (items go back to queued).
func (s *Service) Shutdown() {
	s.mu.Lock()
	for _, c := range s.active {
		c(errShutdown)
	}
	s.mu.Unlock()
}

// ShutdownWait cancels active runs and waits up to timeout for them to persist state and release holds.
func (s *Service) ShutdownWait(timeout time.Duration) {
	s.Shutdown()
	done := make(chan struct{})
	go func() {
		s.activeWG.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(timeout):
	}
}

// Wait helps tests wait until a run is no longer active.
func (s *Service) Wait(runID int64, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		_, busy := s.active[runID]
		s.mu.Unlock()
		if !busy {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return false
}
