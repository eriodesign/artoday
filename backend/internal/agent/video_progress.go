package agent

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"
)

// VideoProgress augments the headless status callback for the video workbench.
// DraftScript is a replacement snapshot of the spoken lines, never raw JSON.
type VideoProgress struct {
	Text        string
	Percent     int
	Provider    bool
	DraftScript string
}

type videoProgressKey struct{}

func WithVideoProgress(ctx context.Context, report func(VideoProgress)) context.Context {
	return context.WithValue(ctx, videoProgressKey{}, report)
}

func videoProgressFrom(ctx context.Context) func(VideoProgress) {
	report, _ := ctx.Value(videoProgressKey{}).(func(VideoProgress))
	return report
}

// Read only the top-level JSON string named script. A nested field, quoted
// example, prompt or reasoning block must not become visible while typing.
func spokenDraft(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	raw = strings.TrimPrefix(raw, "```json")
	raw = strings.TrimPrefix(raw, "```")
	dec := json.NewDecoder(strings.NewReader(raw))
	if start, err := dec.Token(); err != nil || start != json.Delim('{') {
		return "", false
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return "", false
		}
		if key != "script" {
			var skip json.RawMessage
			if dec.Decode(&skip) != nil {
				return "", false
			}
			continue
		}
		var line string
		pos := dec.InputOffset()
		if dec.Decode(&line) == nil {
			return line, true
		}
		// Only complete an unfinished JSON string. Incomplete escapes and
		// surrogate pairs wait for the next chunk instead of corrupting UTF-8.
		tail, ok := strings.CutPrefix(strings.TrimSpace(raw[pos:]), ":")
		if !ok || json.Unmarshal([]byte(tail+"\""), &line) != nil || strings.ContainsRune(line, utf8.RuneError) {
			return "", false
		}
		return line, false
	}
	return "", false
}

// Each strict-JSON retry starts with its own bounded parser. The complete
// response is still parsed, validated and billed by the normal vision path.
func videoScriptDeltas(report func(VideoProgress)) func(string) {
	if report == nil {
		return nil
	}
	var buf strings.Builder
	var last string
	var done bool
	return func(delta string) {
		if done || buf.Len()+len(delta) > 32<<10 {
			done = true
			return
		}
		buf.WriteString(delta)
		if !strings.Contains(buf.String(), `"script"`) {
			return
		}
		draft, complete := spokenDraft(buf.String())
		done = complete
		if draft != "" && draft != last {
			last = draft
			report(VideoProgress{Text: "正在编写口播台词…", Percent: 70, DraftScript: truncateText(draft, 2000)})
		}
	}
}
