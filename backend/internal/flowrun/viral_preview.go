package flowrun

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

var (
	errViralPreview  = errors.New("当前任务不支持首段预览")
	errViralApproval = errors.New("首段确认已失效，请刷新任务后重试")
)

const (
	previewFirst = "viral_preview_first"
	approveFirst = "viral_approve_first"
)

func (g *Graph) previewJoin() *Node {
	kind, ref := parseFrom(g.Outputs["final"])
	if join := g.node(ref); kind == "node" && join != nil && join.Tool == "concat_video" && join.Args[previewFirst] == true {
		return join
	}
	return nil
}

// Preview is fixed when quoting the graph. Never accept a client-supplied
// approval at creation, or let an item override silently disable a preview.
func (req *CreateRequest) checkViralPreview(count int) error {
	g := &req.Graph
	join := g.previewJoin()
	if director := g.directorJoin(); director != nil && (join != nil || req.AppID != "viral-video" ||
		count != 1 || req.Meta["viral_stage"] != nil || len(req.Bindings["product"]) != 1 ||
		len(req.Bindings["ref_video"]) != 1 || req.Bindings["ref_video"][0].Kind != "video") {
		return errViralJoin
	}
	if rawJoin := g.directEditContinuationJoin(); rawJoin != nil && (join != nil || req.AppID != "viral-video" ||
		count != 1 || len(req.Bindings["ref_video"]) != 1 || req.Bindings["ref_video"][0].Kind != "video") {
		return errViralJoin
	}
	for _, overrides := range req.ItemOverrides {
		for _, args := range overrides {
			if _, ok := args[continuationKey]; ok {
				return errViralApproval
			}
			if _, ok := args[approveFirst]; ok {
				return errViralApproval
			}
			if _, ok := args[previewFirst]; ok || join != nil && len(args) != 0 {
				return errViralPreview
			}
		}
	}
	if join != nil && (req.AppID != "viral-video" || req.WorkID != 0 || count != 1 ||
		req.Meta["viral_stage"] != nil || join.Args["viral_durations"] == nil || joinClipCount(join) < 2 ||
		len(req.Bindings["product"]) != 1 || len(req.Bindings["ref_video"]) != 1) {
		return errViralPreview
	}
	videos := 0
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if _, ok := n.Args[continuationKey]; ok {
			return errViralApproval
		}
		if _, ok := n.Args[approveFirst]; ok {
			return errViralApproval
		}
		if v, ok := n.Args[previewFirst]; ok && v != false && n != join {
			return errViralPreview
		}
		if join == nil {
			continue
		}
		// Only the direct, multi-segment fitting recipe. Extra paid branches
		// or automatic retries could otherwise escape the first-take boundary.
		if n.Retry != nil || n.Gate != nil {
			return errViralPreview
		}
		switch n.Tool {
		case "concat_video":
			if n != join {
				return errViralPreview
			}
		case "generate_image":
			if n.Ref != "look" || !usesPrimaryProduct(n) || numArg(n.Args["count"]) != 1 {
				return errViralPreview
			}
		case "generate_video", "analyze_video":
			if n.Tool == "generate_video" {
				videos++
			}
			roles, _ := n.Args["reference_roles"].(string)
			parts := strings.Split(roles, ",")
			var images []string
			for _, input := range n.Inputs {
				if input.Arg == "reference_images" {
					images = append(images, input.From)
				}
			}
			at := slices.Index(parts, "look")
			if at < 0 {
				at = slices.Index(parts, "continuity")
			}
			if !usesPrimaryProduct(n) || at < 1 || at >= len(images) || images[at] != "node:look" {
				return errViralPreview
			}
		case "talent_pack":
		default:
			return errViralPreview
		}
	}
	if join != nil && (videos != joinClipCount(join) || g.node("look") == nil || g.node("look").Tool != "generate_image") {
		return errViralPreview
	}
	return nil
}

func joinClipCount(join *Node) int {
	n := 0
	for _, in := range join.Inputs {
		if in.Arg == "clips" {
			n++
		}
	}
	return n
}

func firstTake(join *Node) string {
	for _, in := range join.Inputs {
		if in.Arg == "clips" {
			_, ref := parseFrom(in.From)
			return ref
		}
	}
	return ""
}

// Bind a one-time random challenge to the actual persisted first clip. A
// regenerated result with the same node name must get a fresh confirmation.
func firstToken(first *Step, nonce string) string {
	if first == nil || first.Status != "done" || first.Tool != "generate_video" ||
		len(first.Outputs) != 1 || first.Outputs[0].Kind != "video" || first.Outputs[0].URL == "" || nonce == "" {
		return ""
	}
	return fmt.Sprintf("%s.%x", nonce, sha256.Sum256(fmt.Appendf(nil, "%s\x00%s\x00%d\x00%s", nonce, first.Ref, first.Attempt, first.Outputs[0].URL)))
}

// No paid prerequisite may go missing between approval and dispatch. On a
// resumed, approved run some downstream video calls may already be complete.
func (g *Graph) validFirst(join *Node, done map[string]*Step, token string, waiting bool) bool {
	ref := firstTake(join)
	nonce, _, ok := strings.Cut(token, ".")
	if !ok || token != firstToken(done[ref], nonce) {
		return false
	}
	for _, n := range g.Nodes {
		if n.Ref == join.Ref || n.Tool == "generate_video" && n.Ref != ref {
			if waiting && done[n.Ref] != nil {
				return false
			}
		} else if s := done[n.Ref]; s == nil || s.Status != "done" || s.Tool != n.Tool {
			return false
		}
	}
	return true
}

func (s *Service) checkViralRerun(ctx context.Context, uid, runID, itemID int64, g *Graph, body RerunRequest, estimate bool, prior map[string]*Step, stored map[string]map[string]any, reset map[string]bool) (string, error) {
	join := g.previewJoin()
	approving := false
	for _, patch := range body.Overrides {
		if _, ok := patch[previewFirst]; ok {
			return "", errViralPreview
		}
		if _, ok := patch[continuationKey]; ok && patch[approveFirst] == nil {
			return "", errViralApproval
		}
		if _, ok := patch[approveFirst]; ok {
			approving = true
		}
	}
	if join == nil && !approving {
		return "", nil
	}
	if join == nil || joinClipCount(join) < 2 {
		return "", errViralApproval
	}
	var qa []byte
	var waiting bool
	if err := s.DB.QueryRowContext(ctx, `SELECT i.qa_json,r.status='done' AND i.status='needs_review'
		FROM ai_flow_runs r JOIN ai_flow_run_items i ON r.id=i.run_id
		WHERE r.id=? AND r.user_id=? AND r.app_id='viral-video' AND r.total=1 AND r.work_id IS NULL
		AND r.status NOT IN ('queued','running') AND i.id=? AND i.item_index=0`, runID, uid, itemID).Scan(&qa, &waiting); err != nil {
		return "", errViralApproval
	}
	ref := firstTake(join)
	approved, _ := stored[join.Ref][approveFirst].(string)
	if !approving {
		// Normal failure retries are still available before the first clip
		// exists, and downstream retries/rejoins after explicit approval.
		if approved == "" {
			if waiting || prior[ref] != nil {
				return "", errViralApproval
			}
		} else {
			if !g.validFirst(join, prior, approved, false) {
				return "", errViralApproval
			}
			for _, n := range g.Nodes {
				if reset[n.Ref] && n.Ref != join.Ref && (n.Tool != "generate_video" || n.Ref == ref) {
					return "", errViralApproval
				}
			}
		}
		return "", nil
	}
	patch := body.Overrides[join.Ref]
	token, _ := patch[approveFirst].(string)
	expected := 1
	if _, ok := patch[continuationKey]; ok {
		expected++
		if _, err := continuations(join, patch); err != nil {
			return "", err
		}
	}
	if !waiting || approved != "" || body.From != join.Ref || len(body.Overrides) != 1 || len(patch) != expected ||
		(!estimate && body.MaxCredits == nil) || !g.validFirst(join, prior, token, true) {
		return "", errViralApproval
	}
	var saved struct {
		Preview struct{ Ref, Join, Token string } `json:"viral_preview"`
	}
	if json.Unmarshal(qa, &saved) != nil || saved.Preview.Ref != ref || saved.Preview.Join != join.Ref || saved.Preview.Token != token {
		return "", errViralApproval
	}
	// priorSteps excludes failed attempts. A later clip with a failed attempt
	// is a retry, never part of a first-take confirmation.
	var calls int
	if err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_flow_run_steps WHERE item_id=? AND superseded=0
		AND tool IN ('generate_video','concat_video') AND ref<>?`, itemID, ref).Scan(&calls); err != nil || calls != 0 {
		return "", errViralApproval
	}
	return token, nil
}

// The original hold has been released. Claim the pending checkpoint only
// once, before reserving the remaining cost, even across server processes.
// No previous step is superseded. The runner reuses every successful step.
func (s *Service) continueViralPreview(ctx context.Context, uid, runID, itemID int64, token string, merged map[string]map[string]any, usd float64) error {
	data, err := json.Marshal(merged)
	if err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var title string
	if err := tx.QueryRowContext(ctx, `SELECT r.title FROM ai_flow_runs r JOIN ai_flow_run_items i ON i.run_id=r.id
		WHERE r.id=? AND r.user_id=? AND r.app_id='viral-video' AND r.total=1 AND r.work_id IS NULL
		AND r.status='done' AND i.id=? AND i.item_index=0 AND i.status='needs_review'
		AND BINARY JSON_UNQUOTE(JSON_EXTRACT(i.qa_json,'$.viral_preview.token'))=? FOR UPDATE`,
		runID, uid, itemID, token).Scan(&title); err != nil {
		return errViralApproval
	}
	if _, err = tx.ExecContext(ctx, `UPDATE ai_flow_run_items SET status='queued', review_status='pending', qa_json=NULL, error=NULL, overrides_json=? WHERE id=?`, data, itemID); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE ai_flow_runs SET status='queued', done_count=0, error=NULL, runner=? WHERE id=?`, s.Instance, runID); err != nil {
		return err
	}
	// A cancellation or process failure must not leave a hold for an
	// unclaimed preview. Use the same DB transaction and connection.
	if s.creditsOn() {
		if err = s.Credits.ReserveFreshTx(ctx, tx, uid, runRef(runID, title), s.Credits.ToCredits(usd)); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.dispatch(uid)
	return nil
}

// Stop on the coordinator, after Done has persisted and settled the clip.
// A preview is an intermediate step and must never populate final_json.
func (g *Graph) previewCheckpoint(join *Node, done map[string]*Step, res *ItemResult) {
	ref := firstTake(join)
	token := firstToken(done[ref], rand.Text())
	if !g.validFirst(join, done, token, true) {
		res.Status, res.Error = "failed", errViralApproval.Error()
		return
	}
	res.Status = "needs_review"
	res.QA = map[string]any{"viral_preview": map[string]any{"ref": ref, "join": join.Ref, "token": token}}
}
