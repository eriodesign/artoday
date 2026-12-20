package handlers

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"image/png"
	"io"
	"net/http"
	"os"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

type reviewNote struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Text string  `json:"text"`
}
type reviewSnapshot struct {
	Title    string       `json:"title"`
	Index    int          `json:"index"`
	Created  int64        `json:"created"`
	Approved bool         `json:"approved"`
	Notes    []reviewNote `json:"notes"`
}

// Only the selected version's presentation fields may cross the public boundary.
func selectReview(raw []byte, id string, created int64) (reviewSnapshot, string) {
	var doc struct {
		Elements []struct {
			ID, Kind, Title string
			Reviews         []struct {
				URL      string
				Created  int64
				Approved bool
				Notes    []reviewNote
			}
		}
	}
	if json.Unmarshal(raw, &doc) == nil && id != "" && created > 0 {
		for _, el := range doc.Elements {
			if el.ID != id || el.Kind != "frame" {
				continue
			}
			for i, v := range el.Reviews {
				allowed := (strings.HasPrefix(v.URL, "/storage/") && !strings.HasPrefix(v.URL, "/storage/private/") && !strings.Contains(v.URL, "..")) || storage.IsImageCDN(v.URL)
				if v.Created == created && allowed {
					return reviewSnapshot{el.Title, i, v.Created, v.Approved, append([]reviewNote{}, v.Notes...)}, v.URL
				}
			}
		}
	}
	return reviewSnapshot{}, ""
}

func (a *App) reviewPNG(url string) []byte {
	path, _, err := a.Storage.EnsureLocalMedia(context.Background(), url)
	if err != nil {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	const limit = 20 << 20
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(b) > limit {
		return nil
	}
	c, err := png.DecodeConfig(bytes.NewReader(b))
	if err != nil || c.Width > 2048 || c.Height > 2048 {
		return nil
	}
	return b
}

func (a *App) reviewLinks(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	uid, ok := httpx.AuthedUserID(r)
	pid := httpx.PathInt64(r, "projectId")
	if !ok || !a.ownsProject(r, pid, uid) {
		httpx.Error(w, "project_not_found", 404)
		return
	}
	ctx := r.Context()
	fail := func() { httpx.Error(w, "评审链接服务不可用", 500) }
	switch r.Method {
	case "DELETE":
		_, err := a.DB.ExecContext(ctx, "DELETE FROM ai_frame_reviews WHERE user_id=? AND project_id=? AND id=?", uid, pid, httpx.PathInt64(r, "id"))
		if err != nil {
			fail()
			return
		}
		httpx.OK(w, true)
	case "GET":
		rows, err := a.DB.QueryContext(ctx, "SELECT id,frame_id,version_ms,TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),expires_at) FROM ai_frame_reviews WHERE user_id=? AND project_id=? AND expires_at>UTC_TIMESTAMP() ORDER BY id DESC", uid, pid)
		if err != nil {
			fail()
			return
		}
		defer rows.Close()
		links := []map[string]any{}
		for rows.Next() {
			var id, created, ttl int64
			var frame string
			if rows.Scan(&id, &frame, &created, &ttl) != nil {
				fail()
				return
			}
			links = append(links, map[string]any{"id": pubid.ID(id), "frame": frame, "created": created, "ttl": ttl})
		}
		if rows.Err() != nil {
			fail()
			return
		}
		httpx.OK(w, links)
	case "POST":
		var req struct {
			Canvas  pubid.ID
			Frame   string
			Created int64
		}
		if httpx.ReadJSON(r, &req) != nil || len(req.Frame) > 255 {
			httpx.Error(w, "invalid_review", 400)
			return
		}
		var raw []byte
		if a.DB.QueryRowContext(ctx, "SELECT canvas_json FROM ai_canvases WHERE project_id=? AND id=?", pid, req.Canvas.Int64()).Scan(&raw) != nil {
			httpx.Error(w, "canvas_not_found", 404)
			return
		}
		snapshot, url := selectReview(raw, req.Frame, req.Created)
		var one int
		if url == "" || a.DB.QueryRowContext(ctx, "SELECT 1 FROM ai_assets WHERE user_id=? AND project_id=? AND url=? AND BINARY url=? AND type='image' LIMIT 1", uid, pid, url, url).Scan(&one) != nil {
			httpx.Error(w, "请先保存当前项目的快照", 400)
			return
		}
		b := a.reviewPNG(url)
		if b == nil {
			httpx.Error(w, "快照不可用", 400)
			return
		}
		data, _ := json.Marshal(snapshot)
		var secret [32]byte
		rand.Read(secret[:])
		hash := sha256.Sum256(secret[:])
		imageHash := sha256.Sum256(b)
		res, err := a.DB.ExecContext(ctx, "INSERT INTO ai_frame_reviews(user_id,project_id,frame_id,version_ms,token_hash,image_hash,image_url,snapshot_json,expires_at) VALUES(?,?,?,?,?,?,?,?,UTC_TIMESTAMP()+INTERVAL 7 DAY)", uid, pid, req.Frame, req.Created, hash[:], imageHash[:], url, data)
		if err != nil {
			fail()
			return
		}
		id, _ := res.LastInsertId()
		httpx.OK(w, map[string]any{"token": hex.EncodeToString(secret[:]), "id": pubid.ID(id)})
	}
}

func (a *App) readReview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	missing := func() { httpx.Error(w, "review_unavailable", 404) }
	var req struct{ Token string }
	r.Body = http.MaxBytesReader(w, r.Body, 256)
	if httpx.ReadJSON(r, &req) != nil || len(req.Token) != 64 {
		missing()
		return
	}
	secret, err := hex.DecodeString(req.Token)
	if err != nil {
		missing()
		return
	}
	hash := sha256.Sum256(secret)
	var url string
	var data, digest []byte
	err = a.DB.QueryRowContext(r.Context(), "SELECT f.image_url,f.snapshot_json,f.image_hash FROM ai_frame_reviews f JOIN ai_projects p ON p.id=f.project_id AND p.user_id=f.user_id WHERE f.token_hash=? AND f.expires_at>UTC_TIMESTAMP() AND p.deleted_at IS NULL", hash[:]).Scan(&url, &data, &digest)
	if err != nil {
		missing()
		return
	}
	b := a.reviewPNG(url)
	actual := sha256.Sum256(b)
	if b == nil || !bytes.Equal(actual[:], digest) {
		missing()
		return
	}
	httpx.OK(w, map[string]any{"snapshot": json.RawMessage(data), "png": b})
}
