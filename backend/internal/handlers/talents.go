package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"creator-backend/internal/db"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// Reuse generated images on our CDN. Keep original photos, consent files and legacy local images in private storage with signed links.
// Real people require consent for third-party AI processing. Honor existing expiry dates. Scheduled expiry disables access and links return 410.

var talentViews = map[string]bool{
	"front": true, "3q_left": true, "3q_right": true, "profile_left": true, "profile_right": true, "back": true,
	"full_body": true, "face_closeup": true, "smile": true, "source_photo": true, "turntable": true, "motion": true, "consent_evidence": true,
}

type talentConsent struct {
	Scope                  []string `json:"scope,omitempty"`
	ThirdPartyAIProcessing bool     `json:"third_party_ai_processing"`
	ExpiresAt              string   `json:"expires_at,omitempty"`
	EvidenceURL            string   `json:"evidence_url,omitempty"`
	Notes                  string   `json:"notes,omitempty"`
}

// Checkbox-only confirmations have no expiry. Honor dates on existing clients.
func (c *talentConsent) validate() (sql.NullString, error) {
	if c == nil {
		return sql.NullString{}, errors.New("真人模特必须填写授权信息")
	}
	if !c.ThirdPartyAIProcessing {
		return sql.NullString{}, errors.New("需要模特同意其肖像由第三方 AI 服务处理")
	}
	if c.ExpiresAt == "" {
		return sql.NullString{}, nil
	}
	exp, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(c.ExpiresAt), time.Local)
	if err != nil {
		return sql.NullString{}, errors.New("授权有效期格式应为 YYYY-MM-DD")
	}
	exp = exp.Add(24*time.Hour - time.Second) // Valid through the end of the day.
	if !exp.After(time.Now()) {
		return sql.NullString{}, errors.New("授权有效期必须晚于今天")
	}
	return sql.NullString{String: exp.Format("2006-01-02 15:04:05"), Valid: true}, nil
}

// talentDir is where new private files of a talent are written (public-id directory).
func (a *App) talentDir(id int64) string { return storage.TalentDir(id) }

type talentRow struct {
	ID          int64
	Name        string
	Source      string
	Status      string
	Attributes  []byte
	Spec        sql.NullString
	SpecVersion int
	BaseHair    string
	Cover       sql.NullString
	Consent     []byte
	Expires     sql.NullString
	Notes       sql.NullString
	Created     string
	Updated     string
}

const talentCols = `id, name, source, status, attributes_json, identity_spec, spec_version, base_hair, cover_url, consent_json, consent_expires_at, notes, created_at, updated_at`

func scanTalent(sc interface{ Scan(...any) error }) (*talentRow, error) {
	t := &talentRow{}
	err := sc.Scan(&t.ID, &t.Name, &t.Source, &t.Status, &t.Attributes, &t.Spec, &t.SpecVersion, &t.BaseHair, &t.Cover, &t.Consent, &t.Expires, &t.Notes, &t.Created, &t.Updated)
	return t, err
}

func (a *App) loadTalent(ctx context.Context, uid, id int64) (*talentRow, error) {
	return scanTalent(a.DB.QueryRowContext(ctx, `SELECT `+talentCols+` FROM ai_talents WHERE id=? AND user_id=?`, id, uid))
}

func consentState(t *talentRow) string {
	if t.Source != "real" {
		return "none"
	}
	var c talentConsent
	if json.Unmarshal(t.Consent, &c) != nil || !c.ThirdPartyAIProcessing {
		return "missing"
	}
	if !t.Expires.Valid {
		if c.ExpiresAt != "" {
			return "missing"
		}
		return "valid"
	}
	exp, err := time.ParseInLocation("2006-01-02 15:04:05", t.Expires.String, time.Local)
	if err != nil {
		return "missing"
	}
	switch {
	case !exp.After(time.Now()):
		return "expired"
	case exp.Before(time.Now().Add(14 * 24 * time.Hour)):
		return "expiring"
	}
	return "valid"
}

func (a *App) talentJSON(t *talentRow) map[string]any {
	cover := ""
	if t.Cover.Valid {
		cover = a.talentFileURL(t, "image", "front", t.Cover.String, true)
	}
	var consent any
	if len(t.Consent) > 0 && string(t.Consent) != "null" {
		var c talentConsent
		if json.Unmarshal(t.Consent, &c) == nil {
			c.EvidenceURL = a.Storage.SignPrivateURL(c.EvidenceURL)
			consent = c
		}
	}
	return map[string]any{
		"id": pubid.Of(t.ID), "name": t.Name, "source": t.Source, "status": t.Status, "attributes": rawJSON(t.Attributes),
		"identity_spec": t.Spec.String, "spec_version": t.SpecVersion, "base_hair": t.BaseHair, "cover_url": cover,
		"consent": consent, "consent_expires_at": nullStr(t.Expires), "consent_state": consentState(t), "notes": t.Notes.String,
		"created_at": t.Created, "updated_at": t.Updated,
	}
}

// ListTalents: GET /api/talents?usable=1&source=&status=
func (a *App) ListTalents(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	q := `SELECT ` + talentCols + ` FROM ai_talents WHERE user_id=?`
	args := []any{uid}
	if r.URL.Query().Get("usable") == "1" {
		q += ` AND status IN ('draft','active') AND ` + db.TalentConsentSQL
	}
	if s := r.URL.Query().Get("source"); s == "ai" || s == "real" {
		q += ` AND source=?`
		args = append(args, s)
	}
	if s := r.URL.Query().Get("status"); s != "" {
		q += ` AND status=?`
		args = append(args, s)
	} else if r.URL.Query().Get("usable") != "1" {
		q += ` AND status<>'archived'`
	}
	rows, err := a.DB.QueryContext(r.Context(), q+` ORDER BY updated_at DESC, id DESC`, args...)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	var list []*talentRow
	for rows.Next() {
		if t, err := scanTalent(rows); err == nil {
			list = append(list, t)
		}
	}
	rows.Close()
	out := make([]map[string]any, 0, len(list))
	summaries := a.talentViewSummaries(r.Context(), uid, list)
	for _, t := range list {
		m := a.talentJSON(t)
		s := summaries[t.ID]
		m["views"], m["avg_identity"], m["stale_views"], m["cover_display_url"] = s.views, s.avgIdentity, s.staleViews, s.coverDisplay
		out = append(out, m)
	}
	httpx.OK(w, out)
}

type talentSummaryResult struct {
	views        map[string]any
	avgIdentity  any
	staleViews   int
	coverDisplay string
}

// talentViewSummaries batches approved view lookups and ai_assets CDN ownership
// checks across all listed talents (2 queries total instead of 1 + N + N*views).
func (a *App) talentViewSummaries(ctx context.Context, uid int64, list []*talentRow) map[int64]talentSummaryResult {
	out := make(map[int64]talentSummaryResult, len(list))
	if len(list) == 0 {
		return out
	}
	byID := make(map[int64]*talentRow, len(list))
	placeholders := make([]string, len(list))
	args := make([]any, len(list))
	for i, t := range list {
		byID[t.ID] = t
		out[t.ID] = talentSummaryResult{views: map[string]any{}}
		placeholders[i] = "?"
		args[i] = t.ID
	}

	type assetRec struct {
		talentID int64
		view     string
		url      string
		qa       []byte
		spec     int
		remote   string
		runID    int64
	}
	rows, err := a.DB.QueryContext(ctx,
		`SELECT talent_id, view, url, qa_json, spec_version, remote_url, run_id
		 FROM ai_talent_assets
		 WHERE talent_id IN (`+strings.Join(placeholders, ",")+`) AND kind='image' AND status='approved'
		 ORDER BY talent_id, is_canonical DESC, id DESC`, args...)
	if err != nil {
		return out
	}
	var picked []assetRec
	seenView := map[int64]map[string]bool{}
	remoteSet := map[string]struct{}{}
	for rows.Next() {
		var tid int64
		var view, url string
		var qa []byte
		var spec int
		var remote sql.NullString
		var run sql.NullInt64
		if rows.Scan(&tid, &view, &url, &qa, &spec, &remote, &run) != nil || view == "consent_evidence" {
			continue
		}
		if seenView[tid] == nil {
			seenView[tid] = map[string]bool{}
		}
		if seenView[tid][view] {
			continue
		}
		seenView[tid][view] = true
		picked = append(picked, assetRec{
			talentID: tid, view: view, url: url, qa: append([]byte(nil), qa...),
			spec: spec, remote: remote.String, runID: run.Int64,
		})
		if remote.String != "" {
			remoteSet[remote.String] = struct{}{}
		}
	}
	rows.Close()

	owned := map[string]bool{}
	if len(remoteSet) > 0 {
		urlPH := make([]string, 0, len(remoteSet))
		urlArgs := make([]any, 0, len(remoteSet)+1)
		urlArgs = append(urlArgs, uid)
		for u := range remoteSet {
			urlPH = append(urlPH, "?")
			urlArgs = append(urlArgs, u)
		}
		if aRows, err := a.DB.QueryContext(ctx,
			`SELECT DISTINCT url FROM ai_assets WHERE user_id=? AND type='image' AND url IN (`+strings.Join(urlPH, ",")+`)`, urlArgs...); err == nil {
			for aRows.Next() {
				var u string
				if aRows.Scan(&u) == nil {
					owned[u] = true
				}
			}
			aRows.Close()
		}
	}

	type accum struct {
		sum float64
		n   int
	}
	scores := map[int64]*accum{}
	for _, rec := range picked {
		t := byID[rec.talentID]
		if t == nil {
			continue
		}
		res := out[rec.talentID]
		display := talentDisplayURL(t, "image", rec.view, rec.remote, rec.runID > 0)
		ref := a.talentFileURL(t, "image", rec.view, rec.url, rec.runID > 0)
		if display != "" && owned[rec.remote] {
			ref = display
		}
		if ref != "" {
			res.views[rec.view] = ref
		}
		if rec.view == "front" && rec.url == t.Cover.String {
			res.coverDisplay = display
		}
		var q struct {
			Identity *float64 `json:"identity"`
		}
		if json.Unmarshal(rec.qa, &q) == nil && q.Identity != nil {
			ac := scores[rec.talentID]
			if ac == nil {
				ac = &accum{}
				scores[rec.talentID] = ac
			}
			ac.sum += *q.Identity
			ac.n++
		}
		if rec.spec < t.SpecVersion && rec.view != "source_photo" {
			res.staleViews++
		}
		out[rec.talentID] = res
	}
	for tid, ac := range scores {
		if ac.n > 0 {
			res := out[tid]
			res.avgIdentity = float64(int(ac.sum/float64(ac.n)*10+0.5)) / 10
			out[tid] = res
		}
	}
	return out
}

// Only generated portraits can reuse the public result of a generation job.
// A real person's original upload and consent documents always remain private.
func talentDisplayURL(t *talentRow, kind, view, remote string, generated bool) string {
	if !generated || kind != "image" || (view != "front" && !slices.Contains(flowrun.StandardViews, view)) ||
		(t.Status != "active" && t.Status != "draft") || !storage.IsStableImageCDN(remote) {
		return ""
	}
	if t.Source == "real" {
		if state := consentState(t); state != "valid" && state != "expiring" {
			return ""
		}
	} else if t.Source != "ai" {
		return ""
	}
	return remote
}

// SignPrivateURL passes public links through, so apply the same visibility
// checks to CDN-native records as to the display URLs of older records.
func (a *App) talentFileURL(t *talentRow, kind, view, raw string, generated bool) string {
	if storage.IsImageCDN(raw) {
		return talentDisplayURL(t, kind, view, raw, generated)
	}
	return a.Storage.SignPrivateURL(raw)
}

// The desk can review approved generated views only. Never fall back to
// private source uploads, even if the source was chosen as the cover.
func (a *App) memberTalentPreviews(ctx context.Context, uid, id int64) []string {
	t, err := a.loadTalent(ctx, uid, id)
	if err != nil {
		return nil
	}
	rows, err := a.DB.QueryContext(ctx, `SELECT view,remote_url FROM ai_talent_assets
        WHERE user_id=? AND talent_id=? AND status='approved' AND kind='image' AND run_id>0 AND remote_url IS NOT NULL
        ORDER BY view='front' DESC,is_canonical DESC,id DESC`, uid, id)
	if err != nil {
		return nil
	}
	defer rows.Close()
	seen := map[string]bool{}
	var previews []string
	for rows.Next() {
		var view, remote string
		if rows.Scan(&view, &remote) != nil || seen[view] {
			continue
		}
		if url := talentDisplayURL(t, "image", view, remote, true); url != "" {
			previews = append(previews, url)
			seen[view] = true
		}
	}
	return previews
}

// talentViewSummary: approved image per view, average identity score, views generated under an older spec.
func (a *App) talentViewSummary(ctx context.Context, t *talentRow) (map[string]any, any, int, string) {
	rows, err := a.DB.QueryContext(ctx, `SELECT view, url, qa_json, spec_version, remote_url, run_id,
		EXISTS(SELECT 1 FROM ai_assets m WHERE m.user_id=a.user_id AND m.type='image' AND m.url=a.remote_url AND BINARY m.url=a.remote_url)
		FROM ai_talent_assets a WHERE talent_id=? AND kind='image' AND status='approved' ORDER BY is_canonical DESC, id DESC`, t.ID)
	if err != nil {
		return map[string]any{}, nil, 0, ""
	}
	defer rows.Close()
	views := map[string]any{}
	var coverDisplay string
	var sum float64
	var n, stale int
	for rows.Next() {
		var view, url string
		var qa []byte
		var spec int
		var remote sql.NullString
		var run sql.NullInt64
		var registered bool
		if rows.Scan(&view, &url, &qa, &spec, &remote, &run, &registered) != nil || views[view] != nil || view == "consent_evidence" {
			continue
		}
		display := talentDisplayURL(t, "image", view, remote.String, run.Int64 > 0)
		// Views are also workflow inputs. An old CDN preview without an owned
		// ai_assets row cannot pass flowrun.checkRef, so retain its signed input.
		ref := a.talentFileURL(t, "image", view, url, run.Int64 > 0)
		if display != "" && registered {
			ref = display
		}
		if ref != "" {
			views[view] = ref
		}
		if view == "front" && url == t.Cover.String {
			coverDisplay = display
		}
		var q struct {
			Identity *float64 `json:"identity"`
		}
		if json.Unmarshal(qa, &q) == nil && q.Identity != nil {
			sum += *q.Identity
			n++
		}
		if spec < t.SpecVersion && view != "source_photo" {
			stale++
		}
	}
	if n == 0 {
		return views, nil, stale, coverDisplay
	}
	return views, float64(int(sum/float64(n)*10+0.5)) / 10, stale, coverDisplay
}

// GetTalent: GET /api/talents/{id} — record + every asset (history included).
func (a *App) GetTalent(w http.ResponseWriter, r *http.Request) {
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	t, err := a.loadTalent(r.Context(), uid, id)
	if err != nil {
		httpx.Error(w, "talent_not_found", http.StatusNotFound)
		return
	}
	m := a.talentJSON(t)
	m["views"], m["avg_identity"], m["stale_views"], m["cover_display_url"] = a.talentViewSummary(r.Context(), t)
	m["assets"] = a.talentAssets(r.Context(), t)
	var usages int
	_ = a.DB.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM ai_talent_usages WHERE talent_id=?`, id).Scan(&usages)
	m["usage_count"] = usages
	httpx.OK(w, m)
}

func (a *App) talentAssets(ctx context.Context, t *talentRow) []map[string]any {
	rows, err := a.DB.QueryContext(ctx, `SELECT id, kind, view, url, remote_url, poster_url, width, height, duration, version, spec_version, is_canonical, status,
		qa_json, prompt, model, cost_usd, parent_asset_id, run_id, created_at FROM ai_talent_assets WHERE talent_id=? ORDER BY id DESC`, t.ID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var aid int64
		var kind, view, url, status, model, created string
		var remote, poster, prompt sql.NullString
		var w, h, version, spec int
		var dur, parent, run sql.NullInt64
		var canonical bool
		var qa []byte
		var cost float64
		if rows.Scan(&aid, &kind, &view, &url, &remote, &poster, &w, &h, &dur, &version, &spec, &canonical, &status, &qa, &prompt, &model, &cost, &parent, &run, &created) != nil {
			continue
		}
		out = append(out, map[string]any{
			"display_url": talentDisplayURL(t, kind, view, remote.String, run.Int64 > 0),
			"id":          pubid.Of(aid), "kind": kind, "view": view, "url": a.talentFileURL(t, kind, view, url, run.Int64 > 0), "poster_url": a.Storage.SignPrivateURL(poster.String),
			"width": w, "height": h, "duration": nullInt(dur), "version": version, "spec_version": spec, "is_canonical": canonical, "status": status,
			"qa": rawJSON(qa), "prompt": prompt.String, "model": model, "cost_usd": cost, "parent_asset_id": pubid.OfNull(parent), "run_id": pubid.OfNull(run), "created_at": created,
		})
	}
	return out
}

func nullInt(v sql.NullInt64) any {
	if !v.Valid {
		return nil
	}
	return v.Int64
}

type talentBody struct {
	Name         *string         `json:"name"`
	Source       string          `json:"source"`
	Status       *string         `json:"status"`
	Attributes   json.RawMessage `json:"attributes"`
	IdentitySpec *string         `json:"identity_spec"`
	BaseHair     *string         `json:"base_hair"`
	Consent      *talentConsent  `json:"consent"`
	Notes        *string         `json:"notes"`
}

// CreateTalent: POST /api/talents
func (a *App) CreateTalent(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var b talentBody
	if err := httpx.ReadJSON(r, &b); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	name := ""
	if b.Name != nil {
		name = strings.TrimSpace(*b.Name)
	}
	if name == "" || len([]rune(name)) > 100 {
		httpx.Error(w, "模特名称不能为空，最多 100 字", http.StatusUnprocessableEntity)
		return
	}
	source := b.Source
	if source != "real" {
		source = "ai"
	}
	var consentJSON, expires any
	if source == "real" {
		exp, err := b.Consent.validate()
		if err != nil {
			httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
			return
		}
		cj, _ := json.Marshal(b.Consent)
		consentJSON, expires = cj, exp
	}
	res, err := a.DB.ExecContext(r.Context(), `INSERT INTO ai_talents (user_id, name, source, status, attributes_json, identity_spec, base_hair, consent_json, consent_expires_at, notes)
		VALUES (?,?,?,'draft',?,?,?,?,?,?)`, uid, name, source, jsonRawOrNil(b.Attributes), strPtr(b.IdentitySpec), strPtrDef(b.BaseHair), consentJSON, expires, strPtr(b.Notes))
	if err != nil {
		httpx.Error(w, "create_failed", http.StatusInternalServerError)
		return
	}
	id, _ := res.LastInsertId()
	t, _ := a.loadTalent(r.Context(), uid, id)
	httpx.OK(w, a.talentJSON(t), http.StatusCreated)
}

func jsonRawOrNil(v json.RawMessage) any {
	if len(v) == 0 || string(v) == "null" {
		return nil
	}
	return []byte(v)
}

func strPtr(p *string) any {
	if p == nil || strings.TrimSpace(*p) == "" {
		return nil
	}
	return strings.TrimSpace(*p)
}

func strPtrDef(p *string) string {
	if p == nil {
		return ""
	}
	return strings.TrimSpace(*p)
}

// UpdateTalent: PUT /api/talents/{id}. Changing identity_spec bumps spec_version
// (views generated from the previous description are marked for regeneration).
func (a *App) UpdateTalent(w http.ResponseWriter, r *http.Request) {
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	t, err := a.loadTalent(r.Context(), uid, id)
	if err != nil {
		httpx.Error(w, "talent_not_found", http.StatusNotFound)
		return
	}
	var b talentBody
	if err := httpx.ReadJSON(r, &b); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	exec := func(q string, args ...any) { _, _ = a.DB.ExecContext(ctx, q, append(args, id, uid)...) }
	if b.Name != nil {
		if n := strings.TrimSpace(*b.Name); n != "" && len([]rune(n)) <= 100 {
			exec(`UPDATE ai_talents SET name=? WHERE id=? AND user_id=?`, n)
		}
	}
	if len(b.Attributes) > 0 {
		exec(`UPDATE ai_talents SET attributes_json=? WHERE id=? AND user_id=?`, jsonRawOrNil(b.Attributes))
	}
	if b.IdentitySpec != nil && strings.TrimSpace(*b.IdentitySpec) != strings.TrimSpace(t.Spec.String) {
		exec(`UPDATE ai_talents SET identity_spec=?, spec_version=spec_version+1 WHERE id=? AND user_id=?`, strPtr(b.IdentitySpec))
	}
	if b.BaseHair != nil {
		exec(`UPDATE ai_talents SET base_hair=? WHERE id=? AND user_id=?`, strPtrDef(b.BaseHair))
	}
	if b.Notes != nil {
		exec(`UPDATE ai_talents SET notes=? WHERE id=? AND user_id=?`, strPtr(b.Notes))
	}
	if b.Consent != nil && t.Source == "real" {
		exp, err := b.Consent.validate()
		if err != nil {
			httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
			return
		}
		cj, _ := json.Marshal(b.Consent)
		exec(`UPDATE ai_talents SET consent_json=?, consent_expires_at=?, status=IF(status='disabled','active',status) WHERE id=? AND user_id=?`, cj, exp)
	}
	if b.Status != nil {
		switch *b.Status {
		case "active", "archived", "draft":
			if b.Consent == nil && t.Source == "real" && (consentState(t) == "expired" || consentState(t) == "missing") {
				httpx.Error(w, "授权已过期，先更新授权再启用", http.StatusUnprocessableEntity)
				return
			}
			exec(`UPDATE ai_talents SET status=? WHERE id=? AND user_id=?`, *b.Status)
		}
	}
	t, _ = a.loadTalent(ctx, uid, id)
	httpx.OK(w, a.talentJSON(t))
}

// DeleteTalent: DELETE /api/talents/{id} — removes the record, its assets and every file.
// Usage records stay as licensing evidence.
func (a *App) DeleteTalent(w http.ResponseWriter, r *http.Request) {
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	if _, err := a.loadTalent(r.Context(), uid, id); err != nil {
		httpx.Error(w, "talent_not_found", http.StatusNotFound)
		return
	}
	_, _ = a.DB.ExecContext(r.Context(), `DELETE FROM ai_talent_assets WHERE talent_id=?`, id)
	_, _ = a.DB.ExecContext(r.Context(), `DELETE FROM ai_talents WHERE id=? AND user_id=?`, id, uid)
	for _, dir := range a.Storage.TalentDiskDirs(id) {
		_ = os.RemoveAll(dir)
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "deleted": true})
}

func (a *App) usableTalent(ctx context.Context, w http.ResponseWriter, uid, id int64) (*talentRow, bool) {
	t, err := a.loadTalent(ctx, uid, id)
	if err != nil {
		httpx.Error(w, "talent_not_found", http.StatusNotFound)
		return nil, false
	}
	if t.Status == "disabled" || consentState(t) == "expired" {
		httpx.Error(w, "模特授权已过期或已停用，不能再添加素材", http.StatusGone)
		return nil, false
	}
	return t, true
}

func (a *App) nextVersion(ctx context.Context, talentID int64, view string) int {
	var v sql.NullInt64
	_ = a.DB.QueryRowContext(ctx, `SELECT MAX(version) FROM ai_talent_assets WHERE talent_id=? AND view=?`, talentID, view).Scan(&v)
	return int(v.Int64) + 1
}

// UploadTalentAsset: POST /api/talents/{id}/assets (multipart: file, view)
// Photos go straight to private storage; JPEGs are re-encoded (EXIF orientation applied, metadata stripped).
func (a *App) UploadTalentAsset(w http.ResponseWriter, r *http.Request) {
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	t, ok := a.usableTalent(r.Context(), w, uid, id)
	if !ok {
		return
	}
	if err := r.ParseMultipartForm(a.Cfg.UploadMaxSize); err != nil {
		httpx.Error(w, "invalid_multipart", http.StatusBadRequest)
		return
	}
	f, fh, err := r.FormFile("file")
	if err != nil {
		httpx.Error(w, "missing_file", http.StatusBadRequest)
		return
	}
	defer f.Close()
	view := firstNonEmptyStr(r.FormValue("view"), "source_photo")
	if !talentViews[view] {
		httpx.Error(w, "unknown_view", http.StatusUnprocessableEntity)
		return
	}
	data := make([]byte, 0, fh.Size)
	buf := make([]byte, 64<<10)
	for {
		n, err := f.Read(buf)
		data = append(data, buf[:n]...)
		if err != nil {
			break
		}
	}
	if clean, err := storage.SanitizeJPEG(data); err == nil {
		data = clean
	}
	mt := http.DetectContentType(data)
	ext := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf"}[mt]
	if ext == "" {
		if exts, _ := mime.ExtensionsByType(mt); len(exts) > 0 {
			ext = strings.TrimPrefix(exts[0], ".")
		}
	}
	if ext == "" || (view != "consent_evidence" && !strings.HasPrefix(mt, "image/")) {
		httpx.Error(w, "只支持图片（授权凭证可以是 PDF）", http.StatusUnprocessableEntity)
		return
	}
	sf, err := a.Storage.SaveBytes(data, ext, mt, fh.Filename, a.talentDir(id))
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	res, err := a.DB.ExecContext(r.Context(), `INSERT INTO ai_talent_assets (talent_id, user_id, kind, view, url, width, height, version, spec_version, status)
		VALUES (?,?,?,?,?,?,?,?,?,'approved')`, id, uid, map[bool]string{true: "image", false: "file"}[strings.HasPrefix(mt, "image/")], view, sf.URL, sf.Width, sf.Height,
		a.nextVersion(r.Context(), id, view), t.SpecVersion)
	if err != nil {
		httpx.Error(w, "db_insert_failed", http.StatusInternalServerError)
		return
	}
	aid, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(aid), "view": view, "url": a.Storage.SignPrivateURL(sf.URL), "width": sf.Width, "height": sf.Height}, http.StatusCreated)
}

type attachBody struct {
	URL       string          `json:"url"`
	PosterURL string          `json:"poster_url"`
	View      string          `json:"view"`
	Kind      string          `json:"kind"`
	Status    string          `json:"status"`
	QA        json.RawMessage `json:"qa"`
	Prompt    string          `json:"prompt"`
	Model     string          `json:"model"`
	Cost      float64         `json:"cost_usd"`
	Duration  int             `json:"duration"`
	RunID     pubid.ID        `json:"run_id"`
	Parent    pubid.ID        `json:"parent_asset_id"`
}

// AttachTalentAsset: POST /api/talents/{id}/assets/attach — copy a generated
// file (the user's own) into the talent's private folder as a candidate view.
func (a *App) AttachTalentAsset(w http.ResponseWriter, r *http.Request) {
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	t, ok := a.usableTalent(r.Context(), w, uid, id)
	if !ok {
		return
	}
	var b attachBody
	if err := httpx.ReadJSON(r, &b); err != nil || !talentViews[b.View] {
		httpx.Error(w, "invalid_body", http.StatusBadRequest)
		return
	}
	// A real person's photo picked from the library gets the same treatment as an upload:
	// EXIF orientation applied, all metadata (GPS included) removed.
	personal := b.View == "source_photo" || b.View == "consent_evidence"
	sf, err := a.copyIntoTalent(r.Context(), uid, id, b.URL, personal)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	poster := ""
	if b.PosterURL != "" {
		if p, err := a.copyIntoTalent(r.Context(), uid, id, b.PosterURL, false); err == nil {
			poster = p.URL
		}
	}
	status := b.Status
	if status != "approved" {
		status = "candidate"
	}
	kind := "image"
	if b.Kind == "video" {
		kind = "video"
	}
	var dur, parent, run any
	if b.Duration > 0 {
		dur = b.Duration
	}
	if b.Parent > 0 {
		parent = b.Parent.Int64()
	}
	if b.RunID > 0 {
		run = b.RunID.Int64()
	}
	res, err := a.DB.ExecContext(r.Context(), `INSERT INTO ai_talent_assets (talent_id, user_id, kind, view, url, poster_url, width, height, duration, version, spec_version, status, qa_json, prompt, model, cost_usd, parent_asset_id, run_id)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, uid, kind, b.View, sf.URL, nullEmpty(poster), sf.Width, sf.Height, dur,
		a.nextVersion(r.Context(), id, b.View), t.SpecVersion, status, jsonRawOrNil(b.QA), nullEmpty(b.Prompt), b.Model, b.Cost, parent, run)
	if err != nil {
		httpx.Error(w, "db_insert_failed", http.StatusInternalServerError)
		return
	}
	aid, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(aid), "url": a.Storage.SignPrivateURL(sf.URL)}, http.StatusCreated)
}

// copyIntoTalent copies one of the user's stored files into the talent folder.
// sanitize strips JPEG metadata, as for an uploaded photo of a real person.
func (a *App) copyIntoTalent(ctx context.Context, uid, talentID int64, u string, sanitize bool) (*storage.StoredFile, error) {
	p := u
	if i := strings.IndexAny(p, "?#"); i >= 0 {
		p = p[:i]
	}
	if !strings.HasPrefix(p, "/storage/") && !storage.IsImageCDN(p) {
		return nil, errors.New("只能保存本平台生成或上传的文件")
	}
	if !storage.IsTalentFile(p, talentID) {
		var one int
		if err := a.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_assets WHERE user_id=? AND url=? LIMIT 1`, uid, p).Scan(&one); err != nil {
			return nil, errors.New("找不到这个文件")
		}
	}
	disk, _, err := a.Storage.EnsureLocalMedia(ctx, p)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(disk)
	if err != nil {
		return nil, errors.New("文件已不存在")
	}
	if sanitize {
		if clean, err := storage.SanitizeJPEG(data); err == nil {
			data = clean
		}
	}
	mt := http.DetectContentType(data)
	return a.Storage.SaveBytes(data, strings.TrimPrefix(filepath.Ext(disk), "."), mt, filepath.Base(disk), a.talentDir(talentID))
}

// UpdateTalentAsset: PUT /api/talents/{id}/assets/{aid} {status, is_canonical, view}
// A canonical approved front view becomes the cover and activates a draft talent.
func (a *App) UpdateTalentAsset(w http.ResponseWriter, r *http.Request) {
	uid, id, aid := httpx.UserID(r), httpx.PathInt64(r, "id"), httpx.PathInt64(r, "aid")
	if _, err := a.loadTalent(r.Context(), uid, id); err != nil {
		httpx.Error(w, "talent_not_found", http.StatusNotFound)
		return
	}
	var view, url string
	if err := a.DB.QueryRowContext(r.Context(), `SELECT view, url FROM ai_talent_assets WHERE id=? AND talent_id=?`, aid, id).Scan(&view, &url); err != nil {
		httpx.Error(w, "asset_not_found", http.StatusNotFound)
		return
	}
	var b struct {
		Status    string `json:"status"`
		Canonical *bool  `json:"is_canonical"`
		View      string `json:"view"`
	}
	_ = httpx.ReadJSON(r, &b)
	ctx := r.Context()
	if b.View != "" && talentViews[b.View] && b.View != view {
		if _, err := a.DB.ExecContext(ctx, `UPDATE ai_talent_assets SET view=?, version=? WHERE id=? AND talent_id=?`,
			b.View, a.nextVersion(ctx, id, b.View), aid, id); err != nil {
			httpx.Error(w, "asset_update_failed", http.StatusInternalServerError)
			return
		}
		view = b.View
	}
	switch b.Status {
	case "approved", "rejected", "candidate":
		_, _ = a.DB.ExecContext(ctx, `UPDATE ai_talent_assets SET status=? WHERE id=?`, b.Status, aid)
	}
	if b.Canonical != nil {
		if *b.Canonical {
			_, _ = a.DB.ExecContext(ctx, `UPDATE ai_talent_assets SET is_canonical=0 WHERE talent_id=? AND view=?`, id, view)
			_, _ = a.DB.ExecContext(ctx, `UPDATE ai_talent_assets SET is_canonical=1, status='approved' WHERE id=?`, aid)
			if view == "front" {
				_, _ = a.DB.ExecContext(ctx, `UPDATE ai_talents SET cover_url=?, status=IF(status='draft','active',status) WHERE id=?`, url, id)
			}
		} else {
			_, _ = a.DB.ExecContext(ctx, `UPDATE ai_talent_assets SET is_canonical=0 WHERE id=?`, aid)
		}
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(aid), "view": view})
}

// DeleteTalentAsset: DELETE /api/talents/{id}/assets/{aid} — row and private file.
func (a *App) DeleteTalentAsset(w http.ResponseWriter, r *http.Request) {
	uid, id, aid := httpx.UserID(r), httpx.PathInt64(r, "id"), httpx.PathInt64(r, "aid")
	if _, err := a.loadTalent(r.Context(), uid, id); err != nil {
		httpx.Error(w, "talent_not_found", http.StatusNotFound)
		return
	}
	var url string
	var poster sql.NullString
	if err := a.DB.QueryRowContext(r.Context(), `SELECT url, poster_url FROM ai_talent_assets WHERE id=? AND talent_id=?`, aid, id).Scan(&url, &poster); err != nil {
		httpx.Error(w, "asset_not_found", http.StatusNotFound)
		return
	}
	_, _ = a.DB.ExecContext(r.Context(), `DELETE FROM ai_talent_assets WHERE id=?`, aid)
	for _, u := range []string{url, poster.String} {
		if storage.IsTalentFile(u, id) {
			a.Storage.DeleteByURL(u)
		}
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(aid), "deleted": true})
}

// SweepTalentConsent disables real talents whose consent has expired. Runs at
// boot and hourly; generation is also checked per step (agent.LoadTalent).
func (a *App) SweepTalentConsent(ctx context.Context) {
	tick := func() {
		res, err := a.DB.ExecContext(ctx, `UPDATE ai_talents SET status='disabled' WHERE source='real' AND status<>'disabled'
			AND NOT `+db.TalentConsentSQL)
		if err == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				log.Printf("[talents] disabled %d talent(s) with expired consent", n)
			}
		}
	}
	tick()
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			tick()
		}
	}
}

func firstNonEmptyStr(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}
