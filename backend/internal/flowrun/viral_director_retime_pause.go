package flowrun

import (
	"context"
	"encoding/binary"
	"math"
)

type speechPause struct{ start, end float64 }

// Use only long interior pauses bracketed by audible material. Require
// every 20 ms window to be below -43 dBFS, leaving 100 ms on both sides
// for consonants. This never authorizes discarding any part of the take.
func speechPauses(pcm []byte) []speechPause {
	return interiorPauses(pcm, 35)
}

func interiorPauses(pcm []byte, windows int) []speechPause {
	const step = 320 * 4 // 16 kHz mono float32
	var pauses []speechPause
	first := 0
	for i := 0; (i+1)*step <= len(pcm); i++ {
		var energy float64
		for j := i * step; j < (i+1)*step; j += 4 {
			x := float64(math.Float32frombits(binary.LittleEndian.Uint32(pcm[j:])))
			energy += x * x
		}
		if energy < 320*5e-5 {
			continue
		}
		if first > 0 && i-first >= windows {
			pauses = append(pauses, speechPause{float64(first+5) * .02, float64(i-5) * .02})
		}
		first = i + 1
	}
	return pauses
}

// Restore the earlier action to the raw take clock. Make up the difference
// in a later pause, keeping speech at 0.8–1.30x and average speed within the
// existing spoken-tail limit. Only the measured quiet interval may approach
// 2x. Picture and sound always travel through the same contiguous intervals.
func pausePlan(cut timedCut, fps int, pivot float64, gap speechPause) []timedCut {
	hz := float64(fps)
	end := cut.start + cut.keep
	start := max(0., math.Ceil(end*hz-float64(cut.frames)*rescueRate-1e-8)/hz)
	if start >= cut.start || !(start < pivot && pivot < gap.start && gap.start < gap.end && gap.end < end) {
		return nil
	}
	times := [...]float64{start, pivot, gap.start, gap.end, end}
	var parts [4]timedCut
	left := cut.frames
	for i := 1; i < len(parts); i++ {
		rate := 1.30
		if i == 2 {
			rate = 2
		}
		d := times[i+1] - times[i]
		frames := int(math.Ceil(d*hz/rate - 1e-8))
		if frames < int(math.Ceil(.4*hz)) {
			return nil
		}
		parts[i] = timedCut{start: times[i], keep: d, frames: frames, sharedGain: true}
		left -= frames
	}
	// Avoid dragging the opening in the opposite direction. Return any
	// spare frames to the pause before accelerating a spoken phrase.
	prefix := min(left, int(math.Round(pivot*hz)))
	if prefix < fps || float64(prefix) < (pivot-.15)*hz || (pivot-start)*hz < .8*float64(prefix) {
		return nil
	}
	parts[0] = timedCut{start: start, keep: pivot - start, frames: prefix, sharedGain: true}
	parts[2].frames += left - prefix
	if float64(parts[2].frames) > parts[2].keep*hz {
		return nil
	}
	return parts[:]
}

// Require a sustained, directionally consistent event on the untrimmed
// clock and a clear improvement on the whole prefix. The final rendered
// movie must independently beat the incumbent on all normal acceptance gates.
func prefixGain(src, fit, raw []poseChange, n, fps int) float64 {
	var gain, weight float64
	run, longest := 0, 0
	for i := 0; i < n; i++ {
		w := max(0., math.Sqrt(src[i].power/float64(len(src[i].delta)))-6)
		old, next := max(0., src[i].similarity(&fit[i])), max(0., src[i].similarity(&raw[i]))
		weight += w
		gain += w * (next - old)
		if w >= 5 && next >= .4 && next-old >= .15 {
			run++
			longest = max(longest, run)
		} else {
			run = 0
		}
	}
	if longest < max(3, fps/6) || weight < 3*float64(fps) || gain < .1*weight {
		return 0
	}
	return gain / weight
}

func recoverPoseClock(ctx context.Context, source []byte, clip clipInfo, cut timedCut, fps int) []timedCut {
	end := cut.start + cut.keep
	if !clip.audio || clip.seconds > 20 || end > clip.seconds+.001 || cut.start < 1/float64(fps) ||
		cut.keep*float64(fps) <= float64(cut.frames) || len(source) != cut.frames*poseCells {
		return nil
	}
	pcm, _ := directorPCM(ctx, clip.path, []float64{end})
	bytes := 4 * int(math.Round(end*16000))
	if bytes > len(pcm) {
		return nil
	}
	pauses := speechPauses(pcm[:bytes])
	if len(pauses) < 2 {
		return nil
	}
	src, cuts := poseChanges(source, fps)
	if len(cuts) != 0 {
		return nil
	}
	fit, cuts := poseChanges(poseGrid(ctx, clip.path, cut.start, cut.keep, cut.frames), fps)
	if len(cuts) != 0 || len(fit) != len(src) {
		return nil
	}
	raw, cuts := poseChanges(poseGrid(ctx, clip.path, 0, end, int(math.Round(end*float64(fps)))), fps)
	if len(cuts) != 0 || len(raw) < len(src) {
		return nil
	}
	var best []timedCut
	var gain float64
	for i := 1; i < len(pauses); i++ {
		plan := pausePlan(cut, fps, pauses[i-1].end, pauses[i])
		if plan != nil {
			if score := prefixGain(src, fit, raw, plan[0].frames, fps); score > gain {
				best, gain = plan, score
			}
		}
	}
	return best
}
