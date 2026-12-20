package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path"
	"strings"

	"creator-backend/internal/storage"
)

var (
	errCommunityBoard = errors.New("请使用已保存且结构完整的 Artoday 画布")
	errCommunityStale = errors.New("画布已更新，请重新选择并确认发布内容")
	errCommunityAsset = errors.New("请移除私密、外部或失效素材，或先上传到自己的素材库")
)

// Only the versioned board is portable. Never publish chat, reviews, live job
// handles, temporary upstream URLs or credentials from the source project.
type communityBoard struct {
	Schema    string           `json:"schema"`
	Version   int              `json:"version"`
	Elements  []map[string]any `json:"elements"`
	Seq       map[string]int   `json:"seq,omitempty"`
	UpdatedAt int64            `json:"updatedAt"`
	Episode   map[string]any   `json:"episode,omitempty"`
}

type communitySnapshot struct {
	doc                     any
	width, height, elements int
	files                   map[string]string // durable URL -> required kind (empty for nested audio and image references)
}

func (s *communitySnapshot) collect(value any, depth int) error {
	if depth > 64 || len(s.files) > 1000 {
		return errCommunityBoard
	}
	switch v := value.(type) {
	case map[string]any:
		for key, child := range v {
			switch strings.ReplaceAll(strings.ToLower(key), "_", "") {
			case "nodejob", "jobs", "reviews", "comments", "chat", "previous", "joinruns", "runid", "runsig", "outputtext", "versionkey", "confirmedkey",
				"talent", "talentid", "voiceid", "voicesample", "master", "remoteurl", "posterurl", "assetid", "projectid", "userid", "jobid",
				"apikey", "token", "accesstoken", "authorization", "secret", "password", "proto", "prototype", "constructor":
				delete(v, key)
				continue
			}
			if err := s.collect(child, depth+1); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range v {
			if err := s.collect(child, depth+1); err != nil {
				return err
			}
		}
	case string:
		raw := strings.ToLower(strings.TrimSpace(v))
		if restorablePath(v) {
			if _, ok := s.files[v]; !ok {
				s.files[v] = ""
			}
		} else if strings.HasPrefix(raw, "http:") || strings.HasPrefix(raw, "https:") ||
			strings.HasPrefix(raw, "//") || strings.HasPrefix(raw, "data:") || strings.HasPrefix(raw, "blob:") ||
			strings.HasPrefix(raw, "javascript:") || strings.HasPrefix(raw, "/storage/") || strings.Contains(raw, "/storage/private/") {
			return errCommunityAsset
		}
	}
	return nil
}

func (s *communitySnapshot) load(ctx context.Context, tx *sql.Tx, uid int64, p communityInput) error {
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT c.canvas_json,c.width,c.height FROM ai_canvases c JOIN ai_projects p ON p.id=c.project_id
		WHERE p.id=? AND p.user_id=? AND p.deleted_at IS NULL ORDER BY c.id LIMIT 1 FOR UPDATE`, p.Project.Int64(), uid).Scan(&raw, &s.width, &s.height)
	if err == sql.ErrNoRows {
		return errCommunityBoard
	}
	if err != nil {
		return err
	}
	if canvasRevision(raw) != p.Revision {
		return errCommunityStale
	}
	var board communityBoard
	if json.Unmarshal([]byte(raw), &board) != nil || board.Schema != "creator.board" || board.Version != 1 || len(board.Elements) == 0 {
		return errCommunityBoard
	}
	kinds := make(map[string]string, len(board.Elements))
	for _, el := range board.Elements {
		id, _ := el["id"].(string)
		kind, _ := el["kind"].(string)
		if strings.TrimSpace(id) == "" || kind == "" || kinds[id] != "" {
			return errCommunityBoard
		}
		kinds[id] = kind
	}
	validIDs := func(value any) bool {
		ids, ok := value.([]any)
		for _, item := range ids {
			id, _ := item.(string)
			if kinds[id] == "" {
				return false
			}
		}
		return ok
	}
	for _, el := range board.Elements {
		kind := el["kind"].(string)
		for _, key := range []string{"x", "y", "w", "h"} {
			if n, ok := el[key].(float64); !ok || ((key == "w" || key == "h") && n <= 0) {
				return errCommunityBoard
			}
		}
		switch kind {
		case "image", "video":
			u, _ := el["url"].(string)
			if !restorablePath(u) {
				return errCommunityAsset
			}
			s.files[u] = kind
		case "op":
			tool, _ := el["tool"].(string)
			_, args := el["args"].(map[string]any)
			inputs, ins := el["inputs"].([]any)
			if strings.TrimSpace(tool) == "" || !args || !ins || !validIDs(el["outputIds"]) {
				return errCommunityBoard
			}
			for _, item := range inputs {
				input, _ := item.(map[string]any)
				port, _ := input["port"].(string)
				id, ok := input["elementId"].(string)
				if port == "" || !ok || (id != "" && kinds[id] == "") {
					return errCommunityBoard
				}
				// An upstream node may not have produced a resolved input yet.
				if from, linked := input["fromOp"]; linked {
					upstream, _ := from.(string)
					if kinds[upstream] != "op" || upstream == el["id"] {
						return errCommunityBoard
					}
				} else if id == "" {
					return errCommunityBoard
				}
			}
			if ids, ok := el["lastRun"]; ok && !validIDs(ids) {
				return errCommunityBoard
			}
			if raw, ok := el["needs"]; ok {
				needs, ok := raw.([]any)
				if !ok {
					return errCommunityBoard
				}
				for _, item := range needs {
					need, _ := item.(map[string]any)
					if !validIDs(need["internal"]) {
						return errCommunityBoard
					}
				}
			}
			el["status"] = "idle"
			if len(el["outputIds"].([]any)) > 0 {
				el["status"] = "success"
			}
			for _, key := range []string{"error", "progress", "statusText", "costUsd", "compare", "reviewedFrameId"} {
				delete(el, key)
			}
		case "text":
			if _, ok := el["text"].(string); !ok {
				return errCommunityBoard
			}
		case "frame":
			if ids, ok := el["memberIds"]; ok && !validIDs(ids) {
				return errCommunityBoard
			}
		case "film":
			if _, ok := el["plan"].(map[string]any); !ok {
				return errCommunityBoard
			}
		default:
			return errCommunityBoard
		}
		if meta, ok := el["meta"].(map[string]any); ok {
			delete(meta, "source")
		}
		if err := s.collect(el, 0); err != nil {
			return err
		}
	}
	if err := s.collect(board.Episode, 0); err != nil {
		return err
	}
	for _, u := range p.Preview {
		if s.files[u] != "image" && s.files[u] != "video" {
			return errCommunityAsset
		}
	}
	doc, err := json.Marshal(board)
	if err != nil {
		return err
	}
	s.doc, s.elements = string(doc), len(board.Elements)
	return nil
}

type communityPreview struct {
	Type string `json:"type"`
	URL  string `json:"url"`
}

// Only exact, owned image/video/audio records can cross accounts. Never fetch
// arbitrary canvas URLs. CDN objects are durable. Check local files before charging.
func (a *App) communityFile(u string) bool {
	if !restorablePath(u) || strings.ContainsAny(u, "?#%\\") || strings.Contains(strings.ToLower(u), "/private/") {
		return false
	}
	if storage.IsImageCDN(u) {
		return true
	}
	p, err := a.Storage.DiskPathFromURL(u)
	if err != nil {
		return false
	}
	info, err := os.Stat(p)
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

func (a *App) communityMedia(ctx context.Context, tx *sql.Tx, uid int64, s *communitySnapshot, p communityInput) ([]communityPreview, []int64, error) {
	preview := make([]communityPreview, 0, len(p.Preview))
	ids := []int64{}
	if len(s.files) == 0 {
		return preview, ids, nil
	}
	args := []any{uid}
	for u := range s.files {
		if !a.communityFile(u) {
			return nil, nil, errCommunityAsset
		}
		args = append(args, u)
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,url,type,mime_type FROM ai_assets WHERE user_id=? AND hidden=0 AND url IN (?`+strings.Repeat(",?", len(s.files)-1)+`) ORDER BY id DESC FOR UPDATE`, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	matched := map[string]string{}
	for rows.Next() {
		var id int64
		var u, kind string
		var mime sql.NullString
		if err := rows.Scan(&id, &u, &kind, &mime); err != nil {
			return nil, nil, err
		}
		required, ok := s.files[u]
		if !ok || matched[u] != "" {
			continue
		}
		if (required != "" && required != kind) || (kind != "image" && kind != "video" && kind != "audio") ||
			!strings.HasPrefix(mime.String, kind+"/") || strings.Contains(mime.String, "svg") || strings.EqualFold(path.Ext(u), ".svg") {
			return nil, nil, errCommunityAsset
		}
		matched[u] = kind
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	if len(matched) != len(s.files) {
		return nil, nil, errCommunityAsset
	}
	for _, u := range p.Preview {
		if matched[u] != "image" && matched[u] != "video" {
			return nil, nil, errCommunityAsset
		}
		preview = append(preview, communityPreview{matched[u], u})
	}
	return preview, ids, nil
}
