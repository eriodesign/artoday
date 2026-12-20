package agent

import (
	"context"
	"fmt"
	"image"
	"math"
	"slices"
	"sort"
	"strings"

	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

// The left/right coordinate system remains the viewer's throughout. Compare
// changes beside the subject in the middle of the frame to changes at the top.
// A global pan or a flash should not be mistaken for a one-sided gesture.
type actionSample struct {
	left, right, top float64
	face             image.Rectangle
	cut              bool
	light, lines     float64
}

func sideMotion(prev, cur *image.Gray) (left, right, top float64) {
	w, h := cur.Rect.Dx(), cur.Rect.Dy()
	delta := func(x0, x1, y0, y1 int) float64 {
		var sum, count int
		for y := y0; y < y1; y += 3 {
			for x := x0; x < x1; x += 3 {
				i := y*cur.Stride + x
				sum += max(int(cur.Pix[i])-int(prev.Pix[i]), int(prev.Pix[i])-int(cur.Pix[i]))
				count++
			}
		}
		return float64(sum) / float64(max(count, 1))
	}
	return delta(0, w/3, h/3, 4*h/5), delta(2*w/3, w, h/3, 4*h/5), delta(0, w, 0, h/5)
}

// Measure temporary shading and thin crossing lines in a moving region.
// A lost detection alone can simply mean the subject turned to the side.
func crossingTexture(frame *image.Gray, box image.Rectangle) (light, lines float64) {
	if box.Empty() || !box.In(frame.Rect) {
		return 0, 0
	}
	area := image.Rect(box.Dx()/5, 2*box.Dy()/5, 4*box.Dx()/5, 4*box.Dy()/5).Add(box.Min)
	stride := frame.Stride
	offset := 2 * stride
	if area.Min.Y < 2 || area.Max.Y > frame.Rect.Max.Y-2 || area.Empty() {
		return 0, 0
	}
	pixels := float64(area.Dx() * area.Dy())
	var sum int
	for y := area.Min.Y; y < area.Max.Y; y++ {
		for _, val := range frame.Pix[y*stride+area.Min.X : y*stride+area.Max.X] {
			sum += int(val)
		}
	}
	light = float64(sum) / pixels
	threshold := max(8, int(light*.1))
	var count int
	for y := area.Min.Y; y < area.Max.Y; y++ {
		for i := y*stride + area.Min.X; i < y*stride+area.Max.X; i++ {
			val := int(frame.Pix[i])
			if float64(val) < light && int(min(frame.Pix[i-offset], frame.Pix[i+offset]))-val >= threshold {
				count++
			}
		}
	}
	return light, float64(count) / pixels
}

func sampleActions(ctx context.Context, path string, analysis *videoanalysis.AnalysisResult, start float64, trackFace bool) []actionSample {
	var frames []actionSample
	var prev *image.Gray
	var recent image.Rectangle
	lastFace, shot := -1, 0
	err := scanMotionFrames(ctx, path, analysis.Video, start, func(f *image.Gray) {
		var a actionSample
		if prev != nil {
			a.left, a.right, a.top = sideMotion(prev, f)
		} else {
			prev = image.NewGray(f.Rect)
		}
		copy(prev.Pix, f.Pix)
		if trackFace {
			// Keep temporary occluders on the last stable region. A single
			// detection on a hand or shoulder must not move the measurement.
			n := len(frames)
			// The raw output may have no shot list yet. Do not bridge
			// simultaneous hard changes on both margins and in the middle.
			a.cut = a.left > 45 && a.right > 45 && a.top > 4
			for shot < len(analysis.Shots) && float64(n)/10 >= analysis.Shots[shot].End {
				a.cut = true
				shot++
			}
			if a.cut {
				recent = image.Rectangle{}
			}
			if n-lastFace > 12 {
				recent = image.Rectangle{}
			}
			a.face = storage.PresenterBox(f)
			if !recent.Empty() && !sameRegion(recent, a.face) {
				a.face = image.Rectangle{}
			}
			if !a.face.Empty() {
				recent, lastFace = a.face, n
			}
			a.light, a.lines = crossingTexture(f, recent)
		}
		frames = append(frames, a)
	})
	if err != nil {
		return nil
	}
	return frames
}

func sameRegion(a, b image.Rectangle) bool {
	r := a.Intersect(b)
	shorter := min(a.Dx(), b.Dx())
	return shorter > 0 && shorter*10 >= max(a.Dx(), b.Dx())*8 && min(r.Dx(), r.Dy()) >= shorter/2
}

// Seek the strongest sustained asymmetric motion, ignoring the frame pair
// across each cut. Only report the active side, never invent a hand or prop.
func gesturePeak(frames []actionSample) (index int, side string) {
	peak := 0.
	for i := 2; i < len(frames); i++ {
		a, b := frames[i-1], frames[i]
		l, r := a.left+b.left, a.right+b.right
		if r < l {
			l, r = r, l
		}
		if (a.left-a.right)*(b.left-b.right) <= 0 || r < 20 || r < 1.7*l || r < 3*(a.top+b.top) || r-l <= peak {
			continue
		}
		peak, index, side = r-l, i, "screen-right"
		if b.left > b.right {
			side = "screen-left"
		}
	}
	return index, side
}

type windOcclusion struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
}

// CheckWindOcclusion measures visible hair-like occlusions, not air speed.
// Missing, very small or untrackable subjects return measurable=false.
// Decode only the requested window, using the same criteria as the planner.
func CheckWindOcclusion(ctx context.Context, path string, start, length float64) (detected, measurable bool) {
	if !(start >= 0 && length >= 2 && length <= 15) || ctx.Err() != nil {
		return false, false
	}
	info, err := videoanalysis.Probe(ctx, path)
	if err != nil || start+length > info.Duration+.05 {
		return false, false
	}
	info.Duration = length
	frames := sampleActions(ctx, path, &videoanalysis.AnalysisResult{Video: info}, start, true)
	windows := sweepWindows(frames)
	return len(windows) > 0, windows != nil
}

// Require repeated dark strands, a substantial drop in brightness, a brief
// interruption and recovery within the same shot. The planner uses the
// original frames to distinguish wind from hand- or head-driven movement.
func sweepWindows(frames []actionSample) []windOcclusion {
	var result []windOcclusion
	tracked := 0
	for _, f := range frames {
		if !f.face.Empty() && f.light > 0 {
			tracked++
		}
	}
	if tracked < 5 || tracked*4 < len(frames) {
		return nil
	}
	result = make([]windOcclusion, 0)
	for i := 1; i < len(frames); i++ {
		if !frames[i].face.Empty() || frames[i-1].face.Empty() {
			continue
		}
		start := i
		low := frames[i-1].light
		lines := 0
		cut := false
		for ; i < len(frames) && frames[i].face.Empty(); i++ {
			low = min(low, frames[i].light)
			cut = cut || frames[i].cut
			if frames[i].lines >= .04 {
				lines++
			}
		}
		if i == len(frames) || cut || frames[i].cut || i-start > 12 || lines < 2 || low <= 0 || low > .75*frames[start-1].light {
			continue
		}
		if !sameRegion(frames[start-1].face, frames[i].face) {
			continue
		}
		result = append(result, windOcclusion{float64(start) / 10, float64(i) / 10})
	}
	return result
}

// Stable size changes are evidence of framing, without claiming which of
// the subject or camera moved. Single-frame head turns are too noisy.
func framingChange(clip []actionSample) string {
	if len(clip) < 10 {
		return ""
	}
	median := func(frames []actionSample) int {
		var widths []int
		for _, f := range frames {
			if !f.face.Empty() {
				widths = append(widths, f.face.Dx())
			}
		}
		if len(widths) < 3 {
			return 0
		}
		slices.Sort(widths)
		return widths[len(widths)/2]
	}
	first, last := median(clip[:5]), median(clip[len(clip)-5:])
	if first == 0 || last == 0 || max(first-last, last-first)*100 < 15*first {
		return ""
	}
	if first > last {
		return "opens wider"
	}
	return "closes in"
}

func sampleAt(times []float64, at float64) []float64 {
	i := sort.SearchFloat64s(times, at)
	if len(times) >= 18 || i > 0 && at-times[i-1] < .08 || i < len(times) && times[i]-at < .08 {
		return times
	}
	return slices.Insert(times, i, at)
}

// Augment the single contact sheet; do not add vision calls or move the
// user-defined cut boundaries. Check cue selection before the extra decode.
func observeShotAction(ctx context.Context, path string, analysis *videoanalysis.AnalysisResult, times []float64, direction string, native bool) ([]float64, string, []windOcclusion) {
	first, _, _ := strings.Cut(direction, "\n")
	action := first == "" || strings.Contains(first, "product demonstration choreography")
	camera := first == "" || strings.Contains(first, "framing and camera movement")
	if !action && !camera {
		return times, "", nil
	}
	if len(times) > 0 {
		times[0] = 0
	}
	trackFace := !strings.Contains(direction, "Presenter: Show hands only") && !strings.Contains(direction, "Presenter: Show the product alone") && !strings.Contains(direction, "Keep both identities")
	var frames []actionSample
	if action || trackFace {
		frames = sampleActions(ctx, path, analysis, 0, trackFace)
	}
	var windows []windOcclusion
	if action {
		windows = sweepWindows(frames)
	}
	times, note := actionEvidence(times, analysis.Shots, frames, windows, direction, native, camera, action)
	return times, note, windows
}

func actionEvidence(times []float64, shots []videoanalysis.ShotReport, frames []actionSample, windows []windOcclusion, direction string, native, camera, action bool) ([]float64, string) {
	var notes strings.Builder
	if camera {
		notes.WriteString("Track camera travel separately from subject turns. Preserve the opening angle, scale change and final framing. ")
	}
	if action {
		notes.WriteString("Use viewer coordinates even for selfies. Keep each hand's entry side, path, contact and release on its own shot. Do not mirror the room, scenery or text. ")
	}

	for k, sh := range shots {
		if notes.Len() > 680 {
			break
		}
		lo, hi := int(math.Ceil(sh.Start*10)), min(int(math.Ceil(sh.End*10)), len(frames))
		if lo < 0 || hi-lo < 3 {
			continue
		}
		clip := frames[lo:hi]
		label := fmt.Sprintf("\nShot %d [", k+1)
		_, tail, _ := strings.Cut(direction, label)
		line, _, _ := strings.Cut(tail, "\n")
		_, description, _ := strings.Cut(line, "]:")
		if camera && (description == "" || strings.HasPrefix(description, " Match ") || strings.HasPrefix(description, " Motion peaks ") || strings.HasPrefix(description, " Mix ")) {
			if change := framingChange(clip); change != "" {
				fmt.Fprintf(&notes, "%.2f-%.2fs: framing %s. ", sh.Start, sh.End, change)
			}
		}
		if !action || strings.Contains(line, "Action: ") || strings.Contains(line, "Action beats ") {
			continue
		}
		for _, s := range windows {
			if s.Start < sh.Start || s.End > sh.End {
				continue
			}
			start, end := s.Start, s.End
			times = sampleAt(times, math.Floor((start+end)*5+.0001)/10)
			times = sampleAt(times, max(sh.Start, start-.1))
			times = sampleAt(times, min(sh.End-.02, end))
			fmt.Fprintf(&notes, "%.1f-%.1fs: face briefly obscured. Match any visible wind gust: loose strands of the assigned hair sweep across eyes and cheeks, then clear. Keep the cast unchanged. ", start, end)
			if notes.Len() > 680 {
				break
			}
		}
		if i, side := gesturePeak(clip); side != "" {
			at := float64(lo+i) / 10
			times = sampleAt(times, at)
			fmt.Fprintf(&notes, "%.1fs: strongest side motion on %s; keep the visible gesture there. ", at, side)
		}
	}
	clock := "Reference seconds; map to target shots. "
	if native {
		clock = "Clip seconds. "
	}
	return times, "Motion evidence (check against visible action; supplied directions override): " + clock + strings.TrimSpace(notes.String())
}

// Keep concrete measured motion/wind cues for the renderer without prepending
// planner-only verification boilerplate ahead of the scene description.
func renderMotionEvidence(evidence string) string {
	if evidence == "" {
		return ""
	}
	s := strings.TrimPrefix(evidence, "Motion evidence (check against visible action; supplied directions override): ")
	for _, boilerplate := range []string{
		"Clip seconds. ",
		"Reference seconds; map to target shots. ",
		"Track camera travel separately from subject turns. Preserve the opening angle, scale change and final framing. ",
		"Use viewer coordinates even for selfies. Keep each hand's entry side, path, contact and release on its own shot. Do not mirror the room, scenery or text. ",
	} {
		s = strings.TrimPrefix(s, boilerplate)
	}
	s = strings.TrimSpace(s)
	if s == "" || s == "Track camera travel separately from subject turns. Preserve the opening angle, scale change and final framing." ||
		s == "Use viewer coordinates even for selfies. Keep each hand's entry side, path, contact and release on its own shot. Do not mirror the room, scenery or text." {
		return ""
	}
	return "Motion cues (viewer coordinates, do not mirror): " + s
}
