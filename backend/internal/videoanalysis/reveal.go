// Automatic before-and-after reveal detection from already-decoded frame tracks
// and measured shot transitions (0 credits, pure Go).
package videoanalysis

import (
	"math"
)

// RevealCue identifies a likely before-and-after transformation boundary where
// the presenter switches from a plain/everyday setup into the featured glam or
// product showcase across a mid-video reveal transition.
type RevealCue struct {
	Type          string  `json:"type"`                     // "before_after"
	RevealShot    int     `json:"reveal_shot"`              // 1-based shot index where the featured reveal begins
	AtSec         float64 `json:"at_sec"`                   // timestamp of the reveal boundary in source seconds
	Transition    string  `json:"transition,omitempty"`     // "flash" | "fade_white" | "fade_black" | "dissolve" | "wipe" | "cut"
	TransitionSec float64 `json:"transition_sec,omitempty"` // measured transition duration in seconds
	Confidence    float64 `json:"confidence"`               // 0..1 structural confidence
	BorderDiff    float64 `json:"border_diff"`              // normalized 0..1 upper-backdrop MAE (lower = same room/camera)
	CenterDiff    float64 `json:"center_diff"`              // normalized 0..1 central-subject MAE (higher = strong appearance shift)
	CenterHist    float64 `json:"center_hist"`              // normalized 0..1 central-subject histogram distance
}

func normalizedRevealTransition(sh Shot) (string, float64, bool) {
	if sh.Transition != nil {
		dur := sh.Transition.Duration
		switch sh.Transition.Type {
		case "flash":
			return "flash", dur, true
		case "fade":
			if sh.Transition.Via == "white" {
				return "fade_white", dur, true
			}
			return "fade_black", dur, true
		case "dissolve", "wipe", "whip", "zoom", "spin", "blur", "glitch":
			return sh.Transition.Type, dur, true
		}
	}
	switch sh.TransitionIn {
	case "flash":
		return "flash", 0.35, true
	case "fade":
		return "fade_black", 0.5, true
	case "dissolve", "wipe", "whip", "zoom", "spin", "blur", "glitch":
		return sh.TransitionIn, 0.4, true
	default:
		return "cut", 0, false
	}
}

// revealRegionStats compares the upper room backdrop strip (unaffected by wide
// skirts or raised arms) against the central subject's pixel MAE and 16-bin
// tonal distribution shift.
func revealRegionStats(a, b GrayFrame) (topDiff, centerMAE, centerHist float64, ok bool) {
	if a.W <= 0 || a.H <= 0 || a.W != b.W || a.H != b.H || len(a.Pix) != a.W*a.H || len(b.Pix) != b.W*b.H {
		return 0, 0, 0, false
	}
	w, h := a.W, a.H
	yTop := max(2, int(math.Round(float64(h)*0.14)))
	cx0 := int(math.Round(float64(w) * 0.22))
	cx1 := int(math.Round(float64(w) * 0.78))
	cy0 := int(math.Round(float64(h) * 0.16))
	cy1 := int(math.Round(float64(h) * 0.90))

	var ha, hb [16]float64
	var tSum, cSum float64
	var tCnt, cCnt int
	for y := 0; y < h; y++ {
		row := y * w
		for x := 0; x < w; x++ {
			va, vb := a.Pix[row+x], b.Pix[row+x]
			diff := math.Abs(float64(va) - float64(vb))
			if y < yTop {
				tSum += diff
				tCnt++
			}
			if x >= cx0 && x < cx1 && y >= cy0 && y < cy1 {
				cSum += diff
				cCnt++
				ha[va>>4]++
				hb[vb>>4]++
			}
		}
	}
	if tCnt == 0 || cCnt == 0 {
		return 0, 0, 0, false
	}
	var histL1 float64
	for i := 0; i < 16; i++ {
		histL1 += math.Abs(ha[i]/float64(cCnt) - hb[i]/float64(cCnt))
	}
	return tSum / (float64(tCnt) * 255.0), cSum / (float64(cCnt) * 255.0), histL1 / 2.0, true
}

func interiorFrame(track *FrameTrack, start, end int, frac float64) int {
	n := len(track.Thumbs)
	if n == 0 {
		return -1
	}
	if start < 0 {
		start = 0
	}
	if end >= n {
		end = n - 1
	}
	if end < start {
		return start
	}
	idx := start + int(math.Round(float64(end-start)*frac))
	if idx < start {
		idx = start
	}
	if idx > end {
		idx = end
	}
	return idx
}

// DetectReveal looks for a before-and-after transformation boundary (such as a
// bare-faced/casual opening cutting or flashing into a fully styled glam reveal
// in the same room). It is deliberately conservative to avoid false positives on
// multi-angle product showcases that wear the same outfit throughout.
func DetectReveal(track *FrameTrack, shots []ShotReport, duration float64) *RevealCue {
	if track == nil || len(track.Thumbs) < 4 || len(shots) < 2 || len(shots) > 8 || duration < 4.0 {
		return nil
	}
	var best *RevealCue
	for i := 1; i < len(shots); i++ {
		prev := shots[i-1]
		cur := shots[i]
		// Reveal boundary should divide a real setup from a real reveal showcase.
		pos := cur.Start / duration
		if pos < 0.12 || pos > 0.72 || prev.Duration < 1.5 || (duration-cur.Start) < 2.0 {
			continue
		}
		trans, transSec, dramatic := normalizedRevealTransition(cur.Shot)

		beforeStart := prev.StartFrame
		beforeEnd := prev.EndFrame - 1
		if cur.Transition != nil && cur.Transition.StartFrame > beforeStart+2 && cur.Transition.StartFrame < beforeEnd {
			beforeEnd = cur.Transition.StartFrame - 1
		}
		afterStart := cur.StartFrame
		afterEnd := cur.EndFrame - 1
		if cur.Transition != nil && cur.Transition.EndFrame > afterStart && cur.Transition.EndFrame < afterEnd-2 {
			afterStart = cur.Transition.EndFrame + 1
		}

		// Sample interior pairs safely away from the transition to resist pose jitter.
		var tDiffs, cMAEs, cHists []float64
		for _, pair := range [][2]float64{{0.30, 0.25}, {0.50, 0.45}, {0.70, 0.65}} {
			fi := interiorFrame(track, beforeStart, beforeEnd, pair[0])
			fj := interiorFrame(track, afterStart, afterEnd, pair[1])
			if fi < 0 || fj < 0 || fi >= len(track.Thumbs) || fj >= len(track.Thumbs) {
				continue
			}
			td, mae, hd, ok := revealRegionStats(track.Thumbs[fi], track.Thumbs[fj])
			if ok {
				tDiffs = append(tDiffs, td)
				cMAEs = append(cMAEs, mae)
				cHists = append(cHists, hd)
			}
		}
		if len(tDiffs) == 0 {
			continue
		}
		topDiff := medianFloat(tDiffs)
		centerMAE := medianFloat(cMAEs)
		centerHist := medianFloat(cHists)
		ratio := centerMAE / math.Max(topDiff, 0.02)

		matched := false
		if dramatic {
			if len(shots) <= 4 {
				matched = topDiff <= 0.11 && centerMAE >= 0.16 && centerHist >= 0.20 && ratio >= 2.0
			} else if trans == "flash" || trans == "fade_white" || trans == "fade_black" {
				matched = topDiff <= 0.09 && centerMAE >= 0.18 && centerHist >= 0.24 && ratio >= 2.5
			}
		} else if len(shots) <= 3 {
			// Clean same-room snap cut transformation (e.g. hand-cover / beat snap).
			matched = topDiff <= 0.08 && centerMAE >= 0.18 && centerHist >= 0.25 && ratio >= 2.6
		}
		if !matched {
			continue
		}

		conf := 0.56
		if trans == "flash" || trans == "fade_white" {
			conf += 0.22
		} else if dramatic {
			conf += 0.14
		}
		if ratio >= 3.2 {
			conf += 0.10
		} else if ratio >= 2.4 {
			conf += 0.06
		}
		if centerHist >= 0.28 {
			conf += 0.07
		}
		if len(shots) == 2 {
			conf += 0.03
		}
		if conf > 0.98 {
			conf = 0.98
		}
		cue := &RevealCue{
			Type:          "before_after",
			RevealShot:    cur.Index,
			AtSec:         math.Round(cur.Start*1000) / 1000,
			Transition:    trans,
			TransitionSec: math.Round(transSec*1000) / 1000,
			Confidence:    math.Round(conf*100) / 100,
			BorderDiff:    math.Round(topDiff*1000) / 1000,
			CenterDiff:    math.Round(centerMAE*1000) / 1000,
			CenterHist:    math.Round(centerHist*1000) / 1000,
		}
		if best == nil || cue.Confidence > best.Confidence {
			best = cue
		}
	}
	return best
}
