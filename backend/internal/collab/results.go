package collab

import (
	"creator-backend/internal/flowrun"
	"creator-backend/internal/pubid"
	"encoding/json"
	"fmt"
	"strings"
)

// Batch parts have local item indexes starting at zero. Their spreadsheet
// row numbers and the approved-first-image offset give each output a stable
// position, even when requests finish in reverse order.
type runMeta struct {
	Phase string `json:"phase"`
	Stage string `json:"stage"`
	Batch struct {
		Rows []int `json:"rows"`
	} `json:"batch"`
}

func (m runMeta) slot(item, index int) string {
	if item >= 0 && item < len(m.Batch.Rows) && m.Batch.Rows[item] > 0 {
		item = m.Batch.Rows[item] - 1
	}
	if m.Phase == "rest" {
		index++
	}
	return fmt.Sprintf("%d:%d", item, index)
}

// Carry forward other editors' results only when every selected slot still
// matches the submitter's snapshot. An overlap produces a separate proposal.
func mergeResults(base, current, changes manifest) (manifest, bool) {
	direct := true
	for k := range changes {
		if base[k] != current[k] {
			direct = false
			break
		}
	}
	next := manifest{}
	if !direct {
		current = base
	}
	for k, v := range current {
		next[k] = v
	}
	for k, v := range changes {
		next[k] = v
	}
	return next, direct
}

func (s *session) materialize(wid, instance, source, run, target int64, raw []byte, app string) (manifest, error) {
	var meta runMeta
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &meta)
	}
	changes := manifest{}
	if app == "visual-inspection" || strings.HasPrefix(app, "market:") && meta.Stage != "" && meta.Stage != "image" {
		return changes, nil
	}
	type result struct {
		index  int
		values []flowrun.Value
	}
	values := []result{}
	rows, err := s.db.QueryContext(s.ctx, `SELECT item_index,final_json FROM ai_flow_run_items WHERE run_id=? AND status IN ('done','needs_review') AND final_json IS NOT NULL ORDER BY item_index`, source)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var b []byte
		var res result
		if err = rows.Scan(&res.index, &b); err != nil {
			rows.Close()
			return nil, err
		}
		if err = json.Unmarshal(b, &res.values); err != nil {
			rows.Close()
			return nil, err
		}
		values = append(values, res)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	for _, res := range values {
		for i, v := range res.values {
			if target > 0 && len(changes) > 0 {
				continue
			}
			v.RemoteURL = ""
			v.TalentID = 0
			if v.Kind == "text" {
				v.URL = ""
				v.Poster = ""
				if v.Text == "" {
					continue
				}
			} else {
				if !safeRef(v.URL) {
					continue
				}
				fid, err := s.registerFile(wid, fileInfo{url: v.URL, kind: v.Kind, label: v.Label}, "result")
				if err != nil {
					return nil, err
				}
				v.URL = fileRef(fid)
				if safeRef(v.Poster) {
					poster, err := s.registerFile(wid, fileInfo{url: v.Poster, kind: "image", label: v.Label}, "result")
					if err != nil {
						return nil, err
					}
					v.Poster = fileRef(poster)
				} else {
					v.Poster = ""
				}
			}
			// Slicing prepares inputs. Do not replace the deliverable with its source slices.
			if app == "slice" {
				continue
			}
			slot := meta.slot(res.index, i)
			if app == "stitch" {
				slot = "stitch:" + slot
			}
			oid, vid, err := s.addOutput(wid, instance, run, target, res.index, i, slot, v)
			if err != nil {
				return nil, err
			}
			changes[pubid.Encode(oid)] = pubid.ID(vid)
		}
	}
	return changes, nil
}

// Copy only an explicitly chosen, completed personal run. The new work owns
// its references and immutable output versions. Never expose the source ID,
// billing, provider metadata or access to a personal task through this copy.
func (s *session) importPersonal(wid, instance int64, in workInput) error {
	if in.Instance == nil || instance == 0 || in.Instance.Project > 0 || in.ImportDraft == nil {
		return invalid("请选择要复制的应用和参数")
	}
	app := in.Instance.AppID
	if !(strings.HasPrefix(app, "market:") || strings.HasPrefix(app, "tpl:") || strings.HasPrefix(app, "media:") || app == "set-model-swap") || strings.HasPrefix(app, "tpl:shared_") {
		return denied
	}
	var meta []byte
	if err := s.row(`SELECT meta_json FROM ai_flow_runs WHERE id=? AND user_id=? AND team_id IS NULL AND project_id IS NULL AND app_id=? AND status='done' FOR SHARE`, in.ImportRun, s.uid, app).Scan(&meta); err != nil {
		return err
	}
	w, err := s.work(wid)
	if err != nil {
		return err
	}
	if err = s.capture(wid, in.ImportDraft); err != nil {
		return err
	}
	if err = s.putDraft(w, draftKey{instance: instance}, 0, in.ImportDraft, false); err != nil {
		return err
	}
	m, err := s.materialize(wid, instance, in.ImportRun.Int64(), 0, 0, meta, app)
	if err != nil {
		return err
	}
	if len(m) == 0 {
		return invalid("此任务没有可复制的结果")
	}
	vid, err := s.record(wid, instance, 0, 0, 0, "imported", "", in.ImportDraft, m)
	if err != nil {
		return err
	}
	if err = s.promote(w, vid, m); err != nil {
		return err
	}
	return s.event(wid, "version.imported", "", vid, w.assignee)
}
