package flowrun

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"

	"creator-backend/internal/agent"
	"creator-backend/internal/pubid"
)

var placeholderRe = regexp.MustCompile(`\{(\d+)\}`)

// FillTemplate is the Go port of opNodes.fillTemplate: {1} {2}… are replaced by
// the connected texts (a placeholder without text stays); without placeholders
// the texts are put in front of the template.
func FillTemplate(tpl string, texts []string) string {
	if placeholderRe.MatchString(tpl) {
		return placeholderRe.ReplaceAllStringFunc(tpl, func(m string) string {
			n, _ := strconv.Atoi(m[1 : len(m)-1])
			if n >= 1 && n <= len(texts) {
				return texts[n-1]
			}
			return m
		})
	}
	var parts []string
	for _, t := range []string{strings.Join(texts, "\n"), tpl} {
		if strings.TrimSpace(t) != "" {
			parts = append(parts, t)
		}
	}
	return strings.Join(parts, "\n")
}

// renderText is shared by saved apps and API runs. The canvas equivalent lives in opNodes.ts.
func renderText(args map[string]any, texts []string) (string, error) {
	str := func(key string) string { v, _ := args[key].(string); return v }
	mode := str("text_mode")
	if mode == "" || mode == "template" {
		out := FillTemplate(str("template"), texts)
		if m := placeholderRe.FindAllString(out, -1); len(m) > 0 {
			return "", fmt.Errorf("模板里的 %s 没有对应的文本输入", strings.Join(m, " "))
		}
		return out, nil
	}
	if mode == "director" {
		lines := append([]string(nil), texts...)
		for _, note := range [][2]string{{"light", "光线"}, {"composition", "构图"}, {"mood", "情绪"}} {
			if v := strings.TrimSpace(str(note[0])); v != "" && args[note[0]+"_off"] != true {
				lines = append(lines, note[1]+"："+v)
			}
		}
		if len(lines) == 0 {
			return "", errors.New("请启用至少一条导演便签或接入文本")
		}
		return strings.Join(lines, "\n"), nil
	}
	if len(texts) == 0 {
		return "", errors.New("请先接入文本")
	}
	switch mode {
	case "join":
		sep := str("separator")
		if sep == "" {
			sep = "\n"
		}
		return strings.Join(texts, sep), nil
	case "pick", "line":
		if mode == "line" {
			lines := make([]string, 0)
			for _, t := range texts {
				for _, line := range strings.Split(t, "\n") {
					if v := strings.TrimSpace(line); v != "" {
						lines = append(lines, v)
					}
				}
			}
			texts = lines
		}
		n := 1
		if v, ok := args["position"]; ok {
			n, _ = strconv.Atoi(fmt.Sprint(v))
		}
		if n < 1 || n > 999 || n > len(texts) {
			return "", fmt.Errorf("序号超出范围，当前共有 %d 项", len(texts))
		}
		return texts[n-1], nil
	case "replace":
		find, repl := str("find_text"), str("replacement")
		if find == "" {
			return "", errors.New("请填写要查找的文字")
		}
		src := strings.Join(texts, "\n")
		// Match JS string length and bound the expansion before allocating the output.
		size := func(s string) int { return len(utf16.Encode([]rune(s))) }
		if size(src)+strings.Count(src, find)*(size(repl)-size(find)) > 262144 {
			return "", errors.New("替换后的文本过长")
		}
		return strings.ReplaceAll(src, find, repl), nil
	}
	return "", errors.New("未知的文本处理方式")
}

// extract pulls the outputs downstream steps consume out of a tool result.
func extract(res map[string]any) (vals []Value, text string, cost float64) {
	var m map[string]any
	if b, err := json.Marshal(res); err == nil {
		_ = json.Unmarshal(b, &m)
	}
	str := func(v any) string { s, _ := v.(string); return s }
	list := func(k string) []any { l, _ := m[k].([]any); return l }
	cost, _ = m["cost_usd"].(float64)
	text = str(m["text"])
	talentID := pubid.FromAny(m["talent_id"])
	group := str(m["group"])
	if group == "" && talentID > 0 {
		group = agent.TalentGroup(talentID)
	}
	if imgs := list("images"); len(imgs) > 0 {
		remotes, sizes, views := list("remote_urls"), list("sizes"), list("views")
		for i, u := range imgs {
			v := Value{Kind: "image", URL: str(u), Group: group, TalentID: pubid.ID(talentID)}
			if i < len(remotes) {
				v.RemoteURL = str(remotes[i])
			}
			if i < len(sizes) {
				if wh, ok := sizes[i].([]any); ok && len(wh) == 2 {
					w, _ := wh[0].(float64)
					h, _ := wh[1].(float64)
					v.Width, v.Height = int(w), int(h)
				}
			}
			if i < len(views) {
				v.View = str(views[i])
			}
			if v.URL != "" {
				vals = append(vals, v)
			}
		}
		return vals, text, cost
	}
	if str(m["kind"]) == "video" && str(m["url"]) != "" {
		vals = append(vals, Value{
			Kind:      "video",
			URL:       str(m["url"]),
			RemoteURL: str(m["remote_url"]),
			Poster:    str(m["poster_url"]),
			Width:     intAny(m["width"]),
			Height:    intAny(m["height"]),
		})
	}
	return vals, text, cost
}

func intAny(v any) int {
	switch x := v.(type) {
	case int:
		return x
	case int64:
		return int(x)
	case float64:
		return int(x)
	default:
		return 0
	}
}
