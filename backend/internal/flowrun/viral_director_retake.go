package flowrun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"

	"creator-backend/internal/agent"
	"creator-backend/internal/videoanalysis"
)

const retakeOnceKey = "viral_retake_once"

// No paid fallback is implicit in director mode. A separate initial opt-in
// reserves the largest single video step, not the sum of all potential repairs.
func quoteDirectorRetake(req *CreateRequest, est *Estimate, items []map[string][]Value, quote func(*Node) (float64, float64)) error {
	join := req.Graph.directorJoin()
	for i := range req.Graph.Nodes {
		n := &req.Graph.Nodes[i]
		if v, ok := n.Args[retakeOnceKey]; ok && (n != join || v != true) {
			return errViralJoin
		}
	}
	if join == nil || join.Args[retakeOnceKey] != true {
		return nil
	}
	if req.AppID != "viral-video" || req.WorkID != 0 || len(items) != 1 || len(req.ItemOverrides) > 0 || req.TargetOutputID != 0 || req.Meta["viral_stage"] != nil || !req.DryRun && req.MaxCredits == nil {
		return errViralJoin
	}
	var extra, seconds float64
	for i := range req.Graph.Nodes {
		n := &req.Graph.Nodes[i]
		if n.Tool != "generate_video" {
			continue
		}
		c, t := quote(rowQuoteNode(n, items[0], nil))
		if !(c > 0) || math.IsInf(c, 0) {
			return errViralJoin
		}
		extra, seconds = max(extra, c), max(seconds, t)
	}
	if extra <= 0 {
		return errViralJoin
	}
	est.ViralRetakeOnce = true
	est.TotalUSD = math.Ceil((est.TotalUSD+extra)*1e6-1e-8) / 1e6
	est.PerItemUSD = est.TotalUSD
	if len(est.ItemUSD) > 0 {
		est.ItemUSD[0] = est.TotalUSD
	}
	est.Minutes += round4(seconds / 60)
	est.MaxCostUSD = math.Ceil(est.TotalUSD*1e4-1e-8) / 1e4
	if req.MaxCost > 0 && req.MaxCost+.0000005 < est.TotalUSD {
		return errors.New("价格已变更，请重新预估")
	}
	return nil
}

type directorVersions struct {
	alternative    bool
	allowance      float64
	primary, trial map[string]int64
}

func newDirectorVersions() *directorVersions {
	return &directorVersions{primary: map[string]int64{}, trial: map[string]int64{}}
}
func (v *directorVersions) record(ref string, id int64) {
	if v.alternative {
		v.trial[ref] = id
	} else {
		v.primary[ref] = id
	}
}

type directorChoice struct {
	ref       string
	take      int
	direction string
}

func directorEvidence(st *Step) (directorReport, directorScore, videoanalysis.EditReview, bool) {
	var d directorReport
	var r videoanalysis.EditReview
	if st != nil && st.Status == "done" && len(st.Outputs) == 1 && st.Outputs[0].Kind == "video" && st.Outputs[0].URL != "" && st.Result["url"] == st.Outputs[0].URL {
		a, _ := json.Marshal(st.Result[directorKey])
		b, _ := json.Marshal(st.Result["viral_review"])
		if json.Unmarshal(a, &d) == nil && json.Unmarshal(b, &r) == nil && len(r.Shots) > 0 {
			for _, m := range d.Candidates {
				if m.Method == d.Selected {
					return d, m, r, m.measured() && !d.Incomplete
				}
			}
		}
	}
	return d, directorScore{}, r, false
}

// Map evidence on the delivered clock back to the actual paid generation,
// including packs of several source shots. Never orphan a linked successor.
func repairTarget(g *Graph, review videoanalysis.EditReview, evidence ...*directorAutoEdit) directorChoice {
	join := g.directorJoin()
	links, err := g.directorLinks(nil)
	if join == nil || err != nil {
		return directorChoice{}
	}
	lengths, err := viralDurations(join.Args["viral_durations"], joinClipCount(join))
	if err != nil {
		return directorChoice{}
	}
	var refs []string
	for _, input := range join.Inputs {
		if input.Arg != "clips" {
			continue
		}
		_, ref := parseFrom(input.From)
		refs = append(refs, ref)
	}
	fps := viralFPS(join.Args)
	bounds := poseBoundaries(lengths, fps)
	if len(bounds) != len(refs)+1 {
		return directorChoice{}
	}
	edges := make([]float64, len(bounds))
	for i, frame := range bounds {
		edges[i] = float64(frame) / float64(fps)
	}
	find := func(at float64, direction string) directorChoice {
		i := len(refs) - 1
		for i > 0 && edges[i] > at+.0001 {
			i--
		}
		if !(at >= 0 && at < edges[len(refs)]) {
			return directorChoice{}
		}
		for _, link := range links {
			if link.previous == refs[i] {
				return directorChoice{}
			}
		}
		for _, n := range g.Nodes {
			if n.Ref != join.Ref && slices.ContainsFunc(n.Inputs, func(in Input) bool { return in.From == "node:"+refs[i] }) {
				return directorChoice{}
			}
		}
		return directorChoice{refs[i], i + 1, direction}
	}
	for _, sh := range review.Shots {
		if sh.BlankAt != nil {
			if c := find(*sh.BlankAt, "Keep the subject visible throughout. No blank frames, blackouts, whiteouts or fades."); c.ref != "" {
				return c
			}
		}
	}
	for _, edge := range review.Seams {
		if edge.Jump {
			if c := find(edge.At, "Continue from the preceding take. Match the opening pose, wardrobe, product, backdrop and lighting. No new angle or jump at the opening."); c.ref != "" {
				return c
			}
		}
	}
	for _, sh := range review.Shots {
		if sh.CutDrift {
			if c := find(sh.Start, "Preserve each internal cut of the reference at its exact relative time, including the change of framing. No dissolve or skipped reaction."); c.ref != "" && sh.Start > edges[c.take-1]+.12 {
				return c
			}
		}
	}
	for _, sh := range review.Shots {
		if sh.ReviewMotion != nil && sh.Loss {
			if c := find(sh.At, "Reproduce the full visible action arc and speed from the reference through to the final posture. Avoid static holds or a motionless end frame."); c.ref != "" {
				return c
			}
		}
	}
	if len(evidence) == 0 || evidence[0] == nil || slices.Contains(review.Issues, "insufficient_evidence") {
		return directorChoice{}
	}
	edit := evidence[0]
	if i := edit.Fault - 1; i >= 0 && i < len(refs) && join.Args["audio_mode"] != "source" && join.Args["audio_mode"] != "mute" && speechRepairNeeded(edit, review.Issues) {
		direction := fmt.Sprintf("Speak the existing script for this take exactly once, in order, between 0.00 and %.2f seconds. Finish the last word before the cut. Do not omit words, invent new dialogue or repeat the previous take.", edges[i+1]-edges[i])
		if c := find(edges[i], direction); c.ref != "" {
			return c
		}
	}
	// Only fixed instructions from supported observations may enter a
	// provider prompt. Never forward free-form evidence or ASR output.
	for _, status := range []string{"missing", "different", "drift"} {
		for _, event := range edit.Actions {
			instruction := repairGestures[event.Action]
			if event.Status != status || instruction == "" || !(event.End > event.Start) {
				continue
			}
			c := find(event.Start, "")
			if c.ref == "" || event.End > edges[c.take]+.001 {
				continue
			}
			start := edges[c.take-1]
			if status == "drift" && (event.Observed == nil || !(*event.Observed >= start && *event.Observed < edges[c.take])) {
				continue
			}
			c.direction = fmt.Sprintf("From %.2f to %.2f seconds within this take, %s. Match the reference's onset, intermediate positions and final pose. Keep the rest of this take and the spoken script unchanged.", max(0, event.Start-start), event.End-start, instruction)
			return c
		}
	}
	return directorChoice{}
}

var repairGestures = map[string]string{
	"turn_back_left_lane":  "have the screen-left actor turn through a back view and return to front, following the source direction",
	"turn_back_right_lane": "have the screen-right actor turn through a back view and return to front, following the source direction",
	"turn_left":            "turn the face toward screen left",
	"turn_right":           "turn the face toward screen right",
	"tilt_left":            "tilt the head toward screen left",
	"tilt_right":           "tilt the head toward screen right",
	"look_down":            "lower the chin and look down",
	"approach":             "bring the face closer to the camera as in the reference",
	"hair_sweep_left":      "sweep the hand outward past the temple on screen left",
	"hair_sweep_right":     "sweep the hand outward past the temple on screen right",
	"hand_over_head":       "raise the hand above the crown of the head",
}

func speechRepairNeeded(edit *directorAutoEdit, issues []string) bool {
	return edit != nil && edit.Fault > 0 && !edit.Repaired && edit.Speech == "attention" &&
		!slices.Contains(issues, "speech_repeat") && !slices.Contains(issues, "speech_unverified") &&
		(slices.Contains(issues, "speech_missing") || slices.Contains(issues, "speech_extra"))
}

// Only the replaced video and the analysis wired to its prompt belong
// to this attempt. Mask any inherited candidates from unrelated history.
func primaryRetakeBackup(g *Graph, steps map[string]*Step, ref string) map[string]directorBackup {
	video := steps[ref]
	node := g.node(ref)
	if video == nil || video.Ref != ref || node == nil || video.Tool != "generate_video" || video.Status != "done" ||
		len(video.Outputs) != 1 || video.Outputs[0].Kind != "video" || video.Outputs[0].URL == "" || video.Result["url"] != nil && video.Result["url"] != video.Outputs[0].URL {
		return nil
	}
	for _, in := range node.Inputs {
		if in.Arg != "prompt_in" {
			continue
		}
		kind, from := parseFrom(in.From)
		plan := steps[from]
		if kind == "node" && plan != nil && plan.Ref == from && plan.Status == "done" && plan.Tool == "analyze_video" {
			// A silent performance can still supply picture for a hybrid cut.
			// The speech mixer separately requires a nonempty verified script.
			script, _ := plan.Result["script"].(string)
			return map[string]directorBackup{ref: {url: video.Outputs[0].URL, script: script}}
		}
	}
	return nil
}

// The second pass reuses every approved plan and every other video. It can
// invoke exactly one renderer and the free join. Both steps are initially
// stored as superseded so interruption cannot replace an existing good film.
func (s *Service) tryDirectorCandidate(ctx context.Context, g *Graph, inputs map[string][]Value, base *ItemResult, choice directorChoice, h Hooks, allowed func(context.Context) bool) *ItemResult {
	join := g.directorJoin()
	if join == nil || choice.ref == "" || g.node(choice.ref) == nil || g.node(choice.ref).Tool != "generate_video" {
		return nil
	}
	prior := maps.Clone(base.Steps)
	for _, n := range g.Nodes {
		if st := prior[n.Ref]; st == nil || st.Tool != n.Tool || st.Status != "done" {
			return nil
		}
	}
	ctx = context.WithValue(ctx, backupKey{}, primaryRetakeBackup(g, prior, choice.ref))
	delete(prior, choice.ref)
	delete(prior, join.Ref)
	runner := *s.Runner
	tool := runner.Tool
	count := 0
	runner.Tool = func(ctx context.Context, name string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		if name == "generate_video" {
			// Before runs before the shared renderer queue. Check again after
			// acquisition in case a different server cancelled while waiting.
			if ctx.Err() != nil || !allowed(ctx) {
				return nil, context.Canceled
			}
			prompt, _ := args["prompt"].(string)
			args["prompt"] = prompt + "\n" + choice.direction
		}
		return tool(ctx, name, args, refs, progress)
	}
	before := h.Before
	h.Before = func(ctx context.Context, n *Node) error {
		count++
		if count > 2 || count == 1 && n.Ref != choice.ref || count == 2 && n.Ref != join.Ref {
			return errViralJoin
		}
		if before != nil {
			return before(ctx, n)
		}
		return nil
	}
	if progress := h.Progress; progress != nil {
		h.Progress = func(update Progress) { update.Attempt++; progress(update) }
	}
	done := h.Done
	h.Done = func(st *Step) {
		st.Attempt++
		if done != nil {
			done(st)
		}
	}
	return runner.RunItem(ctx, g, inputs, prior, nil, h)
}

// Action labels collapse several distinct events. Compare their paired
// evidence instead of rewarding a disappearing label or rejecting a real
// improvement such as a missing gesture restored a little late.
func retakeScore(score directorScore, edit *directorAutoEdit) directorScore {
	if edit != nil && len(edit.Actions) > 0 {
		score.Actions = edit.Actions
	}
	if len(score.Actions) > 0 {
		score.Issues = slices.DeleteFunc(slices.Clone(score.Issues), func(x string) bool { return strings.HasPrefix(x, "action_") })
	}
	return score
}

func preferDirectorCandidate(base, trial *ItemResult, join string) bool {
	if base == nil || trial == nil || trial.Status != "done" && trial.Status != "needs_review" || len(trial.Final) != 1 {
		return false
	}
	d, a, r, ok := directorEvidence(base.Steps[join])
	e, b, t, valid := directorEvidence(trial.Steps[join])
	if !ok || !valid || trial.Final[0].URL != trial.Steps[join].Outputs[0].URL {
		return false
	}
	old, next := d.AutoEdit, e.AutoEdit
	speechFixed := false
	if old != nil {
		if next == nil {
			return false
		}
		proven := next.Speech == "verified" || next.Speech == "repaired" && next.Repaired
		if old.Speech == "verified" || old.Speech == "repaired" || old.Speech == "attention" {
			if !proven && (old.Speech != "attention" || next.Speech != "attention" || old.Fault != next.Fault) {
				return false
			}
		}
		speechFixed = speechRepairNeeded(old, r.Issues) && proven &&
			!slices.ContainsFunc(t.Issues, func(issue string) bool { return strings.HasPrefix(issue, "speech_") })
		// The old faulty transcript is not the target. Only independent
		// verification against the planned words can explain a changed track.
		if speechFixed && b.Speech == "changed" {
			b.Speech = "preserved"
		}
	}
	a, b = retakeScore(a, old), retakeScore(b, next)
	if len(a.Actions) == 0 && slices.ContainsFunc(b.Actions, func(e gestureCheck) bool { return e.Status != "match" }) {
		return false
	}
	if !betterMovie(a, b, r, t) {
		return false
	}
	gain, paired := gestureGain(a.Actions, b.Actions)
	// Paying for a retry does not make it a winner. A stronger background
	// or a camera score alone cannot displace the already generated film.
	return paired && (speechFixed || gain > 0 || b.Jumps < a.Jumps || b.Losses < a.Losses || b.Drifts < a.Drifts || len(b.Issues) < len(a.Issues))
}

func (s *Service) retakeOnce(ctx context.Context, rr *runRow, itemID int64, inputs map[string][]Value, base *ItemResult, h Hooks, v *directorVersions, quote func(*Node) (float64, float64)) *ItemResult {
	g := &rr.graph
	join := g.directorJoin()
	if join == nil || join.Args[retakeOnceKey] != true || base.Status != "needs_review" || len(base.Final) != 1 {
		return base
	}
	d, current, review, ok := directorEvidence(base.Steps[join.Ref])
	if !ok || current.Speech == "unavailable" || slices.Contains(review.Issues, "insufficient_evidence") {
		return base
	}
	c := repairTarget(g, review, d.AutoEdit)
	if c.ref == "" || v.primary[c.ref] == 0 || v.primary[join.Ref] == 0 || ctx.Err() != nil {
		return base
	}
	price, _ := quote(rowQuoteNode(g.node(c.ref), inputs, nil))
	if !(price > 0) || math.IsInf(price, 0) {
		return base
	}
	// A conditional claim requires the original reservation, initial item
	// attempt and an active run. A resume, approval or free rejoin cannot
	// spend this allowance. Never infer permission from the usual 1.5x cap.
	claim, err := s.DB.ExecContext(ctx, `UPDATE ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id
		SET i.qa_json=JSON_OBJECT('director_retake',?)
		WHERE i.id=? AND i.run_id=? AND i.attempts=1 AND i.status='running' AND i.qa_json IS NULL
		AND r.user_id=? AND r.status='running' AND r.total=1 AND r.work_id IS NULL
		AND r.cost_usd+? <= LEAST(r.estimate_usd,r.max_cost_usd)+0.000001`, c.ref, itemID, rr.id, rr.uid, price)
	if err != nil {
		return base
	}
	if n, _ := claim.RowsAffected(); n != 1 {
		var status string
		if s.DB.QueryRowContext(ctx, "SELECT status FROM ai_flow_runs WHERE id=?", rr.id).Scan(&status) == nil && status == "cancelled" {
			base.Status, base.Error = "cancelled", "已取消"
		}
		return base
	}
	active := func(call context.Context) bool {
		var one int
		err := s.DB.QueryRowContext(call, `SELECT 1 FROM ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id
			WHERE i.id=? AND i.run_id=? AND i.attempts=1 AND i.status='running' AND r.status='running'
			AND r.user_id=? AND JSON_UNQUOTE(JSON_EXTRACT(i.qa_json,'$.director_retake'))=?
			AND r.cost_usd+? <= LEAST(r.estimate_usd,r.max_cost_usd)+0.000001`, itemID, rr.id, rr.uid, c.ref, price).Scan(&one)
		return err == nil
	}
	v.alternative, v.allowance = true, price
	trial := s.tryDirectorCandidate(ctx, g, inputs, base, c, h, active)
	v.alternative = false
	if ctx.Err() != nil || trial != nil && trial.Status == "cancelled" {
		base.Status, base.Error = "cancelled", "已取消"
		return base
	}
	use := preferDirectorCandidate(base, trial, join.Ref) && v.trial[c.ref] > 0 && v.trial[join.Ref] > 0
	winner, outcome := base, "failed"
	if use {
		winner, outcome = trial, "selected"
	} else if trial != nil && len(trial.Final) == 1 {
		outcome = "kept"
	}
	step := winner.Steps[join.Ref]
	report, _, _, _ := directorEvidence(step)
	report.Retake, report.Take = outcome, c.take
	result := maps.Clone(step.Result)
	result[directorKey] = report
	data, err := json.Marshal(result)
	if err != nil {
		return base
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return base
	}
	defer tx.Rollback()
	// Cancellation on another worker need not cancel the local context.
	// Lock the run and its claim before publishing either candidate.
	var state, claimed string
	if err := tx.QueryRowContext(ctx, `SELECT r.status, JSON_UNQUOTE(JSON_EXTRACT(i.qa_json,'$.director_retake'))
		FROM ai_flow_runs r JOIN ai_flow_run_items i ON r.id=i.run_id
		WHERE r.id=? AND i.id=? AND i.status='running' AND i.attempts=1 FOR UPDATE`, rr.id, itemID).Scan(&state, &claimed); err != nil || claimed != c.ref {
		return base
	}
	if state != "running" {
		if state == "cancelled" {
			base.Status, base.Error = "cancelled", "已取消"
		}
		return base
	}
	id := v.primary[join.Ref]
	if use {
		id = v.trial[join.Ref]
		swap, err := tx.ExecContext(ctx, `UPDATE ai_flow_run_steps SET superseded=1-superseded WHERE run_id=? AND item_id=? AND status='done'
			AND ((id IN (?,?) AND superseded=0) OR (id IN (?,?) AND superseded=1))`, rr.id, itemID, v.primary[c.ref], v.primary[join.Ref], v.trial[c.ref], id)
		if err != nil {
			return base
		}
		if n, _ := swap.RowsAffected(); n != 4 {
			return base
		}
	}
	saved, err := tx.ExecContext(ctx, `UPDATE ai_flow_run_steps SET result_json=? WHERE id=? AND item_id=? AND superseded=0`, data, id, itemID)
	if err != nil {
		return base
	}
	if n, _ := saved.RowsAffected(); n != 1 || tx.Commit() != nil {
		return base
	}
	step.Result = jsonMap(result)
	if trial != nil {
		winner.Cost = base.Cost + trial.Cost
	}
	return winner
}
