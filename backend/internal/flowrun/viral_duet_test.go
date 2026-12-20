package flowrun

import (
	"os"
	"strings"
	"testing"
)

func TestDuetTurnEvidence(t *testing.T) {
	front := [][]float64{{.8, .3, .9}, {.6, .3, .9}, {.76, .6, .9}, {.64, .6, .9}}
	back := [][]float64{front[1], front[0], front[3], front[2]}
	var source, frozen []gestureFrame
	for i := 0; i < 14; i++ {
		b := front
		if i >= 4 && i < 10 {
			b = back
		}
		source = append(source, gestureFrame{duet: bodyDirections([][][]float64{b})})
		frozen = append(frozen, gestureFrame{duet: duetFrame{0, 1}})
	}
	if bodyDirections([][][]float64{front, back})[1] != 0 {
		t.Fatal("ambiguous lane")
	}
	cues := directorMovementCues(duetEvents(source), 0, 3)
	if !strings.Contains(cues, "screen-right") || !strings.Contains(cues, "away at 0.8s") || !strings.Contains(cues, "front again at 2.0s") {
		t.Fatal(cues)
	}
	for _, c := range []struct {
		movie  []gestureFrame
		status string
	}{{source, "match"}, {frozen, "missing"}, {nil, "unclear"}, {append(make([]gestureFrame, 4), source...), "drift"}} {
		checks := checkDuet(source, c.movie)
		if len(checks) != 2 || checks[0].Status != "unclear" || checks[1].Status != c.status {
			t.Fatal(checks)
		}
	}
}

func TestOfflineDuetEvidence(t *testing.T) {
	path := os.Getenv("VIRAL_DUET_REFERENCE")
	if path == "" {
		t.Skip("no two-person reference")
	}
	track := gestureTrack(t.Context(), path)
	cues := directorMovementCues(duetEvents(track), 0, 120)
	if cues == "" {
		t.Fatal("no turn evidence")
	}
	t.Log(cues)
	movie := os.Getenv("VIRAL_DUET_RESULT")
	if movie != "" {
		t.Log(checkDuet(track, gestureTrack(t.Context(), movie)))
	}
}

func TestTurnDelayRejectsConflictingOrTruncatedTurns(t *testing.T) {
	var source []gestureFrame
	for _, d := range []int8{1, 1, 1, 1, -1, -1, -1, -1, 1, 1, 1} {
		source = append(source, gestureFrame{duet: duetFrame{d, d}})
	}
	late := append([]gestureFrame{{}}, source...)
	if turnDelay(source, late, .7) != .2 || turnDelay(source, late, .1) != 0 || turnDelay(source, late[:8], .7) != 0 {
		t.Fatal("invalid native trim")
	}
	for i := range source {
		late[i].duet[0] = source[i].duet[0]
	}
	if turnDelay(source, late, .7) != 0 {
		t.Fatal("cannot move a synchronized performer")
	}
}
