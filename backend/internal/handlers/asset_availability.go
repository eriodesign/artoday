package handlers

import (
	"net/http"
	"os"
	"path"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/storage"
)

// Lookup only the caller's saved media. Never follow a URL supplied by a canvas.
func restorablePath(u string) bool {
	if storage.IsImageCDN(u) {
		return len(u) <= 2048
	}
	return strings.HasPrefix(u, "/storage/") && !strings.HasPrefix(u, "/storage/private/") &&
		len(u) <= 2048 && !strings.ContainsAny(u, "?#%\\\x00") && path.Clean(u) == u
}

func (a *App) AssetAvailability(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URLs []string `json:"urls"`
	}
	if httpx.ReadJSON(r, &body) != nil || len(body.URLs) == 0 || len(body.URLs) > 100 {
		httpx.Error(w, "invalid_asset_list", http.StatusBadRequest)
		return
	}
	states := make(map[string]string)
	args := []any{httpx.UserID(r)}
	for _, u := range body.URLs {
		if !restorablePath(u) || states[u] != "" {
			continue
		}
		states[u] = "missing"
		args = append(args, u)
	}
	if len(args) > 1 {
		sql := "SELECT DISTINCT url FROM ai_assets WHERE user_id=? AND url IN (?" + strings.Repeat(",?", len(args)-2) + ")"
		rows, err := a.DB.QueryContext(r.Context(), sql, args...)
		if err != nil {
			httpx.Error(w, "asset_lookup_failed", 500)
			return
		}
		defer rows.Close()
		for rows.Next() {
			var u string
			if rows.Scan(&u) != nil {
				httpx.Error(w, "asset_lookup_failed", 500)
				return
			}
			if states[u] == "" {
				continue
			}
			// A recorded CDN link is itself restorable. No remote probe from the canvas.
			if storage.IsImageCDN(u) {
				states[u] = "available"
				continue
			}
			p, err := a.Storage.DiskPathFromURL(u)
			if err != nil {
				continue
			}
			info, err := os.Stat(p)
			if err == nil && info.Mode().IsRegular() && info.Size() > 0 {
				states[u] = "available"
			} else if err != nil && !os.IsNotExist(err) {
				states[u] = "unknown"
			}
		}
		if rows.Err() != nil {
			httpx.Error(w, "asset_lookup_failed", 500)
			return
		}
	}
	httpx.OK(w, states)
}
