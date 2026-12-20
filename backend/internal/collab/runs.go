package collab

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/flowrun"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// PrepareRun authorizes the selected workspace before quoting. Role and revision
// are rechecked inside the flow insert transaction, before any credit reservation.
func (a *Service) PrepareRun(r *http.Request, req *flowrun.CreateRequest) (int64, error) {
	if req.TargetVersionID > 0 && req.TargetOutputID == 0 {
		return 0, missing
	}
	if req.WorkID == 0 {
		if r.Header.Get("X-Workspace-ID") != "" && !req.DryRun && req.ProjectID == 0 && !a.request(r).homeWorkspace() {
			return 0, invalid("请在团队工作中提交生成")
		}
		if req.TargetOutputID > 0 || req.InstanceID > 0 || req.ParentRunID > 0 || req.Proposal {
			return 0, missing
		}
		if !req.DryRun && req.ProjectID == 0 {
			s := a.request(r)
			req.LinkWork = func(tx *sql.Tx, run int64, _ int) error {
				_, err := tx.ExecContext(s.ctx, "INSERT INTO ai_enterprise_runs(run_id,enterprise_id) SELECT ?,enterprise_id FROM ai_enterprise_accounts WHERE user_id=? AND enterprise_id IS NOT NULL AND removed_at IS NULL AND (?=0 OR home_team_id=?) ORDER BY enterprise_id LIMIT 1", run, s.uid, s.team, s.team)
				return err
			}
		}
		if parent, ok := req.Meta["confirmedFrom"].(string); ok && parent != "" {
			var one int
			if a.DB.QueryRowContext(r.Context(), "SELECT 1 FROM ai_flow_runs WHERE id=? AND team_id IS NULL", pubid.FromAny(parent)).Scan(&one) != nil {
				return 0, missing
			}
		}
		return 0, nil
	}
	s := a.request(r)
	if err := s.authenticate(); err != nil {
		return 0, err
	}
	if !req.DryRun && !requestKey.MatchString(req.ClientRequestID) {
		return 0, invalid("缺少生成请求标识")
	}
	if !req.DryRun {
		if id, err := a.ExistingRun(r, req); err != nil || id > 0 {
			return id, err
		}
	}
	if strings.HasPrefix(req.AppID, "talent:") || strings.HasPrefix(req.AppID, "tpl:shared_") {
		return 0, invalid("私人授权应用无法直接用于团队工作")
	}
	if _, _, err := s.validateRun(req); err != nil {
		return 0, err
	}
	// Decode a copy so nested graph args, overrides and form metadata follow
	// exactly the same reference rules as input bindings.
	var data object
	encodedReq, err := json.Marshal(req)
	if err != nil {
		return 0, err
	}
	if err = json.Unmarshal(encodedReq, &data); err != nil {
		return 0, err
	}
	files := map[string]fileInfo{}
	granted := map[string]string{}
	_, err = visit(data, func(raw string) (string, error) {
		if !strings.HasPrefix(raw, refPrefix) && !strings.HasPrefix(raw, "/storage/") && !storage.IsImageCDN(raw) {
			return raw, nil
		}
		if f, ok := files[raw]; ok {
			return f.url, nil
		}
		f, err := s.findFile(raw)
		if err != nil {
			return "", err
		}
		if f.id != 0 {
			granted[f.url] = f.kind
		}
		files[raw] = f
		return f.url, nil
	})
	if err != nil {
		return 0, err
	}
	var resolved flowrun.CreateRequest
	if err = json.Unmarshal([]byte(encoded(data)), &resolved); err != nil {
		return 0, err
	}
	resolved.TargetRow, resolved.TargetValue = req.TargetRow, req.TargetValue
	resolved.ConfirmationOwner = req.ConfirmationOwner
	*req = resolved
	req.WorkAssets = granted
	req.LinkWork = func(tx *sql.Tx, run int64, count int) error {
		s.db = tx
		s.write = true
		if err := s.authenticate(); err != nil {
			return err
		}
		w, branch, err := s.validateRun(req)
		if err != nil {
			return err
		}
		d, err := s.readDraft(w, draftKey{instance: req.InstanceID.Int64(), branch: branch, target: req.TargetVersionID.Int64()})
		if err != nil {
			return err
		}
		if d.Revision != req.DraftRevision {
			return stale
		}
		for raw := range files {
			f, err := s.findFile(raw)
			if err != nil {
				return err
			}
			if _, err = s.registerFile(w.id, f, ""); err != nil {
				return err
			}
		}
		base := w.head
		kind := "submitted"
		if req.Proposal {
			base = d.BaseHead.Int64()
			kind = "proposal_run"
		}
		m, err := s.snapshot(w.id, base)
		if err != nil {
			return err
		}
		vid, err := s.record(w.id, req.InstanceID.Int64(), base, 0, run, kind, req.Title, d.Data, m)
		if err != nil {
			return err
		}
		if err = s.exec(`UPDATE ai_flow_runs SET team_id=?,work_id=?,work_version_id=?,parent_run_id=?,client_request_id=?,target_output_id=? WHERE id=? AND user_id=?`,
			s.team, w.id, vid, nullID(req.ParentRunID.Int64()), req.ClientRequestID, nullID(req.TargetOutputID.Int64()), run, s.uid); err != nil {
			return err
		}
		if !req.Proposal {
			if err = s.exec("UPDATE ai_work_items SET latest_run_id=?,status=IF(status='todo','active',status),updated_at=NOW(3) WHERE id=?", run, w.id); err != nil {
				return err
			}
		}
		return s.event(w.id, "run.created", req.Title, run, w.assignee)
	}
	return 0, nil
}
func (s *session) validateRun(req *flowrun.CreateRequest) (work, int64, error) {
	w, err := s.work(req.WorkID.Int64())
	if err != nil {
		return w, 0, err
	}
	branch, err := s.branch(w, req.Proposal)
	if err != nil {
		return w, 0, err
	}
	var app string
	var project int64
	if err = s.row("SELECT app_id,COALESCE(project_id,0) FROM ai_work_instances WHERE work_id=? AND id=?", w.id, req.InstanceID).Scan(&app, &project); err != nil {
		return w, 0, err
	}
	if req.ProjectID > 0 && project != req.ProjectID.Int64() {
		return w, 0, denied
	}
	if project != 0 && req.ProjectID.Int64() != project {
		return w, 0, denied
	}
	if app != req.AppID && project == 0 {
		auxiliary := map[string]string{"visual-inspection": "analyze_image", "stitch": "stitch_images", "slice": "slice_image"}[req.AppID]
		if !strings.HasPrefix(app, "market:") || auxiliary == "" || req.TargetOutputID > 0 || len(req.Graph.Nodes) != 1 || req.Graph.Nodes[0].Tool != auxiliary {
			return w, 0, invalid("应用与工作实例不匹配")
		}
	}
	if req.ParentRunID > 0 {
		var one int
		if s.row(`SELECT 1 FROM ai_flow_runs f JOIN ai_work_versions v ON v.id=f.work_version_id WHERE f.team_id=? AND f.work_id=? AND f.id=? AND v.instance_id=?`,
			s.team, w.id, req.ParentRunID, req.InstanceID).Scan(&one) != nil {
			return w, 0, missing
		}
	}
	if parent, ok := req.Meta["confirmedFrom"].(string); ok && parent != "" {
		var owner int64
		var proposal bool
		var status string
		// Only editors of the same instance may continue a shared copy plan.
		// An independent proposal cannot consume a plan on the main branch.
		if err := s.row(`SELECT f.user_id,v.kind='proposal_run',f.status FROM ai_flow_runs f JOIN ai_work_versions v ON v.id=f.work_version_id AND v.work_id=f.work_id
 WHERE f.id=? AND f.team_id=? AND f.work_id=? AND f.app_id=? AND v.instance_id=?`, pubid.FromAny(parent), s.team, w.id, req.AppID, req.InstanceID).Scan(&owner, &proposal, &status); err != nil {
			return w, 0, err
		}
		if proposal != req.Proposal || proposal && owner != s.uid {
			return w, 0, denied
		}
		if !s.write && status != "awaiting_copy" {
			return w, 0, stale
		}
		req.ConfirmationOwner = owner
		if req.ParentRunID == 0 && req.TargetOutputID == 0 {
			req.ParentRunID = pubid.ID(pubid.FromAny(parent))
		}
	}
	if req.TargetOutputID > 0 {
		var parent, current int64
		var slot string
		if s.row(`SELECT COALESCE(v.run_id,0),o.slot,v.id FROM ai_work_outputs o JOIN ai_work_output_versions v ON v.id=o.current_id
  WHERE o.work_id=? AND o.instance_id=? AND o.id=?`, w.id, req.InstanceID, req.TargetOutputID).Scan(&parent, &slot, &current) != nil {
			return w, 0, missing
		}
		if _, err := fmt.Sscanf(slot, "%d:%d", &req.TargetRow, &req.TargetValue); err != nil {
			return w, 0, invalid("该结果请从原应用重新生成")
		}
		if req.ParentRunID.Int64() != parent || req.TargetVersionID > 0 && req.TargetVersionID.Int64() != current {
			return w, 0, stale
		}
	}
	return w, branch, nil
}
func (a *Service) ExistingRun(r *http.Request, req *flowrun.CreateRequest) (int64, error) {
	s := a.request(r)
	if req.WorkID == 0 || req.ClientRequestID == "" {
		return 0, nil
	}
	if err := s.authenticate(); err != nil {
		return 0, err
	}
	var id, wid int64
	err := s.row("SELECT id,work_id FROM ai_flow_runs WHERE user_id=? AND team_id=? AND client_request_id=?", s.uid, s.team, req.ClientRequestID).Scan(&id, &wid)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if wid != req.WorkID.Int64() {
		return 0, stale
	}
	return id, nil
}

type RunAccess struct {
	Owner, Team, Work, Instance, Version, Parent, Target int64
}

func (a *Service) Access(r *http.Request, id int64, action string) (RunAccess, error) {
	var x RunAccess
	s := a.request(r)
	if err := s.row(`SELECT f.user_id,COALESCE(f.team_id,0),COALESCE(f.work_id,0),COALESCE(v.instance_id,0),COALESCE(f.work_version_id,0),
 COALESCE(f.parent_run_id,0),COALESCE(f.target_output_id,0)
 FROM ai_flow_runs f LEFT JOIN ai_work_versions v ON v.id=f.work_version_id AND v.work_id=f.work_id WHERE f.id=?`, id).
		Scan(&x.Owner, &x.Team, &x.Work, &x.Instance, &x.Version, &x.Parent, &x.Target); err != nil {
		return x, err
	}
	if x.Team == 0 {
		if x.Owner != s.uid {
			return x, missing
		}
		// Existing canvas-only exports still belong to their originator.
		// A team header cannot confer access to another person's project jobs.
		if r.Header.Get("X-Workspace-ID") != "" {
			var one int
			if s.authenticate() != nil || !s.homeWorkspace() && s.row(`SELECT 1 FROM ai_flow_runs f JOIN ai_projects p ON p.id=f.project_id
        WHERE f.id=? AND p.team_id=? AND p.user_id=? AND p.deleted_at IS NULL`, id, s.team, s.uid).Scan(&one) != nil {
				return x, missing
			}
		}
		return x, nil
	}
	if x.Team != s.team || s.authenticate() != nil {
		return x, missing
	}
	w, err := s.work(x.Work)
	if err != nil {
		return x, err
	}
	switch action {
	case "read":
		return x, nil
	case "cancel", "download":
		if x.Owner == s.uid {
			return x, nil
		}
	case "resume":
		var previous bool
		if err := s.row("SELECT EXISTS(SELECT 1 FROM ai_work_output_versions WHERE run_id=?)", id).Scan(&previous); err != nil {
			return x, err
		}
		if previous {
			return x, invalid("已保留部分结果，请新建版本重做")
		}
		if x.Owner == s.uid && w.editable() && s.role != "viewer" {
			var proposal bool
			if s.row("SELECT kind='proposal_run' FROM ai_work_versions WHERE id=?", x.Version).Scan(&proposal) == nil && (proposal || w.editor) {
				return x, nil
			}
		}
	case "replace":
		return x, invalid("团队结果请通过工作详情重做或审核，以保留历史版本")
	}
	return x, denied
}

// Only the completed final video can describe the shared edit. Rebuild its
// report from the persisted step, never from submitted metadata or graph args.
func redactStepResult(run, step object) {
	result, _ := step["result"].(object)
	delete(step, "result")
	if run["app_id"] != "viral-video" || step["status"] != "done" ||
		(step["tool"] != "concat_video" && step["tool"] != "generate_video") {
		return
	}
	graph, _ := run["graph"].(object)
	outputs, _ := graph["outputs"].(object)
	ref, _ := step["ref"].(string)
	if ref == "" || outputs["final"] != "node:"+ref {
		return
	}
	report, _ := result["auto_alignment"].(object)
	status, _ := report["status"].(string)
	switch status {
	case "aligned", "partial", "matched", "fallback", "manual":
	default:
		return
	}
	safe := object{"status": status}
	for _, key := range []string{"cuts", "beats"} {
		n, ok := report[key].(float64) // PublicRun decoded the payload with json.Unmarshal.
		if !ok || n < 0 || n > math.MaxInt32 || math.Trunc(n) != n {
			return
		}
		safe[key] = int(n)
	}
	for _, key := range []string{"opposite", "wind_missing"} {
		if flag, ok := report[key].(bool); ok {
			safe[key] = flag
		}
	}
	step["result"] = object{"auto_alignment": safe}
}

// Strip transient provider links and engine internals from shared run data.
// Reference media only by files registered for this work.
func (a *Service) PublicRun(r *http.Request, x RunAccess, raw object) (object, error) {
	s := a.request(r)
	m := object{}
	if err := json.Unmarshal([]byte(encoded(raw)), &m); err != nil {
		return nil, err
	}
	m["work_id"] = pubid.Of(x.Work)
	m["instance_id"] = pubid.Of(x.Instance)
	m["work_version_id"] = pubid.Of(x.Version)
	m["parent_run_id"] = pubid.Of(x.Parent)
	m["target_output_id"] = pubid.Of(x.Target)
	m["own_run"] = x.Owner == s.uid
	if m["status"] == "awaiting_confirmation" {
		if err := s.authenticate(); err != nil {
			return nil, err
		}
		w, err := s.work(x.Work)
		if err != nil {
			return nil, err
		}
		var proposal bool
		if err = s.row("SELECT kind='proposal_run' FROM ai_work_versions WHERE work_id=? AND id=?", x.Work, x.Version).Scan(&proposal); err != nil {
			return nil, err
		}
		m["proposal"] = proposal
		m["can_confirm"] = w.editable() && s.role != "viewer" && (proposal && x.Owner == s.uid || !proposal && w.editor)
	}
	m["user_id"] = pubid.Of(x.Owner)
	other := x.Owner != s.uid
	if other {
		for _, k := range []string{"credits", "cost_usd", "estimate_usd", "max_cost_usd", "queue_position", "error"} {
			delete(m, k)
		}
	}
	if items, ok := m["items"].([]any); ok {
		for _, v := range items {
			item, _ := v.(object)
			if other {
				delete(item, "cost_usd")
				delete(item, "error")
				delete(item, "qa")
			}
			steps, _ := item["steps"].([]any)
			for _, v := range steps {
				step, _ := v.(object)
				redactStepResult(m, step)
				if other {
					delete(step, "cost_usd")
					delete(step, "error")
				}
			}
		}
	}
	refs, err := s.workFiles(x.Work)
	if err != nil {
		return nil, err
	}
	signed := map[string]string{}
	_, err = visit(m, func(raw string) (string, error) {
		if id := refs[raw]; id > 0 {
			if signed[raw] == "" {
				signed[raw] = s.signed(id)
			}
			return signed[raw], nil
		}
		if strings.HasPrefix(raw, "/storage/") || storage.IsImageCDN(raw) || strings.HasPrefix(raw, "https://") || strings.HasPrefix(raw, "http://") {
			return "", nil
		}
		return raw, nil
	})
	if other && err == nil {
		err = sharedForm(m, "")
	}
	return m, err
}

// Sync retries committed jobs after restarts, including jobs completed by
// another backend process. The work lock and work_synced_at make it idempotent.
func (a *Service) Sync(ctx context.Context) {
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	due := time.NewTicker(time.Minute)
	defer due.Stop()
	// Advance past disabled workspaces and individual jobs that keep failing.
	// Wrap at the end of the scan to retry them without starving newer work.
	var runCursor, dueCursor int64
	for {
		runCursor = a.syncRuns(ctx, runCursor)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-due.C:
			dueCursor = a.dueSoon(ctx, dueCursor)
		}
	}
}
func (a *Service) syncRuns(ctx context.Context, after int64) int64 {
	const batch = 64
	rows, err := a.DB.QueryContext(ctx, `SELECT id,team_id,work_id,user_id FROM ai_flow_runs WHERE id>? AND work_synced_at IS NULL AND status IN ('done','failed','cancelled','budget','interrupted') AND team_id IS NOT NULL ORDER BY id LIMIT ?`, after, batch)
	if err != nil {
		return after
	}
	type job struct{ id, team, work, uid int64 }
	jobs := []job{}
	for rows.Next() {
		var j job
		if rows.Scan(&j.id, &j.team, &j.work, &j.uid) == nil {
			jobs = append(jobs, j)
		}
	}
	rows.Close()
	for _, j := range jobs {
		if !Enabled(a.Config, j.team) {
			continue
		}
		if err = a.complete(ctx, j.id, j.team, j.work, j.uid); err != nil && !errors.Is(err, context.Canceled) {
			log.Printf("[collab] run %d: %v", j.id, err)
		}
	}
	if len(jobs) == batch {
		return jobs[batch-1].id
	}
	return 0
}
func (a *Service) complete(ctx context.Context, run, team, wid, uid int64) error {
	tx, err := a.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	s := &session{Service: a, db: tx, ctx: ctx, uid: uid, team: team, write: true}
	// A departed submitter can no longer change the main version.
	authErr := s.authenticate()
	if authErr != nil && !errors.Is(authErr, missing) {
		return authErr
	}
	authorized := authErr == nil
	w, err := s.work(wid)
	if err != nil {
		return err
	}
	var id, instance, parent, target int64
	var status, kind, app string
	var raw, meta []byte
	err = s.row(`SELECT v.id,v.instance_id,COALESCE(v.parent_id,0),COALESCE(f.target_output_id,0),f.status,v.kind,v.draft_json,f.meta_json,f.app_id
 FROM ai_flow_runs f JOIN ai_work_versions v ON v.id=f.work_version_id AND v.work_id=f.work_id
 WHERE f.id=? AND f.team_id=? AND f.work_id=? AND f.user_id=? AND f.work_synced_at IS NULL AND f.status IN ('done','failed','cancelled','budget','interrupted') FOR UPDATE`,
		run, team, wid, uid).Scan(&id, &instance, &parent, &target, &status, &kind, &raw, &meta, &app)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	m, err := s.snapshot(wid, id)
	if err != nil {
		return err
	}
	var data object
	if err = json.Unmarshal(raw, &data); err != nil {
		return err
	}
	changes := manifest{}
	if status == "done" || status == "failed" {
		changes, err = s.materialize(wid, instance, run, run, target, meta, app)
		if err != nil {
			return err
		}
	}
	if len(changes) > 0 {
		canPromote := authorized && w.editor && w.editable() && kind != "proposal_run"
		current := m
		if canPromote && w.head != parent {
			current, err = s.snapshot(wid, w.head)
			if err != nil {
				return err
			}
		}
		m, disjoint := mergeResults(m, current, changes)
		direct := canPromote && disjoint
		if direct {
			parent = w.head
		}
		kind = "proposal"
		if direct {
			kind = "generated"
		}
		vid, err := s.record(wid, instance, parent, id, run, kind, "", data, m)
		if err != nil {
			return err
		}
		if direct {
			if err = s.promote(w, vid, m); err != nil {
				return err
			}
		}
		if err = s.event(wid, "version."+kind, "", vid, w.assignee); err != nil {
			return err
		}
	}
	if err = s.exec("UPDATE ai_flow_runs SET work_synced_at=NOW() WHERE id=?", run); err != nil {
		return err
	}
	if err = s.event(wid, "run."+status, "", run, w.assignee, w.reviewer); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.signal()
	return nil
}

func (a *Service) SyncOne(ctx context.Context, run int64, x RunAccess, status string) error {
	if x.Team == 0 || status == "running" || status == "queued" || status == "awaiting_copy" {
		return nil
	}
	var pending bool
	if err := a.DB.QueryRowContext(ctx, "SELECT work_synced_at IS NULL FROM ai_flow_runs WHERE id=?", run).Scan(&pending); err != nil {
		return err
	}
	if pending {
		return a.complete(ctx, run, x.Team, x.Work, x.Owner)
	}
	return nil
}
func (a *Service) ValidateScope(r *http.Request) (int64, error) {
	if r.Header.Get("X-Workspace-ID") == "" {
		return 0, nil
	}
	s := a.request(r)
	return s.team, s.authenticate()
}
func IsAPIError(err error) bool { var target *apiError; return errors.As(err, &target) }
