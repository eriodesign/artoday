// Shot boundary detection: hard cuts, jump cuts, fades through black/white,
// dissolves, wipes, gradual transitions, and motion-graphics beat holds.
//
// Adapted from JuneYaooo/rea-video (rea_video/shots.py, commit db44e3a1),
// Copyright 2026 JuneYaooo, licensed under the Apache License, Version 2.0.
// Rewritten in pure Go without OpenCV dependencies.
package videoanalysis

import (
	"context"
	"math"
	"sort"
)

const (
	thumbWidth     = 96
	flatStd        = 8.0
	jumpMinChanged = 0.17
	jumpRatio      = 2.5
	jumpQuiet      = 2
	jumpMinReturn  = 0.7
	shortShotSec   = 0.12
	wipeMinTexture = 4.0
)

// FrameTrack stores per-frame features decoded at thumbnail resolution.
type FrameTrack struct {
	FPS      float64
	HistDist []float64
	PixDiff  []float64
	Changed  []float64
	Luma     []float64
	Thumbs   []GrayFrame
	Duration float64
}

// TransitionDetail describes a non-plain transition into a shot.
type TransitionDetail struct {
	Type       string  `json:"type"`
	StartFrame int     `json:"start_frame"`
	EndFrame   int     `json:"end_frame"`
	Start      float64 `json:"start"`
	End        float64 `json:"end"`
	Duration   float64 `json:"duration"`
	Direction  string  `json:"direction,omitempty"`
	Via        string  `json:"via,omitempty"`
	Mode       string  `json:"mode,omitempty"`
}

// Shot represents one detected video shot and its incoming transition.
type Shot struct {
	Index         int               `json:"index"`
	StartFrame    int               `json:"start_frame"`
	EndFrame      int               `json:"end_frame"`
	Start         float64           `json:"start"`
	End           float64           `json:"end"`
	Duration      float64           `json:"duration"`
	FPS           float64           `json:"fps"`
	TransitionIn  string            `json:"transition_in"`
	BoundaryScore float64           `json:"boundary_score"`
	Beats         []float64         `json:"beats,omitempty"`
	FlashSec      float64           `json:"flash_s,omitempty"`
	Transition    *TransitionDetail `json:"transition,omitempty"`
}

// DetectOptions tunes shot boundary detection.
type DetectOptions struct {
	MinShotSec   float64
	CutThreshold float64
	Dissolve     bool
}

type boundaryInfo struct {
	kind     string
	strength float64
}

// BuildTrack decodes thumbnails and computes frame-to-frame distances.
func BuildTrack(ctx context.Context, path string, info VideoInfo) (*FrameTrack, error) {
	return BuildTrackWindow(ctx, path, info, 0, info.Duration)
}

// BuildTrackWindow measures a source interval on its own clock. Keep the
// decoder bounded to this take even for a long or variable-frame-rate source.
func BuildTrackWindow(ctx context.Context, path string, info VideoInfo, start, duration float64) (*FrameTrack, error) {
	return buildTrackWindow(ctx, path, info, start, duration, nil)
}

func buildTrackWindow(ctx context.Context, path string, info VideoInfo, start, duration float64, progress AnalysisProgress) (*FrameTrack, error) {
	// Fit the whole timeline within the thumbnail budget. A 600s source
	// sampled at 30 fps would otherwise lose the final 200s.
	targetFPS := math.Min(info.FPS, 30)
	if duration > 0 {
		targetFPS = math.Min(targetFPS, MaxThumbFrames/duration)
	}
	frames, _, _, effFPS, err := DecodeRGBFrames(ctx, path, info, DecodeOptions{
		StartSec:    start,
		DurationSec: duration,
		TargetWidth: thumbWidth,
		progress:    progress,
		TargetFPS:   targetFPS,
		MaxFrames:   MaxThumbFrames,
	})
	if err != nil {
		return nil, err
	}
	return frameTrack(frames, effFPS, duration), nil
}

// The output review also needs colour samples before discarding RGB.
func frameTrack(frames []RGBFrame, effFPS, duration float64) *FrameTrack {
	n := len(frames)
	track := &FrameTrack{
		FPS:      effFPS,
		HistDist: make([]float64, n),
		PixDiff:  make([]float64, n),
		Changed:  make([]float64, n),
		Luma:     make([]float64, n),
		Thumbs:   make([]GrayFrame, n),
		Duration: duration,
	}
	var prevHist []float64
	var prevGray GrayFrame
	var prevStd float64
	var prevRGB RGBFrame

	for i, fr := range frames {
		g := rgbToGray(fr)
		mean, std := grayMeanStd(g)
		h := rgbToHSVHist(fr)
		track.Luma[i] = mean
		track.Thumbs[i] = g

		if i > 0 {
			track.HistDist[i] = bhattacharyya(prevHist, h)
			mad := grayMAD(g, prevGray)
			track.PixDiff[i] = mad / 255.0

			thr := math.Max(6.0, 0.35*math.Min(std, prevStd))
			pixN := len(g.Pix)
			changedCnt := 0
			if std < flatStd || prevStd < flatStd {
				for p := 0; p < pixN; p++ {
					off := p * 3
					dr := math.Abs(float64(fr.Pix[off]) - float64(prevRGB.Pix[off]))
					dg := math.Abs(float64(fr.Pix[off+1]) - float64(prevRGB.Pix[off+1]))
					db := math.Abs(float64(fr.Pix[off+2]) - float64(prevRGB.Pix[off+2]))
					if math.Max(dr, math.Max(dg, db)) > thr {
						changedCnt++
					}
				}
			} else {
				for p := 0; p < pixN; p++ {
					if math.Abs(float64(g.Pix[p])-float64(prevGray.Pix[p])) > thr {
						changedCnt++
					}
				}
			}
			if pixN > 0 {
				track.Changed[i] = float64(changedCnt) / float64(pixN)
			}
		}
		prevHist = h
		prevGray = g
		prevStd = std
		prevRGB = fr
	}
	return track
}

func localMedian(x []float64, radius int) []float64 {
	n := len(x)
	out := make([]float64, n)
	buf := make([]float64, 0, radius*2+1)
	for i := 0; i < n; i++ {
		lo := max(0, i-radius)
		hi := min(n, i+radius+1)
		buf = buf[:0]
		for j := lo; j < hi; j++ {
			if j == i && hi-lo > 1 {
				continue
			}
			buf = append(buf, x[j])
		}
		out[i] = medianFloat(buf)
	}
	return out
}

// DetectShots finds shot boundaries and classifies all transitions.
func DetectShots(track *FrameTrack, opts DetectOptions) []Shot {
	n := len(track.Thumbs)
	if n == 0 {
		return nil
	}
	minShotS := opts.MinShotSec
	if minShotS <= 0 {
		minShotS = 0.35
	}
	cutThr := opts.CutThreshold
	if cutThr <= 0 {
		cutThr = 0.30
	}
	fps := track.FPS
	if fps <= 0 {
		fps = 30.0
	}

	score := make([]float64, n)
	for i := 1; i < n; i++ {
		score[i] = 0.6*track.HistDist[i] + 0.4*clampFloat(track.PixDiff[i]*4.0, 0, 1)
	}
	radius := max(4, int(math.Round(fps*0.5)))
	base := localMedian(score, radius)
	chgBase := localMedian(track.Changed, radius)

	boundaries := make(map[int]boundaryInfo)

	// 1) Hard cuts, still swaps, and jump cuts.
	for i := 1; i < n; i++ {
		s := score[i]
		c := track.Changed[i]
		strong := s > cutThr && c > 0.25 && (s > base[i]*2.5+0.06 ||
			(c > 0.45 && isIsolatedCut(track, score, i)))
		relative := c > 0.45 && c > chgBase[i]*3.0+0.2 && s > base[i]*4.0+0.03
		stillSwap := false
		if s > cutThr && track.HistDist[i] > 0.25 && c > 0.18 && chgBase[i] < 0.01 && s > base[i]*5.0+0.1 && i >= 3 {
			maxPrev := 0.0
			for k := i - 3; k < i; k++ {
				if track.PixDiff[k] > maxPrev {
					maxPrev = track.PixDiff[k]
				}
			}
			stillSwap = maxPrev < 1e-3
		}
		jump := isJumpCut(track, i)
		if strong || relative || stillSwap || jump {
			if isBriefFlash(track, i) || isBackToBefore(track.Thumbs, i) {
				continue
			}
			sameTake := jump && track.HistDist[i] < 0.4 && c < 0.5
			kind := "cut"
			if sameTake {
				kind = "jump"
			}
			boundaries[i] = boundaryInfo{kind: kind, strength: math.Max(s, c)}
		}
	}

	// 2) Fades through black / white.
	loL := math.Min(10.0, percentileFloat(track.Luma, 50)*0.35)
	for i := 0; i < n; {
		if track.Luma[i] < loL || track.Luma[i] > 248 {
			j := i
			minStd := math.Inf(1)
			for j < n && (track.Luma[j] < loL || track.Luma[j] > 248) {
				_, st := grayMeanStd(track.Thumbs[j])
				if st < minStd {
					minStd = st
				}
				j++
			}
			if i > 0 && j < n && float64(j-i) <= fps*2.5 && minStd < 4.0 {
				mid := j
				near := false
				for b := range boundaries {
					if absInt(mid-b) < radius {
						near = true
						break
					}
				}
				if !near {
					boundaries[mid] = boundaryInfo{kind: "fade", strength: 0.5}
				}
			}
			i = j
		} else {
			i++
		}
	}

	cutCount := 0
	for _, bi := range boundaries {
		if bi.kind == "cut" {
			cutCount++
		}
	}
	y0, y1, x0, x1 := cropBox(track.Thumbs, cutCount, 48)
	cropped := make([]GrayFrame, n)
	for i, th := range track.Thumbs {
		cropped[i] = cropGray(th, y0, y1, x0, x1)
	}

	// 3) Dissolves / cross-fades.
	if opts.Dissolve && float64(n) > 2*fps {
		ks := uniqueSortedInts([]int{
			max(2, int(math.Round(fps*0.12))),
			max(3, int(math.Round(fps*0.20))),
			max(5, int(math.Round(fps*0.45))),
		})
		for _, k := range ks {
			type candItem struct {
				i     int
				resid float64
			}
			var cands []candItem
			for i := k; i < n-k; i++ {
				if maxSlice(score[i-k+1:i+k+1]) >= cutThr {
					continue
				}
				A, B, M := cropped[i-k], cropped[i+k], cropped[i]
				_, stdA := grayMeanStd(A)
				_, stdB := grayMeanStd(B)
				thr := math.Max(6.0, 0.35*math.Min(stdA, stdB))
				pixN := len(A.Pix)
				farCnt := 0
				var denom, num, absD float64
				for p := 0; p < pixN; p++ {
					fa := float64(A.Pix[p])
					fb := float64(B.Pix[p])
					fm := float64(M.Pix[p])
					d := fb - fa
					ad := math.Abs(d)
					if ad > thr {
						farCnt++
					}
					denom += d * d
					num += (fm - fa) * d
					absD += ad
				}
				if pixN == 0 || float64(farCnt)/float64(pixN) < 0.15 || denom <= 0 {
					continue
				}
				alpha := num / denom
				if alpha < 0.2 || alpha > 0.8 {
					continue
				}
				var resSum float64
				for p := 0; p < pixN; p++ {
					fa := float64(A.Pix[p])
					fb := float64(B.Pix[p])
					fm := float64(M.Pix[p])
					resSum += math.Abs(fm - (fa + alpha*(fb-fa)))
				}
				resid := (resSum / float64(pixN)) / (absD/float64(pixN) + 1e-6)
				if resid < 0.20 && !steadyMorph(cropped, i, k) && !motionExplains(A, B) && !sameStructure(A, B) {
					cands = append(cands, candItem{i: i, resid: resid})
				}
			}
			sort.Slice(cands, func(a, b int) bool { return cands[a].resid < cands[b].resid })
			for _, c := range cands {
				farAll := true
				for bnd := range boundaries {
					if absInt(c.i-bnd) <= 2*k {
						farAll = false
						break
					}
				}
				if farAll {
					boundaries[c.i] = boundaryInfo{kind: "dissolve", strength: roundN(1.0-c.resid, 3)}
				}
			}
		}
	}

	// 4) Wipes.
	if opts.Dissolve && float64(n) > 2*fps {
		for _, w := range detectWipes(track, cropped, score, cutThr, boundaries) {
			boundaries[w.frame] = boundaryInfo{kind: "wipe", strength: w.strength}
		}
	}

	// 5) Gradual transitions & resolve all boundaries.
	spans := make(map[int][2]int)
	if opts.Dissolve && float64(n) > 2*fps {
		taken := sortedKeys(boundaries)
		for _, g := range findGradual(cropped, fps, taken) {
			a, z, mid := g[0], g[1], g[2]
			if maxSlice(score[min(a+1, n-1):min(z+1, n)]) < cutThr || z-a > 2 {
				boundaries[mid] = boundaryInfo{kind: "gradual", strength: 0.5}
				spans[mid] = [2]int{a, z}
			}
		}
	}

	var described map[int]resolvedBoundary
	if opts.Dissolve {
		described = resolveTransitions(cropped, fps, boundaries, spans)
	} else {
		described = make(map[int]resolvedBoundary, len(boundaries))
		for b, bi := range boundaries {
			described[b] = resolvedBoundary{
				detail:   TransitionDetail{Type: bi.kind, StartFrame: max(0, b-1), EndFrame: b},
				strength: bi.strength,
			}
		}
	}

	resolvedBounds := make(map[int]boundaryInfo, len(described))
	for b, rb := range described {
		resolvedBounds[b] = boundaryInfo{kind: rb.detail.Type, strength: rb.strength}
	}

	beatMarks := detectMGBeats(track, resolvedBounds, fps)

	// Assemble shots enforcing minimum duration while preserving clean short inserts.
	minLen := max(1, int(math.Round(minShotS*fps)))
	shortLen := max(1, int(math.Round(shortShotSec*fps)))
	var kept []int
	for _, b := range sortedKeys(resolvedBounds) {
		prev := 0
		if len(kept) > 0 {
			prev = kept[len(kept)-1]
		}
		gap := b - prev
		cleanCur := isCleanCut(resolvedBounds, b)
		cleanPrev := len(kept) == 0 || isCleanCut(resolvedBounds, prev)
		if gap >= minLen || (gap >= shortLen && cleanCur && cleanPrev && maxSlice(track.Changed[min(prev+1, n):min(b, n)]) < 0.3) {
			kept = append(kept, b)
		} else if len(kept) > 0 && resolvedBounds[b].strength > resolvedBounds[prev].strength {
			prevPrev := 0
			if len(kept) > 1 {
				prevPrev = kept[len(kept)-2]
			}
			if b-prevPrev >= shortLen {
				kept[len(kept)-1] = b
			}
		}
	}
	if len(kept) > 0 && n-kept[len(kept)-1] < minLen {
		lastB := kept[len(kept)-1]
		tailHeld := n-lastB >= shortLen && isCleanCut(resolvedBounds, lastB) && maxSlice(track.Changed[min(lastB+1, n):n]) < 0.3
		if !tailHeld {
			kept = kept[:len(kept)-1]
		}
	}

	stops := append(append([]int(nil), kept...), n)
	shots := make([]Shot, 0, len(stops))
	start := 0
	trans := "start"
	bscore := 0.0
	for _, b := range stops {
		startSec := float64(start) / fps
		endSec := float64(b) / fps
		// A fractional frame at EOF rounds either way on the sample grid.
		if b == n && track.Duration > startSec && endSec+1/fps >= track.Duration {
			endSec = track.Duration
		}
		sh := Shot{
			Index:         len(shots) + 1,
			StartFrame:    start,
			EndFrame:      b,
			Start:         roundN(startSec, 3),
			End:           roundN(endSec, 3),
			Duration:      roundN(math.Max(0, endSec-startSec), 3),
			FPS:           roundN(fps, 2),
			TransitionIn:  trans,
			BoundaryScore: roundN(bscore, 3),
		}
		if rb, ok := described[start]; ok && trans != "start" && trans != "cut" && trans != "jump" {
			td := rb.detail
			aSec := float64(td.StartFrame+1) / fps
			zSec := float64(td.EndFrame) / fps
			if zSec < aSec {
				zSec = aSec
			}
			td.Start = roundN(aSec, 3)
			td.End = roundN(zSec, 3)
			td.Duration = roundN(zSec-aSec, 3)
			sh.Transition = &td
		}
		shots = append(shots, sh)
		if b < n {
			trans = resolvedBounds[b].kind
			bscore = resolvedBounds[b].strength
		}
		start = b
	}

	for idx := range shots {
		sh := &shots[idx]
		for _, bm := range beatMarks {
			if bm >= sh.StartFrame+minLen && bm <= sh.EndFrame-minLen {
				sh.Beats = append(sh.Beats, roundN(float64(bm)/fps, 3))
			}
		}
		if sh.TransitionIn == "cut" || sh.TransitionIn == "flash" {
			fs := detectFlashDecay(track.Luma, sh.StartFrame, sh.EndFrame, fps)
			if fs > 0 {
				sh.FlashSec = roundN(fs, 2)
				sh.TransitionIn = "flash"
				sh.Transition = &TransitionDetail{
					Type:       "flash",
					StartFrame: sh.StartFrame,
					EndFrame:   min(sh.EndFrame, sh.StartFrame+int(math.Round(fs*fps))),
					Start:      sh.Start,
					End:        roundN(sh.Start+fs, 3),
					Duration:   roundN(fs, 3),
				}
			}
		}
	}
	return shots
}

func isCleanCut(bounds map[int]boundaryInfo, b int) bool {
	bi, ok := bounds[b]
	return ok && (bi.kind == "cut" || bi.kind == "jump") && bi.strength >= 0.35
}

func isBriefFlash(track *FrameTrack, i int) bool {
	if i < 1 || i+2 >= len(track.Luma) {
		return false
	}
	pre := track.Luma[max(0, i-3)]
	for k := max(0, i-3) + 1; k < i; k++ {
		if track.Luma[k] < pre {
			pre = track.Luma[k]
		}
	}
	rise := track.Luma[i] - pre
	if rise <= 5.0 {
		return false
	}
	return track.Luma[i+2]-pre < 0.5*rise && pictureReturns(track.Thumbs, i, 4) < 0.6
}

func isBackToBefore(thumbs []GrayFrame, i int) bool {
	if i < 3 {
		return false
	}
	first := grayMAD(thumbs[i], thumbs[i-1])
	if first < 0.5 {
		return false
	}
	m := math.Min(grayMAD(thumbs[i], thumbs[i-2]), grayMAD(thumbs[i], thumbs[i-3]))
	return m < 0.3*first
}

func pictureReturns(thumbs []GrayFrame, i, span int) float64 {
	n := len(thumbs)
	if i < 1 || i+1 >= n {
		return 1.0
	}
	first := grayMAD(thumbs[i], thumbs[i-1]) + 1e-6
	best := math.Inf(1)
	for j := max(0, i-3); j < i; j++ {
		jump := grayMAD(thumbs[i], thumbs[j]) + 1e-6
		if jump < 0.2*first {
			continue
		}
		later := math.Inf(1)
		for k := i + 1; k < min(n, i+1+span); k++ {
			d := grayMAD(thumbs[k], thumbs[j])
			if d < later {
				later = d
			}
		}
		if r := later / jump; r < best {
			best = r
		}
	}
	if math.IsInf(best, 1) {
		return 1.0
	}
	return best
}

// A cut into a moving shot can raise the half-second baseline and leave no
// quiet frames for isJumpCut. Look for a spike against the two differences on
// each side, excluding the candidate itself. Require a simultaneous change in
// colour distribution so fast movement alone doesn't split a continuous take.
func isIsolatedCut(track *FrameTrack, score []float64, i int) bool {
	const window = 2
	if i <= window || i+window >= len(score) {
		return false
	}
	var total, histTotal float64
	for j := i - window; j <= i+window; j++ {
		if j == i {
			continue
		}
		if score[j]*1.5 >= score[i] {
			return false
		}
		total += score[j]
		histTotal += track.HistDist[j]
	}
	return score[i] > jumpRatio*total/(2*window) &&
		track.HistDist[i] > 2*histTotal/(2*window) &&
		pictureReturns(track.Thumbs, i, 4) >= jumpMinReturn
}

func isJumpCut(track *FrameTrack, i int) bool {
	n := len(track.Thumbs)
	if i < 4 || i+4 > n {
		return false
	}
	c, d := track.Changed, track.PixDiff
	if c[i] < jumpMinChanged {
		return false
	}
	sideC := math.Max(medianFloat(c[max(0, i-6):i]), medianFloat(c[i+1:min(n, i+7)]))
	sideD := math.Max(medianFloat(d[max(0, i-6):i]), medianFloat(d[i+1:min(n, i+7)]))
	if c[i] < jumpRatio*(sideC+0.02) || d[i] < 2.0*(sideD+0.004) {
		return false
	}
	nearMax := math.Max(maxSlice(c[i-jumpQuiet:i]), maxSlice(c[i+1:min(n, i+1+jumpQuiet)]))
	if nearMax > 0.5*c[i] {
		return false
	}
	return pictureReturns(track.Thumbs, i, 4) >= jumpMinReturn
}

func detectFlashDecay(luma []float64, start, end int, fps float64) float64 {
	if start < 1 || end-start < 3 {
		return 0
	}
	before := medianFloat(luma[max(0, start-3):start])
	tailLen := max(1, min(end-start-1, int(fps)))
	settle := medianFloat(luma[end-tailLen : end])
	jump := luma[start] - math.Max(before, settle)
	if jump < 40 {
		return 0
	}
	k := start
	for k+1 < end && luma[k+1]-settle > 0.2*jump {
		k++
	}
	if k == start || float64(k-start) > fps*1.5 {
		return 0
	}
	return float64(k+1-start) / fps
}

func detectMGBeats(track *FrameTrack, bounds map[int]boundaryInfo, fps float64) []int {
	n := len(track.Thumbs)
	minRun := max(3, int(math.Round(0.4*fps)))
	type spanRun struct{ a, b int }
	var runs []spanRun
	for i := 0; i < n; {
		if track.Changed[i] < 0.004 {
			j := i
			for j < n && track.Changed[j] < 0.004 {
				j++
			}
			if j-i >= minRun {
				runs = append(runs, spanRun{i, j})
			}
			i = j
		} else {
			i++
		}
	}
	var out []int
	for idx := 0; idx+1 < len(runs); idx++ {
		a, b := runs[idx], runs[idx+1]
		sep := false
		for k := range bounds {
			if k >= a.b-1 && k <= b.a+1 {
				sep = true
				break
			}
		}
		if sep {
			continue
		}
		ta := track.Thumbs[(a.a+a.b)/2]
		tb := track.Thumbs[(b.a+b.b)/2]
		_, sa := grayMeanStd(ta)
		_, sb := grayMeanStd(tb)
		thr := math.Max(6.0, 0.35*math.Min(sa, sb))
		diffCnt := 0
		for p := range ta.Pix {
			if math.Abs(float64(ta.Pix[p])-float64(tb.Pix[p])) > thr {
				diffCnt++
			}
		}
		if len(ta.Pix) > 0 && float64(diffCnt)/float64(len(ta.Pix)) > 0.12 {
			out = append(out, a.b)
		}
	}
	return out
}

type wipeCandidate struct {
	frame    int
	strength float64
}

func laplacianTexture(g GrayFrame) float64 {
	if g.W < 3 || g.H < 3 {
		return 0
	}
	var sum float64
	cnt := 0
	for y := 1; y < g.H-1; y++ {
		row := y * g.W
		for x := 1; x < g.W-1; x++ {
			c := float64(g.Pix[row+x])
			lap := float64(g.Pix[row+x-1]) + float64(g.Pix[row+x+1]) +
				float64(g.Pix[row-g.W+x]) + float64(g.Pix[row+g.W+x]) - 4*c
			sum += math.Abs(lap)
			cnt++
		}
	}
	if cnt == 0 {
		return 0
	}
	return sum / float64(cnt)
}

func detectWipes(track *FrameTrack, thumbs []GrayFrame, score []float64, cutThr float64, bounds map[int]boundaryInfo) []wipeCandidate {
	n := len(thumbs)
	fps := track.FPS
	tiny := make([][]float64, n)
	for i, t := range thumbs {
		tiny[i] = resizeAreaFloat(grayToFloat(t), t.W, t.H, transGridW, transGridH)
	}
	taken := sortedKeys(bounds)
	var found []wipeCandidate
	wipeSecs := []float64{0.3, 0.6, 1.0, 1.6}
	qs := []float64{0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875}

	for _, sec := range wipeSecs {
		L := max(6, int(math.Round(sec*fps)))
		step := max(1, L/6)
		for s := 0; s < n-L; s += step {
			e := s + L
			overlap := false
			for _, b := range taken {
				if b >= s-L/2 && b <= e+L/2 {
					overlap = true
					break
				}
			}
			if !overlap {
				for _, f := range found {
					if absInt(s+L/2-f.frame) <= L {
						overlap = true
						break
					}
				}
			}
			if overlap {
				continue
			}
			if floatMAD(tiny[s], tiny[e]) < 14 || maxSlice(score[s+1:e+1]) >= cutThr {
				continue
			}
			dab := blockDiff(thumbs[s], thumbs[e], 2)
			thr := math.Max(12.0, 0.5*medianFloat(dab))
			sig := make([]bool, len(dab))
			sigCnt := 0
			for idx, v := range dab {
				if v > thr {
					sig[idx] = true
					sigCnt++
				}
			}
			if float64(sigCnt)/float64(len(dab)) < 0.75 {
				continue
			}
			if math.Min(laplacianTexture(thumbs[s]), laplacianTexture(thumbs[e])) < wipeMinTexture {
				continue
			}

			us := make([]float64, len(qs))
			fits := make([]float64, len(qs))
			newMasks := make([][]bool, len(qs))
			for qi, q := range qs {
				m := thumbs[s+int(math.Round(q*float64(L)))]
				da := blockDiff(m, thumbs[s], 2)
				db := blockDiff(m, thumbs[e], 2)
				nm := make([]bool, sigCnt)
				fitCnt := 0
				newCnt := 0
				si := 0
				for idx := range dab {
					if !sig[idx] {
						continue
					}
					if math.Min(da[idx], db[idx]) < 0.4*dab[idx] || da[idx]+db[idx] < 1.2*dab[idx] {
						fitCnt++
					}
					isNew := db[idx] < da[idx]
					nm[si] = isNew
					if isNew {
						newCnt++
					}
					si++
				}
				fits[qi] = float64(fitCnt) / float64(sigCnt)
				us[qi] = float64(newCnt) / float64(sigCnt)
				newMasks[qi] = nm
			}
			minFit := 1.0
			for qi := 1; qi < len(fits)-1; qi++ {
				if fits[qi] < minFit {
					minFit = fits[qi]
				}
			}
			if minFit < 0.75 || !(us[1] < us[3] && us[3] < us[5]) || us[1] > 0.45 || us[5] < 0.55 || us[5]-us[1] < 0.35 {
				continue
			}
			// Check blocks flip back rarely.
			flipBackCnt := 0
			for si := 0; si < sigCnt; si++ {
				flippedBack := false
				for qi := 1; qi < len(newMasks); qi++ {
					if newMasks[qi-1][si] && !newMasks[qi][si] {
						flippedBack = true
						break
					}
				}
				if flippedBack {
					flipBackCnt++
				}
			}
			if float64(flipBackCnt)/float64(sigCnt) > 0.15 {
				continue
			}
			prevB := 0
			nextB := n - 1
			for _, b := range taken {
				if b <= s && b > prevB {
					prevB = b
				}
				if b >= e && b < nextB {
					nextB = b
				}
			}
			dabMean := maskedMean(dab, sig)
			maxAround := 0.0
			for _, seg := range [][2]int{{max(prevB, s-L), s}, {e, min(nextB, e+L)}} {
				if seg[1]-seg[0] >= max(3, L/3) {
					r := maskedMean(blockDiff(thumbs[seg[0]], thumbs[seg[1]], 2), sig) * float64(L) / float64(seg[1]-seg[0])
					if r > maxAround {
						maxAround = r
					}
				}
			}
			if maxAround > 0 && dabMean < 2.0*maxAround {
				continue
			}
			if motionExplains(thumbs[s], thumbs[e]) {
				continue
			}
			mid := s + L/2
			for j := s + 1; j < e; j++ {
				da := blockDiff(thumbs[j], thumbs[s], 2)
				db := blockDiff(thumbs[j], thumbs[e], 2)
				newCnt := 0
				for idx := range dab {
					if sig[idx] && db[idx] < da[idx] {
						newCnt++
					}
				}
				if float64(newCnt)/float64(sigCnt) >= 0.5 {
					mid = j
					break
				}
			}
			allMinFit := fits[0]
			for _, fv := range fits {
				if fv < allMinFit {
					allMinFit = fv
				}
			}
			found = append(found, wipeCandidate{frame: mid, strength: roundN(allMinFit, 3)})
		}
	}
	return found
}

func steadyMorph(thumbs []GrayFrame, i, k int) bool {
	n := len(thumbs)
	rate := func(a, b int) (float64, bool) {
		a = clampInt(a, 0, n-1)
		b = clampInt(b, 0, n-1)
		if b-a < k {
			return 0, false
		}
		return grayMAD(thumbs[b], thumbs[a]) * float64(2*k) / float64(b-a), true
	}
	mid, ok := rate(i-k, i+k)
	if !ok || mid <= 0 {
		return false
	}
	maxAround := 0.0
	hasAround := false
	for _, seg := range [][2]int{{i - 3*k, i - k}, {i + k, i + 3*k}} {
		if r, ok2 := rate(seg[0], seg[1]); ok2 {
			hasAround = true
			if r > maxAround {
				maxAround = r
			}
		}
	}
	return hasAround && mid < 1.3*maxAround
}

func absInt(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

func maxSlice(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	m := xs[0]
	for _, v := range xs[1:] {
		if v > m {
			m = v
		}
	}
	return m
}

func floatMAD(a, b []float64) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var sum float64
	for i := range a {
		sum += math.Abs(a[i] - b[i])
	}
	return sum / float64(len(a))
}

func maskedMean(xs []float64, mask []bool) float64 {
	var sum float64
	cnt := 0
	for i, v := range xs {
		if mask[i] {
			sum += v
			cnt++
		}
	}
	if cnt == 0 {
		return 0
	}
	return sum / float64(cnt)
}

func sortedKeys(m map[int]boundaryInfo) []int {
	keys := make([]int, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	return keys
}

func uniqueSortedInts(xs []int) []int {
	sort.Ints(xs)
	out := xs[:0]
	for _, v := range xs {
		if len(out) == 0 || out[len(out)-1] != v {
			out = append(out, v)
		}
	}
	return out
}
