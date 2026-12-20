package handlers

import (
	"fmt"
	"html"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// All cue boundaries are in seconds on the current asset's playback clock.
type transcriptCue struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Text  string  `json:"text"`
}

var vttTag = regexp.MustCompile(`<[^>\n]*>`)

func cueTime(raw string) (float64, bool) {
	parts := strings.Split(strings.ReplaceAll(strings.TrimSpace(raw), ",", "."), ":")
	if len(parts) > 3 {
		return 0, false
	}
	var value float64
	for i, part := range parts {
		number, err := strconv.ParseFloat(part, 64)
		if err != nil || number < 0 || (i > 0 && number >= 60) || math.IsInf(number, 0) || math.IsNaN(number) {
			return 0, false
		}
		value = value*60 + number
	}
	return value, true
}

func cueField(row map[string]any, keys ...string) (float64, bool) {
	for _, key := range keys {
		if v, ok := row[key]; ok {
			if n, valid := cueTime(fmt.Sprint(v)); valid {
				if strings.HasSuffix(key, "_ms") || strings.HasSuffix(key, "Ms") {
					n /= 1000
				}
				return n, true
			}
		}
	}
	return 0, false
}

// Only timestamped rows are eligible for clipping. Never invent timing for
// a provider that returned the transcript as one string.
func parseVTT(s string) []transcriptCue {
	var cues []transcriptCue
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	for i := 0; i < len(lines); i++ {
		from, rest, ok := strings.Cut(lines[i], "-->")
		if !ok {
			continue
		}
		fields := strings.Fields(rest)
		start, valid := cueTime(from)
		if !valid || len(fields) == 0 {
			continue
		}
		end, valid := cueTime(fields[0])
		if !valid || end <= start {
			continue
		}
		var parts []string
		for i+1 < len(lines) && strings.TrimSpace(lines[i+1]) != "" && !strings.Contains(lines[i+1], "-->") {
			i++
			parts = append(parts, strings.TrimSpace(lines[i]))
		}
		text := strings.TrimSpace(html.UnescapeString(vttTag.ReplaceAllString(strings.Join(parts, " "), "")))
		if text != "" {
			cues = append(cues, transcriptCue{start, end, text})
		}
	}
	return cues
}

func (out *scrapedVideoInfo) readTranscript(data map[string]any) {
	for _, key := range []string{"transcript_with_timestamp", "transcript", "transcripts", "transcript_only_text"} {
		var parts []string
		var cues []transcriptCue
		addText := func(s string) {
			if s = strings.TrimSpace(s); s == "" {
				return
			}
			if strings.Contains(s, "-->") || strings.HasPrefix(s, "WEBVTT") {
				cues = append(cues, parseVTT(s)...)
			} else {
				parts = append(parts, s)
			}
		}
		switch raw := data[key].(type) {
		case string:
			addText(raw)
		case []any:
			for _, item := range raw {
				switch v := item.(type) {
				case string:
					addText(v)
				case map[string]any:
					text := firstNonEmptyHandler(strFieldMap(v, "text"), strFieldMap(v, "transcript"))
					start, hasStart := cueField(v, "start", "start_time", "startTime", "start_ms", "startMs", "timestamp", "offset")
					end, hasEnd := cueField(v, "end", "end_time", "endTime", "end_ms", "endMs")
					if !hasEnd {
						if d, ok := cueField(v, "duration", "duration_ms", "durationMs"); ok {
							end = start + d
						}
					}
					if hasStart && end > start && text != "" {
						cues = append(cues, transcriptCue{start, end, text})
					} else {
						addText(text)
					}
				}
			}
		}
		if len(cues) > 0 {
			sort.SliceStable(cues, func(i, j int) bool { return cues[i].Start < cues[j].Start })
			out.TranscriptCues = clipTranscriptCues(cues, 0, 0)
			out.Transcript = transcriptFromCues(out.TranscriptCues)
			return
		}
		if len(parts) > 0 && out.Transcript == "" {
			out.Transcript = truncateRunes(strings.Join(parts, " "), 4000)
		}
	}
}

func clipTranscriptCues(cues []transcriptCue, start, end float64) []transcriptCue {
	var result []transcriptCue
	const maxCues = 2000
	remaining := 24000
	for _, cue := range cues {
		if end > 0 {
			cue.End = min(cue.End, end)
		}
		cue.Start = math.Round((max(cue.Start, start)-start)*1000) / 1000
		cue.End = math.Round((cue.End-start)*1000) / 1000
		if cue.End <= cue.Start || cue.Text == "" || (len(result) > 0 && cue == result[len(result)-1]) {
			continue
		}
		if remaining <= 0 || len(result) >= maxCues {
			break
		}
		text := []rune(cue.Text)
		text = text[:min(remaining, len(text))]
		cue.Text = string(text)
		remaining -= len(text)
		result = append(result, cue)
	}
	return result
}

func transcriptFromCues(cues []transcriptCue) string {
	parts := make([]string, 0, len(cues))
	for _, cue := range cues {
		parts = append(parts, cue.Text)
	}
	return truncateRunes(strings.Join(parts, " "), 4000)
}
