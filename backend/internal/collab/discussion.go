package collab

import (
	"net/http"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

type point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}
type anchor struct {
	Kind     string   `json:"kind"`
	Points   []point  `json:"points,omitempty"`
	Start    float64  `json:"start,omitempty"`
	End      float64  `json:"end,omitempty"`
	Key      string   `json:"key,omitempty"`
	Quote    string   `json:"quote,omitempty"`
	Instance pubid.ID `json:"instance_id,omitempty"`
}

func (a anchor) valid(output int64) bool {
	if len(a.Points) > 500 || len(a.Quote) > 6000 || len(a.Key) > 512 {
		return false
	}
	for _, p := range a.Points {
		if p.X < 0 || p.X > 1 || p.Y < 0 || p.Y > 1 {
			return false
		}
	}
	switch a.Kind {
	case "work":
		return true
	case "field", "node", "row":
		return a.Instance > 0 && strings.TrimSpace(a.Key) != ""
	case "point":
		return output > 0 && len(a.Points) == 1
	case "rect":
		return output > 0 && len(a.Points) == 2
	case "stroke":
		return output > 0 && len(a.Points) > 1
	case "time":
		return output > 0 && a.Start >= 0 && (a.End == 0 || a.End >= a.Start) && a.Start <= 86400 && a.End <= 86400
	case "quote":
		return output > 0 && strings.TrimSpace(a.Quote) != ""
	case "output":
		return output > 0
	}
	return false
}
func (s *session) comments(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	limit, off := page(r)
	args := []any{w.id}
	filter := "work_id=? AND parent_id IS NULL"
	if r.URL.Query().Get("output") != "" {
		filter += " AND output_version_id=?"
		args = append(args, httpx.QueryID(r, "output"))
	}
	if r.URL.Query().Get("open") == "1" {
		filter += " AND status<>'resolved'"
	}
	args = append(args, limit, off, w.id)
	return s.list(`SELECT c.id,c.version_id,c.output_version_id,c.parent_id,c.created_by AS creator_id,c.assigned_to AS assignee_id,c.resolved_version_id,c.body,c.anchor_json,c.mentions_json,c.required,c.status,c.created_at,c.updated_at
 FROM ai_work_comments c JOIN (SELECT id FROM ai_work_comments WHERE `+filter+` ORDER BY id DESC LIMIT ? OFFSET ?) root
 ON root.id=COALESCE(c.parent_id,c.id) WHERE c.work_id=? ORDER BY root.id DESC,c.id DESC`, args...)
}
func (s *session) comment(r *http.Request) (any, error) {
	var in struct {
		Body     string     `json:"body"`
		Version  pubid.ID   `json:"version_id"`
		Outputs  []pubid.ID `json:"output_version_ids"`
		Output   pubid.ID   `json:"output_version_id"`
		Parent   pubid.ID   `json:"parent_id"`
		Anchor   anchor     `json:"anchor"`
		Mentions []pubid.ID `json:"mentions"`
		Assigned pubid.ID   `json:"assignee_id"`
		Required bool       `json:"required"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	if !validText(in.Body, 2000) || len(in.Mentions) > 40 {
		return nil, invalid("请检查批注内容或提及人数")
	}
	if in.Required && (!s.canReview(w) && s.uid != w.assignee || w.status == "done" || w.status == "archived") {
		return nil, denied
	}
	recipients := []int64{w.assignee}
	for _, uid := range in.Mentions {
		if !s.member(uid.Int64()) {
			return nil, missing
		}
		recipients = append(recipients, uid.Int64())
	}
	if in.Assigned > 0 {
		if !s.isEditor(in.Assigned.Int64()) {
			return nil, missing
		}
		recipients = append(recipients, in.Assigned.Int64())
	}
	if len(in.Outputs) > 0 {
		if in.Version != 0 && in.Version.Int64() != w.head {
			return nil, stale
		}
		if len(in.Outputs) > 500 || in.Output != 0 || in.Parent != 0 || in.Anchor.Kind != "output" {
			return nil, invalid("请检查批注目标")
		}
		in.Output = in.Outputs[0]
	}
	if in.Parent > 0 {
		var author int64
		if err = s.row("SELECT created_by,COALESCE(version_id,0),COALESCE(output_version_id,0) FROM ai_work_comments WHERE id=? AND work_id=? AND parent_id IS NULL", in.Parent, w.id).Scan(&author, &in.Version, &in.Output); err != nil {
			return nil, err
		}
		recipients = append(recipients, author)
		in.Anchor = anchor{Kind: "work"}
		in.Required = false
	} else {
		if in.Anchor.Kind == "" {
			in.Anchor.Kind = "work"
		}
		if !in.Anchor.valid(in.Output.Int64()) {
			return nil, invalid("无效的批注位置")
		}
		if in.Anchor.Instance != 0 && s.instance(w, in.Anchor.Instance.Int64()) != nil {
			return nil, missing
		}
		if in.Version == 0 {
			in.Version = pubid.ID(w.head)
		}
		m, err := s.snapshot(w.id, in.Version.Int64())
		if err != nil {
			return nil, err
		}
		if in.Output > 0 || len(in.Outputs) > 0 {
			if len(in.Outputs) == 0 {
				in.Outputs = []pubid.ID{in.Output}
			}
			valid := map[pubid.ID]bool{}
			for _, id := range m {
				valid[id] = true
			}
			for _, out := range in.Outputs {
				if !valid[out] {
					return nil, invalid("批注目标与版本不匹配")
				}
				delete(valid, out)
			}
		}
	}
	if in.Mentions == nil {
		in.Mentions = []pubid.ID{}
	}
	if len(in.Outputs) == 0 {
		in.Outputs = []pubid.ID{in.Output}
	}
	var id int64
	for _, out := range in.Outputs {
		id, err = s.insert(`INSERT INTO ai_work_comments(work_id,version_id,output_version_id,parent_id,created_by,assigned_to,body,anchor_json,mentions_json,required)
 VALUES(?,?,?,?,?,?,?,?,?,?)`, w.id, nullID(in.Version.Int64()), nullID(out.Int64()), nullID(in.Parent.Int64()), s.uid, nullID(in.Assigned.Int64()), strings.TrimSpace(in.Body), encoded(in.Anchor), encoded(in.Mentions), in.Required)
		if err != nil {
			return nil, err
		}
	}
	kind := "comment.added"
	if in.Parent > 0 {
		kind = "comment.reply"
	}
	return object{"id": pubid.Of(id)}, s.event(w.id, kind, in.Body, id, recipients...)
}
func (s *session) changeComment(r *http.Request) (any, error) {
	var in struct {
		Status   string
		Assigned *pubid.ID `json:"assignee_id"`
		Required *bool     `json:"required"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	id := httpx.PathInt64(r, "comment")
	var author, assigned int64
	var required bool
	var status string
	if err = s.row(`SELECT created_by,COALESCE(assigned_to,0),required,status FROM ai_work_comments WHERE work_id=? AND id=? AND parent_id IS NULL`, w.id, id).Scan(&author, &assigned, &required, &status); err != nil {
		return nil, err
	}
	manager := s.canReview(w) || w.assignee == s.uid
	if !manager && !w.editor && s.uid != author && s.uid != assigned {
		return nil, denied
	}
	if required && !manager && !w.editor && s.uid != assigned && in.Status != "" {
		return nil, denied
	}
	if in.Required != nil {
		if !manager {
			return nil, denied
		}
		required = *in.Required
	}
	if in.Assigned != nil {
		if !manager && !w.editor && s.uid != author {
			return nil, denied
		}
		assigned = in.Assigned.Int64()
		if assigned > 0 && !s.isEditor(assigned) {
			return nil, missing
		}
	}
	if in.Status != "" {
		switch in.Status {
		case "open", "working", "resolved":
			status = in.Status
		default:
			return nil, invalid("无效的批注状态")
		}
	}
	if required && (w.status == "done" || w.status == "archived") && status != "resolved" {
		return nil, denied
	}
	var resolved any
	if status == "resolved" {
		resolved = nullID(w.head)
	}
	if err = s.exec(`UPDATE ai_work_comments SET assigned_to=?,required=?,status=?,resolved_version_id=?,updated_at=NOW(3) WHERE id=? AND work_id=?`,
		nullID(assigned), required, status, resolved, id, w.id); err != nil {
		return nil, err
	}
	return true, s.event(w.id, "comment."+status, "", id, author, assigned, w.assignee)
}
