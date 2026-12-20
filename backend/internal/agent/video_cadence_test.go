package agent

import (
	"strings"
	"testing"

	"creator-backend/internal/videoanalysis"
)

func TestPerformanceGuide(t *testing.T) {
	shot := videoanalysis.ShotReport{Shot: videoanalysis.Shot{Start: 1.25, End: 3.5}}
	if performanceGuide([]videoanalysis.ShotReport{shot}) != "" {
		t.Fatal("absent analysis should not generate notes")
	}
	shot.Performance = &videoanalysis.ShotPerformance{
		Audio: "mixed", Quiet: []videoanalysis.QuietInterval{{Start: 1.28, End: 1.4}, {Start: 1.6, End: 2.2}},
		PitchHz: &videoanalysis.PitchRange{Median: 200, Contour: [3]int{235, 196, 160}}, MotionPeaks: []float64{1.53, 2.42},
	}
	got := performanceGuide([]videoanalysis.ShotReport{shot})
	for _, want := range []string{"1.250–3.500s", "quiet 1.60–2.20", "high/mid/low", "movement [1.53 2.42]"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %s", want, got)
		}
	}
	if strings.Contains(got, "1.28") {
		t.Fatalf("tiny gap treated as a speaking break: %s", got)
	}
	shot.Performance.Audio = "none"
	guide := performanceGuide([]videoanalysis.ShotReport{shot})
	if strings.Contains(guide, "pitch") || strings.Contains(guide, "quiet") || !strings.Contains(guide, "movement") {
		t.Fatal(guide)
	}
}

func TestDirectedBeatsTakePriority(t *testing.T) {
	for _, marker := range []string{"Quiet mix", "Action beats", "Pause", "Mix peaks", "Motion peaks", "Mix pitch over thirds"} {
		if !timedPerformance("Style.\nShot 2 [4-6s]: " + marker + " 4.2s.") {
			t.Error(marker)
		}
	}
	if timedPerformance("Shot 1 [0-4s]: Spoken words (verbatim): \"Give it a Pause now\".") {
		t.Fatal("dialogue must not suppress observations")
	}
}
