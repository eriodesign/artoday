package collab

import (
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"encoding/json"
	"net/http"
)

// Only the acknowledged, persisted document may become a work checkpoint.
// No canvas JSON (including chat and source links) enters the work draft.
func (s *session) canvasSnapshot(r *http.Request) (any, error) {
	var in struct {
		Instance pubid.ID `json:"instance_id"`
		Canvas   pubid.ID `json:"canvas_id"`
		Revision int64    `json:"revision"`
		Base     string   `json:"base_revision"`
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
	var project int64
	var hash string
	err = s.row(`SELECT p.id,SHA2(COALESCE(c.canvas_json,''),256) FROM ai_work_instances i
    JOIN ai_projects p ON p.id=i.project_id AND p.team_id=? AND p.user_id=? AND p.deleted_at IS NULL
    JOIN ai_canvases c ON c.project_id=p.id
    WHERE i.work_id=? AND i.id=? AND c.id=? FOR SHARE`, s.team, s.owner, w.id, in.Instance, in.Canvas).Scan(&project, &hash)
	if err != nil {
		return nil, err
	}
	if hash != in.Base {
		return nil, stale
	}
	label := shorten(w.title, 120)
	snapshot, err := s.insert(`INSERT INTO ai_canvas_versions(canvas_id,label,doc_json,created_by,source)
    SELECT id,?,COALESCE(canvas_json,'{}'),?,'manual' FROM ai_canvases WHERE id=? AND project_id=?`, label, s.uid, in.Canvas, project)
	if err != nil {
		return nil, err
	}
	data := object{"canvas_id": in.Canvas, "canvas_version_id": pubid.Of(snapshot), "revision": hash}
	d, err := s.readDraft(w, draftKey{instance: in.Instance.Int64()})
	if err != nil {
		return nil, err
	}
	if err = s.putDraft(w, draftKey{instance: in.Instance.Int64()}, d.Revision, data, false); err != nil {
		return nil, err
	}
	m, err := s.snapshot(w.id, w.head)
	if err != nil {
		return nil, err
	}
	id, err := s.record(w.id, in.Instance.Int64(), w.head, 0, 0, "canvas", label, data, m)
	if err != nil {
		return nil, err
	}
	if err = s.promote(w, id, m); err != nil {
		return nil, err
	}
	return object{"id": pubid.Of(id)}, s.event(w.id, "version.canvas", label, id, w.assignee)
}

// Pinned snapshots can be opened as a new team project. Never update the
// linked canvas when an application version is adopted.
func (s *session) canvasVersion(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	var data struct {
		ID     pubid.ID `json:"canvas_version_id"`
		Canvas pubid.ID `json:"canvas_id"`
		Hash   string   `json:"revision"`
	}
	var raw []byte
	var project int64
	err = s.row(`SELECT v.draft_json,i.project_id FROM ai_work_versions v
    JOIN ai_work_instances i ON i.id=v.instance_id AND i.work_id=v.work_id
    WHERE v.kind='canvas' AND v.work_id=? AND v.id=?`, w.id, httpx.PathInt64(r, "version")).Scan(&raw, &project)
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(raw, &data) != nil {
		return nil, missing
	}
	var doc json.RawMessage
	err = s.row(`SELECT v.doc_json FROM ai_canvas_versions v JOIN ai_canvases c ON c.id=v.canvas_id
    JOIN ai_projects p ON p.id=c.project_id AND p.deleted_at IS NULL
    WHERE v.id=? AND c.id=? AND p.id=? AND p.user_id=? AND p.team_id=? AND SHA2(v.doc_json,256)=?`,
		data.ID, data.Canvas, project, s.owner, s.team, data.Hash).Scan(&doc)
	if err != nil {
		return nil, err
	}
	if !json.Valid(doc) {
		return nil, missing
	}
	return object{"canvas_json": doc}, nil
}
