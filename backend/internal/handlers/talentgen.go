package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"

	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// POST /api/talents/{id}/generate creates a server-side run with app_id set to talent:{id}.
// TalentAfterItem saves each completed result as a candidate even after the browser closes.

type talentGenBody struct {
	Kind             string   `json:"kind"` // candidates | front_from_photos | views | video
	Brief            string   `json:"brief"`
	ReferenceAssetID pubid.ID `json:"reference_asset_id"`
	Views            []string `json:"views"`
	Model            string   `json:"model"`
	VideoKind        string   `json:"video_kind"` // turntable | motion
	Duration         int      `json:"duration"`
	Threshold        float64  `json:"threshold"`
	DryRun           bool     `json:"dry_run"`
}

func (a *App) GenerateTalent(w http.ResponseWriter, r *http.Request) {
	if !a.flowsReady(w) {
		return
	}
	uid, id := httpx.UserID(r), httpx.PathInt64(r, "id")
	t, ok := a.usableTalent(r.Context(), w, uid, id)
	if !ok {
		return
	}
	var b talentGenBody
	if err := httpx.ReadJSON(r, &b); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	var attrs map[string]any
	_ = json.Unmarshal(t.Attributes, &attrs)
	req := &flowrun.CreateRequest{AppID: fmt.Sprintf("talent:%d", id), DryRun: b.DryRun, Meta: map[string]any{"talent_id": id, "kind": b.Kind}}
	switch b.Kind {
	case "candidates", "front_from_photos":
		if t.Source == "real" || b.Kind == "front_from_photos" {
			// A real person's front comes from their own photos, never from a text description.
			photos, err := a.talentSourcePhotos(r.Context(), id, b.ReferenceAssetID.Int64(), 4)
			if err != nil {
				httpx.Error(w, "原始照片读取失败，请重试", http.StatusInternalServerError)
				return
			}
			if len(photos) == 0 && b.ReferenceAssetID != 0 {
				httpx.Error(w, "所选原照已不可用，请重新选择", http.StatusUnprocessableEntity)
				return
			}
			if len(photos) == 0 {
				httpx.Error(w, "先上传原始照片：真人模特的正面候选会照着照片生成", http.StatusUnprocessableEntity)
				return
			}
			g, bind := flowrun.TalentPhotoFrontGraph(photos, t.BaseHair, b.Model)
			req.Graph, req.Bindings, req.Title = *g, bind, fmt.Sprintf("模特「%s」· 照片生成正面候选", t.Name)
			req.Meta["kind"] = "candidates" // saved and shown like any front candidates
			break
		}
		brief := strings.TrimSpace(firstNonEmptyStr(b.Brief, t.Notes.String))
		if brief == "" && len(attrs) == 0 {
			httpx.Error(w, "写一句模特描述，或先填写属性", http.StatusUnprocessableEntity)
			return
		}
		g, bind := flowrun.TalentCandidatesGraph(brief, attrs, t.BaseHair, b.Model)
		req.Graph, req.Bindings, req.Title = *g, bind, fmt.Sprintf("模特「%s」· 正面候选", t.Name)
	case "views":
		views := b.Views
		if len(views) == 0 {
			views = flowrun.StandardViews
		}
		threshold := b.Threshold
		if threshold <= 0 {
			threshold = 6.5
		}
		g, bind, err := flowrun.TalentViewsGraph(id, views, t.BaseHair, b.Model, threshold, t.Source == "real")
		if err != nil {
			httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
			return
		}
		req.Graph, req.Bindings, req.Title = *g, bind, fmt.Sprintf("模特「%s」· 生成 %d 个视图", t.Name, len(views))
		req.Meta["views"] = views
	case "video":
		kind := firstNonEmptyStr(b.VideoKind, "turntable")
		g, err := flowrun.TalentVideoGraph(id, kind, b.Model, b.Duration)
		if err != nil {
			httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
			return
		}
		req.Graph, req.Title = *g, fmt.Sprintf("模特「%s」· %s", t.Name, map[string]string{"turntable": "360° 转身视频", "motion": "动作视频"}[kind])
		req.Meta["video_kind"] = kind
	default:
		httpx.Error(w, "kind 只能是 candidates / front_from_photos / views / video", http.StatusUnprocessableEntity)
		return
	}
	runID, est, err := a.Flows.Create(r.Context(), uid, req)
	if err != nil {
		if creditErr(w, err, map[string]any{"estimate": est}) {
			return
		}
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity, map[string]any{"estimate": est})
		return
	}
	if b.DryRun {
		httpx.OK(w, map[string]any{"estimate": est})
		return
	}
	httpx.OK(w, map[string]any{"run_id": pubid.Of(runID), "estimate": est}, http.StatusCreated)
}

// Promoting an upload changes its view to front. Keep it in the pool even
// after a generated front replaces it, but never feed generated faces back as originals.
func (a *App) talentSourcePhotos(ctx context.Context, talentID, preferred int64, limit int) ([]flowrun.Value, error) {
	rows, err := a.DB.QueryContext(ctx, `SELECT id, url, width, height, view FROM ai_talent_assets
		WHERE talent_id=? AND kind='image' AND status='approved' AND run_id IS NULL
		AND view IN ('source_photo','front')
		ORDER BY (id=?) DESC, is_canonical DESC, id DESC LIMIT ?`, talentID, preferred, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []flowrun.Value
	for rows.Next() {
		var id int64
		v := flowrun.Value{Kind: "image", Label: "原始照片", TalentID: pubid.ID(talentID)}
		if err := rows.Scan(&id, &v.URL, &v.Width, &v.Height, &v.View); err != nil {
			return nil, err
		}
		if len(out) == 0 && preferred != 0 && id != preferred {
			return nil, nil // A missing or rejected selection must not silently use another face.
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// A generated CDN image is already stored. Keep the owned asset reference
// and dimensions without downloading the image or writing a second copy.
func (a *App) generatedTalentFile(ctx context.Context, uid, tid int64, kind string, v flowrun.Value) (*storage.StoredFile, error) {
	if kind != "image" || !storage.IsStableImageCDN(v.URL) {
		return a.copyIntoTalent(ctx, uid, tid, v.URL, false)
	}
	sf := &storage.StoredFile{URL: v.URL, AssetType: "image"}
	err := a.DB.QueryRowContext(ctx, `SELECT COALESCE(width,0), COALESCE(height,0) FROM ai_assets
		WHERE user_id=? AND type='image' AND url=? AND BINARY url=? LIMIT 1`, uid, v.URL, v.URL).Scan(&sf.Width, &sf.Height)
	if err != nil {
		return nil, err
	}
	if v.Width > 0 && v.Height > 0 {
		sf.Width, sf.Height = v.Width, v.Height
	}
	return sf, nil
}

// TalentAfterItem saves talent generation results into the library and records
// talent usage for other apps (licensing evidence).
func (a *App) TalentAfterItem(ctx context.Context, run flowrun.RunInfo, index int, inputs map[string][]flowrun.Value, res *flowrun.ItemResult) {
	if res.Status != "done" && res.Status != "needs_review" {
		return
	}
	if rest, ok := strings.CutPrefix(run.AppID, "talent:"); ok {
		tid, _ := pubid.Parse(rest) // Store "talent:17" internally and accept public IDs too.
		a.saveTalentResults(ctx, run, tid, inputs, res)
		return
	}
	if tid := pubid.FromAny(run.Meta["talent_id"]); tid > 0 {
		_, _ = a.DB.ExecContext(ctx, `INSERT INTO ai_talent_usages (talent_id, user_id, run_id, item_index, purpose) VALUES (?,?,?,?,?)`,
			tid, run.UserID, run.ID, index, run.AppID)
	}
}

func (a *App) saveTalentResults(ctx context.Context, run flowrun.RunInfo, tid int64, inputs map[string][]flowrun.Value, res *flowrun.ItemResult) {
	t, err := a.loadTalent(ctx, run.UserID, tid)
	if err != nil {
		return
	}
	kind, _ := run.Meta["kind"].(string)
	gen := res.Steps["gen"]
	prompt, model := "", ""
	if gen != nil {
		prompt, _ = gen.Args["prompt"].(string)
		model, _ = gen.Result["model"].(string)
	}
	insert := func(view, assetKind string, v flowrun.Value, qa map[string]any, cost float64) {
		sf, err := a.generatedTalentFile(ctx, run.UserID, tid, assetKind, v)
		if err != nil {
			log.Printf("[talents] save %s for talent %d: %v", view, tid, err)
			return
		}
		poster := ""
		if v.Poster != "" {
			if p, err := a.copyIntoTalent(ctx, run.UserID, tid, v.Poster, false); err == nil {
				poster = p.URL
			}
		}
		remote := v.RemoteURL
		if assetKind == "image" && storage.IsImageCDN(v.URL) {
			remote = v.URL
		}
		qaJSON, _ := json.Marshal(qa)
		_, _ = a.DB.ExecContext(ctx, `INSERT INTO ai_talent_assets (talent_id, user_id, kind, view, url, remote_url, poster_url, width, height, version, spec_version, status, qa_json, prompt, model, cost_usd, run_id)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,'candidate',?,?,?,?,?)`, tid, run.UserID, assetKind, view, sf.URL, nullEmpty(remote), nullEmpty(poster), sf.Width, sf.Height,
			a.nextVersion(ctx, tid, view), t.SpecVersion, nullIfNull(qaJSON), nullEmpty(prompt), model, cost, run.ID)
	}
	switch kind {
	case "candidates":
		// A real person's description from their photos replaces one nobody edited by hand
		// (editing bumps spec_version), e.g. text an earlier text-only run made up.
		replace := strings.TrimSpace(t.Spec.String) == "" || (t.Source == "real" && t.SpecVersion <= 1)
		if spec := res.Steps["spec"]; spec != nil && replace && strings.TrimSpace(spec.Text) != "" {
			_, _ = a.DB.ExecContext(ctx, `UPDATE ai_talents SET identity_spec=? WHERE id=?`, strings.TrimSpace(spec.Text), tid)
		}
		per := 0.0
		if gen != nil && len(res.Final) > 0 {
			per = gen.Cost / float64(len(res.Final))
		}
		for _, v := range res.Final {
			insert("front", "image", v, nil, per)
		}
	case "views":
		if len(inputs["view"]) == 0 || len(res.Final) == 0 {
			return
		}
		cost := res.Cost
		insert(inputs["view"][0].Label, "image", res.Final[0], res.QA, cost)
	case "video":
		if len(res.Final) == 0 {
			return
		}
		vk, _ := run.Meta["video_kind"].(string)
		insert(firstNonEmptyStr(vk, "turntable"), "video", res.Final[0], nil, res.Cost)
	}
}

func nullIfNull(b []byte) any {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	return b
}
