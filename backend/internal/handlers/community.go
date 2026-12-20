package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"creator-backend/internal/billing"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

type communityInput struct {
	Title    string   `json:"title"`
	Body     string   `json:"body"`
	Link     string   `json:"link"`
	Preview  []string `json:"preview"`
	Project  pubid.ID `json:"project_id"`
	Revision string   `json:"revision"`
	Access   string   `json:"access"`
	Price    int      `json:"price"`
	Consent  bool     `json:"consent"`
}

func (p *communityInput) valid() bool {
	p.Title, p.Body, p.Link = strings.TrimSpace(p.Title), strings.TrimSpace(p.Body), strings.TrimSpace(p.Link)
	if p.Title == "" || utf8.RuneCountInString(p.Title) > 100 || utf8.RuneCountInString(p.Body) > 4000 || len(p.Preview) > 9 || !p.Consent {
		return false
	}
	if p.Body == "" && p.Link == "" && len(p.Preview) == 0 {
		return false
	}
	if p.Link != "" {
		u, err := url.Parse(p.Link)
		if err != nil || len(p.Link) > 1024 || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || strings.Contains(p.Link, "\\") {
			return false
		}
	}
	switch p.Access {
	case "reference":
		return p.Price == 0
	case "free", "paid":
		return p.Project > 0 && p.Revision != "" && ((p.Access == "free" && p.Price == 0) || (p.Access == "paid" && p.Price > 0 && p.Price <= 100000))
	}
	return false
}

func communityError(w http.ResponseWriter, err error) {
	var insufficient *billing.InsufficientError
	switch {
	case errors.Is(err, sql.ErrNoRows):
		httpx.Error(w, "作品不存在或已下架", 404)
	case errors.Is(err, errCommunityStale):
		httpx.Error(w, err.Error(), 409)
	case errors.Is(err, errCommunityBoard), errors.Is(err, errCommunityAsset):
		httpx.Error(w, err.Error(), 422)
	case errors.As(err, &insufficient):
		httpx.Error(w, "可用积分不足，未扣费", 402)
	default:
		httpx.Error(w, "db_error", 500)
	}
}

func (a *App) communityPublish(system bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, uid := r.Context(), httpx.UserID(r)
		var p communityInput
		if httpx.ReadJSON(r, &p) != nil || !p.valid() {
			httpx.Error(w, "请检查作品内容、来源链接、授权和积分设置", 422)
			return
		}
		if p.Access == "paid" && !a.Billing.Enabled() {
			httpx.Error(w, "积分结算暂不可用", 409)
			return
		}
		tx, err := a.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
		if err != nil {
			communityError(w, err)
			return
		}
		defer tx.Rollback()
		s := communitySnapshot{files: map[string]string{}}
		if p.Access != "reference" {
			if err = s.load(ctx, tx, uid, p); err != nil {
				communityError(w, err)
				return
			}
		} else {
			for _, u := range p.Preview {
				s.files[u] = ""
			}
		}
		preview, ids, err := a.communityMedia(ctx, tx, uid, &s, p)
		if err != nil {
			communityError(w, err)
			return
		}
		kind := "text"
		for _, m := range preview {
			kind = m.Type
			if kind == "video" {
				break
			}
		}
		data, _ := json.Marshal(preview)
		source := "user"
		if system {
			source = "system"
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO ai_community_posts
			(author_id,source,title,body,link,kind,preview_json,access_mode,price,canvas_json,canvas_width,canvas_height,element_count,media_count)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, uid, source, p.Title, p.Body, p.Link, kind, string(data), p.Access, p.Price, s.doc, s.width, s.height, s.elements, len(ids))
		if err != nil {
			communityError(w, err)
			return
		}
		post, _ := res.LastInsertId()
		if len(ids) > 0 {
			args := []any{post, uid}
			for _, id := range ids {
				args = append(args, id)
			}
			res, err = tx.ExecContext(ctx, `INSERT INTO ai_community_assets(post_id,url,type,filename,mime_type,file_size,width,height,duration)
				SELECT ?,url,type,filename,mime_type,file_size,width,height,duration FROM ai_assets WHERE user_id=? AND id IN (?`+strings.Repeat(",?", len(ids)-1)+")", args...)
			if err != nil {
				communityError(w, err)
				return
			}
			if n, _ := res.RowsAffected(); n != int64(len(ids)) {
				communityError(w, errCommunityAsset)
				return
			}
		}
		if err = tx.Commit(); err != nil {
			communityError(w, err)
			return
		}
		httpx.OK(w, map[string]any{"id": pubid.Of(post)}, 201)
	}
}

func (a *App) communityList(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	q, uid := r.URL.Query(), httpx.UserID(r)
	where := []string{"p.removed_at IS NULL"}
	args := []any{uid, uid}
	if q.Has("id") {
		where = append(where, "p.id=?")
		args = append(args, httpx.QueryID(r, "id"))
	}
	switch q.Get("scope") {
	case "mine":
		where = append(where, "p.author_id=?")
		args = append(args, uid)
	case "saved":
		where = append(where, "s.user_id IS NOT NULL")
	}
	for param, col := range map[string]string{"source": "p.source", "access": "p.access_mode", "kind": "p.kind"} {
		if v := q.Get(param); v != "" {
			if param == "access" && v == "remix" {
				where = append(where, "p.access_mode<>'reference'")
				continue
			}
			where = append(where, col+"=?")
			args = append(args, v)
		}
	}
	if term := strings.TrimSpace(q.Get("q")); term != "" {
		where = append(where, `(LOCATE(?,p.title)>0 OR LOCATE(?,p.body)>0 OR (p.source='user' AND LOCATE(?,u.name)>0)
			OR LOCATE(LOWER(?),LOWER(CAST(JSON_EXTRACT(p.translations,'$.*.title','$.*.body') AS CHAR)))>0)`)
		args = append(args, term, term, term, term)
	}
	if before := httpx.QueryID(r, "before"); before > 0 {
		where = append(where, "p.id<?")
		args = append(args, before)
	}
	const limit = 24
	args = append(args, limit+1)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT p.id,COALESCE(p.author_id,0),IF(p.source='user',COALESCE(u.name,''),''),
		p.source,p.title,p.body,p.link,COALESCE(p.example_app,''),COALESCE(p.translations,JSON_OBJECT()),p.kind,p.preview_json,p.access_mode,p.price,p.element_count,p.media_count,p.created_at,
		s.user_id IS NOT NULL,m.user_id IS NOT NULL,copy.id,
		(SELECT COUNT(*) FROM ai_community_saves WHERE post_id=p.id),
		(SELECT COUNT(*) FROM ai_community_remixes WHERE post_id=p.id)
		FROM ai_community_posts p LEFT JOIN users u ON u.id=p.author_id
		LEFT JOIN ai_community_saves s ON s.user_id=? AND s.post_id=p.id
		LEFT JOIN ai_community_remixes m ON m.user_id=? AND m.post_id=p.id
		LEFT JOIN ai_projects copy ON copy.id=m.project_id AND copy.user_id=m.user_id AND copy.deleted_at IS NULL
		WHERE `+strings.Join(where, " AND ")+` ORDER BY p.id DESC LIMIT ?`, args...)
	if err != nil {
		communityError(w, err)
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, authorID int64
		var author, source, title, body, link, example, kind, access, created string
		var preview, translations json.RawMessage
		var saved, unlocked bool
		var price, elements, media, saves, remixes int
		var copyID sql.NullInt64
		if err = rows.Scan(&id, &authorID, &author, &source, &title, &body, &link, &example, &translations, &kind, &preview, &access, &price, &elements, &media, &created, &saved, &unlocked, &copyID, &saves, &remixes); err != nil {
			communityError(w, err)
			return
		}
		items = append(items, map[string]any{
			"id": pubid.Of(id), "mine": uid == authorID, "author": author, "source": source, "title": title, "body": body, "link": link, "example_app": example, "translations": translations,
			"kind": kind, "preview": preview, "access": access, "price": price, "elements": elements, "media": media, "created_at": created,
			"saved": saved, "unlocked": unlocked, "copy_id": pubid.OfNull(copyID), "saves": saves, "remixes": remixes,
		})
	}
	if err = rows.Err(); err != nil {
		communityError(w, err)
		return
	}
	httpx.OK(w, map[string]any{"items": items[:min(limit, len(items))], "more": len(items) > limit})
}

func (a *App) communitySave(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Saved *bool `json:"saved"`
	}
	if httpx.ReadJSON(r, &p) != nil || p.Saved == nil {
		httpx.Error(w, "invalid_json", 400)
		return
	}
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	stmt := "DELETE FROM ai_community_saves WHERE user_id=? AND post_id=?"
	if *p.Saved {
		stmt = `INSERT INTO ai_community_saves(user_id,post_id) SELECT ?,id FROM ai_community_posts WHERE id=? AND removed_at IS NULL
			ON DUPLICATE KEY UPDATE user_id=ai_community_saves.user_id`
	}
	res, err := a.DB.ExecContext(r.Context(), stmt, uid, id)
	if err != nil {
		communityError(w, err)
		return
	}
	if n, _ := res.RowsAffected(); *p.Saved && n == 0 {
		var found int
		if err = a.DB.QueryRowContext(r.Context(), "SELECT 1 FROM ai_community_posts WHERE id=? AND removed_at IS NULL", id).Scan(&found); err != nil {
			communityError(w, err)
			return
		}
	}
	httpx.OK(w, *p.Saved)
}

// Revoking the snapshot leaves only the explicitly selected public previews.
func (a *App) communityRevoke(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), httpx.PathInt64(r, "id")
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		communityError(w, err)
		return
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `UPDATE ai_community_posts SET access_mode='reference',price=0,canvas_json=NULL,
		element_count=0,media_count=JSON_LENGTH(preview_json) WHERE id=? AND author_id=? AND removed_at IS NULL AND canvas_json IS NOT NULL`, id, httpx.UserID(r))
	if err != nil {
		communityError(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		communityError(w, sql.ErrNoRows)
		return
	}
	if _, err = tx.ExecContext(ctx, `DELETE a FROM ai_community_assets a JOIN ai_community_posts p ON p.id=a.post_id
		WHERE p.id=? AND NOT JSON_CONTAINS(p.preview_json,JSON_OBJECT('url',a.url))`, id); err != nil {
		communityError(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		communityError(w, err)
		return
	}
	httpx.OK(w, true)
}

func (a *App) communityRemove(admin bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, uid, id := r.Context(), httpx.UserID(r), httpx.PathInt64(r, "id")
		tx, err := a.DB.BeginTx(ctx, nil)
		if err != nil {
			communityError(w, err)
			return
		}
		defer tx.Rollback()
		res, err := tx.ExecContext(ctx, `UPDATE ai_community_posts SET removed_at=NOW(),canvas_json=NULL,preview_json=JSON_ARRAY()
			WHERE id=? AND (author_id=? OR ?) AND removed_at IS NULL`, id, uid, admin)
		if err != nil {
			communityError(w, err)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			communityError(w, sql.ErrNoRows)
			return
		}
		if _, err = tx.ExecContext(ctx, "DELETE FROM ai_community_assets WHERE post_id=?", id); err != nil {
			communityError(w, err)
			return
		}
		if err = tx.Commit(); err != nil {
			communityError(w, err)
			return
		}
		httpx.OK(w, true)
	}
}

// Lock the published version before checking the entitlement. Retries reuse
// the personal copy, including after a lost response or a concurrent request.
func (a *App) communityRemix(w http.ResponseWriter, r *http.Request) {
	home, ok := a.homeWorkspace(w, r)
	if !ok {
		return
	}
	ctx, uid, id := r.Context(), httpx.UserID(r), httpx.PathInt64(r, "id")
	var p struct {
		Expected *int `json:"expected_price"`
	}
	if httpx.ReadJSON(r, &p) != nil || p.Expected == nil {
		httpx.Error(w, "请确认复刻价格", 422)
		return
	}
	tx, err := a.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		communityError(w, err)
		return
	}
	defer tx.Rollback()
	var owner int64
	var name, doc string
	var price, width, height, count int
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(author_id,0),title,canvas_json,canvas_width,canvas_height,price,media_count
		FROM ai_community_posts WHERE id=? AND removed_at IS NULL AND access_mode IN ('free','paid') AND canvas_json IS NOT NULL FOR UPDATE`, id).
		Scan(&owner, &name, &doc, &width, &height, &price, &count)
	if err != nil {
		communityError(w, err)
		return
	}
	var existing sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT p.id FROM ai_community_remixes m LEFT JOIN ai_projects p
		ON p.id=m.project_id AND p.user_id=m.user_id AND p.deleted_at IS NULL WHERE m.user_id=? AND m.post_id=?`, uid, id).Scan(&existing)
	if err != nil && err != sql.ErrNoRows {
		communityError(w, err)
		return
	}
	if existing.Valid {
		httpx.OK(w, map[string]any{"project_id": pubid.OfNull(existing), "charged": 0})
		return
	}
	if owner == uid || err == nil {
		price = 0
	}
	if *p.Expected != price {
		httpx.Error(w, "请确认复刻价格", 409)
		return
	}
	rows, err := tx.QueryContext(ctx, "SELECT url FROM ai_community_assets WHERE post_id=?", id)
	if err != nil {
		communityError(w, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var u string
		if rows.Scan(&u) != nil || !a.communityFile(u) {
			communityError(w, errCommunityAsset)
			return
		}
		count--
	}
	if err = rows.Err(); err != nil {
		communityError(w, err)
		return
	}
	if count != 0 {
		communityError(w, errCommunityAsset)
		return
	}
	if price > 0 {
		if !a.Billing.Enabled() {
			httpx.Error(w, "积分结算暂不可用", 409)
			return
		}
		if err = a.Billing.ChargeRemix(ctx, tx, uid, id, price); err != nil {
			communityError(w, err)
			return
		}
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO ai_projects(user_id,team_id,name,cover_url)
		SELECT ?,?,title,IF(JSON_UNQUOTE(JSON_EXTRACT(preview_json,'$[0].type'))='image',JSON_UNQUOTE(JSON_EXTRACT(preview_json,'$[0].url')),NULL) FROM ai_community_posts
		WHERE id=?`, uid, home, id)
	if err != nil {
		communityError(w, err)
		return
	}
	pid, _ := res.LastInsertId()
	if _, err = tx.ExecContext(ctx, `INSERT INTO ai_canvases(project_id,name,canvas_json,width,height) VALUES(?,'Main',?,?,?)`, pid, doc, width, height); err != nil {
		communityError(w, err)
		return
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO ai_workflows(project_id,name) VALUES(?,?)`, pid, name); err != nil {
		communityError(w, err)
		return
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO ai_assets(user_id,project_id,type,source,filename,mime_type,file_size,width,height,duration,url)
		SELECT ?,?,type,'external',filename,mime_type,file_size,width,height,duration,url FROM ai_community_assets WHERE post_id=?`, uid, pid, id); err != nil {
		communityError(w, err)
		return
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO ai_community_remixes(user_id,post_id,project_id,charged)
		VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE project_id=?`, uid, id, pid, price, pid); err != nil {
		communityError(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		communityError(w, err)
		return
	}
	httpx.OK(w, map[string]any{"project_id": pubid.Of(pid), "charged": price}, 201)
}
