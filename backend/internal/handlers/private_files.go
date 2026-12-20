package handlers

import (
	"net/http"
	"os"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/storage"
)

// ServePrivateFile serves /storage/private/… only with a valid signature. Talent
// files (/storage/private/talents/{pubid | legacy id}/…) are additionally refused once the
// talent is disabled (consent expired / revoked) — 410 Gone, so copies of the
// link on canvases stop working too.
func (a *App) ServePrivateFile(w http.ResponseWriter, r *http.Request) {
	if !a.Storage.VerifyPrivateURL(r.URL.Path, r.URL.Query().Get("sig")) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if id, ok := talentIDFromPrivatePath(r.URL.Path); ok && !a.talentServable(r, id) {
		http.Error(w, "gone", http.StatusGone)
		return
	}
	p, err := a.Storage.DiskPathFromURL(r.URL.Path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if storage.RedirectDisplay(w, r) {
		return
	}
	if width := r.URL.Query().Get("width"); width != "" {
		file, err := os.Open(p)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer file.Close()
		// Same lifetime as the original below. Revocation answers 410 once the browser revalidates.
		w.Header().Set("Cache-Control", "private, max-age=300")
		a.Storage.ServePreview(w, r, file, r.URL.Path, width)
		return
	}
	st, err := os.Stat(p)
	if err != nil || st.IsDir() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=300")
	http.ServeFile(w, r, p)
}

// talentIDFromPrivatePath parses /storage/private/talents/{talent}/… — the
// public-id directory of new files or the legacy numeric directory.
func talentIDFromPrivatePath(p string) (int64, bool) {
	return storage.TalentIDFromPrivatePath(p)
}

// talentServable: the talent exists, is not disabled, and its consent (if any)
// has not expired. Any lookup error denies access.
func (a *App) talentServable(r *http.Request, id int64) bool {
	var ok int
	err := a.DB.QueryRowContext(r.Context(),
		`SELECT 1 FROM ai_talents WHERE id=? AND status<>'disabled' AND `+db.TalentConsentSQL, id).Scan(&ok)
	return err == nil && ok == 1
}

// SignPrivateURLs re-signs private talent links that lost their signature (e.g. canvases saved
// before the talent node signed its outputs). Only talents the caller can use are signed.
func (a *App) SignPrivateURLs(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		URLs []string `json:"urls"`
	}
	_ = httpx.ReadJSON(r, &body)
	if len(body.URLs) > 200 {
		body.URLs = body.URLs[:200]
	}
	type signEntry struct {
		raw  string
		path string
		tid  int64
	}
	entries := make([]signEntry, 0, len(body.URLs))
	uniqIDs := map[int64]struct{}{}
	for _, u := range body.URLs {
		p := u
		if i := strings.IndexAny(p, "?#"); i >= 0 {
			p = p[:i]
		}
		id, ok := talentIDFromPrivatePath(p)
		if !ok || strings.Contains(p, "..") {
			continue
		}
		entries = append(entries, signEntry{raw: u, path: p, tid: id})
		uniqIDs[id] = struct{}{}
	}
	out := map[string]string{}
	if len(uniqIDs) > 0 {
		ph := make([]string, 0, len(uniqIDs))
		qArgs := make([]any, 0, len(uniqIDs)+1)
		qArgs = append(qArgs, uid)
		for id := range uniqIDs {
			ph = append(ph, "?")
			qArgs = append(qArgs, id)
		}
		allowed := map[int64]bool{}
		if rows, err := a.DB.QueryContext(r.Context(),
			"SELECT id FROM ai_talents WHERE user_id=? AND status<>'deleted' AND id IN ("+strings.Join(ph, ",")+")", qArgs...); err == nil {
			for rows.Next() {
				var id int64
				if rows.Scan(&id) == nil {
					allowed[id] = true
				}
			}
			rows.Close()
		}
		for _, e := range entries {
			if allowed[e.tid] {
				out[e.raw] = a.Storage.SignPrivateURL(e.path)
			}
		}
	}
	httpx.OK(w, map[string]any{"urls": out})
}
