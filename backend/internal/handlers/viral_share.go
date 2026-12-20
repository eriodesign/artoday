package handlers

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
	"github.com/redis/go-redis/v9"
)

const viralShareLifetime = 7 * 24 * time.Hour
const viralMediaPath = "/api/viral-share/media"

type sharedFilm struct {
	owner, id      int64
	source, result string
}

// Only existing public storage videos can become part of a comparison.
// In particular, never fetch a caller-supplied URL or expose a signed talent file.
func shareableClip(ref string) bool {
	if !strings.HasPrefix(ref, "/storage/") && !storage.IsStableImageCDN(ref) {
		return false
	}
	u, err := url.Parse(ref)
	if err != nil || u.Path != path.Clean(u.Path) || strings.ContainsAny(ref, "?#%\\") ||
		!strings.Contains(u.Path, "/storage/") || strings.Contains(strings.ToLower(u.Path), "/private/") {
		return false
	}
	switch strings.ToLower(path.Ext(u.Path)) {
	case ".mp4", ".mov", ".webm", ".m4v":
		return true
	}
	return false
}

func (a *App) shareFilm(ctx context.Context, id int64) (sharedFilm, error) {
	f := sharedFilm{id: id}
	var input, final []byte
	err := a.DB.QueryRowContext(ctx, `SELECT r.user_id, JSON_EXTRACT(i.inputs_json, '$.ref_video'), i.final_json
        FROM ai_flow_runs r JOIN ai_flow_run_items i ON i.run_id=r.id AND i.item_index=0
        WHERE r.id=? AND r.app_id='viral-video' AND r.status='done' AND r.total=1 AND r.failed_count=0
        AND r.work_id IS NULL AND r.team_id IS NULL AND i.status IN ('done','needs_review') AND i.review_status<>'rejected'
        AND (r.project_id IS NULL OR EXISTS (SELECT 1 FROM ai_projects p WHERE p.id=r.project_id
            AND p.user_id=r.user_id AND p.team_id IS NULL AND p.deleted_at IS NULL))`, id).Scan(&f.owner, &input, &final)
	if err != nil {
		return f, err
	}
	var src, out []flowrun.Value
	if json.Unmarshal(input, &src) != nil || json.Unmarshal(final, &out) != nil || len(src) != 1 || len(out) != 1 ||
		src[0].Kind != "video" || out[0].Kind != "video" || !shareableClip(src[0].URL) || !shareableClip(out[0].URL) {
		return f, sql.ErrNoRows
	}
	f.source, f.result = src[0].URL, out[0].URL
	return f, nil
}

// A rerender must never publish new media to an old audience. Look up the
// grant against the current pair on every request, including byte ranges.
func (f sharedFilm) key() string {
	fp := sha256.Sum256([]byte(fmt.Sprintf("%d:%d:%s\x00%s", f.owner, f.id, f.source, f.result)))
	return "viral:share:" + hex.EncodeToString(fp[:])
}

func (a *App) filmToken(ctx context.Context, f sharedFilm) (string, error) {
	nonce, err := a.RDB.RDB.Get(ctx, f.key()).Bytes()
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, []byte(a.Cfg.AppKey))
	mac.Write([]byte(f.key()))
	mac.Write(nonce)
	return pubid.Encode(f.id) + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

func (a *App) manageViralShare(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	uid, ok := httpx.AuthedUserID(r)
	id := httpx.PathInt64(r, "id")
	unavailable := func() { httpx.Error(w, "share_unavailable", http.StatusServiceUnavailable) }
	if !ok || id <= 0 {
		http.NotFound(w, r)
		return
	}
	access, err := a.WorkService().Access(r, id, "download")
	if err != nil || access.Owner != uid || access.Team != 0 || access.Work != 0 {
		httpx.Error(w, "not_found", 404)
		return
	}
	ctx := r.Context()
	f, err := a.shareFilm(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || err == nil && f.owner != uid {
		httpx.Error(w, "not_shareable", 404)
		return
	}
	if err != nil || a.RDB == nil {
		unavailable()
		return
	}
	cache := a.RDB.RDB
	switch r.Method {
	case http.MethodDelete:
		if err := cache.Del(ctx, f.key()).Err(); err != nil {
			unavailable()
			return
		}
		httpx.OK(w, true)
		return
	case http.MethodPost:
		// Idempotent across tabs. Copying the same URL doesn't extend its lifetime.
		var nonce [32]byte
		rand.Read(nonce[:])
		if err := cache.SetNX(ctx, f.key(), nonce[:], viralShareLifetime).Err(); err != nil {
			unavailable()
			return
		}
	}
	token, err := a.filmToken(ctx, f)
	if errors.Is(err, redis.Nil) {
		httpx.OK(w, nil)
		return
	}
	if err != nil {
		unavailable()
		return
	}
	ttl, err := cache.TTL(ctx, f.key()).Result()
	if err != nil {
		unavailable()
		return
	}
	if ttl <= 0 {
		httpx.OK(w, nil)
		return
	}
	httpx.OK(w, map[string]any{"token": token, "ttl": int64(ttl.Seconds())})
}

func (a *App) openFilm(ctx context.Context, token string) (sharedFilm, bool) {
	raw, proof, ok := strings.Cut(token, ".")
	if !ok || len(raw) > 32 || len(proof) != 43 || a.RDB == nil {
		return sharedFilm{}, false
	}
	id, ok := pubid.Decode(raw)
	if !ok || id <= 0 {
		return sharedFilm{}, false
	}
	f, err := a.shareFilm(ctx, id)
	if err != nil {
		return sharedFilm{}, false
	}
	expected, err := a.filmToken(ctx, f)
	return f, err == nil && hmac.Equal([]byte(expected), []byte(token))
}

func filmTag(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:12])
}

// Exchange a fragment token for a path-scoped cookie. The video URLs contain
// only a non-authorizing tag so that multiple shared films can play in tabs.
func (a *App) readViralShare(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var body struct {
		Token string `json:"token"`
	}
	if httpx.ReadJSON(r, &body) != nil {
		httpx.Error(w, "not_found", 404)
		return
	}
	if _, ok := a.openFilm(r.Context(), body.Token); !ok {
		httpx.Error(w, "not_found", 404)
		return
	}
	tag := filmTag(body.Token)
	http.SetCookie(w, &http.Cookie{Name: "film_" + tag, Value: body.Token, Path: viralMediaPath, MaxAge: 3600, HttpOnly: true,
		SameSite: http.SameSiteStrictMode, Secure: r.TLS != nil || strings.HasPrefix(a.Cfg.AppURL, "https://") || r.Header.Get("X-Forwarded-Proto") == "https"})
	httpx.OK(w, map[string]string{"tag": tag})
}

func (a *App) viralShareMedia(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	tag, clip := r.URL.Query().Get("tag"), r.URL.Query().Get("clip")
	c, err := r.Cookie("film_" + tag)
	if err != nil || len(tag) != 24 || filmTag(c.Value) != tag || (clip != "source" && clip != "result") {
		http.NotFound(w, r)
		return
	}
	f, ok := a.openFilm(r.Context(), c.Value)
	if !ok {
		http.NotFound(w, r)
		return
	}
	ref := f.result
	if clip == "source" {
		ref = f.source
	}
	var file *os.File
	if strings.HasPrefix(ref, "/storage/") {
		file, err = os.OpenInRoot(a.Storage.BaseDir, strings.TrimPrefix(ref, "/storage/"))
	} else {
		var filename string
		filename, _, err = a.Storage.EnsureLocalMedia(r.Context(), ref)
		if err == nil {
			file, err = os.Open(filename)
		}
	}
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		http.NotFound(w, r)
		return
	}
	http.ServeContent(w, r, clip+path.Ext(ref), time.Time{}, file)
}
