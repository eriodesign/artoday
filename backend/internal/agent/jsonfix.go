package agent

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

// 模型返回的 JSON 经常不干净：包在 ```json 代码块里、前后带说明文字（说明里也可能有花括号）、
// 字符串里直接换行、对象末尾多逗号、用了中文引号。这里先取出第一个完整的 JSON 对象，
// 解析失败再做最小修复，尽量不因为格式问题让整个工具失败。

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
			// 输出被截断：把剩下的部分当作一个候选，修复时补齐括号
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
