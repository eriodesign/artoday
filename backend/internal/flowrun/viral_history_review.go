package flowrun

import (
	"context"
	"encoding/json"
	"time"

	"creator-backend/internal/agent"
)

// ReviewSavedVideo accepts no client media, graph, prompt or billing arguments.
// It is a read-only comparison even if the item has already been reviewed.
func (s *Service) ReviewSavedVideo(ctx context.Context, uid, runID int64) (map[string]any, error) {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	var itemID int64
	var graph, meta, in, out []byte
	rr := &runRow{id: runID, uid: uid, appID: "viral-video"}
	err := s.DB.QueryRowContext(ctx, `SELECT i.id,COALESCE(r.project_id,0),r.graph_json,r.meta_json,i.inputs_json,i.final_json
		FROM ai_flow_runs r JOIN ai_flow_run_items i ON i.run_id=r.id
		WHERE r.id=? AND r.user_id=? AND r.app_id='viral-video' AND r.total=1 AND r.work_id IS NULL
		AND r.status='done' AND i.item_index=0 AND i.status IN ('done','needs_review')`, runID, uid).
		Scan(&itemID, &rr.project, &graph, &meta, &in, &out)
	var inputs map[string][]Value
	var final []Value
	if err != nil || json.Unmarshal(graph, &rr.graph) != nil || json.Unmarshal(meta, &rr.meta) != nil ||
		json.Unmarshal(in, &inputs) != nil || json.Unmarshal(out, &final) != nil || len(final) != 1 || final[0].Kind != "video" || final[0].URL == "" {
		return nil, ErrNotFound
	}
	done, err := s.priorSteps(ctx, itemID)
	if err != nil {
		return nil, ErrNotFound
	}
	u := final[0].URL
	edit, ok := s.savedVideoEdit(ctx, rr, inputs, done, u)
	if !ok {
		return nil, ErrNotFound
	}
	release, err := s.Runner.Limiter.Acquire(ctx, "concat_video")
	if err != nil {
		return nil, err
	}
	defer release()
	ctx = context.WithValue(ctx, ctxProject{}, rr.project)
	path, _, err := s.videoPath(ctx, uid, agent.Reference{Kind: "video", URL: u}, true)
	if err != nil {
		return nil, ErrNotFound
	}
	result := map[string]any{"url": u}
	s.reviewViralEdit(ctx, uid, edit, path, result)
	return result, nil
}

func (s *Service) savedVideoEdit(ctx context.Context, rr *runRow, inputs map[string][]Value, done map[string]*Step, output string) (viralEdit, bool) {
	kind, ref := parseFrom(rr.graph.Outputs["final"])
	join := done[ref]
	if kind != "node" || join == nil || join.Status != "done" || join.Tool != "concat_video" ||
		len(join.Outputs) != 1 || join.Outputs[0].Kind != "video" || join.Outputs[0].URL != output ||
		join.Result["url"] != output || join.Args["viral_omit"] != nil {
		return viralEdit{}, false
	}
	video, _ := rr.meta["viral_video"].(map[string]any)
	controls, _ := video["controls"].(map[string]any)
	ctx = withViralObservations(s.withViralEdit(ctx, rr, inputs), done)
	edit, ok := ctx.Value(alignmentKey{}).(viralEdit)
	if !ok || !edit.review || edit.single || edit.source == output {
		return viralEdit{}, false
	}
	// Older histories can lack the effective step arguments. Never predict
	// missing seams from the shot list, which can contain packed dialogue.
	node := rr.graph.node(ref)
	count := joinClipCount(node)
	lengths, err := viralDurations(join.Args["viral_durations"], count)
	if node.Args["viral_shot_durations"] != nil {
		lengths, err = viralShotDurations(join.Args["viral_shot_durations"], count)
	} else if controls["followSource"] != true {
		return viralEdit{}, false
	}
	if err == nil {
		edit.joins = takeJoins(lengths, viralFPS(join.Args))
	}
	return edit, true
}
