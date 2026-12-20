package collab

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// One mutable draft per app instance and branch. All published versions hold
// immutable form data plus a mapping from logical outputs to exact renditions.
type manifest map[string]pubid.ID

func placeholders(n int) string { return strings.TrimSuffix(strings.Repeat("?,", n), ",") }
func appendIDs(args []any, ids []int64) []any {
	for _, id := range ids {
		args = append(args, id)
	}
	return args
}

func (s *session) instance(w work, id int64) error {
	var n int
	return s.row("SELECT 1 FROM ai_work_instances WHERE work_id=? AND id=?", w.id, id).Scan(&n)
}

func (s *session) draftInstance(w work, id int64, r *http.Request) error {
	var app string
	if err := s.row("SELECT app_id FROM ai_work_instances WHERE work_id=? AND id=?", w.id, id).Scan(&app); err != nil {
		return err
	}
	if expected := r.URL.Query().Get("app_id"); expected != "" && app != expected {
		return invalid("应用与工作实例不匹配")
	}
	return nil
}

func (s *session) branch(w work, proposal bool) (int64, error) {
	if s.role == "viewer" || !w.editable() {
		return 0, denied
	}
	if proposal {
		return s.uid, nil
	}
	if !w.editor {
		return 0, denied
	}
	return 0, nil
}

type draftState struct {
	Revision int64    `json:"revision"`
	BaseHead pubid.ID `json:"base_head"`
	Data     object   `json:"draft"`
	Author   pubid.ID `json:"author_id"`
	Updated  string   `json:"updated_at"`
}

type draftKey struct {
	instance int64
	branch   int64
	target   int64 // exact output version being redone, or zero for the full app
}

func (s *session) readDraft(w work, key draftKey) (draftState, error) {
	var d draftState
	if key.target != 0 {
		var active int
		if err := s.row("SELECT 1 FROM ai_work_outputs WHERE work_id=? AND instance_id=? AND current_id=?", w.id, key.instance, key.target).Scan(&active); errors.Is(err, sql.ErrNoRows) {
			return d, stale
		} else if err != nil {
			return d, err
		}
	}
	var data []byte
	err := s.row(`SELECT revision,COALESCE(base_head,0),draft_json,updated_by,updated_at
 FROM ai_work_drafts WHERE instance_id=? AND branch_user=? AND target_version_id=?`, key.instance, key.branch, key.target).Scan(&d.Revision, &d.BaseHead, &data, &d.Author, &d.Updated)
	if errors.Is(err, sql.ErrNoRows) {
		if key.branch != 0 {
			key.branch = 0
			d, err = s.readDraft(w, key)
			d.Revision = 0
			delete(d.Data, "reviewId")
			d.BaseHead = pubid.ID(w.head)
			return d, err
		}
		if key.target != 0 {
			return s.outputDraft(w, key)
		}
		d.Data = object{}
		d.BaseHead = pubid.ID(w.head)
		return d, nil
	}
	if err != nil {
		return d, err
	}
	err = json.Unmarshal(data, &d.Data)
	if parent, ok := d.Data["reviewId"].(string); ok {
		var one int
		if s.row("SELECT 1 FROM ai_flow_runs WHERE id=? AND team_id=? AND work_id=? AND status='awaiting_copy'", pubid.FromAny(parent), s.team, w.id).Scan(&one) != nil {
			delete(d.Data, "reviewId")
		}
	}
	return d, err
}
func (s *session) exposeDraft(d draftState) draftState {
	s.signValues(d.Data)
	return d
}
func (s *session) draft(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	id := httpx.QueryID(r, "instance")
	if err = s.draftInstance(w, id, r); err != nil {
		return nil, err
	}
	var branch int64
	if r.URL.Query().Get("proposal") == "1" {
		branch = s.uid
	}
	key, err := requestedDraft(r, id, branch)
	if err != nil {
		return nil, err
	}
	d, err := s.readDraft(w, key)
	return s.exposeDraft(d), err
}
func requestedDraft(r *http.Request, id, branch int64) (draftKey, error) {
	k := draftKey{instance: id, branch: branch, target: httpx.QueryID(r, "target_version")}
	if r.URL.Query().Has("target_version") && k.target <= 0 {
		return k, missing
	}
	return k, nil
}
func (s *session) putDraft(w work, key draftKey, base int64, data object, preserve bool) error {
	d, err := s.readDraft(w, key)
	if err != nil {
		return err
	}
	if d.Revision != base {
		return &apiError{409, "草稿已更新", s.exposeDraft(d)}
	}
	// An ordinary hand-off can overwrite an unsnapshotted draft even
	// without a CAS conflict. Keep the original author's version once when
	// a different editor takes over. Autosaves by one person stay cheap.
	if key.branch == 0 && d.Revision > 0 && len(d.Data) > 0 && (preserve || d.Author.Int64() != s.uid) && encoded(data) != encoded(d.Data) {
		m, err := s.snapshot(w.id, w.head)
		if err != nil {
			return err
		}
		if _, err = s.insert(`INSERT INTO ai_work_versions(work_id,instance_id,parent_id,created_by,kind,note,draft_json,manifest_json)
 VALUES(?,?,?,?,'backup','',?,?)`, w.id, key.instance, nullID(w.head), d.Author, encoded(d.Data), encoded(m)); err != nil {
			return err
		}
	}
	if key.branch == 0 || base == 0 {
		d.BaseHead = pubid.ID(w.head)
	}
	if err = s.exec(`INSERT INTO ai_work_drafts(instance_id,branch_user,target_version_id,revision,base_head,draft_json,updated_by)
 VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE revision=revision+1,base_head=VALUES(base_head),draft_json=VALUES(draft_json),updated_by=VALUES(updated_by),updated_at=NOW(3)`,
		key.instance, key.branch, key.target, base+1, nullID(d.BaseHead.Int64()), encoded(data), s.uid); err != nil {
		return err
	}
	if key.branch == 0 {
		if err = s.exec("UPDATE ai_work_items SET updated_at=NOW(3),status=IF(status='todo','active',status) WHERE id=?", w.id); err != nil {
			return err
		}
	}
	s.changed = true
	s.invalidation = "draft." + pubid.Encode(w.id)
	return nil
}
func (s *session) saveDraft(r *http.Request) (any, error) {
	var in struct {
		Preserve bool   `json:"preserve_previous"`
		Base     int64  `json:"base_revision"`
		Data     object `json:"draft"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	if in.Data == nil || in.Base < 0 {
		return nil, invalid("请提供有效草稿")
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	id := httpx.QueryID(r, "instance")
	if err = s.draftInstance(w, id, r); err != nil {
		return nil, err
	}
	branch, err := s.branch(w, r.URL.Query().Get("proposal") == "1")
	if err != nil {
		return nil, err
	}
	key, err := requestedDraft(r, id, branch)
	if err != nil {
		return nil, err
	}
	if err = s.capture(w.id, in.Data); err != nil {
		return nil, err
	}
	if err = s.putDraft(w, key, in.Base, in.Data, in.Preserve); err != nil {
		return nil, err
	}
	d, err := s.readDraft(w, key)
	return s.exposeDraft(d), err
}
func (s *session) snapshot(wid, vid int64) (manifest, error) {
	m := manifest{}
	if vid == 0 {
		return m, nil
	}
	var data []byte
	if err := s.row("SELECT manifest_json FROM ai_work_versions WHERE work_id=? AND id=?", wid, vid).Scan(&data); err != nil {
		return nil, err
	}
	return m, json.Unmarshal(data, &m)
}
func (s *session) outputs(wid int64, m manifest) ([]object, error) {
	args := []any{wid}
	filter := " AND v.id=o.current_id"
	if m != nil {
		if len(m) == 0 {
			return []object{}, nil
		}
		filter = " AND v.id IN (" + placeholders(len(m)) + ")"
		for _, id := range m {
			args = append(args, id)
		}
	}
	rows, err := s.list(`SELECT o.id,o.instance_id,o.slot,v.id output_version_id,v.created_by AS creator_id,v.run_id,v.item_index,v.value_index,v.value_json,v.created_at,
 IF(o.current_id=v.id,o.decision,'historical') AS decision
 FROM ai_work_outputs o JOIN ai_work_output_versions v ON v.output_id=o.id AND v.work_id=o.work_id WHERE o.work_id=?`+filter+` ORDER BY o.instance_id,
 CASE WHEN o.slot REGEXP '^[0-9]+:[0-9]+$' THEN 0 ELSE 1 END,
 CASE WHEN o.slot REGEXP '^[0-9]+:[0-9]+$' THEN CAST(SUBSTRING_INDEX(o.slot,':',1) AS UNSIGNED) END,
 CASE WHEN o.slot REGEXP '^[0-9]+:[0-9]+$' THEN CAST(SUBSTRING_INDEX(o.slot,':',-1) AS UNSIGNED) END, o.id`, args...)
	for _, row := range rows {
		s.signRecord(row)
	}
	return rows, err
}
func (s *session) addOutput(wid, instance, run, target int64, item, index int, slot string, value any) (int64, int64, error) {
	var err error
	if target == 0 {
		if slot == "" {
			var nonce [12]byte
			if _, err = rand.Read(nonce[:]); err != nil {
				return 0, 0, err
			}
			slot = fmt.Sprintf("manual:%x", nonce)
		}
		target, err = s.insert(`INSERT INTO ai_work_outputs(work_id,instance_id,slot) VALUES (?,?,?)
   ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, wid, instance, slot)
		if err != nil {
			return 0, 0, err
		}
	} else {
		var one int
		if err = s.row("SELECT 1 FROM ai_work_outputs WHERE work_id=? AND instance_id=? AND id=?", wid, instance, target).Scan(&one); err != nil {
			return 0, 0, err
		}
	}
	v, err := s.insert(`INSERT INTO ai_work_output_versions(output_id,work_id,run_id,item_index,value_index,created_by,value_json) VALUES (?,?,?,?,?,?,?)`,
		target, wid, nullID(run), item, index, s.uid, encoded(value))
	return target, v, err
}
func (s *session) record(wid, instance, parent, source, run int64, kind, note string, data object, m manifest) (int64, error) {
	return s.insert(`INSERT INTO ai_work_versions(work_id,instance_id,parent_id,source_id,run_id,created_by,kind,note,draft_json,manifest_json)
 VALUES (?,?,?,?,?,?,?,?,?,?)`, wid, instance, nullID(parent), nullID(source), nullID(run), s.uid, kind, shorten(note, 500), encoded(data), encoded(m))
}
func (s *session) promote(w work, id int64, m manifest) error {
	prev, err := s.snapshot(w.id, w.head)
	if err != nil {
		return err
	}
	for key, next := range m {
		if prev[key] == next {
			continue
		}
		output := pubid.FromAny(key)
		result, err := s.db.ExecContext(s.ctx, `UPDATE ai_work_outputs o JOIN ai_work_output_versions v ON v.output_id=o.id AND v.work_id=o.work_id
  SET o.current_id=v.id,o.decision='pending' WHERE o.id=? AND o.work_id=? AND v.id=?`, output, w.id, next)
		if err != nil {
			return err
		}
		if n, _ := result.RowsAffected(); n != 1 {
			return stale
		}
	}
	for key := range prev {
		if _, ok := m[key]; !ok {
			if err = s.exec("UPDATE ai_work_outputs SET current_id=NULL,decision='pending' WHERE work_id=? AND id=?", w.id, pubid.FromAny(key)); err != nil {
				return err
			}
		}
	}
	return s.exec("UPDATE ai_work_items SET head_id=?,status=IF(status='todo','active',status),updated_at=NOW(3),revision=revision+1 WHERE id=?", id, w.id)
}

const versionColumns = "v.id,v.instance_id,v.parent_id,v.source_id,v.run_id,v.created_by AS creator_id,v.kind,v.note,v.created_at"

func (s *session) versions(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	limit, off := page(r)
	return s.list("SELECT "+versionColumns+",JSON_LENGTH(v.manifest_json) output_count FROM ai_work_versions v WHERE v.work_id=? ORDER BY v.id DESC LIMIT ? OFFSET ?", w.id, limit, off)
}
func (s *session) viewVersion(wid, id int64) (object, error) {
	v, err := s.one("SELECT "+versionColumns+",v.draft_json FROM ai_work_versions v WHERE v.work_id=? AND v.id=?", wid, id)
	if err != nil {
		return nil, err
	}
	m, err := s.snapshot(wid, id)
	if err != nil {
		return nil, err
	}
	v["outputs"], err = s.outputs(wid, m)
	s.signRecord(v)
	return v, err
}
func (s *session) version(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	return s.viewVersion(w.id, httpx.PathInt64(r, "version"))
}

type versionInput struct {
	Remove        []pubid.ID `json:"remove_output_version_ids"`
	Instance      pubid.ID   `json:"instance_id"`
	TargetVersion pubid.ID   `json:"target_version_id"`
	Revision      int64      `json:"revision"`
	DraftRevision int64      `json:"draft_revision"`
	Proposal      bool       `json:"proposal"`
	Note          string     `json:"note"`
	Outputs       []struct {
		Kind   string   `json:"kind"`
		Text   string   `json:"text"`
		URL    string   `json:"url"`
		Label  string   `json:"label"`
		Target pubid.ID `json:"target_output_id"`
	} `json:"outputs"`
}

func (s *session) saveVersion(r *http.Request) (any, error) {
	var in versionInput
	if err := body(r, &in); err != nil {
		return nil, err
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	branch, err := s.branch(w, in.Proposal)
	if err != nil {
		return nil, err
	}
	if err = s.instance(w, in.Instance.Int64()); err != nil {
		return nil, err
	}
	if in.Revision != w.revision || len(in.Outputs) > 500 {
		return nil, stale
	}
	d, err := s.readDraft(w, draftKey{instance: in.Instance.Int64(), branch: branch, target: in.TargetVersion.Int64()})
	if err != nil {
		return nil, err
	}
	if d.Revision != in.DraftRevision {
		return nil, stale
	}
	base := w.head
	kind := "checkpoint"
	if in.Proposal {
		base = d.BaseHead.Int64()
		kind = "proposal"
	}
	m, err := s.snapshot(w.id, base)
	if err != nil {
		return nil, err
	}
	if len(in.Remove) > 0 {
		if len(in.Remove) > 500 || len(in.Outputs) > 0 || in.Proposal || in.TargetVersion > 0 {
			return nil, invalid("请单独选择要移出的结果")
		}
		// Only remove current, exact renditions. Old versions and notes remain
		// addressable and a later adoption can restore the original outputs.
		byVersion := map[pubid.ID]string{}
		for output, version := range m {
			byVersion[version] = output
		}
		for _, version := range in.Remove {
			output, ok := byVersion[version]
			if !ok {
				return nil, stale
			}
			delete(m, output)
			delete(byVersion, version)
		}
		kind = "removed"
	}
	for i, o := range in.Outputs {
		val := object{"kind": o.Kind, "label": shorten(o.Label, 191)}
		switch o.Kind {
		case "text":
			if !validText(o.Text, 100000) {
				return nil, invalid("请检查文本内容")
			}
			val["text"] = o.Text
		case "image", "video", "audio":
			f, err := s.findFile(o.URL)
			if err != nil {
				return nil, err
			}
			if f.kind != o.Kind {
				return nil, invalid("素材类型不匹配")
			}
			id, err := s.registerFile(w.id, f, "")
			if err != nil {
				return nil, err
			}
			val["url"] = fileRef(id)
		default:
			return nil, invalid("无效的交付类型")
		}
		oid, vid, err := s.addOutput(w.id, in.Instance.Int64(), 0, o.Target.Int64(), i, 0, "", val)
		if err != nil {
			return nil, err
		}
		m[pubid.Encode(oid)] = pubid.ID(vid)
	}
	id, err := s.record(w.id, in.Instance.Int64(), base, 0, 0, kind, in.Note, d.Data, m)
	if err != nil {
		return nil, err
	}
	if !in.Proposal {
		if err = s.promote(w, id, m); err != nil {
			return nil, err
		}
	}
	return object{"id": pubid.Of(id)}, s.event(w.id, "version."+kind, in.Note, id, w.assignee)
}
func (s *session) adopt(r *http.Request) (any, error) {
	var in struct {
		Revision      int64      `json:"revision"`
		DraftRevision int64      `json:"draft_revision"`
		Outputs       []pubid.ID `json:"output_ids"`
		Draft         bool       `json:"include_draft"`
		All           bool       `json:"all"`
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
	if !in.All && !in.Draft && len(in.Outputs) == 0 {
		return nil, invalid("请选择要采纳的内容")
	}
	src := httpx.PathInt64(r, "version")
	var instance, author int64
	var data []byte
	if err = s.row("SELECT instance_id,created_by,draft_json FROM ai_work_versions WHERE work_id=? AND id=?", w.id, src).Scan(&instance, &author, &data); err != nil {
		return nil, err
	}
	from, err := s.snapshot(w.id, src)
	if err != nil {
		return nil, err
	}
	m, err := s.snapshot(w.id, w.head)
	if err != nil {
		return nil, err
	}
	if in.All {
		m = from
	} else {
		for _, o := range in.Outputs {
			next, ok := from[o.String()]
			if !ok {
				return nil, missing
			}
			m[o.String()] = next
		}
	}
	d, err := s.readDraft(w, draftKey{instance: instance})
	if err != nil {
		return nil, err
	}
	if in.Draft {
		if d.Revision != in.DraftRevision {
			return nil, stale
		}
		d.Data = nil
		if err = json.Unmarshal(data, &d.Data); err != nil {
			return nil, err
		}
		if err = s.putDraft(w, draftKey{instance: instance}, in.DraftRevision, d.Data, true); err != nil {
			return nil, err
		}
	}
	id, err := s.record(w.id, instance, w.head, src, 0, "adopted", "", d.Data, m)
	if err != nil {
		return nil, err
	}
	if err = s.promote(w, id, m); err != nil {
		return nil, err
	}
	return object{"id": pubid.Of(id)}, s.event(w.id, "version.adopted", "", id, w.assignee, author)
}
