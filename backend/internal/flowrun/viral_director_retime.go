package flowrun

import (
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"os/exec"
	"strconv"
	"time"
)

// A change of pose can have several motion peaks. Compare the direction of
// the silhouette change on three time scales, including the approach and
// release, rather than matching the single largest frame difference.
// These are photometric cues, not a skeleton, face match or action label.
const poseCells = 4 * 7

type poseChange struct {
	delta [3 * poseCells]float64
	power float64
}

func (a *poseChange) similarity(b *poseChange) float64 {
	var dot float64
	for i, x := range a.delta {
		dot += x * b.delta[i]
	}
	return 2 * dot / (a.power + b.power + 1)
}

// Resample on the delivery clock, including an existing fitGeneratedCut
// speed change. Input is a verified local file and output is bounded to
// 28 bytes per frame. Do not pad missing evidence.
func poseGrid(ctx context.Context, path string, start, keep float64, frames int) []byte {
	if !(start >= 0 && keep > 0 && keep <= 121) || frames <= 0 || frames > 121*60 {
		return nil
	}
	args := append([]string{"-nostdin", "-v", "error", "-filter_threads", "1", "-threads", "2"}, localMedia(path)...)
	args = append(args, "-ss", fmt.Sprintf("%.7f", start), "-t", fmt.Sprintf("%.7f", keep), "-i", path,
		"-map", "0:v:0", "-an", "-frames:v", strconv.Itoa(frames), "-vf",
		fmt.Sprintf("fps=%.9f:start_time=0,scale=4:7:flags=area,format=gray", float64(frames)/keep),
		"-f", "rawvideo", "-")
	raw, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil || len(raw) != frames*poseCells {
		return nil
	}
	return raw
}

// Exclude abrupt internal cuts from the motion estimate. Never slide a cut
// by retiming through it; the cut matcher owns those edits.
func poseChanges(grid []byte, fps int) ([]poseChange, []int) {
	n := len(grid) / poseCells
	events := make([]poseChange, n)
	diffs := make([]float64, n)
	for i := poseCells; i < len(grid); i++ {
		diffs[i/poseCells] += math.Abs(float64(grid[i])-float64(grid[i-poseCells])) / poseCells
	}
	r := int(math.Round(.4 * float64(fps)))
	var cuts []int
	until := 0
	for i := range events {
		if i > 1 && i+1 < n && diffs[i] > 10 && diffs[i] > 2*(diffs[i-1]+diffs[i+1]+1) {
			cuts = append(cuts, i)
			until = i + r
			clear(events[max(0, i-r):i])
			continue
		}
		if i < r || i < until || i+r >= n {
			continue
		}
		e := &events[i]
		for k, seconds := range [...]float64{.12, .25, .4} {
			lag := int(math.Round(seconds * float64(fps)))
			v := e.delta[k*poseCells : (k+1)*poseCells]
			var mean float64
			for p := range v {
				v[p] = float64(grid[(i+lag)*poseCells+p]) - float64(grid[(i-lag)*poseCells+p])
				mean += v[p] / poseCells
			}
			// Suppress uniform flashes. Weight the central foreground more
			// than the edge of the room, logo and lower third.
			for p := range v {
				v[p] -= mean
				if p/4 >= 1 && p/4 <= 4 && (p%4 == 1 || p%4 == 2) {
					v[p] *= 2
				}
				e.power += v[p] * v[p]
			}
		}
	}
	return events, cuts
}

// Constrain both the additional speed change and the final rate after
// fitting spoken take lengths. Preserve at least half a second on each side.
func safePoseSplit(cut timedCut, fps, pivot, offset int) bool {
	j := pivot + offset
	if min(j, pivot, cut.frames-j, cut.frames-pivot) < fps/2 {
		return false
	}
	first, last := float64(j)/float64(pivot), float64(cut.frames-j)/float64(cut.frames-pivot)
	base := cut.keep * float64(fps) / float64(cut.frames)
	return min(first, last) >= .8 && max(first, last) <= 1.25 &&
		min(first, last)*base >= .8 && max(first, last)*base <= 1.30
}

// Use one interior speed change per take. Require a pronounced common
// event, and agreement on neighboring frames, before moving anything.
func poseAnchor(a, b []poseChange, cut timedCut, fps int) (int, int) {
	radius := int(math.Round(.8 * float64(fps)))
	window := max(1, fps/10)
	best, pivot, offset := 0., 0, 0
	for i := fps / 2; i < len(a)-fps/2; i++ {
		base := a[i].similarity(&b[i])
		for j := max(fps/2, i-radius); j <= min(len(b)-fps/2, i+radius); j++ {
			if (j-i >= -1 && j-i <= 1) || !safePoseSplit(cut, fps, i, j-i) {
				continue
			}
			sim := a[i].similarity(&b[j])
			if sim < .6 || sim-base < .12 {
				continue
			}
			quality := sim * math.Sqrt(min(a[i].power, b[j].power)/float64(len(a[i].delta)))
			if quality < 10 || quality <= best {
				continue
			}
			var evidence, gain float64
			for k := -window; k <= window; k++ {
				matched := a[i+k].similarity(&b[j+k])
				evidence += matched
				gain += matched - a[i+k].similarity(&b[i+k])
			}
			quality *= evidence / float64(2*window+1)
			if quality > best && evidence >= .55*float64(2*window+1) && gain >= .1*float64(2*window+1) {
				best, pivot, offset = quality, i, j-i
			}
		}
	}
	return pivot, offset
}

// Prefer a quiet audio boundary within 150 ms of the match. Move both
// clocks together so this cannot omit any part of the spoken take.
func quietPivot(ctx context.Context, c clipInfo, cut timedCut, pivot, offset, fps int) int {
	if !c.audio {
		return pivot
	}
	step := cut.keep / float64(cut.frames)
	r := int(.15 / step)
	const rate = 8000
	start := cut.start + float64(pivot+offset-r)*step - .012
	args := append([]string{"-nostdin", "-v", "error"}, localMedia(c.path)...)
	args = append(args, "-ss", fmt.Sprintf("%.7f", start), "-i", c.path, "-t", "0.35", "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
	pcm, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil {
		return pivot
	}
	best, quiet := math.MaxFloat64, pivot
	for k := -r; k <= r; k++ {
		i := pivot + k
		if !safePoseSplit(cut, fps, i, offset) {
			continue
		}
		lo := 2 * int(math.Round(float64(k+r)*step*rate))
		hi := lo + 2*192
		if hi > len(pcm) {
			break
		}
		var energy float64
		for p := lo; p < hi; p += 2 {
			x := float64(int16(binary.LittleEndian.Uint16(pcm[p:])))
			energy += x * x
		}
		cost := (1 + energy) * (1 + math.Abs(float64(k))*step*8)
		if cost < best {
			best, quiet = cost, i
		}
	}
	return quiet
}

func poseBoundaries(lengths []float64, fps int) []int {
	if fps < 10 || fps > 60 || len(lengths) == 0 || len(lengths) > 24 {
		return nil
	}
	ends := []int{0}
	var total float64
	for _, d := range lengths {
		total += d
		if !(d > 0 && total <= 120.05) {
			return nil
		}
		frame := int(math.Round(total * float64(fps)))
		if frame <= ends[len(ends)-1] {
			return nil
		}
		ends = append(ends, frame)
	}
	return ends
}

// A generation may cover several editorial shots. Require corresponding
// hard cuts on both tracks. Keep the picture and audio time at each
// boundary fixed, even if an adjoining shot changes its internal pace.
func retimePose(ctx context.Context, source []byte, c clipInfo, cut timedCut, fps, limit int) []timedCut {
	if cut.frames < 2*fps || len(source) != cut.frames*poseCells || cut.keep > 20 || cut.start+cut.keep > c.seconds+.001 {
		return nil
	}
	g := poseGrid(ctx, c.path, cut.start, cut.keep, cut.frames)
	if g == nil {
		return nil
	}
	a, srcCuts := poseChanges(source, fps)
	b, takeCuts := poseChanges(g, fps)
	if len(srcCuts) != len(takeCuts) || len(takeCuts) >= limit-1 {
		return nil
	}
	for i, at := range srcCuts {
		if delta := at - takeCuts[i]; delta < -1 || delta > 1 {
			return nil
		}
	}
	ratio := cut.keep / float64(cut.frames)
	// Derive both ends from the same clock. Rounding each duration
	// independently can move a join or the last sample past the cut.
	boundary := func(frame int) float64 {
		if frame == cut.frames {
			return cut.start + cut.keep
		}
		return cut.start + ratio*float64(frame)
	}
	// Coalesce unedited runs. An unmodified shot never requires a fresh
	// input or audio boundary if nothing changes on either side.
	var parts []timedCut
	appendSpan := func(from, to, frames int) {
		if frames <= 0 {
			return
		}
		part := cut
		part.start = boundary(from)
		part.keep = boundary(to) - part.start
		part.frames = frames
		parts = append(parts, part)
	}
	first, unedited := 0, 0
	for _, last := range append(takeCuts, cut.frames) {
		if last-first < max(3, fps/5) {
			return nil // Never emit a few frames as a separate audio input.
		}
		if last-first >= 2*fps {
			shot := cut
			shot.frames = last - first
			shot.start = boundary(first)
			shot.keep = boundary(last) - shot.start
			pivot, offset := poseAnchor(a[first:last], b[first:last], shot, fps)
			if pivot != 0 {
				pivot = quietPivot(ctx, c, shot, pivot, offset, fps)
				appendSpan(unedited, first, first-unedited)
				appendSpan(first, first+pivot+offset, pivot)
				appendSpan(first+pivot+offset, last, last-first-pivot)
				unedited = last
			}
		}
		first = last
	}
	if len(parts) == 0 {
		return nil
	}
	appendSpan(unedited, cut.frames, cut.frames-unedited)
	if len(parts) > limit {
		return nil
	}
	return parts
}

func directorRetime(ctx context.Context, source string, clips []clipInfo, cuts []timedCut, lengths []float64, fps int) ([]clipInfo, []timedCut, bool) {
	ends := poseBoundaries(lengths, fps)
	if ends == nil || len(clips) != len(cuts) || len(clips) != len(lengths) {
		return clips, cuts, false
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	n := ends[len(clips)]
	raw := poseGrid(ctx, source, 0, float64(n)/float64(fps), n)
	if raw == nil {
		return clips, cuts, false
	}
	var out []clipInfo
	var parts []timedCut
	for i, c := range clips {
		cut := cuts[i]
		if cut.frames != ends[i+1]-ends[i] || ctx.Err() != nil {
			return clips, cuts, false
		}
		if limit := 24 - len(parts) - (len(clips) - i - 1); limit >= 2 {
			src := raw[ends[i]*poseCells : ends[i+1]*poseCells]
			plan := retimePose(ctx, src, c, cut, fps, limit)
			if len(plan) == 0 && len(clips) == 1 {
				// A late last word can cause the initial fit to trim the
				// lead-in and advance the whole gesture. A split confined
				// to that fitted window cannot recover the missing frames.
				plan = recoverPoseClock(ctx, src, c, cut, fps)
			}
			if len(plan) > 0 {
				for _, part := range plan {
					out = append(out, c)
					parts = append(parts, part)
				}
				continue
			}
		}
		out = append(out, c)
		parts = append(parts, cut)
	}
	if ctx.Err() != nil || len(out) == len(clips) {
		return clips, cuts, false
	}
	return out, parts, true
}

// Compare actual rendered frames at the same time, never the planner's
// proposed offsets. The denominator depends only on the source motion;
// a take cannot improve its score by omitting difficult gestures.
func directorPoseScore(ctx context.Context, source, movie string, lengths []float64, fps int) (int, bool) {
	ends := poseBoundaries(lengths, fps)
	if ends == nil {
		return 0, false
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	n := ends[len(lengths)]
	duration := float64(n) / float64(fps)
	src := poseGrid(ctx, source, 0, duration, n)
	dst := poseGrid(ctx, movie, 0, duration, n)
	if src == nil || dst == nil {
		return 0, false
	}
	var score, weight float64
	for i := range lengths {
		p, q := ends[i]*poseCells, ends[i+1]*poseCells
		a, _ := poseChanges(src[p:q], fps)
		b, _ := poseChanges(dst[p:q], fps)
		for j := range a {
			w := max(0, math.Sqrt(a[j].power/float64(len(a[j].delta)))-6)
			score += w * max(0, a[j].similarity(&b[j]))
			weight += w
		}
	}
	if weight < float64(fps)*3 {
		return 0, false
	}
	return int(math.Round(100 * score / weight)), true
}

type directorSpan struct {
	From      int     `json:"from_frame"`
	To        int     `json:"to_frame"`
	SourceIn  float64 `json:"source_in"`
	SourceOut float64 `json:"source_out"`
	Rate      float64 `json:"rate"`
}

type directorTake struct {
	takeTiming
	FPS      int            `json:"fps"`
	Segments []directorSpan `json:"segments"`
}

// Keep the legacy per-take summary and attach the selected edit's exact
// mapping. Source seconds are local to that take. Frame ranges are absolute
// on the output clock, with the end excluded, even across packed shots.
func selectedTimings(previous []takeTiming, base, plan []timedCut, fps int) []directorTake {
	if fps <= 0 || len(plan) == 0 {
		return nil
	}
	var rows []directorTake
	frame, next := 0, 0
	for i, original := range base {
		row := directorTake{takeTiming: takeTiming{Take: i + 1}, FPS: fps}
		record := false
		for _, old := range previous {
			if old.Take == row.Take {
				record, row.CheckTail = true, old.CheckTail
				break
			}
		}
		until := frame + original.frames
		for frame < until {
			if next >= len(plan) || plan[next].frames <= 0 || frame+plan[next].frames > until {
				return nil
			}
			cut := plan[next]
			span := directorSpan{
				From: frame, To: frame + cut.frames, SourceIn: cut.start, SourceOut: cut.start + cut.keep,
				Rate: cut.keep * float64(fps) / float64(cut.frames),
			}
			if len(row.Segments) == 0 {
				row.SourceIn = span.SourceIn
			}
			row.SourceOut = span.SourceOut
			row.Rate += cut.keep * float64(fps) / float64(original.frames)
			row.Segments = append(row.Segments, span)
			frame, next = span.To, next+1
		}
		if record || len(row.Segments) > 1 {
			rows = append(rows, row)
		}
	}
	if next != len(plan) {
		return nil
	}
	return rows
}
