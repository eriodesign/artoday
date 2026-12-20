// Transition span measurement, classification (12 classes), and boundary
// chaining/resolution.
//
// Adapted from JuneYaooo/rea-video (rea_video/transitions.py, commit db44e3a1),
// Copyright 2026 JuneYaooo, licensed under the Apache License, Version 2.0.
// Rewritten in pure Go using deterministic block-matching flow & similarity
// estimation without OpenCV dependencies.
package videoanalysis

import (
	"math"
)

const (
	transGridW    = 6
	transGridH    = 8
	plateauRatio  = 0.3
	minChanged    = 0.5
	spanPlateau   = 0.4
	minEffectSec  = 0.25
	touchGapSec   = 0.4
	burstGapSec   = 0.6
	burstBusyFrac = 0.35
)

var (
	gradualSeconds = []float64{0.2, 0.35, 0.6, 1.0, 1.5}
	spanSeconds    = []float64{0.1, 0.2, 0.35, 0.6, 1.0, 1.5}
	cardinalDirs   = []string{"left", "right", "up", "down"}
)

type resolvedBoundary struct {
	detail   TransitionDetail
	strength float64
}

// cropBox removes static letterbox bars / fixed banners across the video.
func cropBox(thumbs []GrayFrame, cuts, samples int) (y0, y1, x0, x1 int) {
	n := len(thumbs)
	if n == 0 {
		return 0, 0, 0, 0
	}
	h, w := thumbs[0].H, thumbs[0].W
	if n < 8 {
		return 0, h, 0, w
	}
	idxs := linspaceInts(0, n-1, min(samples, n))
	pixN := w * h
	minV := make([]byte, pixN)
	maxV := make([]byte, pixN)
	copy(minV, thumbs[idxs[0]].Pix)
	copy(maxV, thumbs[idxs[0]].Pix)
	for _, id := range idxs[1:] {
		p := thumbs[id].Pix
		for i := 0; i < pixN; i++ {
			if p[i] < minV[i] {
				minV[i] = p[i]
			}
			if p[i] > maxV[i] {
				maxV[i] = p[i]
			}
		}
	}
	rows := make([]bool, h)
	cols := make([]bool, w)
	for y := 0; y < h; y++ {
		cnt := 0
		row := y * w
		for x := 0; x < w; x++ {
			if int(maxV[row+x])-int(minV[row+x]) > 16 {
				cnt++
			}
		}
		rows[y] = float64(cnt)/float64(w) > 0.08
	}
	for x := 0; x < w; x++ {
		cnt := 0
		for y := 0; y < h; y++ {
			if int(maxV[y*w+x])-int(minV[y*w+x]) > 16 {
				cnt++
			}
		}
		cols[x] = float64(cnt)/float64(h) > 0.08
	}
	if cuts < 3 {
		mid := thumbs[n/2]
		for y := 0; y < h; y++ {
			if !rows[y] && rowStd(mid, y) >= 8.0 {
				rows[y] = true
			}
		}
		for x := 0; x < w; x++ {
			if !cols[x] && colStd(mid, x) >= 8.0 {
				cols[x] = true
			}
		}
	}
	y0, y1 = -1, -1
	for y := 0; y < h; y++ {
		if rows[y] {
			if y0 == -1 {
				y0 = y
			}
			y1 = y + 1
		}
	}
	x0, x1 = -1, -1
	for x := 0; x < w; x++ {
		if cols[x] {
			if x0 == -1 {
				x0 = x
			}
			x1 = x + 1
		}
	}
	if y0 < 0 || x0 < 0 || float64(y1-y0) < 0.15*float64(h) || float64(x1-x0) < 0.3*float64(w) || (y1-y0) < 24 || (x1-x0) < 24 {
		return 0, h, 0, w
	}
	return y0, y1, x0, x1
}

func rowStd(g GrayFrame, y int) float64 {
	var sum, sumSq float64
	row := y * g.W
	for x := 0; x < g.W; x++ {
		v := float64(g.Pix[row+x])
		sum += v
		sumSq += v * v
	}
	m := sum / float64(g.W)
	v := sumSq/float64(g.W) - m*m
	if v < 0 {
		return 0
	}
	return math.Sqrt(v)
}

func colStd(g GrayFrame, x int) float64 {
	var sum, sumSq float64
	for y := 0; y < g.H; y++ {
		v := float64(g.Pix[y*g.W+x])
		sum += v
		sumSq += v * v
	}
	m := sum / float64(g.H)
	v := sumSq/float64(g.H) - m*m
	if v < 0 {
		return 0
	}
	return math.Sqrt(v)
}

// blockDiff returns per-block mean |a - b| on a 6x8 grid taking best small shift.
func blockDiff(a, b GrayFrame, shift int) []float64 {
	w, h := a.W, a.H
	if w <= 2*shift || h <= 2*shift {
		diff := make([]float64, len(a.Pix))
		for i := range a.Pix {
			diff[i] = math.Abs(float64(a.Pix[i]) - float64(b.Pix[i]))
		}
		return resizeAreaFloat(diff, w, h, transGridW, transGridH)
	}
	shifts := [][2]int{{0, 0}, {shift, 0}, {-shift, 0}, {0, shift}, {0, -shift}}
	iw, ih := w-2*shift, h-2*shift
	var best []float64
	diff := make([]float64, iw*ih)
	for _, sh := range shifts {
		dx, dy := sh[0], sh[1]
		for y := shift; y < h-shift; y++ {
			srcY := (y - dy + h) % h
			dstRow := (y - shift) * iw
			for x := shift; x < w-shift; x++ {
				srcX := (x - dx + w) % w
				diff[dstRow+(x-shift)] = math.Abs(float64(a.Pix[y*w+x]) - float64(b.Pix[srcY*w+srcX]))
			}
		}
		cur := resizeAreaFloat(diff, iw, ih, transGridW, transGridH)
		if best == nil {
			best = cur
		} else {
			for i := range best {
				if cur[i] < best[i] {
					best[i] = cur[i]
				}
			}
		}
	}
	return best
}

// motionExplains checks whether frame b is largely a locally-warped version of a
// (pan/zoom/subject motion) via deterministic block-matching SAD flow.
func motionExplains(a, b GrayFrame) bool {
	w, h := a.W, a.H
	if w < 16 || h < 16 {
		return false
	}
	const bs = 8
	const search = 6
	var beforeSum, afterSum float64
	cnt := 0
	for by := search; by+bs <= h-search; by += bs {
		for bx := search; bx+bs <= w-search; bx += bs {
			var baseErr float64
			for y := 0; y < bs; y++ {
				row := (by + y) * w
				for x := 0; x < bs; x++ {
					baseErr += math.Abs(float64(b.Pix[row+bx+x]) - float64(a.Pix[row+bx+x]))
				}
			}
			bestErr := baseErr
			for dy := -search; dy <= search; dy += 2 {
				for dx := -search; dx <= search; dx += 2 {
					if dx == 0 && dy == 0 {
						continue
					}
					var err float64
					for y := 0; y < bs; y++ {
						rowA := (by + y) * w
						rowB := (by + y + dy) * w
						for x := 0; x < bs; x++ {
							err += math.Abs(float64(b.Pix[rowB+bx+x+dx]) - float64(a.Pix[rowA+bx+x]))
						}
						if err >= bestErr {
							break
						}
					}
					if err < bestErr {
						bestErr = err
					}
				}
			}
			beforeSum += baseErr
			afterSum += bestErr
			cnt++
		}
	}
	if cnt == 0 || beforeSum <= 1e-6 {
		return false
	}
	return afterSum < 0.45*beforeSum
}

// sameStructure tests whether a and b show the same scene under changed lighting.
func sameStructure(a, b GrayFrame) bool {
	w, h := a.W, a.H
	by := max(4, h/transGridH)
	bx := max(4, w/transGridW)
	good, total := 0, 0
	for y := 0; y+by <= h; y += by {
		for x := 0; x+bx <= w; x += bx {
			var ma, mb float64
			pn := float64(bx * by)
			for yy := y; yy < y+by; yy++ {
				row := yy * w
				for xx := x; xx < x+bx; xx++ {
					ma += float64(a.Pix[row+xx])
					mb += float64(b.Pix[row+xx])
				}
			}
			ma /= pn
			mb /= pn
			var va, vb, cov float64
			for yy := y; yy < y+by; yy++ {
				row := yy * w
				for xx := x; xx < x+bx; xx++ {
					da := float64(a.Pix[row+xx]) - ma
					db := float64(b.Pix[row+xx]) - mb
					va += da * da
					vb += db * db
					cov += da * db
				}
			}
			sa, sb := math.Sqrt(va/pn), math.Sqrt(vb/pn)
			if sa < 4 || sb < 4 {
				continue
			}
			total++
			if (cov/pn)/(sa*sb) > 0.6 {
				good++
			}
		}
	}
	return total >= 6 && float64(good)/float64(total) > 0.5
}

func progressCurve(T []GrayFrame, s, e, lo, hi int) []float64 {
	A, B := T[s], T[e]
	out := make([]float64, hi-lo+1)
	for k, m := 0, lo; m <= hi; k, m = k+1, m+1 {
		da := grayMAD(T[m], A)
		db := grayMAD(T[m], B)
		out[k] = da / (da + db + 1e-6)
	}
	return out
}

func tightSpan(u []float64, lo int) (int, int, int) {
	half := 0
	for i, v := range u {
		if v >= 0.5 {
			half = i
			break
		}
	}
	s := half
	for s > 0 && u[s-1] > 0.12 {
		s--
	}
	e := half
	for e < len(u)-1 && u[e] < 0.88 {
		e++
	}
	return lo + max(0, s-1), lo + e, lo + half
}

func findGradual(T []GrayFrame, fps float64, taken []int) [][3]int {
	n := len(T)
	small := make([][]float64, n)
	for i, t := range T {
		small[i] = resizeAreaFloat(grayToFloat(t), t.W, t.H, 12, 16)
	}
	var found [][3]int
	for _, sec := range gradualSeconds {
		L := max(4, int(math.Round(sec*fps)))
		pad := max(3, L/2)
		step := max(1, L/5)
		for s := pad; s < n-L-pad; s += step {
			e := s + L
			skip := false
			for _, b := range taken {
				if b >= s-pad && b <= e+pad {
					skip = true
					break
				}
			}
			if !skip {
				for _, f := range found {
					if s+L/2 >= f[0]-pad && s+L/2 <= f[1]+pad {
						skip = true
						break
					}
				}
			}
			if skip {
				continue
			}
			dab := floatMAD(small[s], small[e])
			if dab < 10 {
				continue
			}
			if floatMAD(small[s-pad], small[s]) > plateauRatio*dab || floatMAD(small[e+pad], small[e]) > plateauRatio*dab {
				continue
			}
			bd := blockDiff(T[s], T[e], 2)
			thr := math.Max(10.0, 0.5*medianFloat(bd))
			chgCnt := 0
			for _, v := range bd {
				if v > thr {
					chgCnt++
				}
			}
			if float64(chgCnt)/float64(len(bd)) < minChanged {
				continue
			}
			if sameStructure(T[s], T[e]) || motionExplains(T[s], T[e]) {
				continue
			}
			_, stdS := grayMeanStd(T[s])
			_, stdE := grayMeanStd(T[e])
			if math.Min(stdS, stdE) < 12.0 {
				continue
			}
			u := progressCurve(T, s, e, s-pad, e+pad)
			if maxSlice(u[:pad]) > 0.3 || minSlice(u[len(u)-pad:]) < 0.7 {
				continue
			}
			a, z, mid := tightSpan(u, s-pad)
			ra := max(0, a-max(2, (z-a)/2))
			rz := min(n-1, z+max(2, (z-a)/2))
			d2 := grayMAD(T[a], T[z])
			if grayMAD(T[ra], T[a]) > plateauRatio*d2 || grayMAD(T[rz], T[z]) > plateauRatio*d2 {
				continue
			}
			found = append(found, [3]int{a, z, mid})
		}
	}
	return found
}

func gradXY(t GrayFrame) (float64, float64) {
	if t.W < 2 || t.H < 2 {
		return 0, 0
	}
	var gx, gy float64
	for y := 0; y < t.H; y++ {
		row := y * t.W
		for x := 0; x < t.W-1; x++ {
			gx += math.Abs(float64(t.Pix[row+x+1]) - float64(t.Pix[row+x]))
		}
	}
	for y := 0; y < t.H-1; y++ {
		row := y * t.W
		next := (y + 1) * t.W
		for x := 0; x < t.W; x++ {
			gy += math.Abs(float64(t.Pix[next+x]) - float64(t.Pix[row+x]))
		}
	}
	return gx / float64(t.H*(t.W-1)), gy / float64((t.H-1)*t.W)
}

func frameDetail(t GrayFrame) float64 {
	gx, gy := gradXY(t)
	return gx + gy
}

func activeSpan(T []GrayFrame, s, e int, fps float64, lo, hi int) (int, int) {
	far := max(2, int(math.Round(0.2*fps)))
	reach := int(math.Round(1.5 * fps))
	isFlat := func(m int) bool {
		_, st := grayMeanStd(T[m])
		return st < 8.0
	}
	s0, e0 := s, e
	for s-1 > lo && s0-s < reach && isFlat(s) {
		s--
	}
	if isFlat(s) {
		s = s0
	}
	for e+1 < hi && e-e0 < reach && isFlat(e) {
		e++
	}
	if isFlat(e) {
		e = e0
	}
	s1, e1 := s, e

	var oldChg, oldDet []float64
	for m := max(lo+1, s1+1-reach); m < s1+1-far; m++ {
		oldChg = append(oldChg, grayMAD(T[m], T[m-1]))
		oldDet = append(oldDet, frameDetail(T[m]))
	}
	if len(oldChg) >= 3 {
		level := medianFloat(oldChg)
		thr := math.Max(2.5*level, level+1.0)
		soft := 0.6 * medianFloat(oldDet)
		for s-1 > lo && s1-s < reach && (grayMAD(T[s], T[s-1]) > thr || frameDetail(T[s]) < soft) {
			s--
		}
	}

	var newChg, newDet []float64
	for m := e1 + far + 1; m <= min(hi, e1+reach); m++ {
		newChg = append(newChg, grayMAD(T[m], T[m-1]))
		newDet = append(newDet, frameDetail(T[m]))
	}
	if len(newChg) >= 3 {
		level := medianFloat(newChg)
		thr := math.Max(2.5*level, level+1.0)
		soft := 0.6 * medianFloat(newDet)
		for e+1 < hi && e-e1 < reach && (grayMAD(T[e+1], T[e]) > thr || frameDetail(T[e]) < soft) {
			e++
		}
	}
	return max(lo, s), min(hi, e)
}

func measureSpan(T []GrayFrame, b int, fps float64, lo, hi int, kind string) (int, int) {
	if kind == "cut" || kind == "jump" {
		return activeSpan(T, max(0, b-1), b, fps, lo, hi)
	}
	hasBest := false
	bestS, bestE := 0, 0
	for _, sec := range spanSeconds {
		w := max(2, int(math.Round(sec*fps)))
		s := max(lo, b-w)
		e := min(hi, b+w-1)
		p := max(2, min(w, int(math.Round(0.2*fps))))
		a := max(lo, s-p)
		z := min(hi, e+p)
		if s >= e || a == s || z == e {
			break
		}
		dab := grayMAD(T[s], T[e]) + 1e-6
		ok := true
		for i := a; i < s; i++ {
			if grayMAD(T[i], T[s]) > spanPlateau*dab {
				ok = false
				break
			}
		}
		if ok {
			for i := e + 1; i <= z; i++ {
				if grayMAD(T[i], T[e]) > spanPlateau*dab {
					ok = false
					break
				}
			}
		}
		if !ok {
			continue
		}
		inner := progressCurve(T, s, e, s, e)
		k := 0
		for idx, v := range inner {
			if v >= 0.5 {
				k = idx
				break
			}
		}
		i := k
		for i > 0 && inner[i-1] > 0.12 {
			i--
		}
		j := k
		for j < len(inner)-1 && inner[j] < 0.88 {
			j++
		}
		bestS, bestE, hasBest = s+max(0, i-1), s+j, true
		if i >= 2 && j <= len(inner)-3 {
			break
		}
	}
	if hasBest {
		return bestS, bestE
	}
	return activeSpan(T, max(0, b-1), b, fps, lo, hi)
}

// composeEdge synthesizes a frame of a straight-edge wipe/push/cover/reveal transition.
func composeEdge(A, B GrayFrame, mode, dir string, d int) GrayFrame {
	w, h := A.W, A.H
	out := GrayFrame{W: w, H: h, Pix: make([]byte, w*h)}
	if d <= 0 {
		copy(out.Pix, A.Pix)
		return out
	}
	size := w
	if dir == "up" || dir == "down" {
		size = h
	}
	if d >= size {
		copy(out.Pix, B.Pix)
		return out
	}

	switch dir {
	case "left":
		for y := 0; y < h; y++ {
			row := y * w
			for x := 0; x < w; x++ {
				if x < w-d {
					ax := x
					if mode == "push" || mode == "reveal" {
						ax = x + d
					}
					out.Pix[row+x] = A.Pix[row+ax]
				} else {
					bx := x
					if mode == "push" || mode == "cover" {
						bx = x - (w - d)
					}
					out.Pix[row+x] = B.Pix[row+bx]
				}
			}
		}
	case "right":
		for y := 0; y < h; y++ {
			row := y * w
			for x := 0; x < w; x++ {
				if x < d {
					bx := x
					if mode == "push" || mode == "cover" {
						bx = w - d + x
					}
					out.Pix[row+x] = B.Pix[row+bx]
				} else {
					ax := x
					if mode == "push" || mode == "reveal" {
						ax = x - d
					}
					out.Pix[row+x] = A.Pix[row+ax]
				}
			}
		}
	case "up":
		for y := 0; y < h; y++ {
			row := y * w
			if y < h-d {
				ay := y
				if mode == "push" || mode == "reveal" {
					ay = y + d
				}
				copy(out.Pix[row:row+w], A.Pix[ay*w:(ay+1)*w])
			} else {
				by := y
				if mode == "push" || mode == "cover" {
					by = y - (h - d)
				}
				copy(out.Pix[row:row+w], B.Pix[by*w:(by+1)*w])
			}
		}
	case "down":
		for y := 0; y < h; y++ {
			row := y * w
			if y < d {
				by := y
				if mode == "push" || mode == "cover" {
					by = h - d + y
				}
				copy(out.Pix[row:row+w], B.Pix[by*w:(by+1)*w])
			} else {
				ay := y
				if mode == "push" || mode == "reveal" {
					ay = y - d
				}
				copy(out.Pix[row:row+w], A.Pix[ay*w:(ay+1)*w])
			}
		}
	}
	return out
}

type edgeFitResult struct {
	mode      string
	direction string
	resid     float64
	pos       []float64
}

func fitEdge(A, B GrayFrame, mids []GrayFrame) *edgeFitResult {
	dab := grayMAD(A, B) + 1e-6
	var best *edgeFitResult
	modes := []string{"wipe", "push", "cover", "reveal"}
	for _, dir := range cardinalDirs {
		size := A.W
		if dir == "up" || dir == "down" {
			size = A.H
		}
		steps := linspaceInts(0, size, min(size+1, 25))
		for _, mode := range modes {
			synth := make([]GrayFrame, len(steps))
			for si, d := range steps {
				synth[si] = composeEdge(A, B, mode, dir, d)
			}
			res := make([]float64, len(mids))
			pos := make([]float64, len(mids))
			for mi, M := range mids {
				bestK := 0
				bestErr := math.Inf(1)
				for si, P := range synth {
					err := grayMAD(M, P)
					if err < bestErr {
						bestErr = err
						bestK = si
					}
				}
				res[mi] = bestErr / dab
				pos[mi] = float64(steps[bestK]) / float64(size)
			}
			r := medianFloat(res)
			factor := 1.0
			if best != nil && best.mode == "wipe" && mode != "wipe" {
				factor = 0.8
			}
			if best == nil || r < best.resid*factor {
				best = &edgeFitResult{mode: mode, direction: dir, resid: r, pos: pos}
			}
		}
	}
	if best == nil || best.resid > 0.38 {
		return nil
	}
	if len(best.pos) >= 3 {
		idx := make([]float64, len(best.pos))
		for i := range idx {
			idx[i] = float64(i)
		}
		if corrcoef(best.pos, idx) < 0.8 || best.pos[len(best.pos)-1]-best.pos[0] < 0.3 {
			return nil
		}
	}
	return best
}

func fitBlend(A, B GrayFrame, mids []GrayFrame) (float64, bool) {
	pixN := len(A.Pix)
	if pixN == 0 || len(mids) == 0 {
		return 1.0, false
	}
	D := make([]float64, pixN)
	var denom, absD float64
	for i := 0; i < pixN; i++ {
		d := float64(B.Pix[i]) - float64(A.Pix[i])
		D[i] = d
		denom += d * d
		absD += math.Abs(d)
	}
	denom += 1e-6
	scale := absD/float64(pixN) + 1e-6
	res := make([]float64, len(mids))
	alphas := make([]float64, len(mids))
	for mi, M := range mids {
		var num float64
		for i := 0; i < pixN; i++ {
			num += (float64(M.Pix[i]) - float64(A.Pix[i])) * D[i]
		}
		alpha := num / denom
		alphas[mi] = alpha
		var errSum float64
		for i := 0; i < pixN; i++ {
			errSum += math.Abs(float64(M.Pix[i]) - (float64(A.Pix[i]) + alpha*D[i]))
		}
		res[mi] = (errSum / float64(pixN)) / scale
	}
	rising := true
	if len(alphas) >= 3 {
		idx := make([]float64, len(alphas))
		for i := range idx {
			idx[i] = float64(i)
		}
		rising = corrcoef(alphas, idx) > 0.85 && alphas[0] < 0.6 && alphas[len(alphas)-1] > 0.4
	}
	return medianFloat(res), rising
}

type regionFitResult struct {
	direction string
	pure      float64
}

func fitRegion(A, B GrayFrame, mids []GrayFrame) *regionFitResult {
	if len(mids) < 2 {
		return nil
	}
	dab := blockDiff(A, B, 2)
	thr := math.Max(10.0, 0.5*medianFloat(dab))
	sig := make([]bool, len(dab))
	sigCnt := 0
	for i, v := range dab {
		if v > thr {
			sig[i] = true
			sigCnt++
		}
	}
	if float64(sigCnt)/float64(len(dab)) < 0.4 {
		return nil
	}
	pure := make([]float64, len(mids))
	share := make([]float64, len(mids))
	newMat := make([][]bool, len(mids))
	for mi, M := range mids {
		da := blockDiff(M, A, 2)
		db := blockDiff(M, B, 2)
		nm := make([]bool, len(dab))
		pCnt, nCnt := 0, 0
		for i := range dab {
			isNew := db[i] < da[i]
			nm[i] = isNew
			if !sig[i] {
				continue
			}
			if math.Min(da[i], db[i]) < 0.4*dab[i] {
				pCnt++
			}
			if isNew {
				nCnt++
			}
		}
		pure[mi] = float64(pCnt) / float64(sigCnt)
		share[mi] = float64(nCnt) / float64(sigCnt)
		newMat[mi] = nm
	}
	var central []float64
	for mi := range pure {
		if share[mi] > 0.2 && share[mi] < 0.8 {
			central = append(central, pure[mi])
		}
	}
	if len(central) == 0 {
		central = pure
	}
	if minSlice(central) < 0.6 || percentileFloat(pure, 20) < 0.7 || share[len(share)-1]-share[0] < 0.3 {
		return nil
	}
	flipCnt := 0
	for i := range dab {
		if !sig[i] {
			continue
		}
		for mi := 1; mi < len(newMat); mi++ {
			if newMat[mi-1][i] && !newMat[mi][i] {
				flipCnt++
				break
			}
		}
	}
	if float64(flipCnt)/float64(sigCnt) > 0.2 {
		return nil
	}
	whenSig := make([]float64, 0, sigCnt)
	xsSig := make([]float64, 0, sigCnt)
	ysSig := make([]float64, 0, sigCnt)
	radSig := make([]float64, 0, sigCnt)
	for gy := 0; gy < transGridH; gy++ {
		for gx := 0; gx < transGridW; gx++ {
			idx := gy*transGridW + gx
			if !sig[idx] {
				continue
			}
			first := float64(len(mids))
			for mi := range mids {
				if newMat[mi][idx] {
					first = float64(mi)
					break
				}
			}
			whenSig = append(whenSig, first)
			xsSig = append(xsSig, float64(gx))
			ysSig = append(ysSig, float64(gy))
			rx := (float64(gx) - float64(transGridW-1)/2.0) / float64(transGridW)
			ry := (float64(gy) - float64(transGridH-1)/2.0) / float64(transGridH)
			radSig = append(radSig, math.Hypot(rx, ry))
		}
	}
	cx := corrcoef(whenSig, xsSig)
	cy := corrcoef(whenSig, ysSig)
	cr := corrcoef(whenSig, radSig)
	dir := ""
	if math.Max(math.Abs(cr), math.Max(math.Abs(cx), math.Abs(cy))) >= 0.55 {
		if math.Abs(cr) >= math.Max(math.Abs(cx), math.Abs(cy)) {
			if cr > 0 {
				dir = "center_out"
			} else {
				dir = "edges_in"
			}
		} else if math.Min(math.Abs(cx), math.Abs(cy)) >= 0.45 {
			dir = "diagonal"
		} else if math.Abs(cx) > math.Abs(cy) {
			if cx > 0 {
				dir = "right"
			} else {
				dir = "left"
			}
		} else {
			if cy > 0 {
				dir = "down"
			} else {
				dir = "up"
			}
		}
	}
	return &regionFitResult{direction: dir, pure: medianFloat(pure)}
}

// estimateSimilarity estimates (logScale, rotDeg, dxFrac, dyFrac) between two
// frames using sparse patch block-matching + Procrustes similarity fit.
func estimateSimilarity(a, b GrayFrame) (logScale, rotDeg, dxFrac, dyFrac float64, ok bool) {
	w, h := a.W, a.H
	if w < 24 || h < 24 {
		return 0, 0, 0, 0, false
	}
	const ps = 7
	const half = ps / 2
	const search = 8
	type corrPt struct{ x0, y0, x1, y1 float64 }
	var pts []corrPt

	stepX := max(8, (w-2*(search+half))/5)
	stepY := max(8, (h-2*(search+half))/5)
	for cy := search + half; cy < h-search-half; cy += stepY {
		for cx := search + half; cx < w-search-half; cx += stepX {
			// Skip flat patches.
			var sum, sumSq float64
			for dy := -half; dy <= half; dy++ {
				row := (cy + dy) * w
				for dx := -half; dx <= half; dx++ {
					v := float64(a.Pix[row+cx+dx])
					sum += v
					sumSq += v * v
				}
			}
			pn := float64(ps * ps)
			if sumSq/pn-(sum/pn)*(sum/pn) < 36.0 {
				continue
			}
			bestErr := math.Inf(1)
			bestDX, bestDY := 0, 0
			for oy := -search; oy <= search; oy++ {
				for ox := -search; ox <= search; ox++ {
					var err float64
					for dy := -half; dy <= half; dy++ {
						rowA := (cy + dy) * w
						rowB := (cy + dy + oy) * w
						for dx := -half; dx <= half; dx++ {
							err += math.Abs(float64(a.Pix[rowA+cx+dx]) - float64(b.Pix[rowB+cx+dx+ox]))
						}
						if err >= bestErr {
							break
						}
					}
					if err < bestErr {
						bestErr = err
						bestDX, bestDY = ox, oy
					}
				}
			}
			if bestErr/pn < 28.0 {
				pts = append(pts, corrPt{float64(cx), float64(cy), float64(cx + bestDX), float64(cy + bestDY)})
			}
		}
	}
	if len(pts) < 6 {
		return 0, 0, 0, 0, false
	}
	// Fit 2D similarity: [u, v] = [c*x - s*y + tx, s*x + c*y + ty].
	var mx0, my0, mx1, my1 float64
	for _, p := range pts {
		mx0 += p.x0
		my0 += p.y0
		mx1 += p.x1
		my1 += p.y1
	}
	fn := float64(len(pts))
	mx0, my0, mx1, my1 = mx0/fn, my0/fn, mx1/fn, my1/fn
	var denom, cNum, sNum float64
	for _, p := range pts {
		x0, y0 := p.x0-mx0, p.y0-my0
		x1, y1 := p.x1-mx1, p.y1-my1
		denom += x0*x0 + y0*y0
		cNum += x0*x1 + y0*y1
		sNum += x0*y1 - y0*x1
	}
	if denom < 1e-6 {
		return 0, 0, 0, 0, false
	}
	c := cNum / denom
	s := sNum / denom
	tx := mx1 - (c*mx0 - s*my0)
	ty := my1 - (s*mx0 + c*my0)

	// Verify inlier fraction.
	inliers := 0
	for _, p := range pts {
		px := c*p.x0 - s*p.y0 + tx
		py := s*p.x0 + c*p.y0 + ty
		if math.Hypot(px-p.x1, py-p.y1) <= 2.5 {
			inliers++
		}
	}
	if float64(inliers)/fn < 0.5 {
		return 0, 0, 0, 0, false
	}
	scale := math.Hypot(c, s)
	if scale < 0.25 || scale > 4.0 {
		return 0, 0, 0, 0, false
	}
	cx := float64(w) / 2.0
	cy := float64(h) / 2.0
	movedX := c*cx - s*cy + tx
	movedY := s*cx + c*cy + ty
	return math.Log(scale + 1e-9), math.Atan2(s, c) * 180.0 / math.Pi, (movedX - cx) / float64(w), (movedY - cy) / float64(h), true
}

type motionSpanFeatures struct {
	rx, ry   float64
	zoom     float64
	rot      float64
	turn     float64
	path     float64
	net      float64
	heading  string
	tracked  int
	back     int
	jumps    int
	softBoth bool
}

func measureSpanMotion(T []GrayFrame, s, e int) motionSpanFeatures {
	n := len(T)
	var outGX, outGY []float64
	for i := max(0, s-6); i < s; i++ {
		gx, gy := gradXY(T[i])
		outGX = append(outGX, gx)
		outGY = append(outGY, gy)
	}
	for i := e + 1; i < min(n, e+7); i++ {
		gx, gy := gradXY(T[i])
		outGX = append(outGX, gx)
		outGY = append(outGY, gy)
	}
	if len(outGX) == 0 {
		for _, idx := range []int{s, e} {
			gx, gy := gradXY(T[idx])
			outGX = append(outGX, gx)
			outGY = append(outGY, gy)
		}
	}
	gx0 := medianFloat(outGX) + 1e-6
	gy0 := medianFloat(outGY) + 1e-6

	var inside []int
	for i := s + 1; i < e; i++ {
		inside = append(inside, i)
	}
	if len(inside) == 0 {
		inside = []int{s}
	}
	minGX, minGY := math.Inf(1), math.Inf(1)
	for _, i := range inside {
		gx, gy := gradXY(T[i])
		if gx < minGX {
			minGX = gx
		}
		if gy < minGY {
			minGY = gy
		}
	}
	f := motionSpanFeatures{
		rx: minGX / gx0,
		ry: minGY / gy0,
	}
	var netX, netY float64
	for i := max(0, s-1); i < min(n-1, e+1); i++ {
		ls, rot, dx, dy, ok := estimateSimilarity(T[i], T[i+1])
		if !ok {
			continue
		}
		f.tracked++
		f.zoom += math.Abs(ls)
		f.rot += math.Abs(rot)
		f.turn += rot
		f.path += math.Hypot(dx, dy)
		netX += dx
		netY += dy
	}
	f.net = math.Hypot(netX, netY)
	if math.Abs(netX) > math.Abs(netY) {
		if netX < 0 {
			f.heading = "left"
		} else {
			f.heading = "right"
		}
	} else {
		if netY < 0 {
			f.heading = "up"
		} else {
			f.heading = "down"
		}
	}
	prog := progressCurve(T, s, e, s, e)
	for i := 1; i < len(prog); i++ {
		if prog[i]-prog[i-1] < -0.25 {
			f.back++
		}
	}
	whole := grayMAD(T[s], T[e]) + 1e-6
	for m := s + 1; m <= e; m++ {
		if grayMAD(T[m], T[m-1]) > 0.5*whole {
			f.jumps++
		}
	}
	half := max(1, len(inside)/2)
	base := gx0 + gy0
	minFirst := math.Inf(1)
	for _, i := range inside[:half] {
		if d := frameDetail(T[i]); d < minFirst {
			minFirst = d
		}
	}
	second := inside[half:]
	if len(second) == 0 {
		second = inside[len(inside)-1:]
	}
	minSecond := math.Inf(1)
	for _, i := range second {
		if d := frameDetail(T[i]); d < minSecond {
			minSecond = d
		}
	}
	f.softBoth = minFirst < 0.6*base && minSecond < 0.6*base
	return f
}

func classifyMoving(f motionSpanFeatures) *TransitionDetail {
	calm := f.path < 0.3 && f.zoom < 0.3 && f.rot < 20
	if (f.back >= 2 || (f.back >= 1 && f.jumps >= 2)) && calm {
		return &TransitionDetail{Type: "glitch"}
	}
	if f.rot >= 25 && math.Abs(f.turn) >= 0.7*f.rot {
		return &TransitionDetail{Type: "spin"}
	}
	if f.zoom >= 0.5 {
		return &TransitionDetail{Type: "zoom"}
	}
	if f.net >= 0.3 && f.path < 1.5*f.net && math.Min(f.rx, f.ry) < 0.7 {
		return &TransitionDetail{Type: "whip", Direction: f.heading}
	}
	if f.path >= 0.4 && f.path > 3*f.net && f.tracked >= 3 {
		return &TransitionDetail{Type: "shake"}
	}
	return nil
}

// Walking away from a phone can reveal the background block by block, just
// like a wipe. A sustained change of scale with continuous texture and motion
// is a camera move within the shot. Keep actual cuts and short zoom effects.
func continuousPullback(f motionSpanFeatures, frames int, fps float64) bool {
	return float64(frames) >= fps && f.tracked*3 >= frames*2 &&
		f.jumps == 0 && f.back == 0 && !f.softBoth && math.Min(f.rx, f.ry) >= 0.5
}

func classifyTransition(T []GrayFrame, s, e int, fps float64, foundAs string) TransitionDetail {
	if e-s-1 < 2 {
		if foundAs == "gradual" {
			return TransitionDetail{Type: "cut"}
		}
		return TransitionDetail{Type: foundAs}
	}
	A, B := T[s], T[e]
	pick := linspaceInts(s+1, e-1, min(9, e-s-1))
	mids := make([]GrayFrame, len(pick))
	for i, idx := range pick {
		mids[i] = T[idx]
	}
	var flatMeans []float64
	var ramp []GrayFrame
	peakMean := 0.0
	for _, M := range mids {
		mean, st := grayMeanStd(M)
		if mean > peakMean {
			peakMean = mean
		}
		if st < 8.0 {
			flatMeans = append(flatMeans, mean)
		} else if st >= 12.0 {
			ramp = append(ramp, M)
		}
	}
	level := 128.0
	if len(flatMeans) > 0 {
		var sum float64
		for _, v := range flatMeans {
			sum += v
		}
		level = sum / float64(len(flatMeans))
	}
	meanA, stdA := grayMeanStd(A)
	meanB, stdB := grayMeanStd(B)
	via := "black"
	if level > 210 {
		via = "white"
	}
	if len(flatMeans) > 0 && (level < 45 || level > 210) && stdA > 12 && stdB > 12 {
		kept := 0
		for _, M := range ramp {
			if sameStructure(M, A) || sameStructure(M, B) {
				kept++
			}
		}
		if len(ramp) == 0 || float64(kept) >= 0.5*float64(len(ramp)) || foundAs == "fade" {
			return TransitionDetail{Type: "fade", Via: via}
		}
	} else if foundAs == "fade" {
		return TransitionDetail{Type: "fade", Via: via}
	}
	if float64(e-s) >= 0.15*fps && peakMean > 170 && peakMean > math.Max(meanA, meanB)+50 {
		return TransitionDetail{Type: "flash"}
	}
	if (foundAs == "cut" || foundAs == "jump" || foundAs == "burst") && float64(e-s) < minEffectSec*fps {
		if foundAs == "burst" {
			return TransitionDetail{Type: "cut"}
		}
		return TransitionDetail{Type: foundAs}
	}
	edge := fitEdge(A, B, mids)
	resid, rising := fitBlend(A, B, mids)
	edged := func() TransitionDetail {
		if edge.mode == "wipe" {
			return TransitionDetail{Type: "wipe", Direction: edge.direction}
		}
		return TransitionDetail{Type: "slide", Mode: edge.mode, Direction: edge.direction}
	}
	region := fitRegion(A, B, mids)
	iris := region != nil && (region.direction == "center_out" || region.direction == "edges_in")
	if iris && !(edge != nil && edge.resid < 0.1) {
		return TransitionDetail{Type: "wipe", Direction: region.direction}
	}
	if edge != nil && edge.resid < 0.25 && edge.resid < 0.6*resid {
		return edged()
	}
	f := measureSpanMotion(T, s, e)
	if m := classifyMoving(f); m != nil {
		if foundAs == "wipe" && m.Type == "zoom" && continuousPullback(f, e-s, fps) {
			return TransitionDetail{}
		}
		return *m
	}
	if math.Max(f.rx, f.ry) < 0.5 && f.softBoth {
		return TransitionDetail{Type: "blur"}
	}
	if region != nil {
		if edge != nil && edge.resid < 0.8*resid && region.direction == "" {
			return edged()
		}
		return TransitionDetail{Type: "wipe", Direction: region.direction}
	}
	if resid < 0.25 && rising && (edge == nil || resid <= edge.resid) {
		return TransitionDetail{Type: "dissolve"}
	}
	if edge != nil && edge.resid < 0.8*resid {
		return edged()
	}
	if f.back >= 1 && f.path < 0.3 && f.zoom < 0.3 {
		return TransitionDetail{Type: "glitch"}
	}
	if len(flatMeans) > 0 || (math.Min(f.rx, f.ry) < 0.35 && f.softBoth) {
		return TransitionDetail{Type: "blur"}
	}
	switch foundAs {
	case "cut", "jump", "dissolve", "wipe":
		return TransitionDetail{Type: foundAs}
	case "burst":
		return TransitionDetail{Type: "cut"}
	default:
		return TransitionDetail{Type: "effect"}
	}
}

func isReplacingType(t string) bool {
	switch t {
	case "fade", "flash", "dissolve", "wipe", "slide":
		return true
	}
	return false
}

func isSpecificType(t string) bool {
	if isReplacingType(t) {
		return true
	}
	switch t {
	case "whip", "zoom", "spin", "blur", "glitch", "shake":
		return true
	}
	return false
}

func isOneMove(T []GrayFrame, s, e int) bool {
	picks := linspaceInts(s, e, min(8, e-s+1))
	for i := 0; i+1 < len(picks); i++ {
		a, b := picks[i], picks[i+1]
		if grayMAD(T[a], T[b]) >= 1.5 && !motionExplains(T[a], T[b]) {
			return false
		}
	}
	return true
}

func burstLink(T []GrayFrame, fps float64, first, prev, b int) bool {
	if b-prev == 1 {
		return true
	}
	if b-prev < 2 || float64(b-prev) > burstGapSec*fps {
		return false
	}
	whole := grayMAD(T[max(0, first-1)], T[b]) + 1e-6
	minStep := math.Inf(1)
	for m := prev + 1; m < b; m++ {
		if d := grayMAD(T[m], T[m-1]); d < minStep {
			minStep = d
		}
	}
	return minStep > burstBusyFrac*whole
}

func resolveTransitions(T []GrayFrame, fps float64, bounds map[int]boundaryInfo, spans map[int][2]int) map[int]resolvedBoundary {
	n := len(T)
	order := sortedKeys(bounds)
	type item struct {
		b        int
		kind     string
		strength float64
		s, e     int
		gradual  bool
		link     string
	}
	items := make([]item, 0, len(order))
	for i, b := range order {
		bi := bounds[b]
		lo := 0
		if i > 0 {
			lo = order[i-1]
		}
		hi := n - 1
		if i+1 < len(order) {
			hi = order[i+1] - 1
		}
		var s, e int
		if bi.kind == "cut" || bi.kind == "jump" {
			near := touchGapSec * fps
			farLo := 0
			for _, o := range order[:i] {
				if float64(b-o) > near && o > farLo {
					farLo = o
				}
			}
			farHi := n
			for _, o := range order[i+1:] {
				if float64(o-b) > near && o < farHi {
					farHi = o
				}
			}
			s, e = activeSpan(T, max(0, b-1), b, fps, farLo, farHi-1)
		} else if sp, ok := spans[b]; ok {
			s, e = sp[0], sp[1]
		} else {
			s, e = measureSpan(T, b, fps, lo, hi, bi.kind)
		}
		_, isGrad := spans[b]
		items = append(items, item{
			b: b, kind: bi.kind, strength: bi.strength,
			s: clampInt(s, 0, n-1), e: clampInt(e, 0, n-1), gradual: isGrad,
		})
	}

	var chains [][]item
	for _, it := range items {
		if len(chains) > 0 {
			c := chains[len(chains)-1]
			p := c[len(c)-1]
			cuts := (p.kind == "cut" || p.kind == "jump") && (it.kind == "cut" || it.kind == "jump")
			burst := cuts && burstLink(T, fps, c[0].b, p.b, it.b)
			touching := it.s <= p.e+1 && (p.e-p.s > 1 || it.e-it.s > 1) && float64(it.b-p.b) <= touchGapSec*fps
			flat := false
			if !touching && it.s > p.e && float64(it.s-p.e) <= 2.5*fps {
				allFlat := true
				for k := p.e; k <= it.s; k++ {
					_, st := grayMeanStd(T[k])
					if st >= 8.0 {
						allFlat = false
						break
					}
				}
				if allFlat {
					_, stL := grayMeanStd(T[max(0, p.b-1)])
					_, stR := grayMeanStd(T[min(n-1, it.b)])
					flat = stL >= 8.0 || stR >= 8.0
				}
			}
			if burst || touching || flat {
				if flat {
					it.link = "flat"
				} else if burst {
					it.link = "burst"
				} else {
					it.link = "touching"
				}
				chains[len(chains)-1] = append(c, it)
				continue
			}
		}
		chains = append(chains, []item{it})
	}

	out := make(map[int]resolvedBoundary, len(items))
	emit := func(b int, d TransitionDetail, s, e int, strength float64) {
		d.StartFrame = min(s, max(0, b-1))
		d.EndFrame = max(e, b)
		out[b] = resolvedBoundary{detail: d, strength: strength}
	}
	takeover := func(d TransitionDetail, s, e, b int) int {
		if e-s <= 2 {
			return b
		}
		if d.Type == "fade" {
			lastFlat := -1
			for k := s; k <= e; k++ {
				_, st := grayMeanStd(T[k])
				if st < 8.0 {
					lastFlat = k
				}
			}
			if lastFlat >= 0 {
				return min(e, lastFlat+1)
			}
			return b
		}
		prog := progressCurve(T, s, e, s, e)
		half := 0
		for i, v := range prog {
			if v >= 0.5 {
				half = i
				break
			}
		}
		return min(max(s+half, s+1), e)
	}

	for ci, c := range chains {
		lo := 0
		if ci > 0 {
			lo = chains[ci-1][len(chains[ci-1])-1].b
		}
		hi := n - 1
		if ci+1 < len(chains) {
			hi = chains[ci+1][0].b - 1
		}
		if len(c) > 1 {
			s := c[0].s
			e := c[0].e
			hasBurst, throughFlat, ramps := false, false, false
			maxStr := 0.0
			for _, x := range c {
				if x.e > e {
					e = x.e
				}
				if x.link == "burst" {
					hasBurst = true
				}
				if x.link == "flat" || x.kind == "fade" {
					throughFlat = true
				}
				if x.kind != "cut" && x.kind != "jump" {
					ramps = true
				}
				if x.strength > maxStr {
					maxStr = x.strength
				}
			}
			if hasBurst {
				s, e = activeSpan(T, min(s, max(0, c[0].b-1)), max(e, c[len(c)-1].b), fps, lo, hi)
			}
			s, e = max(s, lo), min(e, hi)
			foundAs := "burst"
			if throughFlat {
				foundAs = "fade"
			} else if ramps {
				foundAs = "gradual"
			}
			d := classifyTransition(T, s, e, fps, foundAs)
			if !isReplacingType(d.Type) && d.Type != "glitch" {
				whole := grayMAD(T[s], T[e]) + 1e-6
				hardSwitches := 0
				for m := s + 1; m <= e; m++ {
					if grayMAD(T[m], T[m-1]) > 0.5*whole {
						hardSwitches++
					}
				}
				if hardSwitches >= 2 {
					d = TransitionDetail{Type: "cut"}
				}
			}
			if isSpecificType(d.Type) {
				b := takeover(d, s, e, c[len(c)-1].b)
				emit(b, d, s, e, maxStr)
				continue
			}
		}
		for k, x := range c {
			xLo := lo
			if k > 0 {
				xLo = c[k-1].b
			}
			xHi := hi
			if k+1 < len(c) {
				xHi = c[k+1].b - 1
			}
			d := classifyTransition(T, x.s, x.e, fps, x.kind)
			if d.Type == "" {
				continue
			}
			if x.gradual && (!isReplacingType(d.Type) || ((d.Type == "wipe" || d.Type == "dissolve") && isOneMove(T, x.s, x.e))) {
				continue
			}
			xs := min(max(x.s, xLo), max(0, x.b-1))
			xe := max(min(x.e, xHi), x.b)
			if !isSpecificType(d.Type) && (x.kind == "cut" || x.kind == "jump") && xe-xs > 1 {
				xs, xe = max(0, x.b-1), x.b
			}
			emit(x.b, d, xs, xe, x.strength)
		}
	}
	return out
}

func minSlice(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	m := xs[0]
	for _, v := range xs[1:] {
		if v < m {
			m = v
		}
	}
	return m
}
