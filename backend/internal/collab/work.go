package collab

import (
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

type work struct {
	id, group, assignee, reviewer, head, revision, creator int64
	title, status                                          string
	requires, manager, editor, participant                 bool
	groupManager, autoReviewer                             bool
}

func (s *session) work(id int64) (work, error) {
	var w work
	err := s.row(`SELECT id,COALESCE(group_id,0),assignee_id,COALESCE(reviewer_id,0),COALESCE(head_id,0),revision,title,status,requires_review,created_by,reviewer_auto,
 EXISTS(SELECT 1 FROM ai_work_participants WHERE work_id=w.id AND user_id=?)
 FROM ai_work_items w WHERE id=? AND team_id=?`+s.lock(), s.uid, id, s.team).Scan(&w.id, &w.group, &w.assignee, &w.reviewer, &w.head, &w.revision, &w.title, &w.status, &w.requires, &w.creator, &w.autoReviewer, &w.participant)
	if err != nil {
		return w, err
	}
	w.groupManager = s.leads(w.group)
	w.manager = w.groupManager
	if !w.manager && s.uid != w.assignee && s.role == "editor" {
		lines, err := s.reporting()
		if err != nil {
			return w, err
		}
		w.manager = lines.manages(s.uid, w.assignee)
	}
	w.editor = s.role != "viewer" && (w.manager || s.uid == w.assignee || w.participant)
	return w, nil
}
func (w work) editable() bool {
	return w.status != "archived" && w.status != "done" && w.status != "review"
}
func (s *session) canReview(w work) bool {
	// Oversight of a reporting subtree does not automatically add a second approver.
	return s.role != "viewer" && (w.groupManager || w.reviewer == s.uid)
}
func (s *session) collaborators(w work, ids []pubid.ID) error {
	if len(ids) > 100 {
		return invalid("协作者过多")
	}
	if err := s.exec("DELETE FROM ai_work_participants WHERE work_id=?", w.id); err != nil {
		return err
	}
	for _, n := range ids {
		if n.Int64() == w.assignee {
			continue
		}
		if !s.isEditor(n.Int64()) {
			return invalid("请选择有编辑权限的协作者")
		}
		if err := s.exec("INSERT IGNORE INTO ai_work_participants(work_id,user_id) VALUES(?,?)", w.id, n); err != nil {
			return err
		}
	}
	return nil
}

type instanceInput struct {
	AppID           string   `json:"app_id"`
	Path            string   `json:"app_path"`
	Label           string   `json:"label"`
	Project         pubid.ID `json:"project_id"`
	TemplateVersion int      `json:"template_version"`
}

var appPath = regexp.MustCompile(`^/(apps/(edit/[a-zA-Z0-9_-]+|t/[a-zA-Z0-9_-]+|single|set-model-swap/run|tools\?tool=[a-zA-Z0-9_-]+)|projects/[a-zA-Z0-9]+(/(app|workflow|canvas))?)$`)
var requestKey = regexp.MustCompile(`^[A-Za-z0-9_-]{8,80}$`)

// A shared link must reopen the application for this draft. In particular,
// a link to a different editor must never replace its parameter schema.
func (in instanceInput) validPath() bool {
	if !validText(in.AppID, 128) || len(in.Path) > 512 || !appPath.MatchString(in.Path) {
		return false
	}
	if in.AppID == "canvas" {
		return in.Project > 0 && strings.HasPrefix(in.Path, "/projects/") && strings.Split(in.Path, "/")[2] == in.Project.String()
	}
	if in.Project > 0 {
		return false
	}
	if in.AppID == "set-model-swap" {
		return in.Path == "/apps/set-model-swap/run"
	}
	if in.AppID == "market:single" && (in.Path == "/apps/single" || strings.HasPrefix(in.Path, "/apps/edit/")) {
		return true
	}
	family, key, _ := strings.Cut(in.AppID, ":")
	switch family {
	case "market", "tpl":
		return in.Path == "/apps/t/"+key
	case "media":
		return in.Path == "/apps/tools?tool="+key
	}
	return false
}

func (s *session) newInstance(wid int64, in instanceInput) (int64, error) {
	if strings.HasPrefix(in.AppID, "tpl:shared_") || strings.HasPrefix(in.AppID, "talent:") {
		return 0, denied
	}
	if !in.validPath() {
		return 0, invalid("请选择团队可用的应用或画布")
	}
	if in.Label == "" {
		in.Label = in.AppID
	}
	if in.AppID == "canvas" {
		var one int
		if s.row("SELECT 1 FROM ai_projects WHERE id=? AND user_id=? AND team_id=? AND deleted_at IS NULL", in.Project, s.owner, s.team).Scan(&one) != nil {
			return 0, missing
		}
		var existing int64
		err := s.row("SELECT id FROM ai_work_instances WHERE work_id=? AND project_id=? LIMIT 1", wid, in.Project).Scan(&existing)
		if err == nil {
			return existing, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, err
		}
	}
	var template any
	if strings.HasPrefix(in.AppID, "tpl:tpl_") {
		data, err := s.captureTemplate(wid, in)
		if err != nil {
			return 0, err
		}
		template = encoded(data)
	} else if in.TemplateVersion != 0 || strings.HasPrefix(in.Path, "/apps/t/tpl_") {
		return 0, missing
	}
	return s.insert("INSERT INTO ai_work_instances(work_id,app_id,app_path,label,project_id,created_by,template_version,template_json) VALUES(?,?,?,?,?,?,NULLIF(?,0),?)", wid, in.AppID, in.Path, shorten(in.Label, 191), nullID(in.Project.Int64()), s.uid, in.TemplateVersion, template)
}
func (s *session) addInstance(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	if !w.editor || !w.editable() {
		return nil, denied
	}
	var in instanceInput
	if err = body(r, &in); err != nil {
		return nil, err
	}
	id, err := s.newInstance(w.id, in)
	if err != nil {
		return nil, err
	}
	return object{"id": pubid.Of(id)}, s.event(w.id, "instance.added", in.Label, id)
}

type workInput struct {
	ImportRun     pubid.ID       `json:"import_run_id"`
	ImportDraft   object         `json:"import_draft"`
	Title         *string        `json:"title"`
	Brief         *string        `json:"brief"`
	Priority      *string        `json:"priority"`
	Status        string         `json:"status"`
	Blocker       string         `json:"blocker"`
	Group         *pubid.ID      `json:"group_id"`
	Campaign      *pubid.ID      `json:"campaign_id"`
	Assignee      *pubid.ID      `json:"assignee_id"`
	Reviewer      *pubid.ID      `json:"reviewer_id"`
	Requires      *bool          `json:"requires_review"`
	Due           *string        `json:"due_at"`
	Collaborators *[]pubid.ID    `json:"collaborators"`
	Revision      int64          `json:"revision"`
	Request       string         `json:"client_request_id"`
	Assignment    bool           `json:"assignment"`
	Instance      *instanceInput `json:"instance"`
}

func (s *session) validate(in workInput) error {
	if in.Title != nil && !validText(*in.Title, 191) || in.Brief != nil && utf8.RuneCountInString(*in.Brief) > 8000 {
		return invalid("请检查工作标题和需求长度")
	}
	if in.Priority != nil && *in.Priority != "urgent" && *in.Priority != "normal" && *in.Priority != "low" {
		return invalid("无效的优先级")
	}
	if in.Due != nil && *in.Due != "" {
		if _, err := time.Parse("2006-01-02 15:04:05", *in.Due); err != nil {
			return invalid("请检查截止时间")
		}
	}
	if in.Group != nil && *in.Group != 0 && !s.inTeamGroup(in.Group.Int64()) {
		return missing
	}
	if in.Campaign != nil && *in.Campaign != 0 {
		var n int
		if s.row("SELECT 1 FROM ai_campaigns WHERE id=? AND team_id IN (?,?)", *in.Campaign, s.team, s.campaignSpace()).Scan(&n) != nil {
			return missing
		}
	}
	if in.Assignee != nil && !s.isEditor(in.Assignee.Int64()) || in.Reviewer != nil && *in.Reviewer != 0 && !s.isEditor(in.Reviewer.Int64()) {
		return invalid("负责人和审核人须为本空间编辑成员")
	}
	return nil
}

func (s *session) canAssignTo(lines reportingLines, group, assignee int64) bool {
	if s.role == "owner" {
		return true
	}
	if group > 0 && !s.inGroup(assignee, group) {
		return false
	}
	return s.leads(group) || lines.manages(s.uid, assignee)
}

// A blank choice follows the direct manager. A group lead assigning work
// without a reporting line remains the fallback for their own assignment.
func (s *session) defaultReviewer(lines reportingLines, assignee int64) pubid.ID {
	if manager := lines[assignee]; manager != 0 {
		return pubid.ID(manager)
	}
	if s.uid != assignee {
		return pubid.ID(s.uid)
	}
	return 0
}

func (s *session) reviewerAllowed(lines reportingLines, group, assignee int64, reviewer *pubid.ID) bool {
	if reviewer == nil || *reviewer == 0 {
		return true
	}
	uid := reviewer.Int64()
	if uid == assignee {
		return false
	}
	if uid == s.owner || uid == lines[assignee] || s.leads(group) || lines.manages(s.uid, assignee) {
		return true
	}
	var one int
	return s.row("SELECT 1 FROM ai_team_group_members WHERE team_id=? AND user_id=? AND group_id=? AND is_lead=1", s.team, uid, group).Scan(&one) == nil
}

func (s *session) createWork(r *http.Request) (any, error) {
	var in workInput
	if err := body(r, &in); err != nil {
		return nil, err
	}
	return s.createWorkFrom(in)
}

func (s *session) createWorkFrom(in workInput) (object, error) {
	if s.role == "viewer" {
		return nil, denied
	}
	if in.Title == nil || !requestKey.MatchString(in.Request) {
		return nil, invalid("缺少工作标题或请求标识")
	}
	if err := s.validate(in); err != nil {
		return nil, err
	}
	var existing int64
	err := s.row("SELECT id FROM ai_work_items WHERE team_id=? AND created_by=? AND client_request_id=?", s.team, s.uid, in.Request).Scan(&existing)
	if err == nil {
		return s.workIdentity(existing)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if in.Campaign == nil || *in.Campaign == 0 {
		in.Campaign, err = s.defaultCampaign()
		if err != nil {
			return nil, err
		}
	}
	assignee := s.uid
	if in.Assignee != nil {
		assignee = in.Assignee.Int64()
	}
	var group int64
	if in.Group != nil {
		group = in.Group.Int64()
	} else {
		err = s.row("SELECT group_id FROM ai_team_group_members WHERE team_id=? AND user_id=? ORDER BY is_primary DESC,group_id LIMIT 1", s.team, assignee).Scan(&group)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	assigned := in.Assignment || assignee != s.uid
	lines, err := s.reporting()
	if err != nil {
		return nil, err
	}
	if assigned {
		if !s.canAssignTo(lines, group, assignee) {
			return nil, denied
		}
	} else if group > 0 && s.role != "owner" && !s.inGroup(assignee, group) {
		return nil, denied
	}
	if !s.reviewerAllowed(lines, group, assignee, in.Reviewer) {
		return nil, invalid("请选择负责人以外的审核人")
	}
	required := assigned
	if in.Requires != nil {
		required = *in.Requires
	}
	autoReviewer := required && (in.Reviewer == nil || *in.Reviewer == 0)
	if autoReviewer {
		reviewer := s.defaultReviewer(lines, assignee)
		in.Reviewer = &reviewer
	}
	status := "active"
	if assigned {
		status = "todo"
	}
	id, err := s.insert(`INSERT INTO ai_work_items(team_id,group_id,campaign_id,created_by,assignee_id,reviewer_id,reviewer_auto,requires_review,title,brief,priority,status,due_at,client_request_id)
 VALUES (?,?,NULLIF(?,0),?,?,NULLIF(?,0),?,?,?,COALESCE(?,''),COALESCE(?,'normal'),?,NULLIF(?,''),?)`,
		s.team, nullID(group), in.Campaign, s.uid, assignee, in.Reviewer, autoReviewer, required, strings.TrimSpace(*in.Title), in.Brief, in.Priority, status, in.Due, in.Request)
	if err != nil {
		return nil, err
	}
	var instance int64
	if in.Instance != nil {
		if instance, err = s.newInstance(id, *in.Instance); err != nil {
			return nil, err
		}
	}
	if in.ImportRun > 0 {
		if assigned {
			return nil, denied
		}
		if err = s.importPersonal(id, instance, in); err != nil {
			return nil, err
		}
	}
	if in.Collaborators != nil {
		if err = s.collaborators(work{id: id, assignee: assignee}, *in.Collaborators); err != nil {
			return nil, err
		}
	}
	kind := "work.created"
	if assigned {
		kind = "work.assigned"
	}
	if err = s.event(id, kind, "", 0, assignee); err != nil {
		return nil, err
	}
	return s.workIdentity(id)
}
func (s *session) workIdentity(id int64) (object, error) {
	return s.one(`SELECT w.id,w.revision,(SELECT MIN(i.id) FROM ai_work_instances i WHERE i.work_id=w.id) instance_id FROM ai_work_items w WHERE w.team_id=? AND w.id=?`, s.team, id)
}
func (s *session) inGroup(uid, group int64) bool {
	var one int
	return s.row("SELECT 1 FROM ai_team_group_members WHERE group_id=? AND team_id=? AND user_id=?", group, s.team, uid).Scan(&one) == nil
}

func (s *session) patchWork(r *http.Request) (any, error) {
	var in workInput
	if err := body(r, &in); err != nil {
		return nil, err
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	if !w.editor {
		return nil, denied
	}
	if in.Revision != w.revision {
		return nil, stale
	}
	autonomous := w.creator == s.uid && w.assignee == s.uid
	if !w.manager && (in.Assignee != nil || in.Group != nil || !autonomous && (in.Due != nil || in.Reviewer != nil || in.Requires != nil || in.Priority != nil)) {
		return nil, denied
	}
	if !w.manager && w.assignee != s.uid && in.Collaborators != nil {
		return nil, denied
	}
	if err = s.validate(in); err != nil {
		return nil, err
	}
	lines, err := s.reporting()
	if err != nil {
		return nil, err
	}
	if w.status == "review" {
		if !w.manager && s.uid != w.assignee || in.Status != "active" {
			return nil, invalid("请先撤回审核再修改")
		}
		if err = s.exec("UPDATE ai_work_reviews SET status='withdrawn' WHERE work_id=? AND status='pending'", w.id); err != nil {
			return nil, err
		}
	}
	if !w.editable() && w.status != "review" && in.Status != "active" && in.Status != "archived" {
		return nil, denied
	}
	if in.Status != "" && !w.manager && w.assignee != s.uid && in.Status != "blocked" && in.Status != "active" {
		return nil, denied
	}
	if (w.status == "archived" || w.status == "done") && !w.manager && s.uid != w.assignee {
		return nil, denied
	}
	kind := "work.updated"
	assignee := w.assignee
	if in.Assignee != nil && in.Assignee.Int64() != w.assignee {
		assignee = in.Assignee.Int64()
		kind = "work.assigned"
		if assignee != s.uid && in.Requires == nil {
			required := true
			in.Requires = &required
		}
		if in.Reviewer == nil {
			// Reassignment starts with the new assignee's reporting line.
			in.Reviewer = new(pubid.ID)
		}
	}
	group := w.group
	if in.Group != nil {
		group = in.Group.Int64()
	}
	if group != w.group || assignee != w.assignee {
		// Check both the source work and the new destination. In particular,
		// access to one report must not authorize a transfer to their peer.
		takeOver := assignee == s.uid && (group == 0 || s.inGroup(assignee, group))
		if !takeOver && !s.canAssignTo(lines, group, assignee) {
			return nil, denied
		}
	}
	if !s.reviewerAllowed(lines, group, assignee, in.Reviewer) {
		return nil, invalid("请选择负责人以外的审核人")
	}
	autoReviewer := w.autoReviewer
	required := w.requires
	if in.Requires != nil {
		required = *in.Requires
	}
	if in.Reviewer != nil || (required != w.requires && (w.reviewer == 0 || w.autoReviewer)) {
		autoReviewer = required && (in.Reviewer == nil || *in.Reviewer == 0)
		if autoReviewer {
			reviewer := s.defaultReviewer(lines, assignee)
			// A full-form edit by another lead must preserve the original
			// assigning lead when this assignee has no reporting line.
			if assignee == w.assignee && w.autoReviewer && lines[assignee] == 0 && w.reviewer != 0 {
				reviewer = pubid.ID(w.reviewer)
			}
			in.Reviewer = &reviewer
		} else if in.Reviewer == nil {
			in.Reviewer = new(pubid.ID)
		}
	}
	if in.Collaborators != nil {
		updated := w
		updated.assignee = assignee
		if err = s.collaborators(updated, *in.Collaborators); err != nil {
			return nil, err
		}
	}
	status := w.status
	var blocker *string
	if in.Status != "" {
		switch in.Status {
		case "active":
			if w.status == "done" || w.status == "archived" {
				kind = "work.reopened"
			}
		case "blocked":
			if !validText(in.Blocker, 500) {
				return nil, invalid("请说明受阻原因")
			}
			kind = "work.blocked"
		case "archived":
			if w.status != "done" {
				return nil, invalid("请先完成工作")
			}
		case "done":
			if w.requires || in.Requires != nil && *in.Requires {
				return nil, invalid("请先提交审核")
			}
			if err = s.readyForDelivery(w); err != nil {
				return nil, err
			}
			kind = "work.completed"
		default:
			return nil, invalid("无效的工作状态")
		}
		status = in.Status
		blocker = &in.Blocker
	}
	if err = s.exec(`UPDATE ai_work_items SET title=COALESCE(?,title),brief=COALESCE(?,brief),priority=COALESCE(?,priority),
 group_id=?,assignee_id=?,reviewer_id=IF(? IS NULL,reviewer_id,NULLIF(?,0)),reviewer_auto=?,campaign_id=IF(? IS NULL,campaign_id,NULLIF(?,0)),
 requires_review=COALESCE(?,requires_review),status=?,blocker=COALESCE(?,blocker),due_notified_at=IF(? IS NULL,due_notified_at,NULL),
 due_at=IF(? IS NULL,due_at,NULLIF(?,'')),revision=revision+1,updated_at=NOW(3),
 completed_at=IF(?='done',NOW(),IF(?='archived',completed_at,NULL)),delivery_id=IF(?='done',head_id,delivery_id)
 WHERE id=? AND team_id=?`, in.Title, in.Brief, in.Priority, nullID(group), assignee, in.Reviewer, in.Reviewer, autoReviewer, in.Campaign, in.Campaign, in.Requires, status, blocker, in.Due, in.Due, in.Due, status, status, status, w.id, s.team); err != nil {
		return nil, err
	}
	recipients := []int64{assignee, w.assignee}
	if kind == "work.blocked" {
		recipients = append(recipients, w.creator, w.reviewer, lines[assignee])
		leads, err := s.list("SELECT user_id FROM ai_team_group_members WHERE team_id=? AND group_id=? AND is_lead=1", s.team, group)
		if err != nil {
			return nil, err
		}
		for _, lead := range leads {
			recipients = append(recipients, pubid.FromAny(lead["user_id"]))
		}
		if len(leads) == 0 {
			recipients = append(recipients, s.owner)
		}
	}
	if err = s.event(w.id, kind, shorten(in.Blocker, 500), 0, recipients...); err != nil {
		return nil, err
	}
	return s.workIdentity(w.id)
}

const summaryColumns = `w.id,w.team_id,w.group_id,w.campaign_id,w.created_by AS creator_id,w.assignee_id,w.reviewer_id,w.reviewer_auto,w.requires_review,w.title,w.brief,w.priority,w.status,w.blocker,w.due_at,w.created_at,w.updated_at,w.completed_at,w.head_id,w.delivery_id,w.revision,
 i.id instance_id,i.app_id,i.app_path,i.label,i.project_id,
 f.id run_id,f.status run_status,f.total,f.done_count,f.failed_count,f.user_id run_user_id,
 (SELECT MAX(d.updated_at) FROM ai_work_instances a JOIN ai_work_drafts d ON d.instance_id=a.id AND d.branch_user=0 WHERE a.work_id=w.id) saved_at,
 (SELECT COUNT(*) FROM ai_work_comments c WHERE c.work_id=w.id AND c.parent_id IS NULL AND c.status<>'resolved') unresolved,
 (SELECT COUNT(*) FROM ai_work_outputs o WHERE o.work_id=w.id AND o.current_id IS NOT NULL) output_count,
 (SELECT COUNT(*) FROM ai_work_outputs o WHERE o.work_id=w.id AND o.current_id IS NOT NULL AND o.decision='approved') approved_count,
 (SELECT v.value_json FROM ai_work_outputs o JOIN ai_work_output_versions v ON v.id=o.current_id WHERE o.work_id=w.id ORDER BY o.id LIMIT 1) preview_json`
const summaryFrom = ` FROM ai_work_items w LEFT JOIN ai_work_instances i ON i.id=(SELECT MIN(x.id) FROM ai_work_instances x WHERE x.work_id=w.id)
 LEFT JOIN ai_flow_runs f ON f.id=w.latest_run_id AND f.team_id=w.team_id `

func (s *session) detail(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	m, err := s.one("SELECT "+summaryColumns+summaryFrom+"WHERE w.id=? AND w.team_id=?", w.id, s.team)
	if err != nil {
		return nil, err
	}
	m["permissions"] = object{"edit": w.editor, "manage": w.manager, "review": s.canReview(w), "propose": s.role != "viewer", "invite": w.manager || s.uid == w.assignee}
	m["instances"], err = s.list("SELECT id,app_id,app_path,label,project_id,template_version FROM ai_work_instances WHERE work_id=? ORDER BY id", w.id)
	if err != nil {
		return nil, err
	}
	m["participants"], err = s.list("SELECT user_id FROM ai_work_participants WHERE work_id=?", w.id)
	if err != nil {
		return nil, err
	}
	m["runs"], err = s.list(`SELECT id,user_id,app_id,title,status,total,done_count,failed_count,created_at,finished_at,parent_run_id,work_version_id FROM ai_flow_runs WHERE team_id=? AND work_id=? ORDER BY id DESC LIMIT 100`, s.team, w.id)
	if err != nil {
		return nil, err
	}
	m["outputs"], err = s.outputs(w.id, nil)
	if err != nil {
		return nil, err
	}
	s.signRecord(m)
	return m, nil
}

func (s *session) filter(r *http.Request) (string, []any, error) {
	q := " WHERE w.team_id=?"
	args := []any{s.team}
	params := r.URL.Query()
	for _, k := range []string{"group_id", "assignee_id", "campaign_id", "reviewer_id"} {
		if params.Get(k) == "" {
			continue
		}
		n := httpx.QueryID(r, k)
		if n <= 0 {
			return "", nil, missing
		}
		q += " AND w." + k + "=?"
		args = append(args, n)
	}
	if scope := params.Get("reports"); scope != "" {
		ids, err := s.reportFilter(r)
		if err != nil {
			return "", nil, err
		}
		if len(ids) == 0 {
			q += " AND 0"
		} else {
			q += " AND w.assignee_id IN (" + placeholders(len(ids)) + ")"
			args = appendIDs(args, ids)
		}
	}
	if params.Get("managed") == "1" && s.role != "owner" {
		q += " AND w.group_id IN (SELECT group_id FROM ai_team_group_members WHERE team_id=? AND user_id=? AND is_lead=1)"
		args = append(args, s.team, s.uid)
	}
	if params.Get("editable") == "1" {
		q += " AND w.status NOT IN ('review','done','archived')"
		if s.role == "viewer" {
			q += " AND 0"
		} else if s.role != "owner" {
			q += " AND (w.assignee_id=? OR EXISTS(SELECT 1 FROM ai_work_participants WHERE work_id=w.id AND user_id=?) OR w.group_id IN (SELECT group_id FROM ai_team_group_members WHERE team_id=? AND user_id=? AND is_lead=1)"
			args = append(args, s.uid, s.uid, s.team, s.uid)
			lines, err := s.reporting()
			if err != nil {
				return "", nil, err
			}
			if ids := lines.reports(s.uid, false); len(ids) > 0 {
				q += " OR w.assignee_id IN (" + placeholders(len(ids)) + ")"
				args = appendIDs(args, ids)
			}
			q += ")"
		}
	}
	if params.Get("mine") == "1" {
		q += " AND (w.assignee_id=? OR EXISTS (SELECT 1 FROM ai_work_participants WHERE work_id=w.id AND user_id=?))"
		args = append(args, s.uid, s.uid)
	}
	if val := params.Get("status"); val != "" {
		q += " AND w.status=?"
		args = append(args, val)
	}
	if val := params.Get("app_id"); val != "" {
		q += " AND EXISTS (SELECT 1 FROM ai_work_instances k WHERE k.work_id=w.id AND k.app_id=?)"
		args = append(args, val)
	}
	if val := params.Get("project_id"); val != "" {
		project := httpx.QueryID(r, "project_id")
		var one int
		if err := s.row("SELECT 1 FROM ai_projects WHERE id=? AND user_id=? AND team_id=? AND deleted_at IS NULL", project, s.owner, s.team).Scan(&one); err != nil {
			return "", nil, err
		}
		q += " AND EXISTS (SELECT 1 FROM ai_work_instances k WHERE k.work_id=w.id AND k.project_id=?)"
		args = append(args, project)
	}
	if val := params.Get("q"); val != "" {
		q += " AND (w.title LIKE ? OR w.brief LIKE ?)"
		args = append(args, "%"+val+"%", "%"+val+"%")
	}
	if params.Get("due") == "1" {
		q += " AND w.status NOT IN ('archived','done') AND w.due_at<=DATE_ADD(NOW(),INTERVAL 1 DAY)"
	}
	if params.Get("completed_today") == "1" {
		q += " AND w.completed_at>=CURDATE()"
	}
	if params.Get("attention") == "1" {
		q += " AND (w.status='blocked' OR w.latest_run_id IN (SELECT id FROM ai_flow_runs WHERE team_id=? AND (failed_count>0 OR status IN ('failed','budget','interrupted'))))"
		args = append(args, s.team)
	}
	return q, args, nil
}
func page(r *http.Request) (int, int) {
	limit := httpx.QueryInt(r, "limit", 40)
	if limit < 1 || limit > 100 {
		limit = 40
	}
	offset := httpx.QueryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}
func (s *session) works(r *http.Request) (any, error) {
	q, args, err := s.filter(r)
	if err != nil {
		return nil, err
	}
	var count int
	if err = s.row("SELECT COUNT(*) FROM ai_work_items w"+q, args...).Scan(&count); err != nil {
		return nil, err
	}
	limit, off := page(r)
	items, err := s.list("SELECT "+summaryColumns+summaryFrom+q+" ORDER BY w.updated_at DESC,w.id DESC LIMIT ? OFFSET ?", append(args, limit, off)...)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		s.signRecord(item)
	}
	return object{"total": count, "items": items}, nil
}
func (s *session) dashboard(r *http.Request) (any, error) {
	q, args, err := s.filter(r)
	if err != nil {
		return nil, err
	}
	return s.one(`SELECT COUNT(*) total, COUNT(IF(status='active',1,NULL)) active,COUNT(IF(status='todo',1,NULL)) todo,
 COUNT(IF(status='review',1,NULL)) review,COUNT(IF(status='blocked',1,NULL)) blocked,
 COUNT(IF(status='changes',1,NULL)) changes,COUNT(IF(completed_at>=CURDATE(),1,NULL)) completed_today,
 COUNT(IF(status NOT IN ('archived','done') AND due_at<=DATE_ADD(NOW(),INTERVAL 1 DAY),1,NULL)) due
 FROM ai_work_items w`+q, args...)
}
