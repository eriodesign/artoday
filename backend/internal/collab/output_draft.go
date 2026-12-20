package collab

import (
	"encoding/json"
	"strings"

	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// Start single-output edits from the immutable source, even when the shared
// form has since changed. A spreadsheet row has its own material bindings and
// node overrides that never existed in the shared form.
func (s *session) outputDraft(w work, k draftKey) (draftState, error) {
	d := draftState{BaseHead: pubid.ID(w.head)}
	var app string
	var raw, inputs, overrides []byte
	var run int64
	err := s.row(`SELECT i.app_id,COALESCE(r.id,0),v.draft_json,ri.inputs_json,ri.overrides_json
 FROM ai_work_output_versions x
 JOIN ai_work_outputs o ON o.id=x.output_id AND o.current_id=x.id AND o.work_id=x.work_id
 JOIN ai_work_instances i ON i.id=o.instance_id AND i.work_id=o.work_id
 LEFT JOIN ai_flow_runs r ON r.id=x.run_id AND r.work_id=o.work_id AND r.team_id=?
 LEFT JOIN ai_work_versions v ON v.id=r.work_version_id AND v.work_id=o.work_id AND v.instance_id=i.id
 LEFT JOIN ai_flow_run_items ri ON ri.run_id=r.id AND ri.item_index=x.item_index
 WHERE x.id=? AND x.work_id=? AND o.instance_id=?`, s.team, k.target, w.id, k.instance).Scan(&app, &run, &raw, &inputs, &overrides)
	if err != nil {
		return d, err
	}
	if run == 0 {
		// Personal copies deliberately retain no reference to the private run.
		fallback, err := s.readDraft(w, draftKey{instance: k.instance})
		d.Data = fallback.Data
		return d, err
	}
	if err = json.Unmarshal(raw, &d.Data); err != nil {
		return d, err
	}
	delete(d.Data, "reviewId")
	if !strings.HasPrefix(app, "tpl:") || len(inputs) == 0 {
		return d, nil
	}

	var values, patches object
	if err = json.Unmarshal(inputs, &values); err != nil {
		return d, err
	}
	if len(overrides) > 0 {
		if err = json.Unmarshal(overrides, &patches); err != nil {
			return d, err
		}
	}
	if d.Data == nil {
		d.Data = object{}
	}
	d.Data["values"] = values
	args, _ := d.Data["overrides"].(object)
	if args == nil {
		args = object{}
	}
	for ref, patch := range patches {
		row, _ := patch.(object)
		node, _ := args[ref].(object)
		if node == nil {
			node = object{}
		}
		for name, value := range row {
			if !strings.HasPrefix(name, "_") {
				node[name] = value
			}
		}
		args[ref] = node
	}
	d.Data["overrides"] = args
	if err = sharedForm(d.Data, ""); err != nil {
		return d, err
	}
	refs, err := s.workFiles(w.id)
	if err != nil {
		return d, err
	}
	_, err = visit(d.Data, func(raw string) (string, error) {
		if id := refs[raw]; id > 0 {
			return fileRef(id), nil
		}
		if strings.HasPrefix(raw, "/storage/") || storage.IsImageCDN(raw) {
			return "", denied
		}
		return raw, nil
	})
	return d, err
}

func (s *session) workFiles(wid int64) (map[string]int64, error) {
	refs := map[string]int64{}
	rows, err := s.db.QueryContext(s.ctx, "SELECT id,url FROM ai_work_assets WHERE team_id=? AND work_id=?", s.team, wid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var u string
		if err = rows.Scan(&id, &u); err != nil {
			return nil, err
		}
		refs[u] = id
	}
	return refs, rows.Err()
}
