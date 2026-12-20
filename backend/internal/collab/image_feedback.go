package collab

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"creator-backend/internal/flowrun"
	"creator-backend/internal/pubid"
)

// Resuming a run can fill previously failed slots. A displayed ordinal is
// never an identifier. Importing into work keeps these original coordinates.
func imageKey(item, value any) string { return fmt.Sprint(item, ".", value) }

// Batch the final images of the page already authorized by historyScope.
func (s *session) standaloneImages(args []any, add func(int64, string, string)) error {
	if len(args) == 0 {
		return nil
	}
	rows, err := s.db.QueryContext(s.ctx, `SELECT run_id,item_index,final_json FROM ai_flow_run_items WHERE run_id IN (`+placeholders(len(args))+`)
      AND status IN ('done','needs_review') AND final_json IS NOT NULL ORDER BY run_id,item_index`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()

	for rows.Next() {
		var run int64
		var item int
		var raw []byte
		if err := rows.Scan(&run, &item, &raw); err != nil {
			return err
		}
		var values []flowrun.Value
		if err := json.Unmarshal(raw, &values); err != nil {
			return err
		}

		for i, v := range values {
			if v.Kind != "image" || !safeRef(v.URL) {
				continue
			}
			add(run, imageKey(item, i), v.URL)
		}
	}
	return rows.Err()
}

// Use the same immutable manifest as the inspector. Never expose a private
// source URL to someone whose only access is through a shared work.
func (s *session) linkedImages(args []any, byRun map[int64]object, add func(int64, string, string)) error {
	if len(args) == 0 {
		return nil
	}
	workIDs := make([]any, 0, len(args))
	for _, run := range args {
		workIDs = append(workIDs, pubid.FromAny(byRun[run.(int64)]["work_id"]))
	}
	rows, err := s.list(`SELECT x.run_id, v.work_id,v.kind,v.manifest_json FROM ai_work_versions v JOIN (
       SELECT COALESCE(r.run_id,w.run_id) run_id,MAX(w.id) version_id FROM ai_work_versions w
       LEFT JOIN ai_work_run_imports r ON w.kind='imported' AND r.work_id=w.work_id AND r.team_id=?
       WHERE w.work_id IN (`+placeholders(len(workIDs))+`) AND (w.kind IN ('generated','proposal') OR r.run_id IS NOT NULL)
       AND COALESCE(r.run_id,w.run_id) IN (`+placeholders(len(args))+`)
       GROUP BY COALESCE(r.run_id,w.run_id)
    ) x ON x.version_id=v.id`, append(append([]any{s.team}, workIDs...), args...)...)
	if err != nil {
		return err
	}
	snapshots := map[int64]manifest{}
	imported := map[int64]int64{}
	ids := []any{}
	seen := map[pubid.ID]bool{}
	for _, row := range rows {
		run := pubid.FromAny(row["run_id"])
		work := pubid.FromAny(row["work_id"])
		if work != pubid.FromAny(byRun[run]["work_id"]) {
			continue
		}
		var m manifest
		raw, ok := row["manifest"].(json.RawMessage)
		if !ok {
			continue
		}
		if err := json.Unmarshal(raw, &m); err != nil {
			return err
		}
		snapshots[run] = m
		if row["kind"] == "imported" {
			imported[work] = run
		}
		for _, v := range m {
			if !seen[v] {
				ids = append(ids, int64(v))
				seen[v] = true
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	versions, err := s.list(`SELECT v.id,v.output_id,v.work_id,v.run_id,v.item_index,v.value_index,v.value_json FROM ai_work_output_versions v
       JOIN ai_work_outputs o ON o.id=v.output_id AND o.work_id=v.work_id
       WHERE v.id IN (`+placeholders(len(ids))+`) ORDER BY o.instance_id,v.item_index,v.value_index,o.id`, ids...)
	if err != nil {
		return err
	}
	for _, v := range versions {
		run, work := pubid.FromAny(v["run_id"]), pubid.FromAny(v["work_id"])
		if run == 0 {
			run = imported[work]
		}
		if pubid.FromAny(byRun[run]["work_id"]) != work || int64(snapshots[run][pubid.Encode(pubid.FromAny(v["output_id"]))]) != pubid.FromAny(v["id"]) {
			continue
		}
		var value flowrun.Value
		raw, ok := v["value"].(json.RawMessage)
		if !ok {
			continue
		}
		if err := json.Unmarshal(raw, &value); err != nil {
			return err
		}
		if fid := fileID(value.URL); value.Kind == "image" && fid > 0 && strings.HasPrefix(value.URL, refPrefix) {
			add(run, imageKey(v["item_index"], v["value_index"]), s.signed(fid))
		}
	}
	return nil
}

func (s *session) historyImages(items []object) error {
	if len(items) == 0 {
		return nil
	}
	byRun := map[int64]object{}
	targets := map[int64]map[string]object{}
	var args, standalone, linked []any
	for _, r := range items {
		run := pubid.FromAny(r["id"])
		byRun[run] = r
		targets[run] = map[string]object{}
		args = append(args, run)
		if r["work_id"] == nil {
			standalone = append(standalone, run)
		} else {
			linked = append(linked, run)
		}
	}
	add := func(run int64, key, url string) {
		preview := object{"key": key, "url": url}
		targets[run][key] = preview
		row := byRun[run]
		images, _ := row["images"].([]object)
		row["images"] = append(images, preview)
	}
	if err := s.standaloneImages(standalone, add); err != nil {
		return err
	}
	if err := s.linkedImages(linked, byRun, add); err != nil {
		return err
	}
	marks := placeholders(len(args))
	manager := s.enterpriseManager()
	states, err := s.list(`SELECT run_id,image_key,action FROM ai_image_feedback
      WHERE team_id=? AND run_id IN (`+marks+`) ORDER BY id`, append([]any{s.team}, args...)...)
	if err != nil {
		return err
	}
	for _, state := range states {
		run := pubid.FromAny(state["run_id"])
		if !manager && pubid.FromAny(byRun[run]["user_id"]) != s.uid {
			continue
		}
		target := targets[run][state["image_key"].(string)]
		if target != nil && (target["state"] == nil || isImageDecision(state["action"])) {
			target["state"] = state["action"]
		}
	}
	return nil
}

func isImageDecision(action any) bool { return action == "changes" || action == "approved" }

func (s *session) imageDetail(run int64) (object, error) {
	result, err := s.historyOutputs(run)
	if err != nil {
		return nil, err
	}
	operator := pubid.FromAny(result["user_id"])
	images := map[string]object{}
	for _, out := range result["outputs"].([]object) {
		var image bool
		switch v := out["value"].(type) {
		case flowrun.Value:
			image = v.Kind == "image" && v.URL != ""
		case object:
			image = v["kind"] == "image" && v["url"] != nil
		}
		if image {
			key := imageKey(out["item_index"], out["value_index"])
			out["image_key"] = key
			images[key] = out
		}
	}
	if len(images) == 0 || (operator != s.uid && !s.enterpriseManager()) {
		return result, nil
	}
	// No self-approval or reviews of a peer. A notification must have an
	// active recipient who can still open this exact workspace.
	var active int
	err = s.row(`SELECT 1 FROM ai_teams t JOIN ai_enterprise_accounts a ON a.enterprise_id=t.enterprise_id
        WHERE t.id=? AND a.user_id=? AND a.removed_at IS NULL AND a.role<>'manager' AND
        (t.owner_id=a.user_id OR EXISTS(SELECT 1 FROM ai_team_members m WHERE m.team_id=t.id AND m.user_id=a.user_id AND m.role IN ('editor','viewer')))`, s.team, operator).Scan(&active)
	if err == sql.ErrNoRows {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	result["can_review_images"] = s.uid != operator
	notes, err := s.list(`SELECT id,image_key,actor_id,action,body,point_json,created_at
        FROM ai_image_feedback WHERE team_id=? AND run_id=? ORDER BY id`, s.team, run)
	if err != nil {
		return nil, err
	}
	for _, note := range notes {
		out := images[note["image_key"].(string)]
		if out == nil {
			continue
		}
		thread, _ := out["feedback"].([]object)
		out["feedback"] = append(thread, note)
		if isImageDecision(note["action"]) {
			out["image_state"] = note["action"]
		}
	}
	return result, nil
}

// The run row is locked by historyOutputs in a write transaction. Resolve
// the operator, membership, output and latest feedback again on every write.
func (s *session) imageFeedback(r *http.Request) (any, error) {
	var in struct {
		Key     string   `json:"image_key"`
		Request string   `json:"client_request_id"`
		After   pubid.ID `json:"after_id"`
		Action  string
		Body    string
		Point   *struct {
			X *float64 `json:"x"`
			Y *float64 `json:"y"`
		}
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	in.Body = strings.TrimSpace(in.Body)
	if !validText(in.Request, 80) || strings.IndexFunc(in.Request, func(c rune) bool { return c < 33 || c > 126 }) >= 0 || !validText(in.Key, 32) {
		return nil, invalid("请重新打开图片")
	}
	if !isImageDecision(in.Action) && in.Action != "comment" && in.Action != "reply" {
		return nil, invalid("请选择有效操作")
	}
	if (in.Body != "" || in.Action != "approved") && !validText(in.Body, 2000) {
		return nil, invalid("请填写不超过 2000 字的意见")
	}
	var point any
	if p := in.Point; p != nil {
		if p.X == nil || p.Y == nil || *p.X < 0 || *p.X > 1 || *p.Y < 0 || *p.Y > 1 {
			return nil, invalid("请在图片内标记位置")
		}
		point = encoded(p)
	}
	run := pathID(r)
	result, err := s.imageDetail(run)
	if err != nil {
		return nil, err
	}
	operator := pubid.FromAny(result["user_id"])
	if in.Action == "reply" {
		if operator != s.uid {
			return nil, denied
		}
	} else if result["can_review_images"] != true {
		return nil, denied
	}
	var thread []object
	ordinal := 0
	found := false
	for _, out := range result["outputs"].([]object) {
		if out["image_key"] == nil {
			continue
		}
		ordinal++
		if out["image_key"] == in.Key {
			thread, _ = out["feedback"].([]object)
			found = true
			break
		}
	}
	if !found {
		return nil, missing
	}
	if in.Action == "reply" && len(thread) == 0 {
		return nil, denied
	}
	var original int64
	err = s.row(`SELECT id FROM ai_image_feedback WHERE team_id=? AND actor_id=? AND request_key=? AND run_id=? AND image_key=? AND action=? AND BINARY body=? AND point_json <=> CAST(? AS JSON)`,
		s.team, s.uid, in.Request, run, in.Key, in.Action, in.Body, point).Scan(&original)
	if err == nil {
		return object{"id": pubid.Of(original)}, nil
	}
	if err != sql.ErrNoRows {
		return nil, err
	}
	var latest int64
	if len(thread) > 0 {
		latest = pubid.FromAny(thread[len(thread)-1]["id"])
	}
	if latest != int64(in.After) {
		return nil, stale
	}
	recipients := []int64{operator}
	if in.Action == "reply" {
		recipients = nil
		seen := map[int64]bool{}
		for _, n := range thread {
			actor := pubid.FromAny(n["actor_id"])
			if actor == operator || seen[actor] {
				continue
			}
			seen[actor] = true
			var active int
			err = s.row(`SELECT 1 FROM ai_enterprise_accounts a JOIN ai_teams t ON t.enterprise_id=a.enterprise_id
               WHERE t.id=? AND a.user_id=? AND a.role='manager' AND a.removed_at IS NULL`, s.team, actor).Scan(&active)
			if err == sql.ErrNoRows {
				continue
			}
			if err != nil {
				return nil, err
			}
			if s.member(actor) {
				recipients = append(recipients, actor)
			}
		}
		if len(recipients) == 0 {
			return nil, invalid("原点评人已离开，无法发送回复")
		}
	}
	id, err := s.insert(`INSERT INTO ai_image_feedback(team_id,run_id,image_key,image_number,actor_id,action,body,point_json,request_key)
         VALUES(?,?,?,?,?,?,?,?,?)`, s.team, run, in.Key, ordinal, s.uid, in.Action, in.Body, point, in.Request)
	if err != nil {
		return nil, err
	}
	return object{"id": pubid.Of(id)}, s.event(0, "image."+in.Action, in.Body, id, recipients...)
}
