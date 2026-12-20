package collab

import (
	"net/http"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

func (s *session) readyForDelivery(w work) error {
	var has, pending, blocked bool
	if err := s.row(`SELECT EXISTS(SELECT 1 FROM ai_work_outputs WHERE work_id=? AND current_id IS NOT NULL),
 EXISTS(SELECT 1 FROM ai_flow_runs f JOIN ai_work_versions v ON v.id=f.work_version_id
   WHERE f.work_id=? AND f.team_id=? AND v.kind='submitted' AND f.status<>'awaiting_copy'
   AND (f.status IN ('queued','running') OR f.work_synced_at IS NULL)),
 EXISTS(SELECT 1 FROM ai_work_comments WHERE work_id=? AND required=1 AND status<>'resolved')`, w.id, w.id, s.team, w.id).Scan(&has, &pending, &blocked); err != nil {
		return err
	}
	if !has || w.head == 0 {
		return invalid("请先生成或添加交付结果")
	}
	if pending {
		return invalid("请先等待生成结束并确认结果")
	}
	if blocked {
		return invalid("请先处理必须解决的批注")
	}
	return nil
}

func (s *session) reviews(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	limit, off := page(r)
	rounds, err := s.list(`SELECT id,version_id,submitted_by AS submitter_id,reviewer_id,status,note,created_at FROM ai_work_reviews WHERE work_id=? ORDER BY id DESC LIMIT ? OFFSET ?`, w.id, limit, off)
	if err != nil || len(rounds) == 0 {
		return rounds, err
	}
	keys := []any{}
	byID := map[any]object{}
	for _, m := range rounds {
		keys = append(keys, pubid.FromAny(m["id"]))
		byID[m["id"]] = m
		m["items"] = []object{}
	}
	items, err := s.list("SELECT review_id,output_version_id,decision,decided_by AS decider_id,decided_at,reason FROM ai_work_review_items WHERE review_id IN ("+placeholders(len(keys))+") ORDER BY output_version_id", keys...)
	if err != nil {
		return nil, err
	}
	for _, it := range items {
		m := byID[it["review_id"]]
		m["items"] = append(m["items"].([]object), it)
	}
	return rounds, nil
}
func (s *session) submitReview(r *http.Request) (any, error) {
	var in struct {
		Revision int64    `json:"revision"`
		Reviewer pubid.ID `json:"reviewer_id"`
		Note     string   `json:"note"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	if !w.editor || !w.editable() {
		return nil, denied
	}
	if w.revision != in.Revision {
		return nil, stale
	}
	if err = s.readyForDelivery(w); err != nil {
		return nil, err
	}
	lines, err := s.reporting()
	if err != nil {
		return nil, err
	}
	reviewer := in.Reviewer.Int64()
	defaultID := w.reviewer
	if defaultID == 0 {
		defaultID = lines[w.assignee]
	}
	if reviewer == 0 {
		reviewer = defaultID
		// A supervisor can submit the work they helped with, including
		// optional reviews without a preselected reviewer. Never self-review.
		if reviewer == 0 || reviewer == s.uid {
			reviewer = s.owner
		}
	}
	if reviewer == s.uid || !s.isEditor(reviewer) {
		return nil, invalid("请选择本人以外的审核人")
	}
	if w.reviewer != 0 && reviewer != w.reviewer && !w.manager && !(s.uid == w.reviewer && reviewer == s.owner) {
		return nil, denied
	}
	if reviewer != s.owner && reviewer != w.reviewer && reviewer != lines[w.assignee] && !w.manager {
		var n int
		if s.row("SELECT 1 FROM ai_team_group_members WHERE team_id=? AND group_id=? AND user_id=? AND is_lead=1", s.team, w.group, reviewer).Scan(&n) != nil {
			return nil, denied
		}
	}
	id, err := s.insert("INSERT INTO ai_work_reviews(work_id,version_id,submitted_by,reviewer_id,note) VALUES (?,?,?,?,?)", w.id, w.head, s.uid, reviewer, shorten(in.Note, 500))
	if err != nil {
		return nil, err
	}
	result, err := s.db.ExecContext(s.ctx, `INSERT INTO ai_work_review_items(review_id,output_version_id)
  SELECT ?,current_id FROM ai_work_outputs WHERE work_id=? AND current_id IS NOT NULL AND decision<>'approved'`, id, w.id)
	if err != nil {
		return nil, err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return nil, invalid("结果已全部通过，请先添加修改后的结果")
	}
	if err = s.exec("UPDATE ai_work_items SET status='review',blocker='',reviewer_id=?,reviewer_auto=?,updated_at=NOW(3),revision=revision+1 WHERE id=?", reviewer, reviewer == defaultID && (w.autoReviewer || w.reviewer == 0), w.id); err != nil {
		return nil, err
	}
	return object{"id": pubid.Of(id)}, s.event(w.id, "review.submitted", in.Note, id, reviewer)
}

func (s *session) decide(r *http.Request) (any, error) {
	var in struct {
		Items []struct {
			Output   pubid.ID `json:"output_version_id"`
			Decision string   `json:"decision"`
			Reason   string   `json:"reason"`
		} `json:"items"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	if len(in.Items) == 0 || len(in.Items) > 1000 {
		return nil, invalid("请选择要审核的结果")
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	if !s.canReview(w) {
		return nil, denied
	}
	if w.status != "review" {
		return nil, stale
	}
	id := httpx.PathInt64(r, "review")
	var submitter int64
	if err = s.row(`SELECT submitted_by FROM ai_work_reviews WHERE id=? AND work_id=? AND version_id=? AND status='pending'`, id, w.id, w.head).Scan(&submitter); err != nil {
		return nil, err
	}
	if submitter == s.uid {
		return nil, denied
	}
	for _, it := range in.Items {
		if it.Decision != "approved" && (it.Decision != "rejected" || strings.TrimSpace(it.Reason) == "") {
			return nil, invalid("退回时请填写原因")
		}
		result, err := s.db.ExecContext(s.ctx, `UPDATE ai_work_review_items SET decision=?,reason=?,decided_by=?,decided_at=NOW()
   WHERE review_id=? AND output_version_id=? AND decision='pending'`, it.Decision, shorten(it.Reason, 500), s.uid, id, it.Output)
		if err != nil {
			return nil, err
		}
		if n, _ := result.RowsAffected(); n != 1 {
			return nil, stale
		}
		if err = s.exec("UPDATE ai_work_outputs SET decision=? WHERE work_id=? AND current_id=?", it.Decision, w.id, it.Output); err != nil {
			return nil, err
		}
	}
	var pending, rejected int
	if err = s.row("SELECT COUNT(IF(decision='pending',1,NULL)),COUNT(IF(decision='rejected',1,NULL)) FROM ai_work_review_items WHERE review_id=?", id).Scan(&pending, &rejected); err != nil {
		return nil, err
	}
	kind := "review.progress"
	if pending == 0 {
		status := "done"
		decision := "approved"
		if rejected > 0 {
			status = "changes"
			decision = "rejected"
		} else if err = s.readyForDelivery(w); err != nil {
			return nil, err
		}
		kind = "review." + decision
		if err = s.exec("UPDATE ai_work_reviews SET status=? WHERE id=?", decision, id); err != nil {
			return nil, err
		}
		if err = s.exec(`UPDATE ai_work_items SET status=?,delivery_id=IF(?='done',head_id,delivery_id),completed_at=IF(?='done',NOW(),NULL),updated_at=NOW(3),revision=revision+1 WHERE id=?`, status, status, status, w.id); err != nil {
			return nil, err
		}
	}
	return object{"pending": pending, "rejected": rejected}, s.event(w.id, kind, "", id, submitter, w.assignee)
}

// Delivery is pinned to the last finalized snapshot, including after reopening.
func (s *session) delivery(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	var version int64
	if err = s.row("SELECT delivery_id FROM ai_work_items WHERE id=? AND delivery_id IS NOT NULL", w.id).Scan(&version); err != nil {
		return nil, err
	}
	m, err := s.snapshot(w.id, version)
	if err != nil {
		return nil, err
	}
	outputs, err := s.outputs(w.id, m)
	if err != nil {
		return nil, err
	}
	for _, o := range outputs {
		delete(o, "decision")
	}
	return object{"work_id": pubid.Of(w.id), "title": w.title, "version_id": pubid.Of(version), "outputs": outputs}, nil
}
