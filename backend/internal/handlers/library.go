package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// The account library shares assets across projects and apps.
// Show uploads, imports and favorited outputs by default. Other generated images may be intermediate masks or backdrops.
// Keep an all-results tab. Hiding a library entry must retain files used in canvases or runs.

const libraryCols = `id, type, source, filename, original_filename, group_name, library_tags, favorite, width, height, duration, url, created_at, mime_type, file_size, metadata_json`

func scanLibraryRow(rows interface{ Scan(...any) error }) (map[string]any, error) {
	var id int64
	var typ, src, fname, url, ca string
	var orig, group, tags, mime, metaRaw sql.NullString
	var fav int
	var cw, ch, dur, size sql.NullInt64
	if err := rows.Scan(&id, &typ, &src, &fname, &orig, &group, &tags, &fav, &cw, &ch, &dur, &url, &ca, &mime, &size, &metaRaw); err != nil {
		return nil, err
	}
	name := fname
	if orig.Valid && strings.TrimSpace(orig.String) != "" {
		name = orig.String
	}
	out := map[string]any{
		"id":         pubid.Of(id),
		"tags":       tags.String,
		"type":       typ,
		"mime_type":  db.NullStr(mime),
		"file_size":  db.NullInt64(size),
		"source":     src,
		"name":       name,
		"group":      db.NullStr(group),
		"favorite":   fav == 1,
		"width":      db.NullInt64(cw),
		"height":     db.NullInt64(ch),
		"duration":   db.NullInt64(dur),
		"url":        url,
		"created_at": ca,
	}
	if metaRaw.Valid && strings.TrimSpace(metaRaw.String) != "" {
		var meta map[string]any
		if json.Unmarshal([]byte(metaRaw.String), &meta) == nil {
			if typ == "video" {
				if duration, ok := meta["duration_s"].(float64); ok && duration > 0 {
					out["duration"] = duration
				}
				if cues, ok := meta["transcript_cues"].([]any); ok && len(cues) > 0 {
					out["transcript_cues"] = cues
				}
			}
			for _, k := range []string{"poster_url", "platform", "author", "transcript", "source_url"} {
				if s, ok := meta[k].(string); ok && strings.TrimSpace(s) != "" {
					out[k] = strings.TrimSpace(s)
				}
			}
		}
	}
	return out, nil
}

// Apply the same precedence as libraryKind BEFORE pagination. Legacy assets can
// have a default image type, and PDF and archives share the 'other' storage type.
const libraryKindSQL = `(CASE
    WHEN mime_type LIKE 'application/pdf%' THEN 'pdf'
    WHEN mime_type LIKE 'audio/%' THEN 'audio'
    WHEN mime_type LIKE 'image/%' THEN 'image'
    WHEN LOWER(SUBSTRING_INDEX(filename, '.', -1)) IN ('mp3','wav','m4a','aac','flac','oga','ogg','opus','weba','aiff') THEN 'audio'
    WHEN mime_type LIKE 'video/%' THEN 'video'
    WHEN LOWER(filename) LIKE '%.pdf' THEN 'pdf'
    WHEN LOWER(SUBSTRING_INDEX(filename, '.', -1)) IN ('mp4','webm','mov','m4v','avi','mkv','ogv') THEN 'video'
    WHEN LOWER(SUBSTRING_INDEX(filename, '.', -1)) IN ('txt','zip') THEN 'other'
    WHEN type IN ('audio','video') THEN type
    WHEN type = 'image' OR LOWER(SUBSTRING_INDEX(filename, '.', -1)) IN ('jpg','jpeg','png','webp','gif','avif','svg','bmp','heic','tif','tiff') THEN 'image'
    ELSE 'other' END)`

// ListLibrary: GET /api/assets?scope=photos|favorites|generated|all&type=image|video|audio|pdf|other
func (a *App) ListLibrary(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	q := r.URL.Query()
	where := []string{"user_id = ?", "hidden = 0"}
	args := []any{uid}
	switch q.Get("scope") {
	case "trash":
		where = []string{"user_id = ?", "hidden = 1"}
	case "favorites":
		where = append(where, "favorite = 1")
	case "generated":
		where = append(where, "source = 'ai_generated'")
	case "all":
		where = append(where, "(source <> 'ai_generated' OR favorite = 1)")
	default: // photos includes uploaded and imported originals.
		where = append(where, "source IN ('upload','external')")
	}
	switch t := q.Get("type"); t {
	case "image", "video", "audio", "pdf", "other":
		where = append(where, libraryKindSQL+" = ?")
		args = append(args, t)
	}
	if g, ok := q["group"]; ok {
		if strings.TrimSpace(g[0]) == "" {
			where = append(where, "(group_name IS NULL OR group_name = '')")
		} else {
			where = append(where, "group_name = ?")
			args = append(args, strings.TrimSpace(g[0]))
		}
	}
	terms := strings.Fields(strings.ToLower(q.Get("q")))
	if len(terms) > 10 {
		httpx.Error(w, "too_many_search_terms", http.StatusBadRequest)
		return
	}
	for _, term := range terms {
		var parts []string
		for _, word := range libraryAliases(term) {
			like := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(word) + "%"
			for _, column := range []string{"original_filename", "filename", "group_name", "library_tags"} {
				parts = append(parts, "LOWER("+column+") LIKE ? ESCAPE '!'")
				args = append(args, like)
			}
		}
		where = append(where, "("+strings.Join(parts, " OR ")+")")
	}
	if before := httpx.QueryID(r, "before_id"); before > 0 {
		where = append(where, "id < ?")
		args = append(args, before)
	}
	limit := httpx.QueryInt(r, "limit", 60)
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	args = append(args, limit+1)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT `+libraryCols+` FROM ai_assets WHERE `+strings.Join(where, " AND ")+` ORDER BY id DESC LIMIT ?`, args...)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		if m, err := scanLibraryRow(rows); err == nil {
			list = append(list, m)
		}
	}
	var next any
	if len(list) > limit {
		list = list[:limit]
		next = list[limit-1]["id"]
	}
	httpx.OK(w, map[string]any{"items": list, "next_before_id": next})
}

// ListAssetGroups returns product groups with counts of photos and favorites.
func (a *App) ListAssetGroups(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT COALESCE(group_name, ''), COUNT(*) FROM ai_assets
		WHERE user_id = ? AND hidden = 0 AND (source <> 'ai_generated' OR favorite = 1)
		GROUP BY COALESCE(group_name, '') ORDER BY MAX(id) DESC`, uid)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var name string
		var n int
		if rows.Scan(&name, &n) == nil {
			out = append(out, map[string]any{"name": name, "count": n})
		}
	}
	httpx.OK(w, out)
}

func libraryAliases(term string) []string {
	for _, group := range []string{"白色 white", "黑色 black", "针织 knit", "棉质 cotton", "牛仔 denim", "夹克 jacket", "短发 bob", "模特 model", "服装 garment", "场景 scene", "姿势 pose", "光影 lighting", "风格 style", "全身 fullbody", "侧身 profile", "自然光 daylight", "柔光 softlight", "宽松 oversized", "棚拍 studio", "连衣裙 dress", "亚麻 linen", "真丝 silk"} {
		for _, v := range strings.Fields(group) {
			if term == v {
				return strings.Fields(group)
			}
		}
	}
	return []string{term}
}

type assetPatch struct {
	Tags     *string `json:"tags"`
	Group    *string `json:"group"`
	Favorite *bool   `json:"favorite"`
	Name     *string `json:"name"`
	Hidden   *bool   `json:"hidden"`
}

func libraryTags(raw string) string {
	return strings.Join(strings.Fields(strings.NewReplacer(",", " ", "，", " ").Replace(raw)), " ")
}

func (p *assetPatch) sets() ([]string, []any, string) {
	var sets []string
	var args []any
	if p.Tags != nil {
		tags := libraryTags(*p.Tags)
		if len([]rune(tags)) > 512 {
			return nil, nil, "tags_too_long"
		}
		sets = append(sets, "library_tags = ?")
		args = append(args, tags)
	}
	if p.Group != nil {
		g := strings.TrimSpace(*p.Group)
		if len([]rune(g)) > 120 {
			return nil, nil, "group_too_long"
		}
		if g == "" {
			sets = append(sets, "group_name = NULL")
		} else {
			sets = append(sets, "group_name = ?")
			args = append(args, g)
		}
	}
	if p.Favorite != nil {
		sets = append(sets, "favorite = ?")
		args = append(args, boolInt(*p.Favorite))
	}
	if p.Name != nil {
		n := strings.TrimSpace(*p.Name)
		if n == "" || len([]rune(n)) > 200 {
			return nil, nil, "invalid_name"
		}
		sets = append(sets, "original_filename = ?")
		args = append(args, n)
	}
	if p.Hidden != nil {
		sets = append(sets, "hidden = ?")
		args = append(args, boolInt(*p.Hidden))
	}
	return sets, args, ""
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// UpdateLibraryAsset: PUT /api/assets/{id} {group?, favorite?, name?, hidden?}
func (a *App) UpdateLibraryAsset(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	var p assetPatch
	if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	sets, args, bad := p.sets()
	if bad != "" {
		httpx.Error(w, bad, http.StatusUnprocessableEntity)
		return
	}
	if len(sets) == 0 {
		httpx.Error(w, "nothing_to_update", http.StatusUnprocessableEntity)
		return
	}
	args = append(args, id, uid)
	res, err := a.DB.ExecContext(r.Context(), `UPDATE ai_assets SET `+strings.Join(sets, ", ")+` WHERE id = ? AND user_id = ?`, args...)
	if err != nil {
		httpx.Error(w, "update_failed", http.StatusInternalServerError)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var one int
		if a.DB.QueryRowContext(r.Context(), `SELECT 1 FROM ai_assets WHERE id = ? AND user_id = ?`, id, uid).Scan(&one) != nil {
			httpx.Error(w, "asset_not_found", http.StatusNotFound)
			return
		}
	}
	row := a.DB.QueryRowContext(r.Context(), `SELECT `+libraryCols+` FROM ai_assets WHERE id = ? AND user_id = ?`, id, uid)
	m, err := scanLibraryRow(row)
	if err != nil {
		httpx.Error(w, "asset_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, m)
}

// FavoriteAssetByURL resolves an owned asset from its result or canvas URL and updates its favorite status.
func (a *App) FavoriteAssetByURL(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		URL      string  `json:"url"`
		Favorite *bool   `json:"favorite"`
		Group    *string `json:"group"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.URL) == "" {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	u := body.URL
	if !storage.IsImageCDN(u) {
		if i := strings.Index(u, "?"); i >= 0 {
			u = u[:i]
		}
		if i := strings.Index(u, "/storage/"); i > 0 {
			u = u[i:]
		}
	}
	var id int64
	if err := a.DB.QueryRowContext(r.Context(), `SELECT id FROM ai_assets WHERE user_id = ? AND url = ? ORDER BY id DESC LIMIT 1`, uid, u).Scan(&id); err != nil {
		httpx.Error(w, "asset_not_found", http.StatusNotFound, map[string]any{"message": "只能收藏自己账号里的图片"})
		return
	}
	fav := true
	if body.Favorite != nil {
		fav = *body.Favorite
	}
	p := assetPatch{Favorite: &fav, Group: body.Group, Hidden: new(bool)}
	sets, args, bad := p.sets()
	if bad != "" {
		httpx.Error(w, bad, http.StatusUnprocessableEntity)
		return
	}
	args = append(args, id, uid)
	if _, err := a.DB.ExecContext(r.Context(), `UPDATE ai_assets SET `+strings.Join(sets, ", ")+` WHERE id = ? AND user_id = ?`, args...); err != nil {
		httpx.Error(w, "update_failed", http.StatusInternalServerError)
		return
	}
	row := a.DB.QueryRowContext(r.Context(), `SELECT `+libraryCols+` FROM ai_assets WHERE id = ? AND user_id = ?`, id, uid)
	m, err := scanLibraryRow(row)
	if err != nil {
		httpx.Error(w, "asset_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, m)
}
