package flowrun

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"slices"
	"time"

	"creator-backend/internal/videoanalysis"
)

// Measurements belong to the rendered file. They are never a claim that an
// actor, product, line of dialogue or gesture is semantically correct.
type directorScore struct {
	Actions []gestureCheck `json:"actions,omitempty"`
	Speech  string         `json:"speech,omitempty"`
	Method  string         `json:"method"`
	Metrics map[string]int `json:"metrics,omitempty"`
	Pose    *int           `json:"subject_timing,omitempty"`
	Issues  []string       `json:"issues"`
	Drifts  int            `json:"drifts"`
	Jumps   int            `json:"jumps"`
	Losses  int            `json:"losses"`
}

type directorReport struct {
	AutoEdit   *directorAutoEdit `json:"auto_edit,omitempty"`
	Selected   string            `json:"selected"`
	Candidates []directorScore   `json:"candidates"`
	Incomplete bool              `json:"incomplete,omitempty"`
	Retake     string            `json:"retake,omitempty"`
	Take       int               `json:"take,omitempty"`
}

// One short-lived reference shared by this item's serial local and retake
// candidates. We never send speech to a second model or put it into a step.
type speechBaseline struct {
	active []bool
	words  []string
	status string
}

func (b *speechBaseline) compare(ctx context.Context, path string, lengths []float64, recognize bool) (string, []string) {
	pcm, active := directorPCM(ctx, path, lengths)
	if b.status != "" && !slices.Equal(b.active, active) {
		return "changed", nil
	}
	var words []string
	status := "disabled"
	if recognize {
		words, status = directorSpeech(ctx, pcm)
	} else if len(pcm) == 0 {
		status = "unavailable"
	} else if !directorAudible(pcm) {
		status = "quiet"
	}
	if b.status == "" {
		b.status, b.words, b.active = status, words, active
		return status, words
	}
	if b.status == "measured" {
		if status != "measured" || !directorSpeechPreserved(b.words, words) {
			return "changed", nil
		}
		return "preserved", words
	}
	if b.status == "quiet" && status != "quiet" {
		return "changed", nil
	}
	return status, words
}

type directorSelection struct {
	path      string
	plan      []timedCut
	review    videoanalysis.EditReview
	alignment alignmentReport
	report    directorReport
}

func scoreMovie(method string, review videoanalysis.EditReview, alignment alignmentReport) directorScore {
	r := directorScore{Method: method, Metrics: review.Metrics, Issues: slices.Clone(review.Issues)}
	for _, shot := range review.Shots {
		if shot.CutDrift {
			r.Drifts++
		}
		if shot.ReviewMotion != nil && shot.Loss {
			r.Losses++
		}
	}
	for _, seam := range review.Seams {
		if seam.Jump {
			r.Jumps++
		}
	}
	if alignment.WindMissing {
		r.Issues = append(r.Issues, "wind_missing")
	}
	if alignment.Opposite {
		r.Issues = append(r.Issues, "opposite_motion")
	}
	return r
}

func (m directorScore) measured() bool {
	_, ok := m.Metrics["structure"]
	return ok && !slices.Contains(m.Issues, "insufficient_evidence")
}

// The comparison is deliberately asymmetric: the incumbent wins ties, and
// even a better average cannot buy a new broken cut, garment or seam.
func betterMovie(old, next directorScore, a, b videoanalysis.EditReview) bool {
	if next.Speech == "changed" || next.Speech == "unavailable" || old.Speech == "unavailable" || !old.measured() || !next.measured() || len(a.Shots) == 0 || len(a.Shots) != len(b.Shots) || len(a.Seams) != len(b.Seams) {
		return false
	}
	for _, issue := range next.Issues {
		if !slices.Contains(old.Issues, issue) {
			return false
		}
	}
	for i, x := range a.Shots {
		y := b.Shots[i]
		if x.Start != y.Start || x.BlankAt == nil && y.BlankAt != nil || !x.CutDrift && y.CutDrift || x.Color == "visible" && y.Color != "visible" {
			return false
		}
		if x.ReviewMotion != nil && (y.ReviewMotion == nil || !x.Loss && y.Loss || y.Score < x.Score-6) {
			return false
		}
	}
	for i, x := range a.Seams {
		y := b.Seams[i]
		if x.At != y.At || !x.Jump && y.Jump {
			return false
		}
	}
	// Only paired observations contribute. Neutral diagnostics, e.g. colour
	// when selling a different item, do not get to decide a timing repair.
	delta, evidenceOK := gestureGain(old.Actions, next.Actions)
	if next.Method == "hybrid" && next.Jumps < old.Jumps && !evidenceOK {
		delta, evidenceOK = seamGestureGain(old.Actions, next.Actions)
	}
	if !evidenceOK {
		return false
	}
	for _, axis := range []struct {
		name              string
		weight, tolerance int
	}{
		{"structure", 4, 0}, {"rhythm", 3, 3}, {"motion", 2, 4}, {"composition", 1, 3}, {"camera", 1, 8},
	} {
		x, ok := old.Metrics[axis.name]
		if !ok {
			continue
		}
		y, ok := next.Metrics[axis.name]
		if !ok || y < x-axis.tolerance {
			return false
		}
		delta += (y - x) * axis.weight
	}
	if old.Pose != nil {
		if next.Pose == nil || *next.Pose < *old.Pose-2 {
			return false
		}
		delta += (*next.Pose - *old.Pose) * 4
	}
	fixes := old.Jumps - next.Jumps + old.Drifts - next.Drifts + old.Losses - next.Losses
	if fixes > 0 || len(next.Issues) < len(old.Issues) {
		return delta >= -6
	}
	return delta >= 5
}

func (s *Service) directMovie(parent context.Context, uid int64, edit viralEdit, original string, clips []clipInfo, cuts []timedCut, lengths []float64, fps int, sound []clipInfo, mix []timedCut, progress func(string, int)) *directorSelection {
	// Leave time for registration and poster extraction if local analysis
	// hits its deadline. Optional candidates are never published separately.
	limit := 240 * time.Second
	if end, ok := parent.Deadline(); ok {
		limit = min(limit, time.Until(end)-15*time.Second)
	}
	ctx, cancel := context.WithTimeout(parent, limit)
	defer cancel()
	best := &directorSelection{path: original, review: videoanalysis.IncompleteReview(), alignment: alignmentReport{Status: "fallback"}, report: directorReport{Selected: "original", Incomplete: true}}
	if progress != nil {
		progress("正在逐镜检查成片", 87)
	}
	source, err := s.verifiedEditSource(ctx, uid, edit.source)
	if err != nil || len(clips) != len(cuts) || len(clips) != len(lengths) {
		return best
	}
	product := s.reviewProduct(ctx, uid, edit)
	if edit.speech == nil {
		edit.speech = &speechBaseline{}
	}
	recognize := supportsReels(edit.reels)
	scan := func(path, method string, align alignmentReport) (videoanalysis.EditReview, directorScore) {
		r := inspectMovie(ctx, source, path, edit, product)
		m := scoreMovie(method, r, align)
		if edit.motion && (edit.checkWind || edit.duet) {
			m.Actions = directorGestures(ctx, source, path, edit.duet)
		}
		if len(sound) == 0 {
			var heard []string
			m.Speech, heard = edit.speech.compare(ctx, path, lengths, recognize)
			if len(edit.plannedSpeech) == len(lengths) && directorExtraSpeech(edit.plannedSpeech, heard) {
				m.Issues = append(m.Issues, "speech_extra")
			}
		}
		if len(m.Issues) > len(r.Issues) {
			r.Status, r.Issues = "attention", slices.Clone(m.Issues)
		}
		if score, ok := directorPoseScore(ctx, source, path, lengths, fps); ok {
			m.Pose = &score
		}
		best.report.Candidates = append(best.report.Candidates, m)
		return r, m
	}
	aligned, edits, align := s.autoAlign(ctx, uid, edit, clips, cuts, lengths, fps)
	baseline := alignmentReport{Status: "matched", wind: align.wind, Opposite: align.Opposite}
	baseline.checkWind(ctx, original)
	var incumbent directorScore
	best.review, incumbent = scan(original, "original", baseline)
	best.alignment = baseline
	best.report.Incomplete = !incumbent.measured() || ctx.Err() != nil
	// MiniMax renders expression, voice and motion together. Inspect the
	// timeline as delivered, without moving gestures or borrowing a take.
	if edit.native || best.report.Incomplete {
		// Keep independently measured action evidence even if cut detection failed.
		reviewDirectorEdit(ctx, edit, best, clips, lengths, fps, len(sound) == 0)
		best.report.Incomplete = best.report.Incomplete || ctx.Err() != nil
		return best
	}
	var frames int
	for _, cut := range cuts {
		frames += cut.frames
	}
	try := func(method string, inputs []clipInfo, plan []timedCut, report alignmentReport) {
		if ctx.Err() != nil || len(inputs) != len(plan) || len(inputs) == 0 || len(inputs) > 24 {
			best.report.Incomplete = true
			return
		}
		path := filepath.Join(filepath.Dir(original), method+".mp4")
		args, _, _ := renderJoinArgs(inputs, path, plan, fps, sound, mix)
		if encodeJoin(ctx, args, plan, nil) != nil {
			best.report.Incomplete = true
			return
		}
		probe, err := probeVideo(ctx, path, 180)
		stat, statErr := os.Stat(path)
		if err != nil || !probe.audio || math.Abs(probe.seconds*float64(fps)-float64(frames)) > .51 || statErr != nil || stat.Size() >= 100000000 {
			best.report.Incomplete = true
			return
		}
		report.checkWind(ctx, path)
		review, candidate := scan(path, method, report)
		if ctx.Err() != nil || !candidate.measured() {
			best.report.Incomplete = true
			return
		}
		if method == "reframe" && candidate.Jumps >= incumbent.Jumps {
			return
		}
		if betterMovie(incumbent, candidate, best.review, review) {
			best.path, best.plan, best.review, best.alignment = path, plan, review, report
			best.report.Selected, incumbent = method, candidate
		}
	}
	if progress != nil {
		progress("正在对照原片校准动作与切点", 88)
	}
	if align.Cuts+align.Beats > 0 {
		try("cuts", aligned, edits, align)
	}
	if edit.motion && !align.Opposite && ctx.Err() == nil {
		if inputs, plan, ok := directorRetime(ctx, source, clips, cuts, lengths, fps); ok && !slices.Equal(plan, edits) {
			try("motion", inputs, plan, alignmentReport{Status: "aligned", Beats: max(1, len(plan)-len(cuts)), wind: align.wind})
		}
	}
	if incumbent.Jumps > 0 && best.report.Selected == "original" && len(best.report.Candidates) < 3 && ctx.Err() == nil {
		if plan := directorReframe(ctx, original, cuts, fps, best.review.Seams); plan != nil {
			try("reframe", clips, plan, baseline)
		}
	}
	if len(best.report.Candidates) < 3 && incumbent.Jumps == 0 && ctx.Err() == nil {
		if inputs, plan, ok := gestureRetime(ctx, clips, cuts, fps, best.report.Candidates[0].Actions); ok {
			// Keep a distinct method for the semantic clock, even if a
			// photometric alternative has already been measured.
			try("gesture", inputs, plan, alignmentReport{Status: "aligned", Beats: len(plan) - len(cuts), wind: align.wind})
		}
	}
	if edit.motion && len(incumbent.Actions) > 0 && len(best.report.Candidates) < 5 && ctx.Err() == nil {
		path := filepath.Join(filepath.Dir(original), "hybrid.mp4")
		if s.hybridMovie(ctx, uid, source, edit, best, clips, cuts, lengths, fps, path) {
			a := best.alignment
			a.checkWind(ctx, path)
			review, candidate := scan(path, "hybrid", a)
			if gain, ok := gestureGain(incumbent.Actions, candidate.Actions); (ok && gain > 0 || candidate.Jumps < incumbent.Jumps) && betterMovie(incumbent, candidate, best.review, review) {
				best.path, best.review, best.alignment = path, review, a
				best.report.Selected = "hybrid"
			}
		}
	}
	reviewDirectorEdit(ctx, edit, best, clips, lengths, fps, len(sound) == 0)
	best.report.Incomplete = best.report.Incomplete || ctx.Err() != nil
	return best
}
