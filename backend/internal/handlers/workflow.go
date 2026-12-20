package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

func (a *App) GetProjectWorkflow(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.PathInt64(r, "projectId")
	if !a.ownsProject(r, projectID, uid) {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}

	var wfID int64
	var name string
	var isApp int
	var appCfg sql.NullString
	err := a.DB.QueryRowContext(r.Context(),
		"SELECT id, name, is_app, app_config_json FROM ai_workflows WHERE project_id = ? ORDER BY id ASC LIMIT 1",
		projectID,
	).Scan(&wfID, &name, &isApp, &appCfg)
	if err != nil {
		res, err2 := a.DB.ExecContext(r.Context(), "INSERT INTO ai_workflows (project_id, name) VALUES (?, 'Workflow')", projectID)
		if err2 != nil {
			httpx.Error(w, "workflow_init_failed", http.StatusInternalServerError)
			return
		}
		wfID, _ = res.LastInsertId()
		name = "Workflow"
	}

	nodes := []map[string]any{}
	nrows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, node_key, type, position_x, position_y, group_id, config_json
		 FROM ai_workflow_nodes WHERE workflow_id = ? ORDER BY id ASC`, wfID)
	if err == nil {
		defer nrows.Close()
		for nrows.Next() {
			var id int64
			var nk, typ string
			var px, py int
			var gid sql.NullInt64
			var cj sql.NullString
			if nrows.Scan(&id, &nk, &typ, &px, &py, &gid, &cj) == nil {
				cfg := map[string]any{}
				if cj.Valid && cj.String != "" {
					_ = json.Unmarshal([]byte(cj.String), &cfg)
				}
				nodes = append(nodes, map[string]any{
					"id":          nk,
					"db_id":       pubid.Of(id),
					"node_key":    nk,
					"type":        typ,
					"position":    map[string]int{"x": px, "y": py},
					"position_x":  px,
					"position_y":  py,
					"group_id":    pubid.OfNull(gid),
					"config_json": cfg,
					"config":      cfg,
					"data":        cfg,
				})
			}
		}
	}

	edges := []map[string]any{}
	erows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, source_node_key, target_node_key, source_handle, target_handle
		 FROM ai_workflow_edges WHERE workflow_id = ? ORDER BY id ASC`, wfID)
	if err == nil {
		defer erows.Close()
		for erows.Next() {
			var id int64
			var src, tgt string
			var sh, th sql.NullString
			if erows.Scan(&id, &src, &tgt, &sh, &th) == nil {
				edges = append(edges, map[string]any{
					"id":              pubid.Of(id),
					"source":          src,
					"target":          tgt,
					"source_node_key": src,
					"target_node_key": tgt,
					"sourceHandle":    db.NullStr(sh),
					"targetHandle":    db.NullStr(th),
					"source_handle":   db.NullStr(sh),
					"target_handle":   db.NullStr(th),
				})
			}
		}
	}

	groups := []map[string]any{}
	grows, err := a.DB.QueryContext(r.Context(),
		"SELECT id, label, color, collapsed, bounds_json FROM ai_workflow_groups WHERE workflow_id = ? ORDER BY id ASC", wfID)
	if err == nil {
		defer grows.Close()
		for grows.Next() {
			var id int64
			var label, col, bounds sql.NullString
			var collapsed int
			if grows.Scan(&id, &label, &col, &collapsed, &bounds) == nil {
				var bObj any
				if bounds.Valid {
					_ = json.Unmarshal([]byte(bounds.String), &bObj)
				}
				groups = append(groups, map[string]any{
					"id": pubid.Of(id), "label": db.NullStr(label), "color": db.NullStr(col), "collapsed": collapsed == 1, "bounds": bObj,
				})
			}
		}
	}

	var parsedAppCfg any
	if appCfg.Valid && appCfg.String != "" {
		_ = json.Unmarshal([]byte(appCfg.String), &parsedAppCfg)
	}

	httpx.OK(w, map[string]any{
		"workflow": map[string]any{
			"id":              pubid.Of(wfID),
			"project_id":      pubid.Of(projectID),
			"name":            name,
			"is_app":          isApp,
			"app_config_json": parsedAppCfg,
		},
		"nodes":  nodes,
		"edges":  edges,
		"groups": groups,
	})
}

func (a *App) SaveProjectWorkflow(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.PathInt64(r, "projectId")
	if !a.ownsProject(r, projectID, uid) {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}

	body := httpx.ReadJSONMap(r)

	var wfID int64
	if err := a.DB.QueryRowContext(r.Context(), "SELECT id FROM ai_workflows WHERE project_id = ? ORDER BY id ASC LIMIT 1", projectID).Scan(&wfID); err != nil {
		res, err2 := a.DB.ExecContext(r.Context(), "INSERT INTO ai_workflows (project_id, name) VALUES (?, 'Workflow')", projectID)
		if err2 != nil {
			httpx.Error(w, "workflow_create_failed", http.StatusInternalServerError)
			return
		}
		wfID, _ = res.LastInsertId()
	}

	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		httpx.Error(w, "tx_failed", http.StatusInternalServerError)
		return
	}
	defer func() { _ = tx.Rollback() }()

	if name, ok := body["name"].(string); ok && strings.TrimSpace(name) != "" {
		_, _ = tx.ExecContext(r.Context(), "UPDATE ai_workflows SET name = ? WHERE id = ?", strings.TrimSpace(name), wfID)
	}

	_, _ = tx.ExecContext(r.Context(), "DELETE FROM ai_workflow_edges WHERE workflow_id = ?", wfID)
	_, _ = tx.ExecContext(r.Context(), "DELETE FROM ai_workflow_nodes WHERE workflow_id = ?", wfID)

	if rawNodes, ok := body["nodes"].([]any); ok {
		for _, item := range rawNodes {
			nm, ok := item.(map[string]any)
			if !ok {
				continue
			}
			nk := strAny(nm["node_key"])
			if nk == "" {
				nk = strAny(nm["id"])
			}
			typ := strAny(nm["type"])
			if nk == "" || typ == "" {
				continue
			}
			px := intAny(nm["position_x"])
			py := intAny(nm["position_y"])
			if pos, ok := nm["position"].(map[string]any); ok {
				if px == 0 {
					px = intAny(pos["x"])
				}
				if py == 0 {
					py = intAny(pos["y"])
				}
			}
			var cfgObj any = nm["config_json"]
			if cfgObj == nil {
				cfgObj = nm["config"]
			}
			if cfgObj == nil {
				cfgObj = nm["data"]
			}
			if cfgObj == nil {
				cfgObj = map[string]any{}
			}
			cfgBytes, _ := json.Marshal(cfgObj)

			_, err := tx.ExecContext(r.Context(),
				`INSERT INTO ai_workflow_nodes (workflow_id, node_key, type, position_x, position_y, config_json)
				 VALUES (?, ?, ?, ?, ?, ?)`,
				wfID, nk, typ, px, py, string(cfgBytes),
			)
			if err != nil {
				httpx.Error(w, "save_node_failed: "+err.Error(), http.StatusInternalServerError)
				return
			}
		}
	}

	if rawEdges, ok := body["edges"].([]any); ok {
		for _, item := range rawEdges {
			em, ok := item.(map[string]any)
			if !ok {
				continue
			}
			src := strAny(em["source_node_key"])
			if src == "" {
				src = strAny(em["source"])
			}
			tgt := strAny(em["target_node_key"])
			if tgt == "" {
				tgt = strAny(em["target"])
			}
			if src == "" || tgt == "" {
				continue
			}
			sh := strAny(em["source_handle"])
			if sh == "" {
				sh = strAny(em["sourceHandle"])
			}
			th := strAny(em["target_handle"])
			if th == "" {
				th = strAny(em["targetHandle"])
			}
			_, err := tx.ExecContext(r.Context(),
				`INSERT INTO ai_workflow_edges (workflow_id, source_node_key, target_node_key, source_handle, target_handle)
				 VALUES (?, ?, ?, ?, ?)`,
				wfID, src, tgt, nullEmpty(sh), nullEmpty(th),
			)
			if err != nil {
				httpx.Error(w, "save_edge_failed: "+err.Error(), http.StatusInternalServerError)
				return
			}
		}
	}

	if err := tx.Commit(); err != nil {
		httpx.Error(w, "commit_failed", http.StatusInternalServerError)
		return
	}
	_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_projects SET updated_at = ? WHERE id = ?", db.NowSQL(), projectID)
	httpx.OK(w, map[string]any{"workflow_id": pubid.Of(wfID)})
}

func (a *App) UpdateWorkflowApp(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	wfID := httpx.PathInt64(r, "id")
	if _, ok := a.workflowOwnerProject(r, wfID, uid); !ok {
		httpx.Error(w, "workflow_not_found", http.StatusNotFound)
		return
	}
	body := httpx.ReadJSONMap(r)
	if v, ok := body["is_app"]; ok {
		isApp := 0
		if f, ok := v.(float64); ok && f != 0 {
			isApp = 1
		} else if b, ok := v.(bool); ok && b {
			isApp = 1
		}
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_workflows SET is_app = ? WHERE id = ?", isApp, wfID)
	}
	if cfg, exists := body["app_config_json"]; exists {
		if cfg == nil {
			_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_workflows SET app_config_json = NULL WHERE id = ?", wfID)
		} else {
			b, _ := json.Marshal(cfg)
			_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_workflows SET app_config_json = ? WHERE id = ?", string(b), wfID)
		}
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(wfID)})
}

func (a *App) ListWorkflowVersions(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	wfID := httpx.PathInt64(r, "id")
	if _, ok := a.workflowOwnerProject(r, wfID, uid); !ok {
		httpx.Error(w, "workflow_not_found", http.StatusNotFound)
		return
	}
	rows, err := a.DB.QueryContext(r.Context(),
		"SELECT id, workflow_id, version_num, label, created_by, created_at FROM ai_workflow_versions WHERE workflow_id = ? ORDER BY version_num DESC LIMIT 50", wfID)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id, wid int64
		var vnum int
		var label sql.NullString
		var by sql.NullInt64
		var ca string
		if rows.Scan(&id, &wid, &vnum, &label, &by, &ca) == nil {
			list = append(list, map[string]any{
				"id": pubid.Of(id), "workflow_id": pubid.Of(wid), "version_num": vnum, "label": db.NullStr(label), "created_by": pubid.OfNull(by), "created_at": ca,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) CreateWorkflowVersion(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	wfID := httpx.PathInt64(r, "id")
	if _, ok := a.workflowOwnerProject(r, wfID, uid); !ok {
		httpx.Error(w, "workflow_not_found", http.StatusNotFound)
		return
	}
	var body struct {
		Label string `json:"label"`
	}
	_ = httpx.ReadJSON(r, &body)

	snap := a.snapshotWorkflow(r, wfID)
	snapBytes, _ := json.Marshal(snap)

	var maxVer int
	_ = a.DB.QueryRowContext(r.Context(), "SELECT COALESCE(MAX(version_num), 0) FROM ai_workflow_versions WHERE workflow_id = ?", wfID).Scan(&maxVer)
	nextVer := maxVer + 1

	res, err := a.DB.ExecContext(r.Context(),
		"INSERT INTO ai_workflow_versions (workflow_id, version_num, label, snapshot_json, created_by) VALUES (?, ?, ?, ?, ?)",
		wfID, nextVer, nullEmpty(body.Label), string(snapBytes), uid,
	)
	if err != nil {
		httpx.Error(w, "create_version_failed", http.StatusInternalServerError)
		return
	}
	id, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "workflow_id": pubid.Of(wfID), "version_num": nextVer, "label": body.Label}, http.StatusCreated)
}

func (a *App) RestoreWorkflowVersion(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	wfID := httpx.PathInt64(r, "id")
	vid := httpx.PathInt64(r, "vid")
	if _, ok := a.workflowOwnerProject(r, wfID, uid); !ok {
		httpx.Error(w, "workflow_not_found", http.StatusNotFound)
		return
	}
	var snapStr string
	if err := a.DB.QueryRowContext(r.Context(),
		"SELECT snapshot_json FROM ai_workflow_versions WHERE id = ? AND workflow_id = ?", vid, wfID,
	).Scan(&snapStr); err != nil {
		httpx.Error(w, "version_not_found", http.StatusNotFound)
		return
	}
	var snap struct {
		Nodes []map[string]any `json:"nodes"`
		Edges []map[string]any `json:"edges"`
	}
	_ = json.Unmarshal([]byte(snapStr), &snap)

	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		httpx.Error(w, "tx_failed", http.StatusInternalServerError)
		return
	}
	defer func() { _ = tx.Rollback() }()
	_, _ = tx.ExecContext(r.Context(), "DELETE FROM ai_workflow_edges WHERE workflow_id = ?", wfID)
	_, _ = tx.ExecContext(r.Context(), "DELETE FROM ai_workflow_nodes WHERE workflow_id = ?", wfID)
	for _, nm := range snap.Nodes {
		cfgB, _ := json.Marshal(nm["config_json"])
		_, _ = tx.ExecContext(r.Context(),
			"INSERT INTO ai_workflow_nodes (workflow_id, node_key, type, position_x, position_y, config_json) VALUES (?, ?, ?, ?, ?, ?)",
			wfID, strAny(nm["node_key"]), strAny(nm["type"]), intAny(nm["position_x"]), intAny(nm["position_y"]), string(cfgB),
		)
	}
	for _, em := range snap.Edges {
		_, _ = tx.ExecContext(r.Context(),
			"INSERT INTO ai_workflow_edges (workflow_id, source_node_key, target_node_key, source_handle, target_handle) VALUES (?, ?, ?, ?, ?)",
			wfID, strAny(em["source_node_key"]), strAny(em["target_node_key"]), nullEmpty(strAny(em["source_handle"])), nullEmpty(strAny(em["target_handle"])),
		)
	}
	_ = tx.Commit()
	httpx.OK(w, map[string]any{"restored": true, "workflow_id": pubid.Of(wfID), "version_id": pubid.Of(vid)})
}

func (a *App) RunWorkflow(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	wfID := httpx.PathInt64(r, "id")
	projectID, ok := a.workflowOwnerProject(r, wfID, uid)
	if !ok {
		httpx.Error(w, "workflow_not_found", http.StatusNotFound)
		return
	}
	runID, err := a.Executor.StartRun(r.Context(), wfID, projectID, uid, "")
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	httpx.OK(w, map[string]any{"run_id": pubid.Of(runID), "status": "running"}, http.StatusAccepted)
}

func (a *App) RunWorkflowNode(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	wfID := httpx.PathInt64(r, "id")
	nodeKey := strings.TrimSpace(r.PathValue("nodeKey"))
	projectID, ok := a.workflowOwnerProject(r, wfID, uid)
	if !ok {
		httpx.Error(w, "workflow_not_found", http.StatusNotFound)
		return
	}
	runID, err := a.Executor.StartRun(r.Context(), wfID, projectID, uid, nodeKey)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	httpx.OK(w, map[string]any{"run_id": pubid.Of(runID), "status": "running"}, http.StatusAccepted)
}

func (a *App) ListWorkflowRuns(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.QueryID(r, "project_id")
	wfID := httpx.QueryID(r, "workflow_id")
	statusFilter := strings.TrimSpace(r.URL.Query().Get("status"))
	limit := httpx.QueryInt(r, "limit", 30)
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	offset := httpx.QueryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}

	query := `SELECT r.id, r.workflow_id, r.project_id, r.triggered_by, r.scope, r.status, r.started_at, r.finished_at, r.error_text, r.total_credits_used, r.created_at
	          FROM ai_workflow_runs r
	          JOIN ai_projects p ON p.id = r.project_id
	          WHERE p.user_id = ?`
	args := []any{uid}
	if projectID > 0 {
		query += " AND r.project_id = ?"
		args = append(args, projectID)
	}
	if wfID > 0 {
		query += " AND r.workflow_id = ?"
		args = append(args, wfID)
	}
	if statusFilter != "" {
		query += " AND r.status = ?"
		args = append(args, statusFilter)
	}
	query += " ORDER BY r.id DESC LIMIT ? OFFSET ?"
	args = append(args, limit, offset)

	rows, err := a.DB.QueryContext(r.Context(), query, args...)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var id, wid, pid int64
		var by sql.NullInt64
		var scope, st, ca string
		var sa, fa, et sql.NullString
		var credits float64
		if rows.Scan(&id, &wid, &pid, &by, &scope, &st, &sa, &fa, &et, &credits, &ca) == nil {
			list = append(list, map[string]any{
				"id": pubid.Of(id), "workflow_id": pubid.Of(wid), "project_id": pubid.Of(pid), "triggered_by": pubid.OfNull(by),
				"scope": scope, "status": st, "started_at": db.NullStr(sa), "finished_at": db.NullStr(fa),
				"error_text": db.NullStr(et), "total_credits_used": credits, "created_at": ca,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) GetWorkflowRun(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	runID := httpx.PathInt64(r, "runId")

	var id, wid, pid int64
	var by sql.NullInt64
	var scope, st, ca string
	var sa, fa, et sql.NullString
	var credits float64
	err := a.DB.QueryRowContext(r.Context(),
		`SELECT r.id, r.workflow_id, r.project_id, r.triggered_by, r.scope, r.status, r.started_at, r.finished_at, r.error_text, r.total_credits_used, r.created_at
		 FROM ai_workflow_runs r
		 JOIN ai_projects p ON p.id = r.project_id
		 WHERE r.id = ? AND p.user_id = ?`, runID, uid,
	).Scan(&id, &wid, &pid, &by, &scope, &st, &sa, &fa, &et, &credits, &ca)
	if err != nil {
		httpx.Error(w, "run_not_found", http.StatusNotFound)
		return
	}

	nodeRuns := []map[string]any{}
	nrows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, run_id, workflow_id, node_key, node_type, status, input_json, output_json, started_at, finished_at, duration_ms, error_text
		 FROM ai_workflow_node_runs WHERE run_id = ? ORDER BY id ASC`, runID)
	if err == nil {
		defer nrows.Close()
		for nrows.Next() {
			var nid, rid, nwid int64
			var nk, nt, nst string
			var ij, oj, nsa, nfa, net sql.NullString
			var dur sql.NullInt64
			if nrows.Scan(&nid, &rid, &nwid, &nk, &nt, &nst, &ij, &oj, &nsa, &nfa, &dur, &net) == nil {
				var inObj, outObj any
				if ij.Valid {
					_ = json.Unmarshal([]byte(ij.String), &inObj)
				}
				if oj.Valid {
					_ = json.Unmarshal([]byte(oj.String), &outObj)
				}
				// Older runs stored numeric asset IDs. New outputs use public IDs.
				pubid.PublicizeKeys(inObj, "asset_id", "asset_ids", "brand_kit_id")
				pubid.PublicizeKeys(outObj, "asset_id", "asset_ids", "brand_kit_id")
				nodeRuns = append(nodeRuns, map[string]any{
					"id": pubid.Of(nid), "run_id": pubid.Of(rid), "workflow_id": pubid.Of(nwid), "node_key": nk, "node_type": nt,
					"status": nst, "input_json": inObj, "output_json": outObj,
					"started_at": db.NullStr(nsa), "finished_at": db.NullStr(nfa),
					"duration_ms": db.NullInt64(dur), "error_text": db.NullStr(net),
				})
			}
		}
	}

	httpx.OK(w, map[string]any{
		"id": pubid.Of(id), "workflow_id": pubid.Of(wid), "project_id": pubid.Of(pid), "triggered_by": pubid.OfNull(by),
		"scope": scope, "status": st, "started_at": db.NullStr(sa), "finished_at": db.NullStr(fa),
		"error_text": db.NullStr(et), "total_credits_used": credits, "created_at": ca,
		"node_runs": nodeRuns,
	})
}

func (a *App) CancelWorkflowRun(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	runID := httpx.PathInt64(r, "runId")
	var exists int64
	if err := a.DB.QueryRowContext(r.Context(),
		`SELECT r.id FROM ai_workflow_runs r JOIN ai_projects p ON p.id = r.project_id WHERE r.id = ? AND p.user_id = ?`,
		runID, uid,
	).Scan(&exists); err != nil {
		httpx.Error(w, "run_not_found", http.StatusNotFound)
		return
	}
	_ = a.Executor.CancelRun(r.Context(), runID)
	httpx.OK(w, map[string]any{"canceled": true})
}

func (a *App) workflowOwnerProject(r *http.Request, wfID, uid int64) (int64, bool) {
	var pid int64
	err := a.DB.QueryRowContext(r.Context(),
		`SELECT w.project_id FROM ai_workflows w JOIN ai_projects p ON p.id = w.project_id
		 WHERE w.id = ? AND p.user_id = ? AND p.deleted_at IS NULL`, wfID, uid,
	).Scan(&pid)
	return pid, err == nil && pid > 0
}

func (a *App) snapshotWorkflow(r *http.Request, wfID int64) map[string]any {
	nodes := []map[string]any{}
	if rows, err := a.DB.QueryContext(r.Context(), "SELECT node_key, type, position_x, position_y, config_json FROM ai_workflow_nodes WHERE workflow_id = ?", wfID); err == nil {
		defer rows.Close()
		for rows.Next() {
			var nk, typ string
			var px, py int
			var cj sql.NullString
			if rows.Scan(&nk, &typ, &px, &py, &cj) == nil {
				var cfg any = map[string]any{}
				if cj.Valid {
					_ = json.Unmarshal([]byte(cj.String), &cfg)
				}
				nodes = append(nodes, map[string]any{"node_key": nk, "type": typ, "position_x": px, "position_y": py, "config_json": cfg})
			}
		}
	}
	edges := []map[string]any{}
	if rows, err := a.DB.QueryContext(r.Context(), "SELECT source_node_key, target_node_key, source_handle, target_handle FROM ai_workflow_edges WHERE workflow_id = ?", wfID); err == nil {
		defer rows.Close()
		for rows.Next() {
			var s, t string
			var sh, th sql.NullString
			if rows.Scan(&s, &t, &sh, &th) == nil {
				edges = append(edges, map[string]any{"source_node_key": s, "target_node_key": t, "source_handle": sh.String, "target_handle": th.String})
			}
		}
	}
	return map[string]any{"nodes": nodes, "edges": edges}
}

func strAny(v any) string {
	if s, ok := v.(string); ok {
		return strings.TrimSpace(s)
	}
	return ""
}

func intAny(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	default:
		return 0
	}
}

func nullEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}
