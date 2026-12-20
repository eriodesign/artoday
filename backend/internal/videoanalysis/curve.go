// Single-element motion curve tracking, 44-ease GSAP least-squares fitting,
// pulse detection, and reference-vs-remake curve comparison.
//
// Adapted from heygen-com/hyperframes (packages/cli/src/measure/curve.ts,
// commit 3b13ee8c), Copyright 2026 HeyGen, Inc., licensed under the Apache
// License, Version 2.0.
// Rewritten in pure Go with FFmpeg ROI decoding.
package videoanalysis

import (
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
)

const curveMaxWidth = 240

type easeSpec struct {
	name string
	fn   func(u float64) float64
}

var gsapEases = buildGSAPEases()

func buildGSAPEases() []easeSpec {
	eases := []easeSpec{
		{"none", func(u float64) float64 { return u }},
	}
	for k := 1; k <= 4; k++ {
		exp := float64(k + 1)
		factor := math.Pow(2, float64(k))
		eases = append(eases,
			easeSpec{fmt.Sprintf("power%d.in", k), func(u float64) float64 { return math.Pow(u, exp) }},
			easeSpec{fmt.Sprintf("power%d.out", k), func(u float64) float64 { return 1 - math.Pow(1-u, exp) }},
			easeSpec{fmt.Sprintf("power%d.inOut", k), func(u float64) float64 {
				if u < 0.5 {
					return factor * math.Pow(u, exp)
				}
				return 1 - math.Pow(-2*u+2, exp)/2
			}},
		)
	}
	eases = append(eases,
		easeSpec{"sine.out", func(u float64) float64 { return math.Sin(u * math.Pi / 2) }},
		easeSpec{"sine.inOut", func(u float64) float64 { return -(math.Cos(math.Pi*u) - 1) / 2 }},
		easeSpec{"expo.out", func(u float64) float64 {
			if u >= 1 {
				return 1
			}
			return 1 - math.Pow(2, -10*u)
		}},
		easeSpec{"circ.out", func(u float64) float64 { return math.Sqrt(math.Max(0, 1-(u-1)*(u-1))) }},
	)
	for i := 0; i < 26; i++ {
		s := 0.5 + float64(i)*0.1
		sCopy := s
		eases = append(eases, easeSpec{
			name: fmt.Sprintf("back.out(%.1f)", sCopy),
			fn: func(u float64) float64 {
				return 1 + (sCopy+1)*math.Pow(u-1, 3) + sCopy*math.Pow(u-1, 2)
			},
		})
	}
	for _, p := range []float64{0.2, 0.25, 0.3, 0.4, 0.5} {
		pCopy := p
		eases = append(eases, easeSpec{
			name: fmt.Sprintf("elastic.out(1,%g)", pCopy),
			fn: func(u float64) float64 {
				if u <= 0 {
					return 0
				}
				if u >= 1 {
					return 1
				}
				return math.Pow(2, -10*u)*math.Sin(((u-pCopy/4)*2*math.Pi)/pCopy) + 1
			},
		})
	}
	return eases
}

// CurveOptions configures ROI foreground segmentation.
type CurveOptions struct {
	NormalizedROI bool    // true if ROI values are in [0..1] fractions of frame size
	BG            *[3]int // optional explicit RGB background colour
	Threshold     int     // per-channel foreground delta threshold (default 24)
}

type curveRow struct {
	t   float64
	has bool
	x   float64
	y   float64
	w   float64
	h   float64
	ink float64
}

// CurveMove represents one fitted transition or returning pulse on a tracked property.
type CurveMove struct {
	Prop            string    `json:"prop"` // x | y | w | h | ink
	Pulse           bool      `json:"pulse,omitempty"`
	From            float64   `json:"from"`
	To              float64   `json:"to,omitempty"`
	Peak            float64   `json:"peak,omitempty"`
	StartSec        float64   `json:"start_s"`
	DurationSec     float64   `json:"duration_s"`
	Frames          int       `json:"frames"`
	OvershootPct    float64   `json:"overshoot_pct,omitempty"`
	AnticipationPct float64   `json:"anticipation_pct,omitempty"`
	Ease            string    `json:"ease,omitempty"`
	RMSE            float64   `json:"rmse,omitempty"`
	Next            []string  `json:"next,omitempty"`
	Curve           []float64 `json:"curve,omitempty"` // 21 normalized progress samples
	GSAP            string    `json:"gsap,omitempty"`  // ready-to-paste GSAP snippet
}

// CurveResult contains all measured moves within an ROI over a time window.
type CurveResult struct {
	Start   float64     `json:"start"`
	Seconds float64     `json:"seconds"`
	ROI     [4]int      `json:"roi"` // [x, y, w, h] in video pixels
	FPS     float64     `json:"fps"`
	BG      [3]int      `json:"bg"`
	Moves   []CurveMove `json:"moves"`
}

// CurveComparison compares a reference CurveResult against a remake CurveResult.
type CurveComparison struct {
	Prop           string   `json:"prop"`
	AtSec          float64  `json:"at_s"`
	Yours          string   `json:"yours,omitempty"`
	StartOffsetSec *float64 `json:"start_offset_s,omitempty"`
	DurationFrames string   `json:"duration_frames,omitempty"`
	Pulse          bool     `json:"pulse,omitempty"`
	Peak           string   `json:"peak,omitempty"`
	Ease           string   `json:"ease,omitempty"`
	SameFamily     *bool    `json:"same_family,omitempty"`
	OvershootPct   string   `json:"overshoot_pct,omitempty"`
	CurveRMSE      *float64 `json:"curve_rmse,omitempty"`
}

// MeasureCurve decodes an ROI window and fits GSAP easing curves to every detected move.
func MeasureCurve(ctx context.Context, path string, info VideoInfo, startSec, seconds float64, rawROI [4]float64, opts CurveOptions) (*CurveResult, error) {
	if seconds <= 0 || seconds > 30 {
		return nil, errors.New("曲线测量时间窗须在 0–30 秒之间")
	}
	if startSec < 0 || startSec >= info.Duration {
		return nil, errors.New("起始时间超出视频长度")
	}
	roi := resolvePixelROI(rawROI, info.Width, info.Height, opts.NormalizedROI)
	if roi[2] < 8 || roi[3] < 8 {
		return nil, errors.New("ROI 区域过小（至少 8×8 像素）")
	}
	thr := opts.Threshold
	if thr <= 0 {
		thr = 24
	}
	width := min(curveMaxWidth, roi[2])
	frames, outW, outH, effFPS, err := DecodeRGBFrames(ctx, path, info, DecodeOptions{
		StartSec:    startSec,
		DurationSec: seconds,
		TargetWidth: width,
		Crop:        &roi,
		MaxFrames:   MaxCurveFrames,
	})
	if err != nil {
		return nil, err
	}
	if len(frames) < 2 {
		return nil, errors.New("时间窗内解码帧数不足，请检查起始时间与时长")
	}
	return measureCurveFrames(frames, outW, outH, effFPS, startSec, seconds, roi, opts.BG, thr), nil
}

func resolvePixelROI(raw [4]float64, vw, vh int, normalized bool) [4]int {
	if normalized || (raw[2] > 0 && raw[2] <= 1.0 && raw[3] > 0 && raw[3] <= 1.0 && raw[0] >= 0 && raw[0] <= 1.0 && raw[1] >= 0 && raw[1] <= 1.0) {
		x := clampInt(int(math.Round(raw[0]*float64(vw))), 0, vw-1)
		y := clampInt(int(math.Round(raw[1]*float64(vh))), 0, vh-1)
		w := clampInt(int(math.Round(raw[2]*float64(vw))), 1, vw-x)
		h := clampInt(int(math.Round(raw[3]*float64(vh))), 1, vh-y)
		return [4]int{x, y, w, h}
	}
	x := clampInt(int(math.Round(raw[0])), 0, vw-1)
	y := clampInt(int(math.Round(raw[1])), 0, vh-1)
	w := clampInt(int(math.Round(raw[2])), 1, vw-x)
	h := clampInt(int(math.Round(raw[3])), 1, vh-y)
	return [4]int{x, y, w, h}
}

func measureCurveFrames(frames []RGBFrame, width, height int, fps, startSec, seconds float64, roi [4]int, explicitBG *[3]int, thr int) *CurveResult {
	var bg [3]int
	if explicitBG != nil {
		bg = *explicitBG
	} else {
		first := frames[0].Pix
		var br, bgr, bb []float64
		for y := 0; y < height; y++ {
			for x := 0; x < width; x++ {
				if x < 2 || y < 2 || x >= width-2 || y >= height-2 {
					off := (y*width + x) * 3
					br = append(br, float64(first[off]))
					bgr = append(bgr, float64(first[off+1]))
					bb = append(bb, float64(first[off+2]))
				}
			}
		}
		bg = [3]int{
			int(math.Round(medianFloat(br))),
			int(math.Round(medianFloat(bgr))),
			int(math.Round(medianFloat(bb))),
		}
	}

	k := float64(roi[2]) / float64(width)
	ky := float64(roi[3]) / float64(height)
	r0, g0, b0 := bg[0], bg[1], bg[2]
	rows := make([]curveRow, len(frames))
	pixCount := float64(width * height)

	for i, fr := range frames {
		var xs, ys []int
		var ink float64
		for y := 0; y < height; y++ {
			row := y * width
			for x := 0; x < width; x++ {
				off := (row + x) * 3
				d := max(absInt(int(fr.Pix[off])-r0), max(absInt(int(fr.Pix[off+1])-g0), absInt(int(fr.Pix[off+2])-b0)))
				ink += float64(d)
				if d > thr {
					xs = append(xs, x)
					ys = append(ys, y)
				}
			}
		}
		t := roundN(startSec+float64(i)/fps, 3)
		meanInk := roundN(ink/pixCount, 2)
		if len(xs) < 4 {
			rows[i] = curveRow{t: t, has: false, ink: meanInk}
			continue
		}
		sort.Ints(xs)
		sort.Ints(ys)
		q := func(v []int, p float64) float64 {
			idx := min(len(v)-1, int(math.Floor(float64(len(v))*p)))
			return float64(v[idx])
		}
		x0, x1 := q(xs, 0.01), q(xs, 0.99)
		y0, y1 := q(ys, 0.01), q(ys, 0.99)
		rows[i] = curveRow{
			t:   t,
			has: true,
			x:   roundN(float64(roi[0])+((x0+x1+1)/2.0)*k, 1),
			y:   roundN(float64(roi[1])+((y0+y1+1)/2.0)*ky, 1),
			w:   roundN((x1-x0+1)*k, 1),
			h:   roundN((y1-y0+1)*ky, 1),
			ink: meanInk,
		}
	}

	minPx := 0.02 * float64(max(roi[2], roi[3]))
	step := k
	props := []string{"x", "y", "w", "h", "ink"}
	var moves []CurveMove
	for _, prop := range props {
		if prop == "ink" {
			moves = append(moves, fitPropertyMoves(rows, prop, fps, 2.0, 0.5)...)
		} else {
			moves = append(moves, fitPropertyMoves(rows, prop, fps, minPx, step)...)
		}
	}
	sort.Slice(moves, func(i, j int) bool {
		if moves[i].StartSec != moves[j].StartSec {
			return moves[i].StartSec < moves[j].StartSec
		}
		return moves[i].Prop < moves[j].Prop
	})
	if moves == nil {
		moves = []CurveMove{}
	}
	return &CurveResult{
		Start:   roundN(startSec, 3),
		Seconds: roundN(seconds, 3),
		ROI:     roi,
		FPS:     roundN(fps, 2),
		BG:      bg,
		Moves:   moves,
	}
}

func propValue(r curveRow, prop string) (float64, bool) {
	switch prop {
	case "x":
		return r.x, r.has
	case "y":
		return r.y, r.has
	case "w":
		return r.w, true
	case "h":
		return r.h, true
	case "ink":
		return r.ink, true
	}
	return 0, false
}

func fitPropertyMoves(rows []curveRow, prop string, fps, minChange, quant float64) []CurveMove {
	var idx []int
	var v []float64
	for i, r := range rows {
		if val, ok := propValue(r, prop); ok {
			idx = append(idx, i)
			v = append(v, val)
		}
	}
	var out []CurveMove
	hold := max(3, int(math.Round(0.15*fps)))
	for i := 0; i < len(v)-1; {
		if math.Abs(v[i+1]-v[i]) <= quant {
			i++
			continue
		}
		b, still := i+1, 0
		for j := i + 1; j < len(v)-1 && still < hold; j++ {
			if math.Abs(v[j+1]-v[j]) <= quant {
				still++
			} else {
				still = 0
				b = j + 1
			}
		}
		span := v[b] - v[i]
		peak := v[i]
		for k := i; k <= b; k++ {
			if math.Abs(v[k]-v[i]) > math.Abs(peak-v[i]) {
				peak = v[k]
			}
		}
		a := i
		for a < b-2 && math.Abs(v[a+1]-v[a]) < 0.03*math.Abs(span) {
			a++
		}
		if math.Abs(span) >= minChange {
			out = append(out, fitOneMove(rows, idx, v, prop, fps, a, b))
		} else if math.Abs(peak-v[i]) >= minChange {
			out = append(out, CurveMove{
				Prop:        prop,
				Pulse:       true,
				From:        roundN(v[i], 1),
				Peak:        roundN(peak, 1),
				StartSec:    rows[idx[i]].t,
				DurationSec: roundN(float64(idx[b]-idx[i])/fps, 3),
				Frames:      idx[b] - idx[i],
			})
		}
		i = b
	}
	return out
}

func fitOneMove(rows []curveRow, idx []int, v []float64, prop string, fps float64, a, b int) CurveMove {
	v0, v1 := v[a], v[b]
	span := v1 - v0
	m := b - a + 1
	p := make([]float64, m)
	u := make([]float64, m)
	maxP, minP := p[0], p[0]
	for i := 0; i < m; i++ {
		pv := (v[a+i] - v0) / span
		p[i] = pv
		if m > 1 {
			u[i] = float64(i) / float64(m-1)
		}
		if i == 0 || pv > maxP {
			maxP = pv
		}
		if i == 0 || pv < minP {
			minP = pv
		}
	}

	type candidate struct {
		name string
		rmse float64
	}
	fits := make([]candidate, len(gsapEases))
	for ei, es := range gsapEases {
		var se float64
		for i := 0; i < m; i++ {
			d := p[i] - es.fn(u[i])
			se += d * d
		}
		fits[ei] = candidate{name: es.name, rmse: math.Sqrt(se / float64(m))}
	}
	sort.Slice(fits, func(i, j int) bool { return fits[i].rmse < fits[j].rmse })

	curve := make([]float64, 21)
	for i := 0; i < 21; i++ {
		sampleIdx := int(math.Round(float64(i) / 20.0 * float64(m-1)))
		curve[i] = roundN(p[sampleIdx], 3)
	}
	durSec := roundN(float64(idx[b]-idx[a])/fps, 3)
	easeName := fits[0].name
	var next []string
	for k := 1; k <= 2 && k < len(fits); k++ {
		next = append(next, fmt.Sprintf("%s %.3f", fits[k].name, roundN(fits[k].rmse, 3)))
	}

	gsapProp := prop
	if prop == "w" {
		gsapProp = "width"
	} else if prop == "h" {
		gsapProp = "height"
	} else if prop == "ink" {
		gsapProp = "opacity"
	}
	gsapSnippet := fmt.Sprintf(`gsap.fromTo(el, { %s: %.1f }, { %s: %.1f, duration: %.3f, ease: %q })`,
		gsapProp, roundN(v0, 1), gsapProp, roundN(v1, 1), durSec, easeName)

	return CurveMove{
		Prop:            prop,
		From:            roundN(v0, 1),
		To:              roundN(v1, 1),
		StartSec:        rows[idx[a]].t,
		DurationSec:     durSec,
		Frames:          idx[b] - idx[a],
		OvershootPct:    roundN(math.Max(0, maxP-1)*100, 1),
		AnticipationPct: roundN(math.Max(0, -minP)*100, 1),
		Ease:            easeName,
		RMSE:            roundN(fits[0].rmse, 3),
		Next:            next,
		Curve:           curve,
		GSAP:            gsapSnippet,
	}
}

var easeParenRe = regexp.MustCompile(`\(.*\)`)
var easeDigitRe = regexp.MustCompile(`\d`)

func easeFamily(name string) string {
	return easeDigitRe.ReplaceAllString(easeParenRe.ReplaceAllString(name, ""), "")
}

// CompareCurves pairs each reference move with the closest same-property move in yours.
func CompareCurves(ref, yours *CurveResult) []CurveComparison {
	if ref == nil || yours == nil {
		return nil
	}
	out := make([]CurveComparison, 0, len(ref.Moves))
	for _, m := range ref.Moves {
		rel := m.StartSec - ref.Start
		var best *CurveMove
		bestDist := math.Inf(1)
		for i := range yours.Moves {
			cand := &yours.Moves[i]
			if cand.Prop != m.Prop || cand.Pulse != m.Pulse {
				continue
			}
			d := math.Abs((cand.StartSec - yours.Start) - rel)
			if d < bestDist {
				bestDist = d
				best = cand
			}
		}
		item := CurveComparison{Prop: m.Prop, AtSec: roundN(rel, 2)}
		if best == nil {
			item.Yours = "no matching move"
			out = append(out, item)
			continue
		}
		offset := roundN((best.StartSec-yours.Start)-rel, 3)
		item.StartOffsetSec = &offset
		item.DurationFrames = fmt.Sprintf("%d → %d", m.Frames, best.Frames)
		if m.Pulse || best.Pulse {
			item.Pulse = true
			mPeak := m.To
			if m.Pulse {
				mPeak = m.Peak
			}
			bPeak := best.To
			if best.Pulse {
				bPeak = best.Peak
			}
			item.Peak = fmt.Sprintf("%.1f → %.1f", mPeak, bPeak)
			out = append(out, item)
			continue
		}
		item.Ease = fmt.Sprintf("%s → %s", m.Ease, best.Ease)
		sf := easeFamily(m.Ease) == easeFamily(best.Ease)
		item.SameFamily = &sf
		item.OvershootPct = fmt.Sprintf("%.1f → %.1f", m.OvershootPct, best.OvershootPct)
		if len(m.Curve) > 0 && len(m.Curve) == len(best.Curve) {
			var se float64
			for i := range m.Curve {
				d := m.Curve[i] - best.Curve[i]
				se += d * d
			}
			rmse := roundN(math.Sqrt(se/float64(len(m.Curve))), 3)
			item.CurveRMSE = &rmse
		}
		out = append(out, item)
	}
	return out
}
