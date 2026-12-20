package agent

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// For each reference with a TalentID, load its multi-view identity and verify consent.
// Recheck every step so expiry or deactivation also blocks runs in progress.

// ErrTalentUnavailable means the talent is missing, not owned, disabled or its consent expired.
var ErrTalentUnavailable = errors.New("模特不可用：已停用、授权已过期或不存在")

// TalentIdentity is what generation needs from a talent record.
type TalentIdentity struct {
	ID       int64
	Name     string
	Spec     string
	Source   string
	Status   string
	Archived bool
}

// LoadTalent loads a talent owned by userID that may be used for generation.
func (e *Engine) LoadTalent(ctx context.Context, userID, talentID int64) (*TalentIdentity, error) {
	if e.DB == nil {
		return nil, ErrTalentUnavailable
	}
	t := &TalentIdentity{ID: talentID}
	var spec sql.NullString
	err := e.DB.QueryRowContext(ctx, `SELECT name, COALESCE(identity_spec,''), source, status FROM ai_talents
		WHERE id=? AND user_id=? AND status IN ('draft','active','archived')
		AND `+db.TalentConsentSQL, talentID, userID).
		Scan(&t.Name, &spec, &t.Source, &t.Status)
	if err != nil {
		return nil, ErrTalentUnavailable
	}
	t.Spec = spec.String
	return t, nil
}

// prepareRefs loads identity text for talent references and refuses unusable
// talents. Called for every server-side tool run.
func (e *Engine) prepareRefs(ctx context.Context, userID int64, req *StreamRequest) error {
	cache := map[int64]*TalentIdentity{}
	for i := range req.References {
		r := &req.References[i]
		tid := r.TalentID.Int64()
		if tid <= 0 {
			continue
		}
		t, ok := cache[tid]
		if !ok {
			var err error
			if t, err = e.LoadTalent(ctx, userID, tid); err != nil {
				return fmt.Errorf("%w（%s）", err, firstNonEmpty(r.Label, "模特 "+pubid.Encode(tid)))
			}
			cache[tid] = t
		}
		r.identity = t.Spec
		if r.Group == "" {
			r.Group = TalentGroup(tid)
		}
		if r.Role == "" {
			r.Role = "character"
		}
	}
	return nil
}

// TalentGroup is the reference group of a talent's views ("talent:<pubid>"):
// references in one group are the same person.
func TalentGroup(id int64) string { return "talent:" + pubid.Encode(id) }

// Generation, pose recognition and reference selection share the following view naming convention.
// Left and right describe the direction a face points on screen.
var poseFallback = map[string][]string{
	"front":         {"front", "3q_left", "3q_right"},
	"3q_left":       {"3q_left", "profile_left", "front"},
	"3q_right":      {"3q_right", "profile_right", "front"},
	"profile_left":  {"profile_left", "3q_left", "front"},
	"profile_right": {"profile_right", "3q_right", "front"},
	"back":          {"back", "profile_left", "profile_right", "front"},
}

var defaultViewOrder = []string{"front", "3q_left", "3q_right", "profile_left", "profile_right", "face_closeup", "full_body", "smile", "back", "source_photo"}

type talentView struct {
	View      string
	URL       string
	Remote    string
	W, H      int
	Canonical bool
	Uploaded  bool
}

// talentViews lists a talent's approved images, canonical first then newest.
func (e *Engine) talentViews(ctx context.Context, t *TalentIdentity) []talentView {
	rows, err := e.DB.QueryContext(ctx, `SELECT view, url, COALESCE(remote_url,''), width, height, is_canonical, run_id IS NULL,
		EXISTS(SELECT 1 FROM ai_assets m WHERE m.user_id=a.user_id AND m.type='image' AND m.url=a.remote_url AND BINARY m.url=a.remote_url)
		FROM ai_talent_assets a WHERE talent_id=? AND kind='image' AND status='approved' AND view<>'consent_evidence' ORDER BY is_canonical DESC, id DESC`, t.ID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []talentView
	for rows.Next() {
		var v talentView
		var registered bool
		if rows.Scan(&v.View, &v.URL, &v.Remote, &v.W, &v.H, &v.Canonical, &v.Uploaded, &registered) == nil {
			if registered && !v.Uploaded && v.View != "source_photo" && t.Status != "archived" && storage.IsStableImageCDN(v.Remote) {
				v.URL = v.Remote
			}
			out = append(out, v)
		}
	}
	return out
}

// pickTalentViews: the canonical front first (face identity), then views
// matching the target head pose, then the rest; one image per view, at most n.
// For a real person (real), up to two of their own photos follow the front:
// generated views drift a little each round, the photos never do.
func pickTalentViews(views []talentView, pose string, explicit []string, n int, real bool) []talentView {
	if real && len(explicit) == 0 {
		// Always keep the chosen front. A previous uploaded front is still
		// a useful original after the user chooses a generated portrait.
		var out, uploadedFronts, sources, others []talentView
		for _, v := range views { // canonical first, then newest
			switch v.View {
			case "front":
				if len(out) == 0 {
					out = append(out, v)
				} else if v.Uploaded {
					uploadedFronts = append(uploadedFronts, v)
				}
			case "source_photo":
				sources = append(sources, v)
			default:
				others = append(others, v)
			}
		}
		photos := append(uploadedFronts, sources...)
		out = append(out, photos[:min(len(photos), 2)]...)
		if len(out) < n {
			out = append(out, pickTalentViews(others, pose, nil, n-len(out), false)...)
		}
		return out[:min(n, len(out))]
	}
	order := []string{"front"}
	if len(explicit) > 0 {
		order = explicit
	} else {
		order = append(order, poseFallback[pose]...)
		order = append(order, defaultViewOrder...)
	}
	var out []talentView
	used := map[string]bool{}
	for _, want := range order {
		if len(out) >= n || used[want] {
			continue
		}
		for _, v := range views {
			if v.View == want {
				out = append(out, v)
				used[want] = true
				break
			}
		}
	}
	return out
}

func talentIdentityText(spec string, views []string, real bool) string {
	var b strings.Builder
	b.WriteString("the SAME person as in the new model's reference images")
	if len(views) > 0 {
		b.WriteString(" (" + strings.Join(views, ", ") + ")")
	}
	if real {
		b.WriteString(". Use the front as the baseline and original photos for facial detail. Preserve the person's exact likeness and proportions. Photos take precedence over the description")
	} else {
		b.WriteString(" — keep that person's face, facial features, skin tone, body type and identity exactly; ignore the hair and clothing in those references")
	}
	if s := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(spec), ".")); s != "" {
		b.WriteString(". Person: " + s)
	}
	return b.String()
}

// TalentViewLimit keeps reservation checks and the actual pack in sync, even
// when a saved graph or override serializes the number as a string.
func TalentViewLimit(args map[string]any) int {
	n := intArg(args, "max_views", 3)
	if value, err := strconv.Atoi(strArg(args, "max_views")); err == nil {
		n = value
	}
	return clampInt(n, 1, 6)
}

// toolTalentPack: a talent's identity pack for one generation — the canonical
// front plus views matching the target photo's head pose, and the identity text
// for raw prompts ({n} templates). Refuses disabled / expired talents.
func (e *Engine) toolTalentPack(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, apiKey, tcID string, args map[string]any) (map[string]any, error) {
	tid := pubid.FromAny(args["talent_id"]) // Public ID from a canvas or graph, or a legacy numeric ID
	if tid <= 0 {
		return nil, errors.New("请选择模特")
	}
	t, err := e.LoadTalent(ctx, userID, tid)
	if err != nil {
		return nil, err
	}
	views := e.talentViews(ctx, t)
	if len(views) == 0 {
		return nil, fmt.Errorf("模特「%s」还没有通过的视图，先在模特库里生成或上传", t.Name)
	}
	pose, cost := "", 0.0
	if m, ok := e.firstRefArg(req, args, "match_image"); ok {
		stream.ToolCallProgress(tcID, "正在识别这张照片的头部角度…", 30)
		pose, cost = e.headPose(ctx, req, args, apiKey, m)
	}
	var explicit []string
	if list, ok := args["views"].([]any); ok {
		for _, v := range list {
			if s, ok := v.(string); ok && s != "" {
				explicit = append(explicit, s)
			}
		}
	}
	picked := pickTalentViews(views, pose, explicit, TalentViewLimit(args), t.Source == "real")
	if len(picked) == 0 {
		return nil, fmt.Errorf("模特「%s」没有可用的指定视图，请改选视图或在模特库中补齐", t.Name)
	}
	images := make([]string, len(picked))
	remotes := make([]string, len(picked))
	sizes := make([][2]int, len(picked))
	names := make([]string, len(picked))
	labels := make([]string, len(picked))
	for i, v := range picked {
		// Sign private URLs for browser display. The engine strips the query before reading the file.
		images[i], remotes[i], sizes[i], names[i], labels[i] = e.Storage.SignPrivateURL(v.URL), v.Remote, [2]int{v.W, v.H}, v.View, firstNonEmpty(viewLabel(v.View), v.View)
	}
	return map[string]any{
		"kind": "image", "op": "talent", "images": images, "remote_urls": remotes, "sizes": sizes, "views": names,
		"url": images[0], "width": sizes[0][0], "height": sizes[0][1], "talent_id": pubid.Of(tid), "group": TalentGroup(tid),
		"name": t.Name, "head_pose": pose, "text": talentIdentityText(t.Spec, labels, t.Source == "real"), "cost_usd": cost, "model_label": "模特库",
		"summary": fmt.Sprintf("模特「%s」· %s", t.Name, strings.Join(labels, " / ")),
	}, nil
}

// headPose classifies the head orientation of the person in a photo.
func (e *Engine) headPose(ctx context.Context, req *StreamRequest, args map[string]any, apiKey string, img resolvedRef) (string, float64) {
	if e.isMock(apiKey) {
		return "front", 0
	}
	u, err := e.visionImage(img, 512)
	if err != nil {
		return "", 0
	}
	obj, cost, err := e.visionJSON(ctx, apiKey, e.qaModel(req, args), `Classify the head orientation of the main person relative to the camera.
"left"/"right" mean the side of the IMAGE the face points to.
Return ONLY JSON: {"pose":"front|3q_left|3q_right|profile_left|profile_right|back"}`, []string{u})
	if err != nil {
		return "", cost
	}
	pose, _ := obj["pose"].(string)
	if _, ok := poseFallback[pose]; !ok {
		return "", cost
	}
	return pose, cost
}
