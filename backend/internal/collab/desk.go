package collab

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// Count work only in other spaces the caller could enter in this enterprise.
// Joining through an active membership excludes pending invitations.
func (s *session) spaceSummary(_ *http.Request) (any, error) {
	rows, err := s.list(`SELECT t.id, COUNT(w.id) total, COUNT(CASE WHEN w.status='review' THEN 1 END) review
        FROM ai_teams current_space JOIN ai_teams t ON current_space.enterprise_id=t.enterprise_id
        LEFT JOIN ai_work_items w ON w.team_id=t.id
        WHERE current_space.id=? AND t.id<>current_space.id AND (t.owner_id=? OR ((NOT ? OR `+NotManagerHome+`) AND EXISTS (
            SELECT 1 FROM ai_team_members m WHERE m.team_id=t.id AND m.user_id=? AND m.role IN ('editor','viewer')
        )))
        GROUP BY t.id ORDER BY review DESC,MAX(w.updated_at) DESC,t.id`, s.team, s.uid, s.enterpriseManager(), s.uid)
	if err != nil {
		return nil, err
	}
	visible := []object{}
	for _, row := range rows {
		if Enabled(s.Config, pubid.FromAny(row["id"])) {
			visible = append(visible, row)
		}
	}
	return visible, nil
}

// Original jobs remain with the operator. Before joining, only the records
// covered by a specific, bounded enterprise grant are available here.
func (s *session) historyScope() (string, []any) {
	q := ` FROM ai_flow_runs f
        LEFT JOIN ai_member_libraries l ON l.home_team_id=? AND l.user_id=f.user_id
        LEFT JOIN ai_projects p ON p.id=f.project_id AND p.deleted_at IS NULL AND
            (p.team_id=? OR (p.team_id IS NULL AND p.user_id=f.user_id AND p.id<=l.project_through))
        LEFT JOIN ai_enterprise_runs er ON er.run_id=f.id
        LEFT JOIN ai_work_run_imports x ON x.run_id=f.id AND x.team_id=?
        LEFT JOIN ai_work_items w ON w.id=COALESCE(f.work_id,x.work_id) AND w.team_id=?
        LEFT JOIN ai_team_default_campaigns d ON d.team_id=?
        WHERE ((f.team_id=? AND f.work_id IS NOT NULL AND w.id IS NOT NULL)
            OR (f.work_id IS NULL AND f.team_id IS NULL AND (f.user_id=? OR ? OR w.id IS NOT NULL)
            AND (p.team_id=? OR EXISTS(
                SELECT 1 FROM ai_enterprise_accounts a WHERE a.user_id=f.user_id AND a.home_team_id=?
                AND ((a.enterprise_id=er.enterprise_id AND f.project_id IS NULL)
                OR (er.run_id IS NULL AND a.enterprise_id=l.enterprise_id AND a.role<>'manager' AND a.removed_at IS NULL
                  AND f.id<=l.run_through AND (f.project_id IS NULL OR p.id IS NOT NULL)))
            ))))`
	return q, []any{s.team, s.team, s.team, s.team, s.campaignSpace(), s.team, s.uid, s.enterpriseManager(), s.team, s.team}
}

const historyCampaign = "IF(w.id IS NULL,d.campaign_id,w.campaign_id)"

func (s *session) history(r *http.Request) (any, error) {
	q, args := s.historyScope()
	p := r.URL.Query()
	for _, key := range []string{"user", "campaign", "work"} {
		if p.Get(key) == "" {
			continue
		}
		id := httpx.QueryID(r, key)
		if id == 0 {
			return nil, missing
		}
		q += " AND " + map[string]string{"user": "f.user_id", "campaign": historyCampaign, "work": "w.id"}[key] + "=?"
		args = append(args, id)
	}
	if text := strings.TrimSpace(p.Get("q")); text != "" {
		value := "%" + shorten(text, 120) + "%"
		q += " AND (f.title LIKE ? OR w.title LIKE ? OR f.app_id LIKE ? OR p.name LIKE ?)"
		args = append(args, value, value, value, value)
	}
	if app := p.Get("app"); app != "" {
		q += " AND f.app_id=?"
		args = append(args, flowrun.InternalAppID(app))
	}
	switch p.Get("state") {
	case "active":
		q += " AND f.status IN ('running','queued')"
	case "done":
		q += " AND f.status='done' AND f.failed_count=0"
	case "attention":
		q += " AND (f.status NOT IN ('done','running','queued') OR f.failed_count>0)"
	case "changes":
		q += ` AND (f.user_id=? OR ?) AND EXISTS (SELECT 1 FROM ai_image_feedback d
             WHERE d.team_id=? AND d.run_id=f.id AND d.action='changes'
             AND NOT EXISTS (SELECT 1 FROM ai_image_feedback newer WHERE newer.team_id=d.team_id AND newer.run_id=d.run_id
                AND newer.image_key=d.image_key AND newer.id>d.id AND newer.action='approved'))`
		args = append(args, s.uid, s.enterpriseManager(), s.team)
	case "unlinked":
		q += " AND w.id IS NULL"
	}
	result, err := s.deskPage(r, `f.id,f.user_id,f.title,f.app_id,f.status,f.total,f.done_count,f.failed_count,f.created_at,w.id AS work_id,w.title AS work_title,
        w.status AS work_status,`+historyCampaign+` AS campaign_id,p.id AS project_id,p.name AS project_name,
        IF(w.id IS NULL,(SELECT JSON_UNQUOTE(JSON_EXTRACT(i.final_json,'$[0].url')) FROM ai_flow_run_items i
            WHERE i.run_id=f.id AND i.status IN ('done','needs_review') AND JSON_UNQUOTE(JSON_EXTRACT(i.final_json,'$[0].kind'))='image'
            ORDER BY i.item_index LIMIT 1),NULL) preview,
        IF(w.id IS NULL,(SELECT CAST(COALESCE(SUM(JSON_LENGTH(i.final_json)),0) AS UNSIGNED) FROM ai_flow_run_items i
            WHERE i.run_id=f.id AND i.status IN ('done','needs_review')),NULL) result_count`, q, "f.id DESC", args)
	if err != nil {
		return nil, err
	}
	for _, item := range result["items"].([]object) {
		if raw, ok := item["preview"].(string); ok && !safeRef(raw) {
			delete(item, "preview")
		}
	}
	if p.Get("images") == "1" {
		if err := s.historyImages(result["items"].([]object)); err != nil {
			return nil, err
		}
	}
	return result, nil
}

// Include all instances, not just a work item's first app. Private template
// definitions and drafts are never part of this listing.
func (s *session) workLinks(r *http.Request) (any, error) {
	q := ` FROM ai_work_instances i JOIN ai_work_items w ON w.id=i.work_id WHERE w.team_id=? AND i.app_id<>'run-result'`
	args := []any{s.team}
	if r.URL.Query().Get("kind") == "canvas" {
		q += " AND i.project_id IS NOT NULL"
	} else {
		q += " AND i.project_id IS NULL"
	}
	if term := strings.TrimSpace(r.URL.Query().Get("q")); term != "" {
		q += " AND (w.title LIKE ? OR i.label LIKE ?)"
		term = "%" + shorten(term, 120) + "%"
		args = append(args, term, term)
	}
	if id := httpx.QueryID(r, "campaign"); id != 0 {
		q += " AND w.campaign_id=?"
		args = append(args, id)
	}
	return s.deskPage(r, `i.id,i.app_id,i.app_path,i.label,i.project_id,w.id work_id,w.title,w.status,w.campaign_id,w.assignee_id,w.updated_at`, q, "w.updated_at DESC,i.id DESC", args)
}

func (s *session) deskPage(r *http.Request, cols, from, order string, args []any) (object, error) {
	var count int
	if err := s.row("SELECT COUNT(*)"+from, args...).Scan(&count); err != nil {
		return nil, err
	}
	limit, offset := page(r)
	items, err := s.list("SELECT "+cols+from+" ORDER BY "+order+" LIMIT ? OFFSET ?", append(args, limit, offset)...)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if app, ok := item["app_id"].(string); ok {
			item["app_id"] = flowrun.PublicAppID(app)
		}
	}
	return object{"items": items, "total": count}, nil
}

func (s *session) historyResult(r *http.Request) (any, error) {
	return s.imageDetail(pathID(r))
}

func (s *session) historyOutputs(run int64) (object, error) {
	q, args := s.historyScope()
	var work, imported sql.NullInt64
	var status, app, stage, title string
	var operator int64
	if err := s.row("SELECT w.id,x.work_id,f.user_id,f.title,f.status,f.app_id,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(f.meta_json,'$.stage')),'')"+q+" AND f.id=?"+s.lock(), append(args, run)...).Scan(&work, &imported, &operator, &title, &status, &app, &stage); err != nil {
		return nil, err
	}
	if work.Valid {
		// A historical result is distinct from today's head. Return just the
		// files from this run with their version IDs for anchored comments.
		var version sql.NullInt64
		if err := s.row(`SELECT MAX(id) FROM ai_work_versions WHERE work_id=? AND
            ((run_id=? AND kind IN ('generated','proposal')) OR (kind='imported' AND EXISTS(SELECT 1 FROM ai_work_run_imports WHERE work_id=? AND run_id=?)))`, work.Int64, run, work.Int64, run).Scan(&version); err != nil {
			return nil, err
		}
		list := []object{}
		if version.Valid {
			m, err := s.snapshot(work.Int64, version.Int64)
			if err != nil {
				return nil, err
			}
			all, err := s.outputs(work.Int64, m)
			if err != nil {
				return nil, err
			}
			for _, output := range all {
				if pubid.FromAny(output["run_id"]) == run || (output["run_id"] == nil && imported.Valid) {
					list = append(list, output)
				}
			}
		}
		return object{"user_id": pubid.Of(operator), "title": title, "work_id": pubid.Of(work.Int64), "version_id": pubid.OfNull(version), "outputs": list, "status": status}, nil
	}
	// Standalone results use the same safe projection as the manager console.
	rows, err := s.db.QueryContext(s.ctx, "SELECT item_index,final_json FROM ai_flow_run_items WHERE run_id=? AND status IN ('done','needs_review') AND final_json IS NOT NULL ORDER BY item_index", run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	outputs := []object{}
	for rows.Next() {
		var index int
		var raw []byte
		if err := rows.Scan(&index, &raw); err != nil {
			return nil, err
		}
		var values []flowrun.Value
		if err := json.Unmarshal(raw, &values); err != nil {
			return nil, err
		}
		for i, v := range values {
			value := flowrun.Value{Kind: v.Kind}
			if v.Kind == "text" && v.Text != "" {
				value.Text = v.Text
			} else if safeRef(v.URL) {
				value.URL = v.URL
			} else {
				continue
			}
			outputs = append(outputs, object{"item_index": index, "value_index": i, "value": value})
		}
	}
	// Intermediate planning and slicing steps are not deliverables (see materialize).
	canImport := status == "done" && len(outputs) > 0 && s.role != "viewer" && app != "slice" && app != "visual-inspection" && !(strings.HasPrefix(app, "market:") && stage != "" && stage != "image")
	return object{"user_id": pubid.Of(operator), "title": title, "status": status, "outputs": outputs, "can_import": canImport}, rows.Err()
}

// A deliberate action creates a reviewable snapshot, without modifying or
// sharing the original job. The run lock and unique key make retries idempotent.
func (s *session) historyWork(r *http.Request) (any, error) {
	if s.role == "viewer" {
		return nil, denied
	}
	var in struct {
		Campaign *pubid.ID `json:"campaign_id"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	run := pathID(r)
	q, args := s.historyScope()
	var operator int64
	var existing sql.NullInt64
	var title, status, app string
	var meta []byte
	err := s.row("SELECT f.user_id,w.id,f.title,f.status,f.app_id,f.meta_json"+q+" AND f.id=? FOR UPDATE", append(args, run)...).Scan(&operator, &existing, &title, &status, &app, &meta)
	if err != nil {
		return nil, err
	}
	if existing.Valid {
		return s.workIdentity(existing.Int64)
	}
	if status != "done" {
		return nil, invalid("任务完成后才可创建工作")
	}
	if operator != s.uid && !s.enterpriseManager() {
		return nil, denied
	}
	title = shorten(strings.TrimSpace(title), 191)
	if title == "" {
		title = "任务结果"
	}
	var nonce [16]byte
	if _, err = rand.Read(nonce[:]); err != nil {
		return nil, err
	}
	input := workInput{Title: &title, Campaign: in.Campaign, Request: fmt.Sprintf("result_%x", nonce)}
	if s.isEditor(operator) {
		uid := pubid.ID(operator)
		input.Assignee = &uid
	}
	identity, err := s.createWorkFrom(input)
	if err != nil {
		return nil, err
	}
	wid := pubid.FromAny(identity["id"])
	instance, err := s.insert(`INSERT INTO ai_work_instances(work_id,app_id,app_path,label,created_by) VALUES(?,'run-result',?,'任务结果',?)`, wid, "/workspace?view=history&run="+pubid.Encode(run), s.uid)
	if err != nil {
		return nil, err
	}
	w, err := s.work(wid)
	if err != nil {
		return nil, err
	}
	m, err := s.materialize(wid, instance, run, 0, 0, meta, app)
	if err != nil {
		return nil, err
	}
	if len(m) == 0 {
		return nil, invalid("这次任务没有可作为交付物的结果")
	}
	version, err := s.record(wid, instance, 0, 0, 0, "imported", "从任务历史创建", object{}, m)
	if err != nil {
		return nil, err
	}
	if err = s.promote(w, version, m); err != nil {
		return nil, err
	}
	if err = s.exec("INSERT INTO ai_work_run_imports(run_id,team_id,work_id) VALUES(?,?,?)", run, s.team, wid); err != nil {
		return nil, err
	}
	return s.workIdentity(wid)
}
