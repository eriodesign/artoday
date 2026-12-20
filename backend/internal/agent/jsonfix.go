package agent

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

// Model responses can contain fenced JSON, prose with braces, unescaped line breaks,
// trailing commas or typographic quotes. Extract the first complete JSON object
// and attempt minimal repairs only if parsing fails.

var errNoJSON = errors.New("视觉模型返回的不是有效 JSON")

var trailingComma = regexp.MustCompile(`,\s*([}\]])`)

// parseJSONObject extracts and parses the first complete JSON object in text.
func parseJSONObject(text string) (map[string]any, error) {
	for _, cand := range jsonCandidates(text) {
		var out map[string]any
		if json.Unmarshal([]byte(cand), &out) == nil {
			return out, nil
		}
		if json.Unmarshal([]byte(repairJSON(cand)), &out) == nil {
			return out, nil
		}
	}
	return nil, errNoJSON
}

// jsonCandidates returns balanced {...} spans in order of appearance.
func jsonCandidates(text string) []string {
	s := strings.TrimSpace(text)
	s = strings.ReplaceAll(s, "```json", "```")
	var out []string
	for start := strings.IndexByte(s, '{'); start >= 0 && len(out) < 4; {
		end := balancedEnd(s, start)
		if end < 0 {
			// For truncated responses, keep the remaining candidate and repair its closing delimiters.
			out = append(out, s[start:])
			break
		}
		out = append(out, s[start:end+1])
		next := strings.IndexByte(s[end+1:], '{')
		if next < 0 {
			break
		}
		start = end + 1 + next
	}
	return out
}

// balancedEnd finds the index of the brace closing the object opened at start,
// ignoring braces inside strings.
func balancedEnd(s string, start int) int {
	depth := 0
	inStr := false
	esc := false
	for i := start; i < len(s); i++ {
		c := s[i]
		if inStr {
			switch {
			case esc:
				esc = false
			case c == '\\':
				esc = true
			case c == '"':
				inStr = false
			}
			continue
		}
		switch c {
		case '"':
			inStr = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return -1
}

// repairJSON fixes the common model mistakes: raw newlines / tabs inside
// strings, curly quotes used as delimiters, trailing commas and missing
// closing brackets of a truncated object.
func repairJSON(s string) string {
	s = strings.NewReplacer("“", `"`, "”", `"`).Replace(s)
	var b strings.Builder
	inStr := false
	esc := false
	var stack []byte
	for i := 0; i < len(s); i++ {
		c := s[i]
		if inStr {
			switch {
			case esc:
				esc = false
			case c == '\\':
				esc = true
			case c == '"':
				inStr = false
			case c == '\n':
				b.WriteString(`\n`)
				continue
			case c == '\r':
				continue
			case c == '\t':
				b.WriteString(`\t`)
				continue
			}
			b.WriteByte(c)
			continue
		}
		switch c {
		case '"':
			inStr = true
		case '{', '[':
			stack = append(stack, c)
		case '}', ']':
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
		}
		b.WriteByte(c)
	}
	if inStr {
		b.WriteByte('"')
	}
	for i := len(stack) - 1; i >= 0; i-- {
		if stack[i] == '{' {
			b.WriteByte('}')
		} else {
			b.WriteByte(']')
		}
	}
	return trailingComma.ReplaceAllString(b.String(), "$1")
}
