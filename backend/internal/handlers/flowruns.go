package handlers

import (
	"archive/zip"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"creator-backend/internal/collab"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// Clients poll GET /api/flow-runs/{id} every two seconds for app and talent jobs.

func (a *App) flowsReady(w http.ResponseWriter) bool {
	if a.Flows == nil {
		httpx.Error(w, "flow_runs_unavailable", http.StatusServiceUnavailable)
		return false
	}
	return true
}

func (a *App) flowErr(w http.ResponseWriter, err error) {
	if creditErr(w, err, nil) {
		return
	}
	if errors.Is(err, flowrun.ErrNotFound) {
		httpx.Error(w, "not_found", http.StatusNotFound)
		return
	}
	httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
}

// CreateFlowRun handles POST /api/flow-runs. A dry run returns only the estimate.
func (a *App) CreateFlowRun(w http.ResponseWriter, r *http.Request) {
	if !a.flowsReady(w) {
		return
	}
	var req flowrun.CreateRequest
	if err := httpx.ReadJSON(r, &req); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	allow := a.RDB.AllowAIRateLimit
	if req.DryRun {
		allow = a.RDB.AllowEstimateRateLimit
	}
	if code, wait := allow(r.Context(), httpx.UserID(r), a.Cfg.AIRateLimitMin, a.Cfg.AIRateLimitHour); code != "" {
		w.Header().Set("Retry-After", strconv.Itoa(wait))
		httpx.Error(w, code, http.StatusTooManyRequests, map[string]any{"retry_after": wait})
		return
	}
	if key, shared := strings.CutPrefix(req.AppID, "tpl:shared_"); shared {
		var one int
		if a.DB.QueryRowContext(r.Context(), "SELECT 1"+accessJoin+"WHERE a.recipient_id=? AND a.id=?", httpx.UserID(r), pubid.FromAny(key)).Scan(&one) != nil {
			httpx.Error(w, "分享已撤销", 403)
			return
		}
	}
	if req.ProjectID > 0 && a.DB != nil && !a.ownsProject(r, req.ProjectID.Int64(), httpx.UserID(r)) {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}
	work := a.WorkService()
	replay := func(id int64) {
		httpx.OK(w, map[string]any{"id": pubid.Of(id), "replayed": true, "estimate": flowrun.Estimate{}, "queue_position": a.Flows.QueuePosition(r.Context(), httpx.UserID(r), id)})
	}
	if existing, err := work.PrepareRun(r, &req); err != nil {
		collab.WriteError(w, err)
		return
	} else if existing > 0 {
		replay(existing)
		return
	}
	id, est, err := a.Flows.Create(r.Context(), httpx.UserID(r), &req)
	if err != nil {
		if collab.IsAPIError(err) {
			collab.WriteError(w, err)
			return
		}
		if creditErr(w, err, map[string]any{"estimate": est}) {
			return
		}
		if req.WorkID != 0 && !req.DryRun {
			if existing, lookup := work.ExistingRun(r, &req); lookup == nil && existing > 0 {
				replay(existing)
				return
			}
		}
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity, map[string]any{"estimate": est})
		return
	}
	if req.DryRun {
		httpx.OK(w, map[string]any{"estimate": est})
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "estimate": est, "queue_position": a.Flows.QueuePosition(r.Context(), httpx.UserID(r), id)}, http.StatusCreated)
}

// Keep the stored state within ai_flow_runs.status VARCHAR(20).
func publicRunStatus(status string) string {
	if status == "awaiting_copy" {
		return "awaiting_confirmation"
	}
	return status
}

// Project only the review label. The unique (run_id, item_index) lookup
// applies only to completed, single-item C44 runs. Never include qa_json
// or a confirmation credential in the task list.
const viralReviewStateSQL = `CASE WHEN app_id='viral-video' AND status='done' AND total=1 THEN (
	SELECT CASE
		WHEN ai_flow_runs.work_id IS NULL
			AND JSON_TYPE(JSON_EXTRACT(i.qa_json,'$.viral_preview.token'))='STRING'
			AND TRIM(JSON_UNQUOTE(JSON_EXTRACT(i.qa_json,'$.viral_preview.token'))) <> ''
			AND (i.final_json IS NULL OR JSON_TYPE(i.final_json)='NULL'
				OR (JSON_TYPE(i.final_json)='ARRAY' AND JSON_LENGTH(i.final_json)=0))
			THEN 'first_take'
		WHEN JSON_UNQUOTE(JSON_EXTRACT(i.final_json,'$[0].kind'))='video'
			AND JSON_TYPE(JSON_EXTRACT(i.final_json,'$[0].url'))='STRING'
			AND TRIM(JSON_UNQUOTE(JSON_EXTRACT(i.final_json,'$[0].url'))) <> ''
			THEN 'attention'
		END
	FROM ai_flow_run_items i WHERE i.run_id=ai_flow_runs.id AND i.item_index=0 AND i.status='needs_review'
) END`

// ListFlowRuns: GET /api/flow-runs?app_id=&limit=&before=
// Keep the form snapshot in the run detail, off the task center polling path.
func listRunMeta(app string, raw []byte) any {
	if strings.HasPrefix(app, "market:") {
		var info map[string]any
		if json.Unmarshal(raw, &info) == nil {
			if fields, ok := info["input"].(map[string]any); ok {
				for _, key := range []string{"aspectRatio", "resolution"} {
					if v, ok := fields[key].(string); ok && len(v) <= 16 {
						info[key] = v
					}
				}
			}
			delete(info, "input")
			return info
		}
	}
	return flowrun.PublicJSON(raw)
}

func (a *App) ListFlowRuns(w http.ResponseWriter, r *http.Request) {
	if !a.flowsReady(w) {
		return
	}
	uid := httpx.UserID(r)
	limit := httpx.QueryInt(r, "limit", 20)
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	team, scopeErr := a.WorkService().ValidateScope(r)
	if scopeErr != nil {
		collab.WriteError(w, scopeErr)
		return
	}
	q := `SELECT id, app_id, title, status, total, done_count, failed_count, cost_usd, estimate_usd, max_cost_usd, meta_json, created_at, finished_at, error,work_id,project_id,
		CASE WHEN app_id='viral-video' AND team_id IS NULL THEN JSON_UNQUOTE(JSON_EXTRACT(inputs_json,'$.product[0].url')) END, ` + viralReviewStateSQL + `
		FROM ai_flow_runs WHERE user_id=?`
	args := []any{uid}
	if team == 0 {
		q += " AND team_id IS NULL"
	} else {
		q += " AND (team_id=? OR (team_id IS NULL AND EXISTS(SELECT 1 FROM ai_enterprise_accounts WHERE user_id=? AND home_team_id=? AND removed_at IS NULL)))"
		args = append(args, team, uid, team)
	}
	if before := httpx.QueryID(r, "before"); before > 0 {
		q += " AND id < ?"
		args = append(args, before)
	}
	if app := r.URL.Query().Get("app_id"); app != "" {
		q += ` AND app_id=?`
		args = append(args, flowrun.InternalAppID(app)) // Resolve talent:<public ID> to an internal reference such as talent:17.
	}
	rows, err := a.DB.QueryContext(r.Context(), q+` ORDER BY id DESC LIMIT `+strconv.Itoa(limit), args...)
	if err != nil {
		httpx.Error(w, "db_error", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	var keys []string // The ledger's ref_key contains the internal run ID.
	var ids []int64
	hasQueued := false
	for rows.Next() {
		var id int64
		var app, title, status string
		var total, done, failed int
		var cost, est, maxCost float64
		var meta []byte
		var created string
		var finished, errText sql.NullString
		var workID, projectID sql.NullInt64
		var product, viralState sql.NullString
		if rows.Scan(&id, &app, &title, &status, &total, &done, &failed, &cost, &est, &maxCost, &meta, &created, &finished, &errText, &workID, &projectID, &product, &viralState) != nil {
			continue
		}
		out = append(out, map[string]any{
			"id": pubid.Of(id), "app_id": flowrun.PublicAppID(app), "title": title, "status": publicRunStatus(status), "total": total, "done_count": done, "failed_count": failed,
			"cost_usd": cost, "estimate_usd": est, "max_cost_usd": maxCost, "meta": listRunMeta(app, meta), "created_at": created, "finished_at": nullStr(finished),
			"error": nullStr(errText), "work_id": pubid.OfNull(workID),
		})
		row := out[len(out)-1]
		if viralState.Valid {
			row["viral_review_state"] = viralState.String
		}
		if projectID.Valid && !workID.Valid {
			row["project_id"] = pubid.Of(projectID.Int64)
		}
		// The input is a list thumbnail only. Never expose it as a generated result.
		if team == 0 && product.Valid && (storage.IsImageCDN(product.String) || strings.HasPrefix(product.String, "/storage/uploads/") || strings.HasPrefix(product.String, "/storage/generated/")) {
			row["input_cover"] = product.String
		}
		hasQueued = hasQueued || status == "queued"
		ids = append(ids, id)
		keys = append(keys, strconv.FormatInt(id, 10))
	}
	if rows.Err() != nil {
		httpx.Error(w, "db_error", http.StatusInternalServerError)
		return
	}
	// Exhaust the cursor before any follow-up query, even with one pooled connection.
	var previews map[int64][]string
	if team == 0 {
		previews = a.flowPreviews(r, ids)
	}
	var positions map[int64]int
	if hasQueued {
		positions = a.Flows.QueuePositions(r.Context(), uid)
	}
	totals := a.Billing.RefTotals(r.Context(), uid, "flow_run", keys)
	for i, m := range out {
		if team != 0 && m["work_id"] != nil {
			m["meta"] = nil
		}
		m["credits"] = totals[keys[i]]
		m["preview"] = previews[ids[i]]
		if len(previews[ids[i]]) > 0 {
			delete(m, "input_cover")
		}
		if m["status"] == "queued" {
			m["queue_position"] = positions[ids[i]]
		}
	}
	httpx.OK(w, out)
}

func (a *App) flowPreviews(r *http.Request, ids []int64) map[int64][]string {
	if len(ids) == 0 {
		return nil
	}
	// Use the (run_id, item_index) index and keep the four-item limit per run.
	const part = `(SELECT run_id, item_index, final_json FROM ai_flow_run_items WHERE run_id=? AND final_json IS NOT NULL ORDER BY item_index LIMIT 4)`
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	query := part
	if len(ids) > 1 {
		query = strings.Repeat(part+" UNION ALL ", len(ids)-1) + part + " ORDER BY run_id, item_index"
	}
	rows, err := a.DB.QueryContext(r.Context(), query, args...)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := map[int64][]string{}
	for rows.Next() {
		var runID int64
		var idx int
		var b []byte
		var vals []flowrun.Value
		if rows.Scan(&runID, &idx, &b) == nil && json.Unmarshal(b, &vals) == nil && len(vals) > 0 {
			preview := vals[0].URL
			if vals[0].Kind == "video" {
				preview = vals[0].Poster
			}
			if preview != "" {
				out[runID] = append(out[runID], a.Storage.SignPrivateURL(preview))
			}
		}
	}
	return out
}

// GetFlowRun: GET /api/flow-runs/{id} — run + items + current steps + live progress.
func (a *App) GetFlowRun(w http.ResponseWriter, r *http.Request) {
	if !a.flowsReady(w) {
		return
	}
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	work := a.WorkService()
	access, accessErr := work.Access(r, id, "read")
	if accessErr != nil {
		collab.WriteError(w, accessErr)
		return
	}
	var app, title, status string
	var total, done, failed int
	var cost, est, maxCost float64
	var graphJSON, inputsJSON, meta []byte
	var errText, started, finished, viralState sql.NullString
	var created string
	err := a.DB.QueryRowContext(r.Context(), `SELECT app_id, title, status, total, done_count, failed_count, cost_usd, estimate_usd, max_cost_usd,
		graph_json, inputs_json, meta_json, error, created_at, started_at, finished_at, `+viralReviewStateSQL+` FROM ai_flow_runs WHERE id=? AND user_id=?`, id, access.Owner).
		Scan(&app, &title, &status, &total, &done, &failed, &cost, &est, &maxCost, &graphJSON, &inputsJSON, &meta, &errText, &created, &started, &finished, &viralState)
	if err != nil {
		httpx.Error(w, "not_found", http.StatusNotFound)
		return
	}
	if err = work.SyncOne(r.Context(), id, access, status); err != nil {
		collab.WriteError(w, err)
		return
	}
	var g flowrun.Graph
	_ = json.Unmarshal(graphJSON, &g)
	nodes := make([]map[string]any, 0, len(g.Nodes))
	for _, n := range g.Nodes {
		flowrun.PublicTalentIDs(n.Args) // Convert node talent_id values to public IDs. g and nodes share a map.
		node := map[string]any{"ref": n.Ref, "tool": n.Tool, "name": n.Name, "args": n.Args}
		if app == "viral-video" {
			node["estimated_seconds"] = n.EstimatedSeconds()
		}
		nodes = append(nodes, node)
	}
	owner, authenticated := httpx.AuthedUserID(r)
	detail := app == "viral-video" && authenticated && access.Owner == owner
	if detail {
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Add("Vary", "Accept")
	}
	var updates <-chan flowrun.ProgressUpdate
	if detail && status == "running" && r.Header.Get("Accept") == "text/event-stream" {
		if _, ok := w.(http.Flusher); ok {
			var stop func()
			updates, stop = a.Flows.WatchProgress(id, uid)
			if stop != nil {
				defer stop()
			}
		}
	}
	live, events := a.Flows.LiveSnapshot(id, detail)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT id, item_index, status, review_status, inputs_json, overrides_json, final_json, qa_json, error, attempts, cost_usd, started_at, finished_at
		FROM ai_flow_run_items WHERE run_id=? ORDER BY item_index`, id)
	if err != nil {
		httpx.Error(w, "db_error", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	var itemIDs []int64
	for rows.Next() {
		var itemID int64
		var idx, attempts int
		var st, review string
		var in, overrides, fin, qa []byte
		var ierr, itemStarted, itemFinished sql.NullString
		var icost float64
		if rows.Scan(&itemID, &idx, &st, &review, &in, &overrides, &fin, &qa, &ierr, &attempts, &icost, &itemStarted, &itemFinished) != nil {
			continue
		}
		var inputs map[string][]flowrun.Value
		_ = json.Unmarshal(in, &inputs)
		for k := range inputs {
			if inputs[k] == nil {
				inputs[k] = []flowrun.Value{}
			}
			a.signValues(inputs[k])
		}
		var final []flowrun.Value
		_ = json.Unmarshal(fin, &final)
		a.signValues(final)
		item := map[string]any{
			"index": idx, "status": st, "review_status": review, "inputs": inputs, "overrides": flowrun.PublicJSON(overrides), "final": final, "qa": rawJSON(qa),
			"error": nullStr(ierr), "attempts": attempts, "cost_usd": icost,
		}
		if app == "viral-video" {
			if st != "queued" {
				item["started_at"], item["finished_at"] = nullStr(itemStarted), nullStr(itemFinished)
			}
			if st == "running" && len(events[idx]) > 0 {
				item["progress_events"] = events[idx]
			}
			// Only the current pending owner's detail needs the challenge.
			// Never echo an already consumed token from rerun arguments.
			if patches, ok := item["overrides"].(map[string]any); ok {
				for _, patch := range patches {
					args, _ := patch.(map[string]any)
					delete(args, "viral_approve_first")
				}
			}
			if viralState.String != "first_take" || st != "needs_review" || len(final) != 0 || access.Owner != uid || access.Work != 0 {
				var fields map[string]json.RawMessage
				if json.Unmarshal(qa, &fields) == nil && fields["viral_preview"] != nil {
					delete(fields, "viral_preview")
					item["qa"] = fields
				}
			}
		}
		itemIDs = append(itemIDs, itemID)
		items = append(items, item)
	}
	if rows.Err() != nil {
		httpx.Error(w, "db_error", http.StatusInternalServerError)
		return
	}
	grouped, err := a.Flows.StepsByItem(r.Context(), id)
	if err != nil {
		httpx.Error(w, "db_error", http.StatusInternalServerError)
		return
	}
	for i, item := range items {
		idx := item["index"].(int)
		steps := grouped[itemIDs[i]]
		item["steps"] = steps
		for _, s := range steps {
			// A node can finish between the live snapshot and the steps query.
			// A previous failed attempt must not hide a currently running retry.
			if p, ok := live[idx][s.Ref]; ok && s.Attempt >= p.Attempt {
				delete(live[idx], s.Ref)
			}
			a.signValues(s.Outputs)
			if app == "viral-video" {
				delete(s.Args, "viral_approve_first")
			}
			flowrun.PublicTalentIDs(s.Args)
			flowrun.PublicTalentIDs(s.Result)
		}
		if item["status"] == "running" {
			// Keep a stable order independent of the provider callback order.
			active := make([]flowrun.Progress, 0, len(live[idx]))
			for _, n := range g.Nodes {
				if p, ok := live[idx][n.Ref]; ok {
					active = append(active, p)
				}
			}
			item["active_steps"] = active
			if len(active) > 0 {
				item["progress"] = active[0] // legacy clients
			}
		}
	}
	key := strconv.FormatInt(id, 10)
	payload := map[string]any{
		"id": pubid.Of(id), "app_id": flowrun.PublicAppID(app), "title": title, "status": publicRunStatus(status), "total": total, "done_count": done, "failed_count": failed,
		"credits":  a.Billing.RefTotals(r.Context(), uid, "flow_run", []string{key})[key],
		"cost_usd": cost, "estimate_usd": est, "max_cost_usd": maxCost, "meta": flowrun.PublicJSON(meta), "error": nullStr(errText),
		"created_at": created, "started_at": nullStr(started), "finished_at": nullStr(finished), "nodes": nodes, "graph": g, "items": items,
		"queue_position": queuePos(a, r, uid, id, status),
	}
	if viralState.Valid && len(items) == 1 && items[0]["status"] == "needs_review" {
		payload["viral_review_state"] = viralState.String
	}
	if access.Team != 0 {
		payload, err = work.PublicRun(r, access, payload)
		if err != nil {
			collab.WriteError(w, err)
			return
		}
	}
	if updates != nil {
		streamViralProgress(w, r, payload, updates, func() bool {
			if access.Team == 0 && r.Header.Get("X-Workspace-ID") == "" {
				return true
			}
			current, err := work.Access(r, id, "read")
			return err == nil && current == access
		})
		return
	}
	httpx.OK(w, payload)
}

// queuePos is one for the next queued run and zero outside the queue.
func queuePos(a *App, r *http.Request, uid, id int64, status string) int {
	if status != "queued" {
		return 0
	}
	return a.Flows.QueuePosition(r.Context(), uid, id)
}

func (a *App) checkSharedRunAccess(w http.ResponseWriter, r *http.Request, runID int64) bool {
	if a.DB == nil {
		return true
	}
	var appID string
	if err := a.DB.QueryRowContext(r.Context(), `SELECT app_id FROM ai_flow_runs WHERE id=? AND user_id=?`, runID, httpx.UserID(r)).Scan(&appID); err != nil {
		return true
	}
	if key, shared := strings.CutPrefix(appID, "tpl:shared_"); shared {
		var one int
		if a.DB.QueryRowContext(r.Context(), "SELECT 1"+accessJoin+"WHERE a.recipient_id=? AND a.id=?", httpx.UserID(r), pubid.FromAny(key)).Scan(&one) != nil {
			httpx.Error(w, "分享已撤销", http.StatusForbidden)
			return false
		}
	}
	return true
}

func (a *App) signValues(vals []flowrun.Value) {
	for i := range vals {
		vals[i].URL = a.Storage.SignPrivateURL(vals[i].URL)
		if vals[i].Poster != "" {
			vals[i].Poster = a.Storage.SignPrivateURL(vals[i].Poster)
		}
	}
}

func (a *App) ReviewViralVideo(w http.ResponseWriter, r *http.Request) {
	if !a.flowsReady(w) {
		return
	}
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	access, err := a.WorkService().Access(r, id, "read")
	if err != nil {
		collab.WriteError(w, err)
		return
	}
	if access.Owner != uid || access.Work != 0 {
		a.flowErr(w, flowrun.ErrNotFound)
		return
	}
	result, err := a.Flows.ReviewSavedVideo(r.Context(), uid, id)
	if err != nil {
		a.flowErr(w, err)
		return
	}
	httpx.OK(w, result)
}

func (a *App) CancelFlowRun(w http.ResponseWriter, r *http.Request) {
	if a.DB != nil {
		if _, err := a.WorkService().Access(r, httpx.PathInt64(r, "id"), "cancel"); err != nil {
			collab.WriteError(w, err)
			return
		}
	}
	if !a.flowsReady(w) {
		return
	}
	if err := a.Flows.Cancel(r.Context(), httpx.UserID(r), httpx.PathInt64(r, "id")); err != nil {
		a.flowErr(w, err)
		return
	}
	httpx.OK(w, map[string]any{"cancelled": true})
}

func (a *App) ResumeFlowRun(w http.ResponseWriter, r *http.Request) {
	if a.DB != nil {
		if _, err := a.WorkService().Access(r, httpx.PathInt64(r, "id"), "resume"); err != nil {
			collab.WriteError(w, err)
			return
		}
	}
	if !a.flowsReady(w) {
		return
	}
	runID := httpx.PathInt64(r, "id")
	if !a.checkSharedRunAccess(w, r, runID) {
		return
	}
	var body struct {
		MaxCost float64 `json:"max_cost_usd"`
	}
	_ = httpx.ReadJSON(r, &body)
	if err := a.Flows.Resume(r.Context(), httpx.UserID(r), runID, body.MaxCost); err != nil {
		a.flowErr(w, err)
		return
	}
	httpx.OK(w, map[string]any{"resumed": true})
}

func (a *App) RerunFlowItem(w http.ResponseWriter, r *http.Request) {
	a.rerunFlowItem(w, r, false)
}

func (a *App) EstimateFlowRerun(w http.ResponseWriter, r *http.Request) {
	a.rerunFlowItem(w, r, true)
}

func (a *App) rerunFlowItem(w http.ResponseWriter, r *http.Request, estimate bool) {
	if a.DB != nil {
		if _, err := a.WorkService().Access(r, httpx.PathInt64(r, "id"), "replace"); err != nil {
			collab.WriteError(w, err)
			return
		}
	}
	if !a.flowsReady(w) {
		return
	}
	runID := httpx.PathInt64(r, "id")
	if !a.checkSharedRunAccess(w, r, runID) {
		return
	}
	var body flowrun.RerunRequest
	idx, err := strconv.Atoi(r.PathValue("idx"))
	if err != nil || idx < 0 || (r.ContentLength != 0 && httpx.ReadJSON(r, &body) != nil) {
		httpx.Error(w, "请检查重跑参数", 400)
		return
	}
	credits, err := a.Flows.RerunWithEstimate(r.Context(), httpx.UserID(r), runID, idx, body, estimate)
	if err != nil {
		a.flowErr(w, err)
		return
	}
	if estimate {
		httpx.OK(w, map[string]any{"credits": credits})
		return
	}
	httpx.OK(w, map[string]any{"queued": true})
}

func (a *App) ReviewFlowItem(w http.ResponseWriter, r *http.Request) {
	if a.DB != nil {
		if _, err := a.WorkService().Access(r, httpx.PathInt64(r, "id"), "replace"); err != nil {
			collab.WriteError(w, err)
			return
		}
	}
	if !a.flowsReady(w) {
		return
	}
	var body struct {
		Status string `json:"status"`
	}
	_ = httpx.ReadJSON(r, &body)
	idx, _ := strconv.Atoi(r.PathValue("idx"))
	if err := a.Flows.Review(r.Context(), httpx.UserID(r), httpx.PathInt64(r, "id"), idx, body.Status); err != nil {
		a.flowErr(w, err)
		return
	}
	httpx.OK(w, map[string]any{"review_status": body.Status})
}

// DownloadFlowRun: GET /api/flow-runs/{id}/download?only=approved — zip of the final images.
func (a *App) DownloadFlowRun(w http.ResponseWriter, r *http.Request) {
	if a.DB != nil {
		if _, err := a.WorkService().Access(r, httpx.PathInt64(r, "id"), "download"); err != nil {
			collab.WriteError(w, err)
			return
		}
	}
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	var title string
	if err := a.DB.QueryRowContext(r.Context(), `SELECT title FROM ai_flow_runs WHERE id=? AND user_id=?`, id, uid).Scan(&title); err != nil {
		httpx.Error(w, "not_found", http.StatusNotFound)
		return
	}
	q := `SELECT item_index, final_json FROM ai_flow_run_items WHERE run_id=? AND final_json IS NOT NULL AND review_status<>'rejected'`
	if r.URL.Query().Get("only") == "approved" {
		q += ` AND review_status='approved'`
	}
	rows, err := a.DB.QueryContext(r.Context(), q+` ORDER BY item_index`, id)
	if err != nil {
		httpx.Error(w, "db_error", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	var zw *zip.Writer
	var missing []string
	for rows.Next() {
		var idx int
		var b []byte
		var vals []flowrun.Value
		if rows.Scan(&idx, &b) != nil || json.Unmarshal(b, &vals) != nil {
			continue
		}
		for j, v := range vals {
			if v.URL == "" {
				continue
			}
			name := fmt.Sprintf("%02d", idx+1)
			if j > 0 {
				name = fmt.Sprintf("%s-%d", name, j+1)
			}
			data, ext, err := a.archiveResult(v.URL)
			if err != nil {
				missing = append(missing, name)
				continue
			}
			if zw == nil {
				w.Header().Set("Content-Type", "application/zip")
				w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="run-%s.zip"`, pubid.Encode(id)))
				zw = zip.NewWriter(w)
				defer zw.Close()
			}
			fw, err := zw.Create(name + ext)
			if err != nil {
				return
			}
			if _, err := fw.Write(data); err != nil {
				return
			}
		}
	}
	if zw == nil {
		httpx.Error(w, "没有可下载的结果，请检查任务状态或稍后重试", http.StatusUnprocessableEntity)
	} else if len(missing) > 0 {
		if fw, err := zw.Create("missing.txt"); err == nil {
			_, _ = fmt.Fprint(fw, "以下结果未能读取，请单独下载或稍后重试："+strings.Join(missing, ", "))
		}
	}
}

// Only read stored paths or first-party images from the authenticated run.
func (a *App) archiveResult(ref string) ([]byte, string, error) {
	cdn := storage.IsImageCDN(ref)
	if !cdn && !strings.HasPrefix(ref, "/storage/") {
		return nil, "", errors.New("unsupported output")
	}
	data, mime, err := a.Storage.ReadBytes(ref)
	if err != nil {
		return nil, "", err
	}
	if cdn {
		if !strings.HasPrefix(mime, "image/") {
			return nil, "", errors.New("invalid image")
		}
		return data, "." + strings.TrimPrefix(mime, "image/"), nil
	}
	return data, filepath.Ext(strings.SplitN(ref, "?", 2)[0]), nil
}

func rawJSON(b []byte) any {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	return json.RawMessage(b)
}

func nullStr(v sql.NullString) any {
	if !v.Valid {
		return nil
	}
	return v.String
}
