package agent

import (
	"fmt"
	"strings"

	"creator-backend/internal/videoanalysis"
)

// Times are local to the actual reference clip sent to the video model. The
// planner only sees stills. Pitch and energy are observations of a mixed track,
// never evidence about a speaker's identity, accent, or words.
func performanceGuide(shots []videoanalysis.ShotReport) string {
	var b strings.Builder
	for _, sh := range shots {
		p := sh.Performance
		if p == nil {
			continue
		}
		var cues []string
		if p.Audio == "mixed" {
			var gaps []string
			for _, g := range p.Quiet {
				if g.End-g.Start >= .18-1e-6 {
					gaps = append(gaps, fmt.Sprintf("%.2f–%.2f", g.Start, g.End))
				}
			}
			if len(gaps) > 0 {
				cues = append(cues, "quiet "+strings.Join(gaps[:min(8, len(gaps))], ", "))
			} else if p.PitchHz != nil {
				cues = append(cues, "no long gaps")
			}
			if pitch := p.PitchHz; pitch != nil {
				// Relative pitch changes keep the new voice independent of the source.
				var contour []string
				for _, hz := range pitch.Contour {
					switch {
					case hz == 0:
						contour = append(contour, "?")
					case hz > pitch.Median*106/100:
						contour = append(contour, "high")
					case hz < pitch.Median*94/100:
						contour = append(contour, "low")
					default:
						contour = append(contour, "mid")
					}
				}
				if !strings.Contains(strings.Join(contour, ""), "?") {
					cues = append(cues, "relative pitch by third "+strings.Join(contour, "/"))
				}
			}
			if len(p.EnergyPeaks) > 0 {
				cues = append(cues, fmt.Sprintf("sound peaks %.2f", p.EnergyPeaks[:min(5, len(p.EnergyPeaks))]))
			}
		}
		if len(p.MotionPeaks) > 0 {
			cues = append(cues, fmt.Sprintf("movement %.2f", p.MotionPeaks[:min(5, len(p.MotionPeaks))]))
		}
		if len(cues) == 0 {
			continue
		}
		fmt.Fprintf(&b, "\n%.3f–%.3fs: %s.", sh.Start, sh.End, strings.Join(cues, ", "))
		if b.Len() > 1000 {
			break
		}
	}
	if b.Len() == 0 {
		return ""
	}
	return "Reference measurements (local seconds, secondary to directed beats). Movement includes camera changes. Sound is mixed: follow the speech only where audible, not music or noise. Do not speak these notes." + b.String()
}

// A shot may have no audio. Motion and manual timing still take precedence.
func timedPerformance(direction string) bool {
	for _, line := range strings.Split(direction, "\n") {
		if !strings.HasPrefix(line, "Shot ") {
			continue
		}
		body, _, _ := strings.Cut(line, "Spoken words (verbatim):")
		for _, marker := range []string{" Motion peaks ", " Action beats ", " Mix peaks ", " Quiet mix ", " Pause ", " Mix pitch over thirds "} {
			if strings.Contains(body, marker) {
				return true
			}
		}
	}
	return false
}
