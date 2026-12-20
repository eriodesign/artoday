package videoanalysis

import (
	"context"
	"math"
	"slices"
)

// Both motion and seam deltas are mean absolute luma differences expressed
// as a percentage of full range. Neither measures identity or action semantics.
type ReviewMotion struct {
	Source float64 `json:"motion_source"`
	Output float64 `json:"motion_output"`
	At     float64 `json:"motion_at_sec"`
	Loss   bool    `json:"motion_loss,omitempty"`
	Score  int     `json:"score"`
}

type ReviewSeam struct {
	At     float64 `json:"at_sec"`
	Source float64 `json:"source_delta"`
	Output float64 `json:"output_delta"`
	Jump   bool    `json:"jump,omitempty"`
}

func (r *EditReview) flag(issue string) {
	if !slices.Contains(r.Issues, issue) {
		r.Issues = append(r.Issues, issue)
	}
	r.Status = "attention"
}

// Count sustained black or white frames only where the source shows a
// picture. Spatial contrast protects dark scenes, bright backgrounds and
// title cards. A matching fade in the source interrupts the run.
func unexpectedBlank(source, output GrayFrame) bool {
	if len(output.Pix) == 0 || len(source.Pix) == 0 {
		return false
	}
	mean, spread := grayMeanStd(output)
	if spread > 3 || mean > 18 && mean < 237 {
		return false
	}
	mean, spread = grayMeanStd(source)
	return spread >= 16 || mean >= 32 && mean <= 223
}

func (r *EditReview) checkBlanks(source, output reviewTrack) {
	n := min(len(source.Thumbs), len(output.Thumbs))
	// Require 400 ms of consecutive samples and never infer a blank
	// interval from a single flash, even on a sparse sample clock.
	threshold := max(3, int(math.Ceil(.4*source.FPS)))
	if source.FPS < 4 || n < threshold {
		return
	}
	start := 0
	for i := 0; i <= n; i++ {
		if i < n && unexpectedBlank(source.Thumbs[i], output.Thumbs[i]) {
			continue
		}
		if i-start >= threshold {
			// A dropout can span a cut. Identify an actual affected sample
			// inside each source shot so repair can target the right take.
			for j, shot := range source.shots {
				left, right := max(start, shot.StartFrame), min(i, shot.EndFrame)
				if left < right && r.Shots[j].BlankAt == nil {
					at := float64((left+right-1)/2) / source.FPS
					r.Shots[j].BlankAt = &at
					r.flag("blank_frames")
				}
			}
		}
		start = i + 1
	}
}

func percent(v float64) int {
	return int(math.Round(100 * clampFloat(v, 0, 1)))
}

func (r *EditReview) measure(ctx context.Context, a, b reviewTrack, joins []float64) {
	r.Metrics = cutMetrics(a.shots, b.shots)
	n := min(len(a.Thumbs), len(b.Thumbs))
	if a.FPS < 4 || n < 3 {
		return
	}
	// Do not count hard cuts, even *unexpected* ones, as action.
	breaks := make([]bool, n)
	for _, track := range []reviewTrack{a, b} {
		for _, shot := range track.shots[1:] {
			if shot.StartFrame < n {
				breaks[shot.StartFrame] = true
			}
		}
	}
	for _, at := range joins {
		i := int(math.Round(at * a.FPS))
		if i <= 0 || i >= n {
			continue
		}
		breaks[i] = true
		seam := compareSeam(a, b, at, i, n)
		r.Seams = append(r.Seams, seam)
		if seam.Jump {
			r.flag("seam_jump")
		}
	}
	var matched, energy, rhythmSum, rhythmWeight float64
	worst := 100
	for i, shot := range a.shots {
		m, rhythm, weight := measureMovement(a, b, breaks, shot.StartFrame, min(shot.EndFrame, n))
		if m == nil {
			continue
		}
		r.Shots[i].ReviewMotion = m
		if m.Loss {
			r.flag("motion_loss")
		}
		if m.Score < worst {
			worst, r.WorstShot = m.Score, i+1
		}
		energy += weight
		matched += weight * min(m.Source, m.Output) / max(m.Source, m.Output)
		if rhythm >= 0 {
			rhythmSum += weight * rhythm
			rhythmWeight += weight
		}
	}
	if energy > 0 {
		r.Metrics["motion"] = percent(matched / energy)
	}
	if rhythmWeight > 0 {
		r.Metrics["rhythm"] = percent(rhythmSum / rhythmWeight)
	}
	var palette, layout float64
	var samples, layouts int
	for i := 0; i < n; i++ {
		if a.palettes[i] == nil || b.palettes[i] == nil {
			continue
		}
		palette += 1 - bhattacharyya(a.palettes[i], b.palettes[i])
		samples++
		if score, ok := edgeLayout(a.Thumbs[i], b.Thumbs[i]); ok {
			layout += score
			layouts++
		}
	}
	if samples > 0 {
		r.Metrics["color"] = percent(palette / float64(samples))
	}
	if layouts > 0 {
		r.Metrics["composition"] = percent(layout / float64(layouts))
	}
	if camera, ok := cameraSimilarity(ctx, a, b, breaks); ok {
		r.Metrics["camera"] = percent(camera)
	}
}

// Sum signed peripheral motion over short windows. This allows a small delay
// between otherwise similar pans and rejects direction reversals. Require
// textured perimeter samples in both clips, even if only one camera moves.
func cameraSimilarity(ctx context.Context, a, b reviewTrack, breaks []bool) (float64, bool) {
	span := max(2, int(math.Round(.35*a.FPS)))
	var diff, scale float64
	active := 0
	for start := 1; start < len(breaks); {
		if ctx.Err() != nil {
			return 0, false
		}
		var u, v [3]float64
		end := min(start+span, len(breaks))
		for i := start; i < end; i++ {
			if breaks[i] {
				end = i + 1
				break
			}
			left, ok := frameMotion(a.Thumbs[i-1], a.Thumbs[i])
			if !ok {
				continue
			}
			right, ok := frameMotion(b.Thumbs[i-1], b.Thumbs[i])
			if !ok {
				continue
			}
			moved := false
			for k := range u {
				u[k] += left[k]
				v[k] += right[k]
				moved = moved || left[k] != 0 || right[k] != 0
			}
			if moved {
				active++
			}
		}
		for k := range u {
			diff += math.Abs(u[k] - v[k])
			scale += math.Abs(u[k]) + math.Abs(v[k])
		}
		start = end
	}
	if scale < 3 || active < span {
		return 0, false
	}
	return 1 - diff/scale, true
}

// Match cuts one-to-one on the original clock. A missing/extra cut lowers
// the boundary F1; only a matched pair has comparable transition types.
func cutMetrics(a, b []Shot) map[string]int {
	out := map[string]int{"structure": 100}
	if len(a)+len(b) == 2 {
		return out
	}
	matches, modes, next := 0, 0, 1
	for i := 1; i < len(a); i++ {
		tol := min(.25, .45*min(a[i].Duration, a[i-1].Duration))
		for next < len(b) && b[next].Start < a[i].Start-tol {
			next++
		}
		if next == len(b) || b[next].Start > a[i].Start+tol {
			continue
		}
		for next+1 < len(b) && math.Abs(b[next+1].Start-a[i].Start) < math.Abs(b[next].Start-a[i].Start) {
			next++
		}
		matches++
		if a[i].TransitionIn == b[next].TransitionIn {
			modes++
		}
		next++
	}
	out["structure"] = percent(float64(2*matches) / float64(len(a)+len(b)-2))
	if matches > 0 {
		out["transition"] = percent(float64(modes) / float64(matches))
	}
	return out
}

// Compare like-for-like adjacent samples at the join. Even during a fast
// source movement, a *new* cut on an otherwise quiet output merits a look.
// Require a strong local spike and no nearby cut in the actual source.
func compareSeam(a, b reviewTrack, at float64, i, n int) ReviewSeam {
	radius := max(2, int(math.Round(.3*a.FPS)))
	left, right := max(1, i-radius), min(n, i+radius+1)
	source, output := a.PixDiff[i], b.PixDiff[i]
	base := medianFloat(b.PixDiff[left:right])
	sourcePeak := slices.Max(a.PixDiff[max(1, i-1):min(n, i+2)])
	sourceBase := medianFloat(a.PixDiff[left:right])
	nearCut := slices.ContainsFunc(a.shots[1:], func(s Shot) bool { return math.Abs(s.Start-at) <= max(.15, 1/a.FPS) })
	newCut := slices.ContainsFunc(b.shots[1:], func(s Shot) bool {
		return s.StartFrame == i && (s.TransitionIn == "cut" || s.TransitionIn == "jump")
	})
	// Compare peak-to-baseline ratios with a 1% noise floor on both sides.
	sharper := (output+.01)*(sourceBase+.01) > 2.5*(sourcePeak+.01)*(base+.01)
	jump := !nearCut && output >= .06 && output > 3*base+.025 &&
		(output > 3*sourcePeak+.02 || newCut && sharper)
	return ReviewSeam{At: at, Source: roundN(source*100, 2), Output: roundN(output*100, 2), Jump: jump}
}

// Compare movement over a common ~100 ms lag. Partition into ~400 ms bins
// so identical movement in the wrong order still reduces the rhythm score.
// The weight is observed movement energy, not just shot length.
func measureMovement(a, b reviewTrack, breaks []bool, start, end int) (*ReviewMotion, float64, float64) {
	fps := a.FPS
	lag := max(1, int(math.Round(.1*fps)))
	span := max(2, int(math.Round(.4*fps)))
	if end-start < lag+3 {
		return nil, 0, 0
	}
	type bucket struct {
		src, dst float64
		count    int
	}
	bins := make([]bucket, (end-start+span-1)/span)
	var src, dst float64
	count, active := 0, 0
	lastCut := start
	for i := start + 1; i < end; i++ {
		if breaks[i] {
			lastCut = i
		}
		if i-lastCut < lag {
			continue
		}
		x := grayMAD(a.Thumbs[i-lag], a.Thumbs[i]) / 255
		y := grayMAD(b.Thumbs[i-lag], b.Thumbs[i]) / 255
		win := &bins[(i-start)/span]
		win.src += x
		win.dst += y
		win.count++
		src += x
		dst += y
		count++
		if x >= .02 {
			active++
		}
	}
	if count < 3 || max(src, dst) < .01*float64(count) {
		return nil, 0, 0
	}
	amount := min(src, dst) / max(src, dst)
	best, center, overlap := -1., 0, 0.
	measured := 0
	for i, win := range bins {
		if win.count == 0 {
			continue
		}
		measured++
		if min(src, dst) > 0 {
			overlap += min(win.src/src, win.dst/dst)
		}
		gap := math.Abs(win.src - win.dst)
		if gap > best {
			best = gap
			lo := start + i*span
			center = (lo + min(end-1, lo+span-1)) / 2
		}
	}
	score := amount
	if measured >= 2 {
		score = (score + overlap) / 2
	} else {
		overlap = -1
	}
	// Short flashes, near-static source footage and cuts alone should
	// never label an intentionally quiet shot as lost movement.
	loss := src >= .03*float64(count) && dst < .6*src && active*2 >= count && float64(count) >= fps*.4
	return &ReviewMotion{
		Source: roundN(100*src/float64(count), 2), Output: roundN(100*dst/float64(count), 2),
		At: float64(center) / fps, Loss: loss, Score: percent(score),
	}, overlap, max(src, dst)
}

// Compare the distribution of visible edges over a normalized 4×4 grid.
func edgeLayout(a, b GrayFrame) (float64, bool) {
	grid := func(f GrayFrame) ([16]float64, float64) {
		var cells [16]float64
		var sum float64
		for y := 1; y < f.H; y++ {
			for x := 1; x < f.W; x++ {
				i := y*f.W + x
				p := int(f.Pix[i])
				v := float64(absInt(p-int(f.Pix[i-1])) + absInt(p-int(f.Pix[i-f.W])))
				cells[4*(y*4/f.H)+x*4/f.W] += v
				sum += v
			}
		}
		return cells, sum
	}
	u, s := grid(a)
	v, t := grid(b)
	if s < float64(len(a.Pix)) || t < float64(len(b.Pix)) {
		return 0, false
	}
	var score float64
	for i := range u {
		score += min(u[i]/s, v[i]/t)
	}
	return score, true
}
