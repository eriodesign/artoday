package flowrun

import (
	"context"
	"fmt"
	"math"
	"os/exec"
	"slices"

	"creator-backend/internal/videoanalysis"
)

// Only reframe an unexpected jump *within* a shot. The source determines
// where cuts belong. Registration uses the actual rendered frames either
// side of the join and never pastes a source pixel over the new product.
const matchW, matchH = 48, 80
const matchArea = matchW * matchH

type openingCrop struct{ zoom, left, top float64 }

func (p openingCrop) filter(w, h, fps int) string {
	if p.zoom <= 1 {
		return ""
	}
	// One output per input, with smooth deceleration to the original framing.
	return fmt.Sprintf(",zoompan=d=1:s=%dx%d:fps=%d:z='1+%.6f*(1+cos(PI*min(1,on/%d)))/2':x='(iw-iw/zoom)*%.6f':y='(ih-ih/zoom)*%.6f',setsar=1", w, h, fps, p.zoom-1, max(1, int(math.Round(float64(fps)*.8))), p.left, p.top)
}

func cropResidual(left, right []byte, p openingCrop) float64 {
	var value float64
	for y := 4; y < matchH-4; y++ {
		ry := int((float64(y)+.5)/p.zoom + p.top*matchH*(1-1/p.zoom))
		for x := 3; x < matchW-3; x++ {
			rx := int((float64(x)+.5)/p.zoom + p.left*matchW*(1-1/p.zoom))
			// Limit the influence of bright background features.
			value += min(80., math.Abs(float64(left[y*matchW+x])-float64(right[ry*matchW+rx])))
		}
	}
	return value / ((matchH - 8) * (matchW - 6))
}

func matchOpening(samples []byte) (openingCrop, bool) {
	if len(samples) != 6*matchArea {
		return openingCrop{}, false
	}
	residual := func(p openingCrop) [3]float64 {
		var result [3]float64
		for i := range result {
			result[i] = cropResidual(samples[(2-i)*matchArea:], samples[(3+i)*matchArea:], p)
		}
		return result
	}
	baseline := residual(openingCrop{zoom: 1})
	if baseline[0] < 12 {
		return openingCrop{}, false
	}
	var best openingCrop
	ratio := .82
	for z := 6; z <= 24; z += 2 {
		for x := 2; x <= 6; x++ {
			for y := 1; y <= 8; y++ {
				p := openingCrop{1 + float64(z)/100, float64(x) / 8, float64(y) / 8}
				r := residual(p)
				// Require independent improvement across all three pairs,
				// not a single coincidental alignment during a gesture.
				worst := max(r[0]/baseline[0], r[1]/baseline[1], r[2]/baseline[2])
				if worst < ratio && r[0] < 28 {
					ratio, best = worst, p
				}
			}
		}
	}
	return best, best.zoom > 1
}

func directorReframe(ctx context.Context, movie string, cuts []timedCut, fps int, seams []videoanalysis.ReviewSeam) []timedCut {
	if fps < 10 || fps > 60 {
		return nil
	}
	var plan []timedCut
	frames := 0
	for i, cut := range cuts {
		at := float64(frames) / float64(fps)
		frames += cut.frames
		if i == 0 || cut.frames < fps || cuts[i-1].frames < 6 || !slices.ContainsFunc(seams, func(s videoanalysis.ReviewSeam) bool { return s.Jump && math.Abs(s.At-at) < .5/float64(fps) }) {
			continue
		}
		args := append([]string{"-nostdin", "-v", "error", "-threads", "1"}, localMedia(movie)...)
		// Seek a fraction of a frame early to avoid crossing the target PTS.
		args = append(args, "-ss", fmt.Sprintf("%.7f", at-3.2/float64(fps)), "-i", movie, "-an", "-frames:v", "6", "-vf", fmt.Sprintf("scale=%d:%d:flags=area,format=gray", matchW, matchH), "-f", "rawvideo", "-")
		samples, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
		if err != nil {
			continue
		}
		if p, ok := matchOpening(samples); ok {
			if plan == nil {
				plan = slices.Clone(cuts)
			}
			plan[i].opening = p
		}
	}
	return plan
}
