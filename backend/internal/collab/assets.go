package collab

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

const filePrefix = "/storage/private/team/"
const refPrefix = "team-asset:"

func fileRef(id int64) string { return refPrefix + pubid.Encode(id) }
func (s *session) signed(id int64) string {
	// Put the user, team and expiry inside the signed path. The responder also
	// rechecks membership, so removed members do not retain a usable signed URL.
	expiry := (time.Now().Unix()/300 + 3) * 300
	return s.Files.SignTeamURL(fmt.Sprintf("%s%s/%s/%d/%s", filePrefix, pubid.Encode(s.team), pubid.Encode(s.uid), expiry, pubid.Encode(id)))
}
func fileID(raw string) int64 {
	if strings.HasPrefix(raw, refPrefix) {
		return pubid.FromAny(strings.TrimPrefix(raw, refPrefix))
	}
	if !strings.HasPrefix(raw, filePrefix) {
		return 0
	}
	return pubid.FromAny(path.Base(strings.SplitN(raw, "?", 2)[0]))
}
func (a *Service) file(w http.ResponseWriter, r *http.Request) {
	s := a.request(r)
	s.team = httpx.PathInt64(r, "team")
	s.uid = httpx.PathInt64(r, "user")
	expiry, _ := strconv.ParseInt(r.PathValue("expires"), 10, 64)
	id := httpx.PathInt64(r, "file")
	if expiry <= time.Now().Unix() || !a.Files.VerifyTeamURL(r.URL.Path, r.URL.Query().Get("sig")) || s.authenticate() != nil {
		http.NotFound(w, r)
		return
	}
	var ref string
	if s.row("SELECT url FROM ai_work_assets WHERE team_id=? AND id=?", s.team, id).Scan(&ref) != nil || !safeRef(ref) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if storage.IsImageCDN(ref) {
		raw, mime, err := a.Files.ReadBytes(ref)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", mime)
		http.ServeContent(w, r, "media", time.Time{}, bytes.NewReader(raw))
		return
	}
	name := strings.TrimPrefix(ref, "/storage/")
	f, err := a.Files.PublicFS().Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	if width := r.URL.Query().Get("width"); width != "" {
		a.Files.ServePreview(w, r, f, name, width)
		return
	}
	http.ServeContent(w, r, path.Base(name), info.ModTime(), f)
}
func safeRef(raw string) bool {
	return storage.IsImageCDN(raw) || (strings.HasPrefix(raw, "/storage/") && !strings.HasPrefix(raw, storage.PrivatePrefix) &&
		!strings.ContainsAny(raw, "?#\\%") && !strings.Contains(raw, "..") && path.Clean(raw) == raw)
}

// Visit only JSON values, never interpret user-supplied keys as properties.
func visit(v any, fn func(string) (string, error)) (any, error) {
	switch x := v.(type) {
	case string:
		return fn(x)
	case []any:
		for i, a := range x {
			n, err := visit(a, fn)
			if err != nil {
				return nil, err
			}
			x[i] = n
		}
	case object:
		for k, a := range x {
			n, err := visit(a, fn)
			if err != nil {
				return nil, err
			}
			x[k] = n
		}
	}
	return v, nil
}
func (s *session) signValues(data any) {
	_, _ = visit(data, func(x string) (string, error) {
		if strings.HasPrefix(x, refPrefix) && fileID(x) > 0 {
			return s.signed(fileID(x)), nil
		}
		return x, nil
	})
}
func (s *session) signRecord(m object) {
	for k, v := range m {
		raw, ok := v.(json.RawMessage)
		if !ok {
			continue
		}
		var data any
		if json.Unmarshal(raw, &data) != nil {
			continue
		}
		s.signValues(data)
		m[k] = data
	}
}

type fileInfo struct {
	id, asset        int64
	url, kind, label string
}

func (s *session) findFile(raw string) (fileInfo, error) {
	var f fileInfo
	var err error
	if id := fileID(raw); id > 0 {
		err = s.row("SELECT id,COALESCE(asset_id,0),url,media_type,label FROM ai_work_assets WHERE id=? AND team_id=?", id, s.team).Scan(&f.id, &f.asset, &f.url, &f.kind, &f.label)
	} else if safeRef(raw) {
		err = s.row("SELECT id,url,type,COALESCE(original_filename,filename) FROM ai_assets WHERE user_id=? AND url=? AND BINARY url=? LIMIT 1 FOR SHARE", s.uid, raw, raw).Scan(&f.asset, &f.url, &f.kind, &f.label)
	} else {
		return f, denied
	}
	if err == sql.ErrNoRows {
		return f, invalid("仅可使用本人或团队已授权的素材")
	}
	if err == nil && !safeRef(f.url) {
		return f, denied
	}
	return f, err
}
func (s *session) registerFile(wid int64, f fileInfo, category string) (int64, error) {
	if !safeRef(f.url) {
		return 0, denied
	}
	hash := sha256.Sum256([]byte(f.url))
	return s.insert(`INSERT INTO ai_work_assets(team_id,work_id,asset_id,created_by,label,category,media_type,url,url_hash)
 VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, s.team, wid, nullID(f.asset), s.uid, shorten(f.label, 191), shorten(category, 48), f.kind, f.url, hash[:])
}
func (s *session) capture(wid int64, data any) error {
	if err := sharedForm(data, ""); err != nil {
		return err
	}
	seen := map[string]string{}
	_, err := visit(data, func(raw string) (string, error) {
		if strings.HasPrefix(raw, "data:") || strings.HasPrefix(raw, "blob:") {
			return "", invalid("请等待素材上传完成")
		}
		if !strings.HasPrefix(raw, refPrefix) && !strings.HasPrefix(raw, "/storage/") && !storage.IsImageCDN(raw) {
			return raw, nil
		}
		if ref, ok := seen[raw]; ok {
			return ref, nil
		}
		f, err := s.findFile(raw)
		if err != nil {
			return "", err
		}
		id, err := s.registerFile(wid, f, "")
		if err != nil {
			return "", err
		}
		seen[raw] = fileRef(id)
		return seen[raw], nil
	})
	return err
}
func (s *session) assets(r *http.Request) (any, error) {
	wid := httpx.QueryID(r, "work_id")
	limit, off := page(r)
	q := shorten(strings.TrimSpace(r.URL.Query().Get("q")), 120)
	list, err := s.list(`SELECT id,label,category,media_type,created_by AS creator_id,created_at FROM ai_work_assets
		WHERE team_id=? AND work_id=? AND (?='' OR LOCATE(?,label)>0 OR LOCATE(?,category)>0)
		ORDER BY id DESC LIMIT ? OFFSET ?`, s.team, wid, q, q, q, limit, off)
	if err != nil {
		return nil, err
	}
	for _, item := range list {
		item["url"] = s.signed(pubid.FromAny(item["id"]))
	}
	return list, nil
}
func (s *session) attach(r *http.Request) (any, error) {
	if s.role == "viewer" {
		return nil, denied
	}
	var in struct {
		Work                 pubid.ID `json:"work_id"`
		URL, Label, Category string
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	if in.Work > 0 {
		w, err := s.work(in.Work.Int64())
		if err != nil {
			return nil, err
		}
		if !w.editor || !w.editable() {
			return nil, denied
		}
	}
	f, err := s.findFile(in.URL)
	if err != nil {
		return nil, err
	}
	if in.Label != "" {
		f.label = in.Label
	}
	id, err := s.registerFile(in.Work.Int64(), f, in.Category)
	if err != nil {
		return nil, err
	}
	return object{"id": pubid.Of(id), "url": s.signed(id)}, s.event(in.Work.Int64(), "asset.shared", f.label, id)
}

// Never persist ephemeral provider links or a person's private model selection
// in shared form state. Plain prompt text may contain links, media fields may not.
func sharedForm(v any, field string) error {
	switch x := v.(type) {
	case object:
		for k, val := range x {
			name := strings.ToLower(strings.ReplaceAll(k, "_", ""))
			switch name {
			case "talentid", "talentname", "remoteurl":
				delete(x, k)
			default:
				if err := sharedForm(val, name); err != nil {
					return err
				}
			}
		}
	case []any:
		for _, val := range x {
			if err := sharedForm(val, field); err != nil {
				return err
			}
		}
	case string:
		if strings.HasSuffix(field, "url") || field == "src" || field == "image" || field == "images" || field == "video" || field == "audio" || field == "poster" {
			raw := strings.TrimSpace(x)
			if raw == "" || strings.HasPrefix(raw, refPrefix) || strings.HasPrefix(raw, "/storage/") || storage.IsImageCDN(raw) {
				return nil
			}
			if strings.Contains(raw, ":") || strings.HasPrefix(raw, "/") || strings.HasSuffix(field, "url") || field == "src" {
				return invalid("请先将外部媒体导入素材库")
			}
		}
	}
	return nil
}
