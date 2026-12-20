package flowrun

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"os/exec"
)

// This reports observed sound, never a claim that the dialogue is complete.
type takeTiming struct {
	Take      int     `json:"take"`
	SourceIn  float64 `json:"source_in"`
	SourceOut float64 `json:"source_out"`
	Rate      float64 `json:"rate"`
	CheckTail bool    `json:"check_tail"`
}

const rescueRate = 1.20

// Short model takes are decoded once. Looking only at the initial 12% of
// overrun misses a delayed closing word when the planned cut falls in a pause.
func fitGeneratedCut(ctx context.Context, c clipInfo, frames, fps int) (timedCut, bool, error) {
	target := float64(frames) / float64(fps)
	cut := timedCut{frames: frames, keep: target}
	if !c.audio || c.seconds <= target {
		return cut, false, nil
	}
	if c.seconds > 20 || c.seconds > target*1.5 {
		keep, err := fitSpokenTail(ctx, c, target)
		cut.keep = keep
		return cut, keep >= target*maxSpokenRate-.001 && keep < c.seconds, err
	}
	args := append([]string{"-nostdin", "-v", "error"}, localMedia(c.path)...)
	args = append(args, "-i", c.path, "-t", fmt.Sprintf("%.6f", c.seconds), "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
	pcm, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil {
		return cut, true, errors.New("后台拼接失败，请检查片段或改用本地拼接")
	}
	limit := min(c.seconds, target*maxSpokenRate)
	at := func(t float64) int { return min(len(pcm), 2*int(math.Round(t*8000))) }
	cut.keep = keptTail(pcm[at(target):at(limit)], target, limit)
	cut, review := fitActiveWindow(pcm, c.seconds, cut, fps)
	return cut, review, nil
}

func keptTail(pcm []byte, target, limit float64) float64 {
	_, end, _ := soundWindow(pcm)
	if end == 0 {
		return target
	}
	// Discard silent padding first and allow room for quiet final consonants.
	return min(limit, target+end+.12)
}

// Times are relative to the start of this buffer. Requiring two consecutive
// 20 ms windows above -40 dBFS avoids stretching a take for a single click.
func soundWindow(pcm []byte) (float64, float64, int) {
	const samples = 160
	const threshold = 328
	first, last, run, quiet := -1, 0, 0, 0
	for i := 0; i+2*samples <= len(pcm); i += 2 * samples {
		var energy int64
		for j := i; j < i+2*samples; j += 2 {
			v := int64(int16(binary.LittleEndian.Uint16(pcm[j:])))
			energy += v * v
		}
		if energy < samples*threshold*threshold {
			run = 0
			quiet++
			continue
		}
		run++
		if run >= 2 {
			if first < 0 {
				first = i/(2*samples) - 1
			}
			last = i/(2*samples) + 1
		}
	}
	return float64(first) * .02, float64(last) * .02, quiet
}

func fitActiveWindow(pcm []byte, seconds float64, cut timedCut, fps int) (timedCut, bool) {
	first, end, quiet := soundWindow(pcm)
	if first < 0 || end <= cut.keep {
		return cut, false
	}
	// Continuous tones, music beds and substantial unused tails are ambiguous.
	// Preserve their pacing and surface the boundary for human review.
	if quiet < 5 || seconds-end > .65 {
		return cut, true
	}
	target := float64(cut.frames) / float64(fps)
	stop := min(seconds, end+.20)
	// Keep the attack of soft consonants, avoid cutting picture preroll when
	// we can already reach the end, and seek on the delivery frame grid.
	shift := min(.45, max(0, first-.14))
	cut.start = math.Floor(min(shift, max(0, stop-target*maxSpokenRate))*float64(fps)) / float64(fps)
	cut.keep = min(stop-cut.start, target*rescueRate)
	return cut, cut.start+cut.keep < end+.04 && cut.start+cut.keep < seconds-.001
}
