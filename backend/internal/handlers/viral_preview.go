package handlers

import (
	"encoding/json"
	"net/http"

	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/storage"
)

// Serve the submitted reference or current edit from the render cache to an authenticated viewer.
// The URL header is a precondition only. Never open a caller-supplied path.
func (a *App) viralPreview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	id := httpx.PathInt64(r, "id")
	if _, ok := httpx.AuthedUserID(r); !ok || id <= 0 {
		http.NotFound(w, r)
		return
	}
	access, err := a.WorkService().Access(r, id, "read")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	var raw, reference []byte
	err = a.DB.QueryRowContext(r.Context(), `SELECT i.final_json, JSON_EXTRACT(i.inputs_json, '$.ref_video') FROM ai_flow_runs r
		JOIN ai_flow_run_items i ON i.run_id=r.id AND i.item_index=0
		WHERE r.id=? AND r.user_id=? AND r.app_id='viral-video' AND r.total=1
		AND r.status='done' AND i.status IN ('done','needs_review')`, id, access.Owner).Scan(&raw, &reference)
	switch r.URL.Query().Get("clip") {
	case "source":
		raw = reference
	case "", "output":
	default:
		http.NotFound(w, r)
		return
	}
	var clip []flowrun.Value
	if err != nil || json.Unmarshal(raw, &clip) != nil || len(clip) != 1 ||
		clip[0].Kind != "video" || !shareableClip(clip[0].URL) || clip[0].URL != r.Header.Get("X-Preview-Source") {
		http.NotFound(w, r)
		return
	}
	file, err := storage.OpenCachedVideo(clip[0].URL)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	// The client holds the whole fallback in memory for playback and scrubbing.
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > 32<<20 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	http.ServeContent(w, r, "preview.mp4", info.ModTime(), file)
}
