package flowrun

import (
	"context"
	"encoding/json"
	"image"
	"math"
	"slices"
	"strings"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/pubid"
	"creator-backend/internal/videoanalysis"
)

// Only a verified original input can guide the edit. It is never an input
// stream to the encoder, nor an argument the client can insert into a join.
type alignmentKey struct{}
type viralEdit struct {
	duet                        bool
	native                      bool
	speech                      *speechBaseline
	plannedSpeech               [][]string
	reels                       []directorReel
	joins                       []float64
	source                      string
	product                     string
	review, garment, director   bool
	single, fit, motion, manual bool
	checkWind                   bool
	observations                map[int]bool
}
type alignmentReport struct {
	Status      string `json:"status"`
	Cuts        int    `json:"cuts"`
	Beats       int    `json:"beats"`
	Opposite    bool   `json:"opposite,omitempty"`
	WindMissing bool   `json:"wind_missing,omitempty"`
	wind        []windWindow
}

type windWindow struct{ start, length float64 }

// Only the server's completed analyses may enable the garment check. Older
// steps can lack wind observations; remeasure locally in that case.
func withViralObservations(ctx context.Context, done map[string]*Step) context.Context {
	edit, ok := ctx.Value(alignmentKey{}).(viralEdit)
	if !ok || (!edit.checkWind && !edit.review) {
		return ctx
	}
	edit.observations = make(map[int]bool)
	for _, step := range done {
		if step.Tool != "analyze_video" {
			continue
		}
		if edit.director {
			text, _ := step.Result["script"].(string)
			edit.plannedSpeech = append(edit.plannedSpeech, directorSpeechWords(text))
		}
		if edit.product != "" && step.Result["product_garment"] == true {
			edit.garment = true
		}
		if windows, ok := step.Result["wind_occlusions"].([]any); ok && edit.checkWind {
			key := int(math.Round(numArg(step.Args["reference_start"]) * 1000))
			edit.observations[key] = len(windows) > 0
		}
	}
	return context.WithValue(ctx, alignmentKey{}, edit)
}

func (r *alignmentReport) checkWind(ctx context.Context, path string) {
	if len(r.wind) == 0 {
		return
	}
	check, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	for _, w := range r.wind {
		if seen, ok := agent.CheckWindOcclusion(check, path, w.start, w.length); ok && !seen {
			r.WindMissing = true
			if r.Status == "matched" || r.Status == "aligned" {
				r.Status = "partial"
			}
			return
		}
	}
}

// A reviewed first frame is rendered in a separate job. Bind its approved
// frame to the exact preview in the same account and workspace, or skip.
func (s *Service) previewSource(ctx context.Context, rr *runRow, frame string) (string, map[string]any) {
	id := pubid.FromAny(rr.meta["preview_id"])
	if id <= 0 || id == rr.id || frame == "" || s.DB == nil {
		return "", nil
	}
	var u string
	var data []byte
	err := s.DB.QueryRowContext(ctx, `SELECT JSON_UNQUOTE(JSON_EXTRACT(i.inputs_json,'$.ref_video[0].url')), p.meta_json
        FROM ai_flow_runs p JOIN ai_flow_run_items i ON i.run_id=p.id
        JOIN ai_flow_runs r ON r.id=? AND r.user_id=p.user_id AND r.team_id <=> p.team_id AND r.project_id <=> p.project_id
        LEFT JOIN ai_enterprise_runs ep ON ep.run_id=p.id LEFT JOIN ai_enterprise_runs er ON er.run_id=r.id
        WHERE p.id=? AND p.user_id=? AND p.app_id='viral-video' AND p.total=1 AND p.work_id IS NULL AND r.work_id IS NULL
        AND (ep.enterprise_id <=> er.enterprise_id) AND p.status='done' AND i.status='done'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.meta_json,'$.viral_stage'))='preview'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.graph_json,'$.outputs.final'))='node:keyframe'
        AND BINARY JSON_UNQUOTE(JSON_EXTRACT(i.final_json,'$[0].url'))=?`, rr.id, id, rr.uid, frame).Scan(&u, &data)
	var meta map[string]any
	if err != nil || json.Unmarshal(data, &meta) != nil {
		return "", nil
	}
	return u, meta
}

// Shot renders inherit the preview's supports_r2v=false even when the
// approved stills later guide a full R2V render. Validate the actual join,
// not this metadata flag. An I2V using the original only for its soundtrack
// has no verified movement reference and cannot enter this path.
func canReviewShotRender(rr *runRow, join *Node) bool {
	remake, _ := rr.meta["viral_shot_remake"].(map[string]any)
	video, _ := rr.meta["viral_video"].(map[string]any)
	controls, _ := video["controls"].(map[string]any)
	raw := join.Args["viral_shot_durations"]
	if rr.meta["viral_stage"] != "shot_render" || remake["render_mode"] != "r2v" || controls["styleOnly"] == true ||
		join.Args["viral_durations"] != nil || !matchesReviewClock(remake["shots"], raw) ||
		rr.graph.checkViralShotJoin(join, raw, join.Args, func(n *Node) map[string]any { return n.Args }) != nil {
		return false
	}
	for _, in := range join.Inputs {
		if in.Arg != "clips" {
			continue
		}
		_, ref := parseFrom(in.From)
		clip := rr.graph.node(ref)
		if !slices.ContainsFunc(clip.Inputs, func(input Input) bool {
			return input.Arg == "reference_videos" && input.From == "slot:ref_video"
		}) {
			return false
		}
	}
	return true
}

func (s *Service) withViralEdit(ctx context.Context, rr *runRow, inputs map[string][]Value) context.Context {
	if rr.appID != "viral-video" {
		return ctx
	}
	kind, ref := parseFrom(rr.graph.Outputs["final"])
	last := rr.graph.node(ref)
	if kind != "node" || last == nil {
		return ctx
	}
	var edit viralEdit
	meta := rr.meta
	if input := inputs["ref_video"]; len(input) == 1 && input[0].Kind == "video" {
		edit.source = input[0].URL
	}
	switch last.Tool {
	case "concat_video":
		if last.Args["viral_shot_durations"] != nil {
			if edit.source == "" || !canReviewShotRender(rr, last) {
				return ctx
			}
			// Approved frames and edit timing remain untouched.
			edit.review, edit.manual = true, true
			return context.WithValue(ctx, alignmentKey{}, edit)
		}
		if last.Args["viral_durations"] == nil {
			return ctx
		}
	case "generate_video":
		edit.single = true
		if rr.meta["viral_stage"] == "render" {
			in := inputs["keyframe"]
			if len(in) != 1 || in[0].Kind != "image" {
				return ctx
			}
			edit.source, meta = s.previewSource(ctx, rr, in[0].URL)
		}
	default:
		return ctx
	}
	video, _ := meta["viral_video"].(map[string]any)
	controls, _ := video["controls"].(map[string]any)
	if edit.source == "" || controls == nil || controls["styleOnly"] == true {
		return ctx
	}
	var style []string
	if raw, err := json.Marshal(controls["style"]); err != nil || json.Unmarshal(raw, &style) != nil || !slices.Contains(style, "pace") {
		return ctx
	}
	edit.motion = slices.Contains(style, "camera") || slices.Contains(style, "action")
	edit.duet = slices.Contains(style, "action") && controls["supportingTalentName"] != nil
	edit.checkWind = slices.Contains(style, "action") && controls["presenter"] != "none" && controls["presenter"] != "hands" && controls["supportingTalentName"] == nil
	edit.manual = controls["customShots"] == true
	edit.director = last.Tool == "concat_video" && last.Args[directorKey] == true && controls["followSource"] == true && video["supports_r2v"] == true && !edit.manual
	if edit.director {
		edit.speech = &speechBaseline{}
	}
	edit.fit = edit.single && video["supports_r2v"] == false
	edit.review = video["supports_r2v"] == true && rr.meta["viral_stage"] != "render" &&
		(!edit.manual || !edit.single && controls["followSource"] == true && matchesReviewClock(controls["shots"], last.Args["viral_durations"]))
	if p := inputs["product"]; len(p) == 1 && p[0].Kind == "image" && controls["presenter"] != "none" && controls["presenter"] != "hands" {
		edit.product = p[0].URL
	}
	renders := 0
	for _, n := range rr.graph.Nodes {
		if n.Tool == "generate_video" {
			if model, _ := n.Args["model"].(string); strings.Contains(strings.ToLower(model), "minimax") {
				edit.native = true
			}
			renders++
		}
		if n.Tool != "analyze_video" {
			continue
		}
		// Older follow-source runs predate reference_intent. Their validated
		// R2V intervals and explicit timing controls still identify the cut
		// grid. Never infer timing for style-only or standalone renders.
		intent, hasIntent := n.Args["reference_intent"]
		if !hasIntent && !edit.single && controls["followSource"] == true &&
			video["supports_r2v"] == true && n.Args["mode"] == "r2v" {
			if _, _, err := agent.VideoReferenceWindow(n.Args); err == nil {
				intent = "shots"
			}
		}
		if intent != "shots" {
			return ctx
		}
		linked := false
		for _, in := range n.Inputs {
			if in.Arg == "video" && in.From == "slot:ref_video" {
				linked = true
			}
		}
		if !linked {
			return ctx
		}
		if !usesPrimaryProduct(&n) {
			edit.product = ""
		}
	}
	if edit.single && renders != 1 {
		return ctx
	}
	return context.WithValue(ctx, alignmentKey{}, edit)
}

// Custom actions lock automatic retiming. A read-only review remains valid
// when the cut list covers the join on the same clock, including packed takes.
func matchesReviewClock(shots, durations any) bool {
	var plan []struct {
		Seconds float64 `json:"seconds"`
	}
	var lengths []float64
	a, err := json.Marshal(shots)
	b, err2 := json.Marshal(durations)
	if err != nil || err2 != nil || json.Unmarshal(a, &plan) != nil || json.Unmarshal(b, &lengths) != nil ||
		len(plan) == 0 || len(plan) > 120 || len(lengths) == 0 {
		return false
	}
	var wanted, joined float64
	for _, shot := range plan {
		if shot.Seconds < .05 {
			return false
		}
		wanted += shot.Seconds
	}
	for _, seconds := range lengths {
		if seconds <= 0 {
			return false
		}
		joined += seconds
	}
	return wanted <= 120.05 && math.Abs(wanted-joined) < .05
}

func usesPrimaryProduct(n *Node) bool {
	csv, _ := n.Args["reference_roles"].(string)
	role, _, _ := strings.Cut(csv, ",")
	for _, input := range n.Inputs {
		if input.Arg == "reference_images" {
			return strings.TrimSpace(role) == "product" && input.From == "slot:product"
		}
	}
	return false
}

func (s *Service) verifiedEditSource(ctx context.Context, uid int64, source string) (string, error) {
	path, _, err := s.videoPath(ctx, uid, agent.Reference{Kind: "video", URL: source}, false)
	if err != nil && s.isPublicCommunityAsset(ctx, source, "video") {
		path, _, err = s.Storage.EnsureLocalMedia(ctx, source)
	}
	return path, err
}

// Generation boundaries on the delivered frame clock, independent of
// source cuts and of internal speed changes within each rendered take.
func takeJoins(lengths []float64, fps int) []float64 {
	var joins []float64
	var elapsed float64
	for i, sec := range lengths {
		if i > 0 {
			joins = append(joins, math.Round(elapsed*float64(fps))/float64(fps))
		}
		elapsed += sec
	}
	return joins
}

// Inspect the final file before its temporary directory is removed. The
// review cannot trigger another render or discard a user's paid result.
func (s *Service) reviewViralEdit(ctx context.Context, uid int64, edit viralEdit, path string, result map[string]any) {
	if !edit.review {
		return
	}
	check, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	result["viral_review"] = videoanalysis.IncompleteReview()
	original, err := s.verifiedEditSource(check, uid, edit.source)
	if err == nil {
		result["viral_review"] = inspectMovie(check, original, path, edit, s.reviewProduct(check, uid, edit))
	}
}

func (s *Service) reviewProduct(check context.Context, uid int64, edit viralEdit) image.Image {
	var product image.Image
	if edit.garment && edit.product != "" && !strings.HasPrefix(edit.product, "/storage/private/") &&
		s.checkRef(check, uid, edit.product) == nil {
		fetch, stop := context.WithTimeout(check, 5*time.Second)
		product = s.Storage.ReviewImage(fetch, edit.product)
		stop()
	}
	return product
}

func inspectMovie(check context.Context, original, path string, edit viralEdit, product image.Image) videoanalysis.EditReview {
	inspect := videoanalysis.ReviewEdit
	if edit.director {
		inspect = videoanalysis.ReviewDirectorEdit
	}
	review := inspect(check, original, path, product, edit.joins...)
	if edit.garment && product == nil && !slices.Contains(review.Issues, "insufficient_evidence") {
		review.Issues = append(review.Issues, "insufficient_evidence")
	}
	return review
}

// Standalone (fixed-length / approved first-frame) renders have no join
// node. Preserve their provider cost and original saved media on any miss.
func (s *Service) alignSingle(ctx context.Context, uid int64, out map[string]any, duration float64, progress func(string, int)) {
	edit, ok := ctx.Value(alignmentKey{}).(viralEdit)
	url, _ := out["url"].(string)
	if !ok || !edit.single || duration < 2 || duration > 15 || url == "" || !CanJoinVideo() {
		return
	}
	out["auto_alignment"] = alignmentReport{Status: "fallback"}
	var track func(string, int)
	if progress != nil {
		// The provider render and save already completed on this same node.
		track = func(text string, pct int) { progress(text, 94+5*pct/100) }
	}
	film, err := s.joinVideo(ctx, uid, []agent.Reference{{Kind: "video", URL: url}}, []float64{duration}, nil, 30, track)
	if err != nil {
		return
	}
	if report, ok := film["auto_alignment"]; ok {
		out["auto_alignment"] = report
	}
	if review, ok := film["viral_review"]; ok {
		out["viral_review"] = review
	}
	if final, _ := film["url"].(string); final != "" {
		for _, key := range []string{"url", "poster_url", "width", "height", "duration"} {
			out[key] = film[key]
		}
		delete(out, "remote_url")
	}
}

// Work on one short pair at a time, with the same low-resolution clock used
// by the shot planner. Never carry an uncertain cut into a different take.
func (s *Service) autoAlign(ctx context.Context, uid int64, edit viralEdit, clips []clipInfo, cuts []timedCut, lengths []float64, fps int) ([]clipInfo, []timedCut, alignmentReport) {
	report := alignmentReport{Status: "fallback"}
	if edit.manual {
		report.Status = "manual"
		return clips, cuts, report
	}
	analysis, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	path, err := s.verifiedEditSource(analysis, uid, edit.source)
	if err != nil {
		return clips, cuts, report
	}
	source, err := videoanalysis.Probe(analysis, path)
	if err != nil || !validEditVideo(source) {
		return clips, cuts, report
	}
	var result []clipInfo
	var parts []timedCut
	partial := false
	start := 0.
	totalFrames := 0
	for i, clip := range clips {
		end := start + lengths[i]
		if edit.fit {
			end = source.Duration
		}
		if end > source.Duration+.15 || end-start > 30 || end-start < lengths[i]*.5 || end-start > lengths[i]*2 {
			return clips, cuts, alignmentReport{Status: "fallback"}
		}
		if edit.checkWind {
			gust, measured := edit.observations[int(math.Round(start*1000))]
			if !measured {
				gust, _ = agent.CheckWindOcclusion(analysis, path, start, end-start)
			}
			if gust {
				report.wind = append(report.wind, windWindow{float64(totalFrames) / float64(fps), float64(cuts[i].frames) / float64(fps)})
			}
		}
		matched := false
		// The visual matcher works in raw clip time, so keep a trimmed lead-in intact.
		if cuts[i].start == 0 && len(parts) < 24 && analysis.Err() == nil {
			src, err := videoanalysis.BuildTrackWindow(analysis, path, source, start, min(end, source.Duration)-start)
			info, probeErr := videoanalysis.Probe(analysis, clip.path)
			if err == nil && probeErr == nil && info.Duration <= 20 && validEditVideo(info) {
				if dst, derr := videoanalysis.BuildTrack(analysis, clip.path, info); derr == nil {
					plan, summary := alignTake(src, dst, cuts[i], fps, edit.motion, start, totalFrames)
					if len(plan) > 0 && len(parts)+len(plan)+len(clips)-i-1 <= 24 {
						for _, cut := range plan {
							result = append(result, clip)
							parts = append(parts, cut)
						}
						report.Cuts += summary.Cuts
						report.Beats += summary.Beats
						report.Opposite = report.Opposite || summary.Opposite
						matched = true
					}
				}
			}
		}
		if !matched {
			result = append(result, clip)
			parts = append(parts, cuts[i])
			partial = true
		}
		totalFrames += cuts[i].frames
		start = end
	}
	if report.Cuts+report.Beats > 0 {
		report.Status = "aligned"
		if partial || report.Opposite {
			report.Status = "partial"
		}
	} else if report.Opposite {
		report.Status = "partial"
	} else if !partial {
		report.Status = "matched"
	}
	return result, parts, report
}

func validEditVideo(v videoanalysis.VideoInfo) bool {
	return v.Width >= 16 && v.Height >= 16 && v.Width*4 >= v.Height && v.Height*4 >= v.Width && v.FPS > 0 && v.Duration > 0
}

// Return a monotonic edit list, never a spatial transform. Cut timestamps
// are quantized on the final movie clock, not rounded per shot. Surplus
// footage after the requested interval can supply the end of a late shot.
func alignTake(src, dst *videoanalysis.FrameTrack, base timedCut, fps int, motion bool, start float64, offset int) ([]timedCut, alignmentReport) {
	var report alignmentReport
	a := videoanalysis.DetectShots(src, videoanalysis.DetectOptions{Dissolve: true})
	b := videoanalysis.DetectShots(dst, videoanalysis.DetectOptions{Dissolve: true})
	if len(a) == 0 || len(a) > 10 || len(a) > len(b) || base.frames <= 0 || fps <= 0 {
		return nil, report
	}
	if len(b) > len(a) && b[len(a)].Start < base.keep-1/dst.FPS {
		return nil, report
	}
	b = b[:len(a)]
	rate := float64(fps)
	scale := float64(base.frames) / rate / src.Duration
	frameAt := func(t float64) int {
		if math.Abs(src.Duration-float64(base.frames)/rate) < .05 {
			return int(math.Round((start+t)*rate)) - offset
		}
		return int(math.Round(t * rate * scale))
	}
	next := 0
	var plan []timedCut
	for i, sh := range a {
		to := base.frames
		if i+1 < len(a) {
			if !reliableCut(a[i+1]) || !reliableCut(b[i+1]) {
				return nil, alignmentReport{}
			}
			to = frameAt(a[i+1].Start)
			expected := base.keep * float64(to) / float64(base.frames)
			drift := math.Abs(expected - b[i+1].Start)
			if drift > min(.85, .27*base.keep) {
				return nil, alignmentReport{}
			}
			if math.Round(b[i+1].Start/base.keep*float64(base.frames)) != float64(to) {
				report.Cuts++
			}
		}
		frames := to - next
		if frames < max(3, fps/5) {
			return nil, alignmentReport{}
		}
		take := b[i]
		// Seek to the exact decoded presentation frame, not the rounded
		// millisecond published by the shot report.
		take.Start = float64(take.StartFrame) / dst.FPS
		take.End = min(float64(take.EndFrame)/dst.FPS, dst.Duration)
		desired := float64(frames) / rate
		if len(a) == 1 {
			take.End = min(take.End, base.keep)
		} else if i == len(a)-1 {
			take.End = min(take.End, max(base.keep, take.Start+desired))
		}
		take.Duration = take.End - take.Start
		// Refuse extreme time warps. For a prolonged pose before a late
		// cut, use the opening of that take, retaining the next shot's full arc.
		if take.Duration < desired*.70 || take.Duration > desired*1.65+.001 {
			return nil, alignmentReport{}
		}
		if take.Duration > desired*1.25 {
			take.End = take.Start + desired*maxSpokenRate
			take.Duration = take.End - take.Start
		}
		from, t0 := next, take.Start
		if motion {
			m := videoanalysis.InspectMotion(src, dst, sh, take)
			report.Opposite = report.Opposite || m.Opposite
			for _, anchor := range m.Anchors {
				target := frameAt(anchor.Source)
				expected := take.Start + take.Duration*float64(target-next)/float64(frames)
				if m.Opposite || math.Abs(anchor.Take-expected) < 1/rate || target-from < fps/5 || to-target < fps/5 {
					continue
				}
				safe := func(dt float64, n int) bool {
					rel := dt * float64(frames) / (float64(n) * take.Duration)
					return rel >= .8 && rel <= 1.25 && dt*rate/float64(n) >= .7 && dt*rate/float64(n) <= 1.4
				}
				if !safe(anchor.Take-t0, target-from) || !safe(take.End-anchor.Take, to-target) {
					continue
				}
				plan = append(plan, timedCut{start: t0, keep: anchor.Take - t0, frames: target - from})
				t0, from = anchor.Take, target
				report.Beats++
			}
		}
		plan = append(plan, timedCut{start: t0, keep: take.End - t0, frames: to - from})
		next = to
	}
	if report.Cuts+report.Beats == 0 {
		return []timedCut{base}, report
	}
	return plan, report
}

func reliableCut(s videoanalysis.Shot) bool {
	return (s.TransitionIn == "cut" || s.TransitionIn == "jump") && s.BoundaryScore >= .26
}
