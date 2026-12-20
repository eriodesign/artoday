package flowrun

import (
	"context"
	"fmt"
	"math"
	"runtime"
	"slices"
	"time"
)

// Screen lanes, never facial identity. Shoulder and hip order must agree.
// A crossing, occlusion or duplicate skeleton provides no evidence.
type duetFrame [2]int8

func bodyDirections(bodies [][][]float64) duetFrame {
	var f duetFrame
	var seen [2]bool
	for _, b := range bodies {
		if len(b) < 4 {
			continue
		}
		ok := true
		for _, p := range b[:4] {
			if len(p) != 3 || p[2] < .20 {
				ok = false
				break
			}
		}
		if !ok {
			continue
		}
		x := (b[0][0] + b[1][0]) / 2
		if math.Abs(x-.5) < .07 {
			continue
		}
		side := 0
		if x > .5 {
			side = 1
		}
		if seen[side] {
			f[side] = 0
			continue
		}
		seen[side] = true
		shoulders, hips := b[0][0]-b[1][0], b[2][0]-b[3][0]
		if math.Abs(shoulders) < .075 || math.Abs(hips) < .045 || shoulders*hips <= 0 {
			continue
		}
		if shoulders > 0 {
			f[side] = 1
		} else {
			f[side] = -1
		}
	}
	return f
}

var duetTurns = [2]string{"turn_back_left_lane", "turn_back_right_lane"}

// Observe a complete front, back, front sequence in the same lane. Allow
// short gaps at profile, but require two samples for each orientation.
func laneTurns(track []gestureFrame, lane int) []gestureEvent {
	var out []gestureEvent
	front, back, last := -1, -1, -1
	for i := 1; i < len(track); i++ {
		d := track[i].duet[lane]
		if d == 0 || d != track[i-1].duet[lane] {
			continue
		}
		if i-last > 6 {
			front, back = -1, -1
		}
		last = i
		if d < 0 {
			if front >= 0 && back < 0 {
				back = i - 1
			}
			continue
		}
		if back >= 0 {
			out = append(out, gestureEvent{action: duetTurns[lane], start: front, peak: back, end: i - 1})
			back = -1
		}
		front = i
	}
	return out
}

func duetEvents(track []gestureFrame) []gestureEvent {
	return append(laneTurns(track, 0), laneTurns(track, 1)...)
}

func checkDuet(source, movie []gestureFrame) []gestureCheck {
	var checks []gestureCheck
	for lane, side := range []string{"左", "右"} {
		expected := laneTurns(source, lane)
		got := laneTurns(movie, lane)
		if len(expected) == 0 {
			checks = append(checks, gestureCheck{Action: "pose_" + []string{"left", "right"}[lane] + "_lane", End: gestureSec(max(0, len(source)-1)), Status: "unclear", Evidence: "原片" + side + "侧未测得可核对的完整转身轨迹。"})
			continue
		}
		for _, a := range expected {
			c := gestureCheck{Action: a.action, Start: gestureSec(a.start), End: gestureSec(a.end), Status: "unclear",
				Evidence: fmt.Sprintf("原片%s侧 %.1f 秒背向镜头，%.1f 秒回正。", side, gestureSec(a.peak), gestureSec(a.end))}
			for len(got) > 0 && got[0].end < a.start-2 {
				got = got[1:]
			}
			if len(got) > 0 && got[0].start <= a.end+2 {
				b := got[0]
				got = got[1:]
				t := gestureSec(b.start)
				c.Observed = &t
				c.Status = "match"
				if absGesture(a.peak-b.peak) > 2 || absGesture(a.end-b.end) > 2 || absGesture(a.start-b.start) > 2 {
					c.Status = "drift"
				}
				c.Evidence += fmt.Sprintf("成片 %.1f 秒背向镜头，%.1f 秒回正。", gestureSec(b.peak), gestureSec(b.end))
			} else {
				front := 0
				for i := a.peak; i < a.end && i < len(movie); i++ {
					if movie[i].duet[lane] == 1 {
						front++
					}
				}
				if front >= 3 && front*5 >= (a.end-a.peak)*4 {
					c.Status = "missing"
					c.Evidence += "成片对应时段持续正对镜头。"
				} else {
					c.Evidence += "成片姿态证据不足。"
				}
			}
			checks = append(checks, c)
		}
	}
	return checks
}

// A surplus on a single non-speaking take gives us a choice of in-point.
// Shift picture and audio together only when a complete turn shows a
// consistent short delay. Never stretch a pose or change playback speed.
func (s *Service) duetTrim(parent context.Context, uid int64, source string, clip clipInfo, target float64) float64 {
	if runtime.GOOS != "darwin" {
		return 0
	}
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	path, err := s.verifiedEditSource(ctx, uid, source)
	if err != nil {
		return 0
	}
	select {
	case gestureSlot <- struct{}{}:
		defer func() { <-gestureSlot }()
	case <-ctx.Done():
		return 0
	}
	return turnDelay(gestureTrack(ctx, path), gestureTrack(ctx, clip.path), clip.seconds-target)
}

func turnDelay(source, take []gestureFrame, spare float64) float64 {
	var deltas []int
	for lane := 0; lane < 2; lane++ {
		a := laneTurns(source, lane)
		if len(a) == 0 {
			continue
		}
		b := laneTurns(take, lane)
		if len(a) != len(b) {
			return 0
		}
		for i, x := range a {
			y := b[i]
			deltas = append(deltas, y.start-x.start, y.peak-x.peak, y.end-x.end)
		}
	}
	if len(deltas) == 0 {
		return 0
	}
	slices.Sort(deltas)
	delay := gestureSec(deltas[len(deltas)/2])
	if deltas[0] <= 0 || deltas[len(deltas)-1]-deltas[0] > 2 || delay > min(spare, .4) {
		return 0
	}
	return delay
}
