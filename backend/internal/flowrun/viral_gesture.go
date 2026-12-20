package flowrun

import (
	"fmt"
	"math"
	"slices"
	"strings"
)

// All times are seconds from the start of each movie. Left/right are screen
// directions, not the performer's anatomical sides. Observed is the onset
// of an associated action; a null onset must never be interpreted as zero.
type gestureCheck struct {
	Action   string   `json:"action"`
	Start    float64  `json:"start"`
	End      float64  `json:"end"`
	Observed *float64 `json:"observed"`
	Status   string   `json:"status"`
	Evidence string   `json:"evidence"`
}

type gesturePoint struct{ x, y float64 }

type gestureFrame struct {
	duet                    duetFrame
	width, yaw, pitch, roll float64
	hands                   []gesturePoint
	armHigh                 bool
}

type gestureEvent struct {
	action           string
	start, peak, end int // inclusive on the five-sample clock
	value            float64
	finish           string
}

func gestureSec(i int) float64 { return float64(i) / gestureFPS }

func gestureEvents(frames []gestureFrame) []gestureEvent {
	var out []gestureEvent
	// Multi-sample runs with hysteresis. A still profile, a solitary
	// landmark blip or a change in background brightness is not a turn.
	for _, axis := range []struct {
		action   string
		value    func(gestureFrame) float64
		on, peak float64
	}{
		{"turn_left", func(f gestureFrame) float64 { return -f.yaw }, 9, 11},
		{"turn_right", func(f gestureFrame) float64 { return f.yaw }, 9, 11},
		{"tilt_left", func(f gestureFrame) float64 { return f.roll }, 13, 17},
		{"tilt_right", func(f gestureFrame) float64 { return -f.roll }, 13, 17},
		{"look_down", func(f gestureFrame) float64 { return f.pitch }, 5, 8},
	} {
		for i := 1; i < len(frames); i++ {
			if frames[i].width == 0 || axis.value(frames[i]) < axis.on {
				continue
			}
			minimum := axis.value(frames[i])
			for _, f := range frames[max(0, i-6):i] {
				if f.width > 0 {
					minimum = min(minimum, axis.value(f))
				}
			}
			event := gestureEvent{action: axis.action, start: i, peak: i, end: i}
			support := 0
			for j := i; j < len(frames) && j <= event.end+2; j++ {
				if frames[j].width == 0 {
					continue
				}
				v := axis.value(frames[j])
				if v < axis.on*.65 {
					continue
				}
				event.end = j
				if v >= axis.on {
					support++
				}
				if v > event.value {
					event.peak, event.value = j, v
				}
			}
			i = event.end
			if support < 2 || event.value < axis.peak || minimum > axis.on*.65 || event.value-minimum < 8 {
				continue
			}
			event.finish = "片尾仍保持"
			if event.end+1 < len(frames) && frames[event.end+1].width > 0 {
				event.finish = "角度已回落"
			} else if event.end+1 < len(frames) {
				event.finish = "末态遮挡"
			}
			out = append(out, event)
		}
	}
	out = append(out, faceApproaches(frames)...)
	out = append(out, handGestures(frames)...)
	slices.SortStableFunc(out, func(a, b gestureEvent) int { return a.start - b.start })
	return out
}

// Measure actual face occupancy against the preceding stable front view.
// A cut or camera push can also enlarge a face, so this is framing evidence
// only. Exclude width changes caused by a profile returning to front.
func faceApproaches(frames []gestureFrame) []gestureEvent {
	var out []gestureEvent
	for i := 3; i+1 < len(frames); i++ {
		var prior []float64
		for _, f := range frames[max(0, i-7):i] {
			if f.width > 0 && math.Abs(f.yaw) < 18 {
				prior = append(prior, f.width)
			}
		}
		if len(prior) < 3 {
			continue
		}
		slices.Sort(prior)
		base := prior[len(prior)/2]
		trigger := max(.3, base+.06, base*1.16)
		if frames[i].width < trigger || frames[i+1].width < trigger {
			continue
		}
		e := gestureEvent{action: "approach", start: i, peak: i, end: i, value: frames[i].width / base, finish: "保持近景"}
		for j := i + 1; j < len(frames) && frames[j].width >= base*1.14; j++ {
			e.end = j
			if ratio := frames[j].width / base; ratio > e.value {
				e.peak, e.value = j, ratio
			}
		}
		if e.end+1 < len(frames) {
			e.finish = "已拉远"
			if frames[e.end+1].width == 0 {
				e.finish = "末态遮挡"
			}
		}
		if e.value >= 1.25 {
			out = append(out, e)
		}
		i = e.end
	}
	return out
}

func handGestures(frames []gestureFrame) []gestureEvent {
	var out []gestureEvent
	// Follow a hand from the face toward the temple and outwards. We can
	// establish this path, not whether the fingers touched actual hair.
	for i := 0; i+1 < len(frames); i++ {
		if len(frames[i].hands) != 1 {
			continue
		}
		p := frames[i].hands[0]
		if math.Abs(p.x) > .75 || p.y < -.65 || p.y > .75 {
			continue
		}
		for j := i + 1; j <= min(i+3, len(frames)-1); j++ {
			if len(frames[j].hands) != 1 {
				continue
			}
			q := frames[j].hands[0]
			if math.Abs(q.x) < .76 || math.Abs(q.x)-math.Abs(p.x) < .32 || math.Abs(q.y-p.y) > .75 || p.x*q.x < -.05 {
				continue
			}
			name := "hair_sweep_left"
			if q.x > 0 {
				name = "hair_sweep_right"
			}
			out = append(out, gestureEvent{action: name, start: i, peak: j, end: j, value: math.Abs(q.x) - math.Abs(p.x), finish: "移到脸外"})
			i = j
			break
		}
	}
	// Require two hand detections over the crown. A raised elbow can
	// support continuation after the palm exits the frame, never onset.
	for i := 0; i < len(frames); i++ {
		e := gestureEvent{action: "hand_over_head", start: i, peak: i, end: i, finish: "手位待核"}
		hits := 0
		for j := i; j < len(frames) && j <= e.end+4; j++ {
			high := 0.
			for _, p := range frames[j].hands {
				high = max(high, -p.y)
			}
			if high >= .68 {
				e.end = j
				hits++
				if high > e.value {
					e.peak, e.value = j, high
				}
			} else if hits == 0 || len(frames[j].hands) > 0 && !frames[j].armHigh {
				break
			} else if frames[j].armHigh {
				e.end = j
			}
		}
		if hits < 2 || e.value < .8 {
			continue
		}
		if e.end+1 < len(frames) && len(frames[e.end+1].hands) > 0 {
			e.finish = "手已落下"
		} else if e.end >= len(frames)-2 {
			e.finish = "仍举臂"
		}
		out = append(out, e)
		i = e.end
	}
	return out
}

var gestureNames = map[string]string{
	"turn_left": "向画面左转", "turn_right": "向画面右转",
	"tilt_left": "向画面左歪头", "tilt_right": "向画面右歪头",
	"look_down": "低头", "approach": "脸部放大", "hand_over_head": "手举过头",
	"hair_sweep_left": "手沿左鬓外移", "hair_sweep_right": "手沿右鬓外移",
}

func (e gestureEvent) describe() string {
	value := fmt.Sprintf("%.0f°", e.value)
	switch e.action {
	case "approach":
		value = fmt.Sprintf("到 %.2f 倍", e.value)
	case "hand_over_head":
		value = fmt.Sprintf("，高于脸中心 %.1f 个脸高", e.value)
	case "hair_sweep_left", "hair_sweep_right":
		value = fmt.Sprintf(" %.1f 个脸宽", e.value)
	}
	return fmt.Sprintf("%.1f–%.1f 秒，%.1f 秒%s%s，%s", gestureSec(e.start), gestureSec(e.end), gestureSec(e.peak), gestureNames[e.action], value, e.finish)
}

func oppositeGesture(a, b string) bool {
	return strings.HasSuffix(a, "_left") && strings.TrimSuffix(a, "_left")+"_right" == b ||
		strings.HasSuffix(a, "_right") && strings.TrimSuffix(a, "_right")+"_left" == b
}

// Match nearest events globally without reusing a generated gesture to
// cover a second original. Prefer a same-direction event to an opposite
// one, and only call a reversal when it occurs in the target interval.
func checkGestures(source []gestureEvent, frames []gestureFrame) []gestureCheck {
	actual := gestureEvents(frames)
	type pair struct{ i, j, cost int }
	var pairs []pair
	for i, a := range source {
		for j, b := range actual {
			gap := absGesture(a.start - b.start)
			if gap > 8 {
				continue
			}
			cost := gap + absGesture(a.peak-b.peak)
			if a.action != b.action {
				if !oppositeGesture(a.action, b.action) || gap > 3 {
					continue
				}
				cost += 30
			}
			pairs = append(pairs, pair{i, j, cost})
		}
	}
	slices.SortStableFunc(pairs, func(a, b pair) int { return a.cost - b.cost })
	used := make([]bool, len(actual))
	selected := make([]*gestureEvent, len(source))
	for _, p := range pairs {
		if selected[p.i] == nil && !used[p.j] {
			selected[p.i] = &actual[p.j]
			used[p.j] = true
		}
	}
	var result []gestureCheck
	for i, a := range source {
		r := gestureCheck{Action: a.action, Start: gestureSec(a.start), End: gestureSec(a.end), Evidence: "原片 " + a.describe() + "。"}
		if b := selected[i]; b != nil {
			t := gestureSec(b.start)
			r.Observed = &t
			r.Evidence += "成片 " + b.describe() + "。"
			r.Status = gestureStatus(a, *b)
		} else {
			from, to := max(0, a.start-2), min(len(frames), a.end+3)
			faces, hands := 0, 0
			for j := from; j < to; j++ {
				if frames[j].width > 0 {
					faces++
				}
				if len(frames[j].hands) > 0 {
					hands++
				}
			}
			hand := a.action == "hand_over_head" || strings.HasPrefix(a.action, "hair_sweep")
			if faces < 3 || faces*4 < (to-from)*3 || hand && hands < 2 {
				r.Status = "unclear"
				r.Evidence += fmt.Sprintf("成片对应区间有 %d 帧可辨头姿、%d 帧可辨手势，证据不足。", faces, hands)
			} else {
				r.Status = "missing"
				r.Evidence += fmt.Sprintf("成片 %.1f–%.1f 秒内未检测到相同动作过程。", gestureSec(from), gestureSec(to-1))
			}
		}
		result = append(result, r)
	}
	return result
}

func gestureStatus(a, b gestureEvent) string {
	if a.action != b.action {
		return "different"
	}
	uncertain := a.finish == "末态遮挡" || b.finish == "末态遮挡" || a.finish == "手位待核" || b.finish == "手位待核"
	if a.finish != b.finish && !uncertain && (a.action == "approach" || a.action == "hand_over_head" || min(a.value, b.value) > 18) {
		return "different"
	}
	if (strings.HasPrefix(a.action, "turn_") || strings.HasPrefix(a.action, "tilt_")) &&
		(b.value < .55*a.value || b.value > a.value*1.9) {
		return "different"
	}
	// Allow two samples of onset jitter and three at the peak/tail.
	// An observed shift can be reported even if a hand subsequently
	// leaves the frame, but uncertain endpoints cannot count as matches.
	if absGesture(a.start-b.start) > 2 || absGesture(a.peak-b.peak) > 3 || absGesture(a.end-b.end) > 3 {
		return "drift"
	}
	if uncertain {
		return "unclear"
	}
	return "match"
}

func absGesture(x int) int {
	if x < 0 {
		return -x
	}
	return x
}
