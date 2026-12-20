package handlers

import (
	"creator-backend/internal/promptlang"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/httpx"
)

const systemPromptCacheTTL = 10 * time.Minute

func writeCachedJSON(w http.ResponseWriter, r *http.Request, payload []byte, etag, cacheControl string) {
	if cacheControl != "" {
		w.Header().Set("Cache-Control", cacheControl)
	}
	if etag != "" {
		w.Header().Set("ETag", etag)
		if match := strings.TrimSpace(r.Header.Get("If-None-Match")); match == etag || match == "W/"+etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func weakETag(b []byte) string {
	sum := sha256.Sum256(b)
	return `"` + hex.EncodeToString(sum[:8]) + `"`
}

// System prompts are read-only. Cache the full list and opened detail items in
// memory with ETag + Cache-Control so repeated visits avoid full-table JSON scans.
func (a *App) SystemPrompts(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("source")
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	now := time.Now()

	if id == "" && q == "" {
		a.sysPromptsMu.RLock()
		if len(a.sysPromptsList) > 0 && now.Before(a.sysPromptsExpiry) {
			payload, etag := a.sysPromptsList, a.sysPromptsETag
			a.sysPromptsMu.RUnlock()
			writeCachedJSON(w, r, payload, etag, "public, max-age=300")
			return
		}
		a.sysPromptsMu.RUnlock()
	} else if id != "" {
		a.sysPromptsMu.RLock()
		if entry, ok := a.sysPromptItems[id]; ok && now.Before(entry.expiry) {
			a.sysPromptsMu.RUnlock()
			writeCachedJSON(w, r, entry.body, entry.etag, "public, max-age=3600")
			return
		}
		a.sysPromptsMu.RUnlock()
	}

	args := []any{}
	where := "1=1"
	columns := `LEFT(zh_text,160),LEFT(en_text,240),COALESCE(JSON_EXTRACT(media,'$[0].preview'), 'null'),''`
	if id != "" {
		where = "source_id=?"
		args = append(args, id)
		columns = "zh_text,en_text,media,COALESCE(analysis,'')"
	} else if q != "" {
		v := "%" + likeEscape(q) + "%"
		where += " AND (title LIKE ? OR category LIKE ? OR zh_text LIKE ? OR en_text LIKE ? OR CAST(tags AS CHAR) LIKE ? OR CAST(translations AS CHAR) LIKE ?)"
		args = append(args, v, v, v, v, v, v)
	}
	rows, err := a.DB.QueryContext(r.Context(), "SELECT source_id,title,category,tags,translations,"+columns+" FROM ai_system_prompts WHERE "+where+" ORDER BY created_at DESC, source_id", args...)
	if err != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var key, title, category, zh, en, analysis string
		var tags, media, translations []byte
		if rows.Scan(&key, &title, &category, &tags, &translations, &zh, &en, &media, &analysis) != nil || !json.Valid(tags) || !json.Valid(media) {
			httpx.Error(w, "query_failed", 500)
			return
		}
		item := map[string]any{"id": key, "title": title, "category": category, "tags": json.RawMessage(tags), "zh_text": zh, "en_text": en}
		if len(translations) > 0 {
			var versions promptlang.Versions
			if json.Unmarshal(translations, &versions) == nil {
				if id == "" {
					for code, v := range versions {
						v.Analysis = ""
						if text := []rune(v.Text); len(text) > 240 {
							v.Text = string(text[:240])
						}
						versions[code] = v
					}
				}
				item["translations"] = versions
			}
		}
		if id != "" {
			item["media"] = json.RawMessage(media)
			item["analysis"] = analysis
			payload, err := json.Marshal(map[string]any{"code": 0, "message": "ok", "data": item})
			if err != nil {
				httpx.OK(w, item)
				return
			}
			etag := weakETag(payload)
			a.sysPromptsMu.Lock()
			if a.sysPromptItems == nil {
				a.sysPromptItems = make(map[string]cachedPromptItem)
			}
			a.sysPromptItems[id] = cachedPromptItem{body: payload, etag: etag, expiry: time.Now().Add(systemPromptCacheTTL)}
			a.sysPromptsMu.Unlock()
			writeCachedJSON(w, r, payload, etag, "public, max-age=3600")
			return
		}
		item["cover"] = json.RawMessage(media)
		out = append(out, item)
	}
	if rows.Err() != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	if id != "" {
		notFoundPrompt(w)
		return
	}
	if q == "" {
		if payload, err := json.Marshal(map[string]any{"code": 0, "message": "ok", "data": out}); err == nil {
			etag := weakETag(payload)
			a.sysPromptsMu.Lock()
			a.sysPromptsList = payload
			a.sysPromptsETag = etag
			a.sysPromptsExpiry = time.Now().Add(systemPromptCacheTTL)
			a.sysPromptsMu.Unlock()
			writeCachedJSON(w, r, payload, etag, "public, max-age=300")
			return
		}
	}
	httpx.OK(w, out)
}
