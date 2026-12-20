// Intra-shot motion event analysis, stagger sequence detection, static element
// extraction, and dominant colour palette extraction.
//
// Adapted from JuneYaooo/rea-video (rea_video/motion.py, commit db44e3a1),
// Copyright 2026 JuneYaooo, licensed under the Apache License, Version 2.0.
// Rewritten in pure Go without OpenCV dependencies.
package videoanalysis

import (
	"context"
	"math"
	"sort"
)

const (
	motionWidth     = 180
	motionCell      = 4
	motionDiffThr   = 12
	motionMaxFPS    = 15.0
	motionContShare = 0.7
	motionGapSec    = 0.12
	motionMinArea   = 0.002
	motionMaxEvents = 20
)

// MotionEvent describes one discrete appearance, disappearance, or movement inside a shot.
type MotionEvent struct {
	T0     float64    `json:"t0"`
	T1     float64    `json:"t1"`
	Box    [4]float64 `json:"box"` // normalized [x, y, w, h]
	Area   float64    `json:"area"`
	Kind   string     `json:"kind"`   // appear | disappear | change
	Easing string     `json:"easing"` // ease_out | ease_in | linear | ease_in_out | instant
	Sweep  string     `json:"sweep,omitempty"`
	Slide  string     `json:"slide,omitempty"`
	Scale  bool       `json:"scale,omitempty"`
	Colour string     `json:"colour,omitempty"`
	rank   float64
}

// MotionLayer describes a background or ambient element moving continuously across the shot.
type MotionLayer struct {
	Share float64    `json:"share"`
	Box   [4]float64 `json:"box"`
}

// MotionSequence describes 3+ similar elements entering at a steady stagger interval.
type MotionSequence struct {
	Count    int     `json:"n"`
	Events   []int   `json:"events"`
	T0       float64 `json:"t0"`
	Interval float64 `json:"interval"`
	Each     float64 `json:"each"`
}

// StaticElement describes a shape present throughout a shot that never moves.
type StaticElement struct {
	Box    [4]float64 `json:"box"`
	Shape  string     `json:"shape"` // hline | vline | block
	Colour string     `json:"colour"`
}

// MotionAnalysis holds all intra-shot motion features for a shot.
type MotionAnalysis struct {
	FPS       float64          `json:"fps"`
	Events    []MotionEvent    `json:"events"`
	Layer     *MotionLayer     `json:"layer,omitempty"`
	Sequences []MotionSequence `json:"sequences,omitempty"`
	Static    []StaticElement  `json:"static,omitempty"`
}

// PaletteSwatch is one dominant hex colour and its area share.
type PaletteSwatch struct {
	Hex   string  `json:"hex"`
	Share float64 `json:"share"`
}

// ColorPalette summarizes background and dominant colours of a frame.
type ColorPalette struct {
	Background string          `json:"background,omitempty"`
	Colours    []PaletteSwatch `json:"colours"`
}

// AnalyzeMotion decodes a shot window at <=15 fps and extracts motion events.
func AnalyzeMotion(ctx context.Context, path string, info VideoInfo, startSec, durSec float64) (*MotionAnalysis, *ColorPalette, error) {
	if durSec <= 0.05 {
		return &MotionAnalysis{FPS: motionMaxFPS, Events: []MotionEvent{}}, nil, nil
	}
	targetFPS := math.Min(info.FPS, motionMaxFPS)
	if targetFPS <= 0 {
		targetFPS = motionMaxFPS
	}
	frames, _, _, effFPS, err := DecodeRGBFrames(ctx, path, info, DecodeOptions{
		StartSec:    startSec,
		DurationSec: durSec,
		TargetWidth: motionWidth,
		TargetFPS:   targetFPS,
		MaxFrames:   MaxMotionFrames,
	})
	if err != nil {
		return nil, nil, err
	}
	var pal *ColorPalette
	if len(frames) > 0 {
		p := ExtractPalette(frames[len(frames)/2], 6, 0.02)
		pal = &p
	}
	return analyzeMotionFrames(frames, effFPS, startSec, durSec), pal, nil
}

func analyzeMotionFrames(frames []RGBFrame, fps, startSec, durSec float64) *MotionAnalysis {
	out := &MotionAnalysis{FPS: roundN(fps, 2), Events: []MotionEvent{}}
	n := len(frames)
	if n < 3 {
		return out
	}
	w, h := frames[0].W, frames[0].H
	gw, gh := w/motionCell, h/motionCell
	if gw < 2 || gh < 2 {
		return out
	}
	cells := gw * gh
	steps := n - 1
	act := make([][]bool, steps)
	count := make([]int, cells)

	for t := 0; t < steps; t++ {
		rowAct := make([]bool, cells)
		f0, f1 := frames[t].Pix, frames[t+1].Pix
		for gy := 0; gy < gh; gy++ {
			for gx := 0; gx < gw; gx++ {
				changed := 0
				for cy := 0; cy < motionCell; cy++ {
					y := gy*motionCell + cy
					rowOff := y * w
					for cx := 0; cx < motionCell; cx++ {
						off := (rowOff + gx*motionCell + cx) * 3
						dr := absInt(int(f1[off]) - int(f0[off]))
						dg := absInt(int(f1[off+1]) - int(f0[off+1]))
						db := absInt(int(f1[off+2]) - int(f0[off+2]))
						if max(dr, max(dg, db)) > motionDiffThr {
							changed++
						}
					}
				}
				if float64(changed)/float64(motionCell*motionCell) > 0.12 {
					idx := gy*gw + gx
					rowAct[idx] = true
					count[idx]++
				}
			}
		}
		act[t] = rowAct
	}

	ever := make([]bool, cells)
	cont := make([]bool, cells)
	contThresh := motionContShare * float64(steps)
	for i, c := range count {
		if c > 0 {
			ever[i] = true
		}
		if float64(c) > contThresh {
			cont[i] = true
		}
	}

	// Detect slow drifting continuous layers over ~1 second lag.
	lag := max(1, int(math.Round(fps)))
	if n > lag+2 {
		lagSteps := n - lag
		slowCnt := make([]int, cells)
		for t := 0; t < lagSteps; t++ {
			f0, f1 := frames[t].Pix, frames[t+lag].Pix
			for gy := 0; gy < gh; gy++ {
				for gx := 0; gx < gw; gx++ {
					changed := 0
					for cy := 0; cy < motionCell; cy++ {
						rowOff := (gy*motionCell + cy) * w
						for cx := 0; cx < motionCell; cx++ {
							off := (rowOff + gx*motionCell + cx) * 3
							dr := absInt(int(f1[off]) - int(f0[off]))
							dg := absInt(int(f1[off+1]) - int(f0[off+1]))
							db := absInt(int(f1[off+2]) - int(f0[off+2]))
							if max(dr, max(dg, db)) > 8 {
								changed++
							}
						}
					}
					if float64(changed)/float64(motionCell*motionCell) > 0.3 {
						slowCnt[gy*gw+gx]++
					}
				}
			}
		}
		for i, sc := range slowCnt {
			if float64(sc)/float64(lagSteps) > 0.6 {
				cont[i] = true
			}
		}
	}

	contCount := 0
	minCX, minCY, maxCX, maxCY := gw, gh, -1, -1
	for gy := 0; gy < gh; gy++ {
		for gx := 0; gx < gw; gx++ {
			if cont[gy*gw+gx] {
				contCount++
				if gx < minCX {
					minCX = gx
				}
				if gx > maxCX {
					maxCX = gx
				}
				if gy < minCY {
					minCY = gy
				}
				if gy > maxCY {
					maxCY = gy
				}
			}
		}
	}
	contShare := float64(contCount) / float64(cells)
	if contShare > 0.01 {
		out.Layer = &MotionLayer{
			Share: roundN(contShare, 3),
			Box: [4]float64{
				roundN(float64(minCX)/float64(gw), 3),
				roundN(float64(minCY)/float64(gh), 3),
				roundN(float64(maxCX+1-minCX)/float64(gw), 3),
				roundN(float64(maxCY+1-minCY)/float64(gh), 3),
			},
		}
	}

	if contShare < 0.4 {
		moving := make([]bool, cells)
		for i := range cells {
			moving[i] = ever[i] || cont[i]
		}
		out.Static = extractStaticElements(frames, moving, gw, gh, 8)
	}

	anyEver := false
	for _, e := range ever {
		if e {
			anyEver = true
			break
		}
	}
	if !anyEver {
		return out
	}

	onset := make([]int, cells)
	last := make([]int, cells)
	for i := range cells {
		onset[i] = -1
		last[i] = -1
		if !ever[i] {
			continue
		}
		for t := 0; t < steps; t++ {
			if act[t][i] {
				if onset[i] == -1 {
					onset[i] = t
				}
				last[i] = t
			}
		}
	}

	trans := make([]bool, cells)
	for i := range cells {
		trans[i] = ever[i] && !cont[i]
	}

	// Settled cells: end frame differs from start frame.
	settled := make([]bool, cells)
	fStart, fEnd := frames[0].Pix, frames[n-1].Pix
	for gy := 0; gy < gh; gy++ {
		for gx := 0; gx < gw; gx++ {
			idx := gy*gw + gx
			if !trans[idx] {
				continue
			}
			changed := 0
			for cy := 0; cy < motionCell; cy++ {
				rowOff := (gy*motionCell + cy) * w
				for cx := 0; cx < motionCell; cx++ {
					off := (rowOff + gx*motionCell + cx) * 3
					dr := absInt(int(fEnd[off]) - int(fStart[off]))
					dg := absInt(int(fEnd[off+1]) - int(fStart[off+1]))
					db := absInt(int(fEnd[off+2]) - int(fStart[off+2]))
					if max(dr, max(dg, db)) > motionDiffThr {
						changed++
					}
				}
			}
			if float64(changed)/float64(motionCell*motionCell) > 0.12 {
				settled[idx] = true
			}
		}
	}

	arrive := make([]int, cells)
	copy(arrive, last)
	for t := steps - 1; t >= 0; t-- {
		for i := range cells {
			if act[t][i] && arrive[i]-t <= 3 && t < arrive[i] {
				arrive[i] = t
			}
		}
	}

	covered := make([]bool, cells)
	for _, comp := range connectedComponents(dilateMask(settled, gw, gh, 1, 0), settled, gw, gh) {
		if float64(len(comp))/float64(cells) < motionMinArea {
			continue
		}
		for _, idx := range comp {
			gx, gy := idx%gw, idx/gw
			for dy := -2; dy <= 2; dy++ {
				for dx := -2; dx <= 2; dx++ {
					nx, ny := gx+dx, gy+dy
					if nx >= 0 && nx < gw && ny >= 0 && ny < gh {
						covered[ny*gw+nx] = true
					}
				}
			}
		}
		for _, sub := range splitByStart(comp, arrive, fps) {
			if float64(len(sub))/float64(cells) >= motionMinArea {
				out.Events = append(out.Events, buildMotionEvent(sub, frames, act, arrive, last, startSec, fps, gw, gh))
			}
		}
	}

	rest := make([]bool, cells)
	for i := range cells {
		rest[i] = trans[i] && !covered[i]
	}
	for _, comp := range connectedComponents(dilateMask(rest, gw, gh, 1, 0), rest, gw, gh) {
		for _, sub := range splitByStart(comp, onset, fps) {
			if float64(len(sub))/float64(cells) >= motionMinArea {
				out.Events = append(out.Events, buildMotionEvent(sub, frames, act, onset, last, startSec, fps, gw, gh))
			}
		}
	}

	longDur := 0.8 * durSec
	filtered := make([]MotionEvent, 0, len(out.Events))
	for _, ev := range out.Events {
		if ev.Kind == "change" && (ev.Box[2]*ev.Box[3] > 0.5 || ev.Area < 0.01 || ev.T1-ev.T0 > longDur) {
			continue
		}
		filtered = append(filtered, ev)
	}
	chained := chainEvents(filtered)
	sort.Slice(chained, func(i, j int) bool { return chained[i].rank > chained[j].rank })
	if len(chained) > motionMaxEvents {
		chained = chained[:motionMaxEvents]
	}
	sort.Slice(chained, func(i, j int) bool {
		if chained[i].T0 != chained[j].T0 {
			return chained[i].T0 < chained[j].T0
		}
		return chained[i].Box[1] < chained[j].Box[1]
	})
	out.Events = chained
	out.Sequences = detectSequences(chained)
	return out
}

func dilateMask(mask []bool, w, h, rx, ry int) []bool {
	out := make([]bool, len(mask))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if !mask[y*w+x] {
				continue
			}
			for dy := -ry; dy <= ry; dy++ {
				ny := y + dy
				if ny < 0 || ny >= h {
					continue
				}
				for dx := -rx; dx <= rx; dx++ {
					nx := x + dx
					if nx >= 0 && nx < w {
						out[ny*w+nx] = true
					}
				}
			}
		}
	}
	return out
}

func connectedComponents(dilated, original []bool, w, h int) [][]int {
	visited := make([]bool, len(dilated))
	var comps [][]int
	queue := make([]int, 0, 64)
	for i := range dilated {
		if !dilated[i] || visited[i] {
			continue
		}
		visited[i] = true
		queue = append(queue[:0], i)
		var comp []int
		for head := 0; head < len(queue); head++ {
			cur := queue[head]
			if original[cur] {
				comp = append(comp, cur)
			}
			cx, cy := cur%w, cur/w
			for dy := -1; dy <= 1; dy++ {
				ny := cy + dy
				if ny < 0 || ny >= h {
					continue
				}
				for dx := -1; dx <= 1; dx++ {
					nx := cx + dx
					if nx < 0 || nx >= w || (dx == 0 && dy == 0) {
						continue
					}
					ni := ny*w + nx
					if dilated[ni] && !visited[ni] {
						visited[ni] = true
						queue = append(queue, ni)
					}
				}
			}
		}
		if len(comp) > 0 {
			comps = append(comps, comp)
		}
	}
	return comps
}

func splitByStart(cells []int, startMap []int, fps float64) [][]int {
	if len(cells) == 0 {
		return nil
	}
	tsSet := make(map[int]bool)
	for _, idx := range cells {
		tsSet[startMap[idx]] = true
	}
	ts := make([]int, 0, len(tsSet))
	for t := range tsSet {
		ts = append(ts, t)
	}
	sort.Ints(ts)
	minJump := math.Max(2.0, motionGapSec*2.0*fps)
	cuts := []int{ts[0]}
	for i := 1; i < len(ts); i++ {
		if float64(ts[i]-ts[i-1]) > minJump {
			cuts = append(cuts, ts[i])
		}
	}
	cuts = append(cuts, ts[len(ts)-1]+1)
	groups := make([][]int, 0, len(cuts)-1)
	for ci := 0; ci+1 < len(cuts); ci++ {
		c0, c1 := cuts[ci], cuts[ci+1]
		var sub []int
		for _, idx := range cells {
			if st := startMap[idx]; st >= c0 && st < c1 {
				sub = append(sub, idx)
			}
		}
		if len(sub) > 0 {
			groups = append(groups, sub)
		}
	}
	return groups
}

func classifyActivityEasing(prof []float64) string {
	var total float64
	for _, v := range prof {
		total += v
	}
	if len(prof) < 4 || total <= 0 {
		return "instant"
	}
	halfIdx := len(prof) / 2
	if len(prof)%2 == 0 {
		halfIdx--
	}
	var cum float64
	for i := 0; i <= halfIdx; i++ {
		cum += prof[i]
	}
	half := cum / total
	if half > 0.68 {
		return "ease_out"
	}
	if half < 0.32 {
		return "ease_in"
	}
	mean := total / float64(len(prof))
	var variance float64
	for _, v := range prof {
		d := v - mean
		variance += d * d
	}
	cv := math.Sqrt(variance/float64(len(prof))) / (mean + 1e-6)
	if cv < 0.45 {
		return "linear"
	}
	return "ease_in_out"
}

func sweepDirection(on, ys, xs []float64) string {
	if len(on) < 12 {
		return ""
	}
	best, axis := 0.0, ""
	check := func(coord []float64, pos, neg string) {
		r := corrcoef(coord, on)
		if math.Abs(r) > math.Abs(best) {
			best = r
			if r > 0 {
				axis = pos
			} else {
				axis = neg
			}
		}
	}
	check(xs, "right", "left")
	check(ys, "down", "up")
	if math.Abs(best) > 0.6 {
		return axis
	}
	return ""
}

func buildMotionEvent(cells []int, frames []RGBFrame, act [][]bool, onset, last []int, startSec, fps float64, gw, gh int) MotionEvent {
	n := len(frames)
	area := float64(len(cells)) / float64(gw*gh)
	minX, minY, maxX, maxY := gw, gh, -1, -1
	onVals := make([]float64, len(cells))
	endVals := make([]float64, len(cells))
	xs := make([]float64, len(cells))
	ys := make([]float64, len(cells))
	t0 := len(act)
	for i, idx := range cells {
		gx, gy := idx%gw, idx/gw
		if gx < minX {
			minX = gx
		}
		if gx > maxX {
			maxX = gx
		}
		if gy < minY {
			minY = gy
		}
		if gy > maxY {
			maxY = gy
		}
		xs[i] = float64(gx)
		ys[i] = float64(gy)
		onVals[i] = float64(onset[idx])
		endVals[i] = float64(last[idx])
		if onset[idx] < t0 {
			t0 = onset[idx]
		}
	}
	if t0 < 0 {
		t0 = 0
	}
	t1 := clampInt(int(percentileFloat(endVals, 90)), t0, len(act)-1)

	prof := make([]float64, t1-t0+1)
	var activeSlices [][]int
	var sliceCounts []float64
	for t := t0; t <= t1; t++ {
		var cur []int
		for _, idx := range cells {
			if act[t][idx] {
				cur = append(cur, idx)
			}
		}
		prof[t-t0] = float64(len(cur))
		if len(cur) > 0 {
			activeSlices = append(activeSlices, cur)
			sliceCounts = append(sliceCounts, float64(len(cur)))
		}
	}

	x0, x1 := minX*motionCell, (maxX+1)*motionCell
	y0, y1 := minY*motionCell, (maxY+1)*motionCell
	fb := frames[clampInt(t0, 0, n-1)]
	fa := frames[clampInt(t1+2, 0, n-1)]
	sb, sa, diffFrac, diffR, diffG, diffB := patchStats(fb, fa, x0, y0, x1, y1)

	kind := "change"
	if diffFrac < 0.05 {
		kind = "change"
	} else if sb < 0.5*sa && sa > 6 {
		kind = "appear"
	} else if sa < 0.5*sb && sb > 6 {
		kind = "disappear"
	}
	if kind == "disappear" {
		_, _, _, diffR, diffG, diffB = patchStats(fa, fb, x0, y0, x1, y1)
	}

	tip := 1.0
	if len(sliceCounts) > 0 {
		tip = medianFloat(sliceCounts) / math.Max(1.0, float64(len(cells)))
	}
	sweep := ""
	if tip < 0.35 {
		sweep = sweepDirection(onVals, ys, xs)
	}
	slide := ""
	scale := false
	if sweep == "" && len(activeSlices) >= 3 {
		centroid := func(sl []int) (float64, float64) {
			var sx, sy float64
			for _, idx := range sl {
				sx += float64(idx % gw)
				sy += float64(idx / gw)
			}
			return sx / float64(len(sl)) / float64(gw), sy / float64(len(sl)) / float64(gh)
		}
		cx0, cy0 := centroid(activeSlices[0])
		cx1, cy1 := centroid(activeSlices[len(activeSlices)-1])
		dx, dy := cx1-cx0, cy1-cy0
		if math.Max(math.Abs(dx), math.Abs(dy)) > 0.02 {
			if math.Abs(dy) > math.Abs(dx) {
				if dy > 0 {
					slide = "down"
				} else {
					slide = "up"
				}
			} else {
				if dx > 0 {
					slide = "right"
				} else {
					slide = "left"
				}
			}
		} else {
			spanX := func(sl []int) int {
				lo, hi := gw, -1
				for _, idx := range sl {
					gx := idx % gw
					if gx < lo {
						lo = gx
					}
					if gx > hi {
						hi = gx
					}
				}
				return hi - lo + 1
			}
			if float64(spanX(activeSlices[0])) < 0.6*float64(maxX-minX+1) {
				scale = true
			}
		}
	}

	fw, fh := float64(gw*motionCell), float64(gh*motionCell)
	box := [4]float64{
		roundN(float64(x0)/fw, 3),
		roundN(float64(y0)/fh, 3),
		roundN(float64(x1-x0)/fw, 3),
		roundN(float64(y1-y0)/fh, 3),
	}
	return MotionEvent{
		T0:     roundN(startSec+float64(t0+1)/fps, 2),
		T1:     roundN(startSec+float64(max(t1+1, t0+2))/fps, 2),
		Box:    box,
		Area:   roundN(area, 3),
		Kind:   kind,
		Easing: classifyActivityEasing(prof),
		Sweep:  sweep,
		Slide:  slide,
		Scale:  scale,
		Colour: hexColor(diffR, diffG, diffB),
		rank:   area * float64(t1-t0+1),
	}
}

func patchStats(before, after RGBFrame, x0, y0, x1, y1 int) (sb, sa, diffFrac float64, mr, mg, mb byte) {
	var sumB, sumSqB, sumA, sumSqA float64
	var rs, gs, bs []float64
	var allR, allG, allB []float64
	total, diffCnt := 0, 0
	for y := y0; y < y1 && y < before.H; y++ {
		for x := x0; x < x1 && x < before.W; x++ {
			off := (y*before.W + x) * 3
			r0, g0, b0 := float64(before.Pix[off]), float64(before.Pix[off+1]), float64(before.Pix[off+2])
			r1, g1, b1 := float64(after.Pix[off]), float64(after.Pix[off+1]), float64(after.Pix[off+2])
			sumB += r0 + g0 + b0
			sumSqB += r0*r0 + g0*g0 + b0*b0
			sumA += r1 + g1 + b1
			sumSqA += r1*r1 + g1*g1 + b1*b1
			allR = append(allR, r1)
			allG = append(allG, g1)
			allB = append(allB, b1)
			if math.Max(math.Abs(r1-r0), math.Max(math.Abs(g1-g0), math.Abs(b1-b0))) > motionDiffThr {
				diffCnt++
				rs = append(rs, r1)
				gs = append(gs, g1)
				bs = append(bs, b1)
			}
			total++
		}
	}
	if total == 0 {
		return 0, 0, 0, 0, 0, 0
	}
	n3 := float64(total * 3)
	mb0 := sumB / n3
	vb0 := math.Max(0, sumSqB/n3-mb0*mb0)
	ma0 := sumA / n3
	va0 := math.Max(0, sumSqA/n3-ma0*ma0)
	if len(rs) > 0 {
		mr = byte(clampFloat(medianFloat(rs), 0, 255))
		mg = byte(clampFloat(medianFloat(gs), 0, 255))
		mb = byte(clampFloat(medianFloat(bs), 0, 255))
	} else {
		mr = byte(clampFloat(medianFloat(allR), 0, 255))
		mg = byte(clampFloat(medianFloat(allG), 0, 255))
		mb = byte(clampFloat(medianFloat(allB), 0, 255))
	}
	return math.Sqrt(vb0), math.Sqrt(va0), float64(diffCnt) / float64(total), mr, mg, mb
}

func extractStaticElements(frames []RGBFrame, movingCells []bool, gw, gh, maxItems int) []StaticElement {
	first, last := frames[0], frames[len(frames)-1]
	w, h := last.W, last.H
	var br, bg, bb []float64
	for x := 0; x < w; x++ {
		for _, y := range []int{0, h - 1} {
			off := (y*w + x) * 3
			br = append(br, float64(last.Pix[off]))
			bg = append(bg, float64(last.Pix[off+1]))
			bb = append(bb, float64(last.Pix[off+2]))
		}
	}
	for y := 0; y < h; y++ {
		for _, x := range []int{0, w - 1} {
			off := (y*w + x) * 3
			br = append(br, float64(last.Pix[off]))
			bg = append(bg, float64(last.Pix[off+1]))
			bb = append(bb, float64(last.Pix[off+2]))
		}
	}
	bgR, bgG, bgB := medianFloat(br), medianFloat(bg), medianFloat(bb)
	movingDil := dilateMask(movingCells, gw, gh, 1, 1)

	fg := make([]bool, w*h)
	for y := 0; y < h; y++ {
		gy := y / motionCell
		for x := 0; x < w; x++ {
			gx := x / motionCell
			if gx < gw && gy < gh && movingDil[gy*gw+gx] {
				continue
			}
			off := (y*w + x) * 3
			r, g, b := float64(last.Pix[off]), float64(last.Pix[off+1]), float64(last.Pix[off+2])
			dBG := math.Max(math.Abs(r-bgR), math.Max(math.Abs(g-bgG), math.Abs(b-bgB)))
			if dBG <= 2*motionDiffThr {
				continue
			}
			dStart := math.Max(math.Abs(r-float64(first.Pix[off])),
				math.Max(math.Abs(g-float64(first.Pix[off+1])), math.Abs(b-float64(first.Pix[off+2]))))
			if dStart <= motionDiffThr {
				fg[y*w+x] = true
			}
		}
	}
	dil := dilateMask(fg, w, h, 1, 1)
	comps := connectedComponents(dil, fg, w, h)
	type cand struct {
		el   StaticElement
		area int
	}
	var items []cand
	for _, comp := range comps {
		if len(comp) < 30 {
			continue
		}
		minX, minY, maxX, maxY := w, h, -1, -1
		var rs, gs, bs []float64
		for _, idx := range comp {
			x, y := idx%w, idx/w
			if x < minX {
				minX = x
			}
			if x > maxX {
				maxX = x
			}
			if y < minY {
				minY = y
			}
			if y > maxY {
				maxY = y
			}
			off := idx * 3
			rs = append(rs, float64(last.Pix[off]))
			gs = append(gs, float64(last.Pix[off+1]))
			bs = append(bs, float64(last.Pix[off+2]))
		}
		bw, bh := maxX-minX+1, maxY-minY+1
		if float64(bw*bh) > 0.6*float64(w*h) {
			continue
		}
		shape := "block"
		if bw > 8*bh {
			shape = "hline"
		} else if bh > 8*bw {
			shape = "vline"
		}
		items = append(items, cand{
			area: len(comp),
			el: StaticElement{
				Box: [4]float64{
					roundN(float64(minX)/float64(w), 3),
					roundN(float64(minY)/float64(h), 3),
					roundN(float64(bw)/float64(w), 3),
					roundN(float64(bh)/float64(h), 3),
				},
				Shape: shape,
				Colour: hexColor(
					byte(clampFloat(medianFloat(rs), 0, 255)),
					byte(clampFloat(medianFloat(gs), 0, 255)),
					byte(clampFloat(medianFloat(bs), 0, 255)),
				),
			},
		})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].area > items[j].area })
	if len(items) > maxItems {
		items = items[:maxItems]
	}
	out := make([]StaticElement, len(items))
	for i, it := range items {
		out[i] = it.el
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Box[1] != out[j].Box[1] {
			return out[i].Box[1] < out[j].Box[1]
		}
		return out[i].Box[0] < out[j].Box[0]
	})
	return out
}

func boxTouch(a, b [4]float64, tol float64) bool {
	return !(a[0]+a[2]+tol < b[0] || b[0]+b[2]+tol < a[0] || a[1]+a[3]+tol < b[1] || b[1]+b[3]+tol < a[1])
}

func boxUnion(a, b [4]float64) [4]float64 {
	x0 := math.Min(a[0], b[0])
	y0 := math.Min(a[1], b[1])
	x1 := math.Max(a[0]+a[2], b[0]+b[2])
	y1 := math.Max(a[1]+a[3], b[1]+b[3])
	return [4]float64{roundN(x0, 3), roundN(y0, 3), roundN(x1-x0, 3), roundN(y1-y0, 3)}
}

func chainEvents(evs []MotionEvent) []MotionEvent {
	sort.Slice(evs, func(i, j int) bool { return evs[i].T0 < evs[j].T0 })
	type chained struct {
		ev      MotionEvent
		lastT1  float64
		lastBox [4]float64
		firstCX float64
		firstCY float64
		pieces  int
	}
	var acc []chained
	for _, e := range evs {
		merged := false
		for i := range acc {
			o := &acc[i]
			dt := e.T0 - o.lastT1
			if o.ev.Kind == e.Kind && dt >= -0.1 && dt <= 0.2 && boxTouch(o.lastBox, e.Box, 0.01) {
				cx1 := e.Box[0] + e.Box[2]/2
				cy1 := e.Box[1] + e.Box[3]/2
				if math.Abs(cx1-o.firstCX) >= math.Abs(cy1-o.firstCY) {
					if cx1 > o.firstCX {
						o.ev.Sweep = "right"
					} else {
						o.ev.Sweep = "left"
					}
				} else {
					if cy1 > o.firstCY {
						o.ev.Sweep = "down"
					} else {
						o.ev.Sweep = "up"
					}
				}
				o.ev.Box = boxUnion(o.ev.Box, e.Box)
				if e.T1 > o.ev.T1 {
					o.ev.T1 = e.T1
				}
				o.lastT1 = e.T1
				o.lastBox = e.Box
				o.ev.Area = roundN(o.ev.Area+e.Area, 3)
				o.ev.rank += e.rank
				o.pieces++
				o.ev.Slide = ""
				merged = true
				break
			}
		}
		if !merged {
			acc = append(acc, chained{
				ev:      e,
				lastT1:  e.T1,
				lastBox: e.Box,
				firstCX: e.Box[0] + e.Box[2]/2,
				firstCY: e.Box[1] + e.Box[3]/2,
				pieces:  1,
			})
		}
	}
	out := make([]MotionEvent, len(acc))
	for i, c := range acc {
		if c.pieces >= 3 && c.ev.Easing == "instant" {
			c.ev.Easing = "linear"
		}
		out[i] = c.ev
	}
	return out
}

func detectSequences(evs []MotionEvent) []MotionSequence {
	used := make([]bool, len(evs))
	var seqs []MotionSequence
	for i, e := range evs {
		if used[i] {
			continue
		}
		grp := []int{i}
		eDur := e.T1 - e.T0
		for j := i + 1; j < len(evs); j++ {
			if used[j] {
				continue
			}
			f := evs[j]
			if f.Kind != e.Kind {
				continue
			}
			fDur := f.T1 - f.T0
			if math.Abs(f.Box[2]-e.Box[2]) < 0.4*math.Max(e.Box[2], f.Box[2]) &&
				math.Abs(f.Box[3]-e.Box[3]) < 0.4*math.Max(e.Box[3], f.Box[3]) &&
				math.Abs(fDur-eDur) < 0.5*math.Max(0.2, eDur) {
				grp = append(grp, j)
			}
		}
		if len(grp) < 3 {
			continue
		}
		gaps := make([]float64, len(grp)-1)
		minGap := math.Inf(1)
		var sumGap float64
		for k := 0; k+1 < len(grp); k++ {
			g := evs[grp[k+1]].T0 - evs[grp[k]].T0
			gaps[k] = g
			sumGap += g
			if g < minGap {
				minGap = g
			}
		}
		meanGap := sumGap / float64(len(gaps))
		if minGap <= 0 || meanGap <= 0 {
			continue
		}
		var vGap float64
		for _, g := range gaps {
			d := g - meanGap
			vGap += d * d
		}
		if math.Sqrt(vGap/float64(len(gaps))) > 0.4*meanGap {
			continue
		}
		durs := make([]float64, len(grp))
		for k, idx := range grp {
			used[idx] = true
			durs[k] = evs[idx].T1 - evs[idx].T0
		}
		seqs = append(seqs, MotionSequence{
			Count:    len(grp),
			Events:   grp,
			T0:       evs[grp[0]].T0,
			Interval: roundN(meanGap, 2),
			Each:     roundN(medianFloat(durs), 2),
		})
	}
	return seqs
}

// ExtractPalette extracts background colour (border majority) and dominant colours
// via deterministic furthest-point seeded k-means in RGB space.
func ExtractPalette(fr RGBFrame, k int, minShare float64) ColorPalette {
	if fr.W == 0 || fr.H == 0 || k <= 0 {
		return ColorPalette{Colours: []PaletteSwatch{}}
	}
	// Sample up to ~2400 pixels evenly.
	stepX := max(1, fr.W/60)
	stepY := max(1, fr.H/40)
	type pt struct {
		r, g, b float64
		border  bool
	}
	var pts []pt
	for y := 0; y < fr.H; y += stepY {
		isBorderY := y == 0 || y+stepY >= fr.H
		for x := 0; x < fr.W; x += stepX {
			off := (y*fr.W + x) * 3
			pts = append(pts, pt{
				r:      float64(fr.Pix[off]),
				g:      float64(fr.Pix[off+1]),
				b:      float64(fr.Pix[off+2]),
				border: isBorderY || x == 0 || x+stepX >= fr.W,
			})
		}
	}
	if len(pts) == 0 {
		return ColorPalette{Colours: []PaletteSwatch{}}
	}
	if k > len(pts) {
		k = len(pts)
	}

	// Deterministic farthest-first k-means seeding (reproducible across runs).
	centers := make([][3]float64, 0, k)
	centers = append(centers, [3]float64{pts[0].r, pts[0].g, pts[0].b})
	for len(centers) < k {
		bestIdx := -1
		bestDist := -1.0
		for i, p := range pts {
			minD := math.Inf(1)
			for _, c := range centers {
				dr, dg, db := p.r-c[0], p.g-c[1], p.b-c[2]
				d := dr*dr + dg*dg + db*db
				if d < minD {
					minD = d
				}
			}
			if minD > bestDist {
				bestDist = minD
				bestIdx = i
			}
		}
		if bestIdx < 0 || bestDist <= 1.0 {
			break
		}
		p := pts[bestIdx]
		centers = append(centers, [3]float64{p.r, p.g, p.b})
	}
	k = len(centers)
	labels := make([]int, len(pts))
	for iter := 0; iter < 15; iter++ {
		changed := false
		for i, p := range pts {
			bestC := 0
			bestD := math.Inf(1)
			for ci, c := range centers {
				dr, dg, db := p.r-c[0], p.g-c[1], p.b-c[2]
				d := dr*dr + dg*dg + db*db
				if d < bestD {
					bestD = d
					bestC = ci
				}
			}
			if labels[i] != bestC {
				labels[i] = bestC
				changed = true
			}
		}
		if !changed && iter > 0 {
			break
		}
		sums := make([][3]float64, k)
		cnts := make([]int, k)
		for i, p := range pts {
			ci := labels[i]
			sums[ci][0] += p.r
			sums[ci][1] += p.g
			sums[ci][2] += p.b
			cnts[ci]++
		}
		for ci := range centers {
			if cnts[ci] > 0 {
				inv := 1.0 / float64(cnts[ci])
				centers[ci] = [3]float64{sums[ci][0] * inv, sums[ci][1] * inv, sums[ci][2] * inv}
			}
		}
	}

	cnts := make([]int, k)
	borderCnts := make([]int, k)
	for i, p := range pts {
		ci := labels[i]
		cnts[ci]++
		if p.border {
			borderCnts[ci]++
		}
	}
	bgIdx := 0
	for ci := 1; ci < k; ci++ {
		if borderCnts[ci] > borderCnts[bgIdx] {
			bgIdx = ci
		}
	}
	hexes := make([]string, k)
	for ci, c := range centers {
		hexes[ci] = hexColor(
			byte(clampFloat(math.Round(c[0]), 0, 255)),
			byte(clampFloat(math.Round(c[1]), 0, 255)),
			byte(clampFloat(math.Round(c[2]), 0, 255)),
		)
	}
	order := make([]int, k)
	for i := range order {
		order[i] = i
	}
	sort.Slice(order, func(a, b int) bool { return cnts[order[a]] > cnts[order[b]] })
	var swatches []PaletteSwatch
	total := float64(len(pts))
	for _, ci := range order {
		share := float64(cnts[ci]) / total
		if share >= minShare {
			swatches = append(swatches, PaletteSwatch{Hex: hexes[ci], Share: roundN(share, 2)})
		}
	}
	return ColorPalette{Background: hexes[bgIdx], Colours: swatches}
}
