package handlers

import (
	"context"
	"database/sql"
	"math"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/videoanalysis"
)

func (a *App) UploadAsset(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	maxForm := a.Cfg.UploadMaxSize
	if maxForm < 80*1024*1024 {
		maxForm = 80 * 1024 * 1024
	}
	if err := r.ParseMultipartForm(maxForm); err != nil {
		httpx.Error(w, "invalid_multipart", http.StatusBadRequest)
		return
	}
	_, fh, err := r.FormFile("file")
	if err != nil {
		httpx.Error(w, "missing_file", http.StatusBadRequest)
		return
	}
	projectID, _ := pubid.Parse(r.FormValue("project_id"))
	tags := libraryTags(r.FormValue("tags"))
	if len([]rune(tags)) > 512 {
		httpx.Error(w, "tags_too_long", http.StatusBadRequest)
		return
	}

	sf, err := a.Storage.SaveMultipart(fh, "uploads")
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	var duration int
	if sf.AssetType == "video" && videoanalysis.Available() {
		pctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		localPath := sf.DiskPath
		if localPath == "" {
			if p, _, perr := a.Storage.EnsureLocalMedia(pctx, sf.URL); perr == nil {
				localPath = p
			}
		}
		if localPath != "" {
			if info, perr := videoanalysis.Probe(pctx, localPath); perr == nil {
				if info.Width > 0 {
					sf.Width = info.Width
				}
				if info.Height > 0 {
					sf.Height = info.Height
				}
				if info.Duration > 0 {
					duration = int(math.Round(info.Duration))
				}
			}
		}
		cancel()
	}

	var pid any
	if projectID > 0 {
		pid = projectID
	}
	// Uploads may target a product group directly.
	var group any
	if g := truncateRunes(strings.TrimSpace(r.FormValue("group")), 120); g != "" {
		group = g
	}
	var durCol any
	if duration > 0 {
		durCol = duration
	}
	res, err := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_assets (user_id, project_id, type, source, filename, original_filename, group_name, library_tags, mime_type, file_size, width, height, duration, url)
		 VALUES (?, ?, ?, 'upload', ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, ?, ?)`,
		uid, pid, sf.AssetType, sf.Filename, sf.OriginalFilename, group, tags, sf.MimeType, sf.FileSize, sf.Width, sf.Height, durCol, sf.URL,
	)
	if err != nil {
		httpx.Error(w, "db_insert_failed", http.StatusInternalServerError)
		return
	}
	aid, _ := res.LastInsertId()

	httpx.OK(w, map[string]any{
		"id":                pubid.Of(aid),
		"user_id":           pubid.Of(uid),
		"project_id":        pubid.Of(projectID),
		"type":              sf.AssetType,
		"source":            "upload",
		"filename":          sf.Filename,
		"original_filename": sf.OriginalFilename,
		"mime_type":         sf.MimeType,
		"file_size":         sf.FileSize,
		"width":             sf.Width,
		"height":            sf.Height,
		"duration":          duration,
		"url":               sf.URL,
		"name":              sf.OriginalFilename,
		"group":             group,
		"tags":              tags,
		"created_at":        db.NowSQL(),
	}, http.StatusCreated)
}

func (a *App) ListProjectAssets(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.PathInt64(r, "projectId")
	if !a.ownsProject(r, projectID, uid) {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, user_id, project_id, type, source, filename, original_filename, mime_type, file_size, width, height, duration, url, created_at
		 FROM ai_assets WHERE project_id = ? AND user_id = ? ORDER BY id DESC LIMIT 200`,
		projectID, uid,
	)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var id, userID, fsize int64
		var pid, cw, ch, dur sql.NullInt64
		var typ, src, fname, url, ca string
		var orig, mime sql.NullString
		if rows.Scan(&id, &userID, &pid, &typ, &src, &fname, &orig, &mime, &fsize, &cw, &ch, &dur, &url, &ca) == nil {
			list = append(list, map[string]any{
				"id":                pubid.Of(id),
				"user_id":           pubid.Of(userID),
				"project_id":        pubid.OfNull(pid),
				"type":              typ,
				"source":            src,
				"filename":          fname,
				"original_filename": db.NullStr(orig),
				"mime_type":         db.NullStr(mime),
				"file_size":         fsize,
				"width":             db.NullInt64(cw),
				"height":            db.NullInt64(ch),
				"duration":          db.NullInt64(dur),
				"url":               url,
				"created_at":        ca,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) DeleteAsset(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	var url string
	tx, err := a.DB.BeginTx(r.Context(), &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		httpx.Error(w, "db_error", 500)
		return
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(r.Context(), "SELECT url FROM ai_assets WHERE id = ? AND user_id = ? FOR UPDATE", id, uid).Scan(&url); err != nil {
		httpx.Error(w, "asset_not_found", http.StatusNotFound)
		return
	}
	var linked bool
	if err = tx.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM ai_work_assets WHERE asset_id=? OR url_hash=UNHEX(SHA2(?,256)))", id, url).Scan(&linked); err != nil {
		httpx.Error(w, "db_error", 500)
		return
	}
	if linked {
		httpx.Error(w, "该素材已被团队工作引用，无法删除", 409)
		return
	}
	if _, err = tx.ExecContext(r.Context(), "DELETE FROM ai_assets WHERE id = ? AND user_id = ?", id, uid); err != nil || tx.Commit() != nil {
		httpx.Error(w, "db_error", 500)
		return
	}
	// Community snapshots and their independent project copies can share the immutable file.
	var retained bool
	if err = a.DB.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM ai_community_assets WHERE url=?)
		OR EXISTS(SELECT 1 FROM ai_assets WHERE url=?)`, url, url).Scan(&retained); err == nil && !retained {
		a.Storage.DeleteByURL(url)
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "deleted": true})
}
