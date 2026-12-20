package handlers

import (
	"net/http"
	"regexp"

	"creator-backend/internal/httpx"
)

// Keys identify catalogue entries, never arbitrary URLs. The client resolves
// them against the current account's catalogue before displaying any link.
var pinKey = regexp.MustCompile(`^(video:|/apps/edit/)?[a-zA-Z0-9_-]+$`)

func (a *App) AppPins(w http.ResponseWriter, r *http.Request) {
	uid, ok := httpx.AuthedUserID(r)
	if !ok {
		httpx.Error(w, "unauthenticated", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method == http.MethodPut {
		var body struct {
			ID     string `json:"id"`
			Pinned *bool  `json:"pinned"`
		}
		if httpx.ReadJSON(r, &body) != nil || body.Pinned == nil || len(body.ID) > 128 || !pinKey.MatchString(body.ID) {
			httpx.Error(w, "invalid_app_pin", 400)
			return
		}
		stmt := "DELETE FROM ai_app_pins WHERE user_id=? AND app_key=?"
		if *body.Pinned {
			stmt = "INSERT INTO ai_app_pins (user_id,app_key) VALUES (?,?) ON DUPLICATE KEY UPDATE id=id"
		}
		if _, err := a.DB.ExecContext(r.Context(), stmt, uid, body.ID); err != nil {
			httpx.Error(w, "db_error", 500)
			return
		}
		httpx.OK(w, map[string]bool{"pinned": *body.Pinned})
		return
	}
	rows, err := a.DB.QueryContext(r.Context(), "SELECT app_key FROM ai_app_pins WHERE user_id=? ORDER BY id DESC", uid)
	if err != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			httpx.Error(w, "query_failed", 500)
			return
		}
		ids = append(ids, id)
	}
	if rows.Err() != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	httpx.OK(w, map[string]any{"ids": ids})
}
