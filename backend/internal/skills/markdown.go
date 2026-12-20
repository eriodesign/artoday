package skills

import (
	"fmt"
	"strings"
)

// ParseSkillMarkdown parses a SKILL.md document with optional YAML-style
// frontmatter delimited by `---` lines. Compatible with standard Claude /
// Agent SKILL.md conventions (name, slug, description, category, trigger_mode,
// triggers, examples, preferred_mode, aspect_ratio, resolution, text_style).
func ParseSkillMarkdown(raw string) (UpsertInput, error) {
	text := strings.ReplaceAll(strings.TrimPrefix(raw, "\uFEFF"), "\r\n", "\n")
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return UpsertInput{}, BadInput("empty_skill_markdown", "导入内容不能为空")
	}

	var in UpsertInput
	body := trimmed

	if strings.HasPrefix(trimmed, "---\n") || trimmed == "---" {
		rest := strings.TrimPrefix(trimmed, "---\n")
		lines := strings.Split(rest, "\n")
		endIdx := -1
		for i, line := range lines {
			if strings.TrimSpace(line) == "---" {
				endIdx = i
				break
			}
		}
		if endIdx >= 0 {
			fmLines := lines[:endIdx]
			body = strings.TrimSpace(strings.Join(lines[endIdx+1:], "\n"))
			parseFrontmatter(fmLines, &in)
		}
	}

	in.Instructions = body
	// If frontmatter omitted name, try first markdown heading (# Title)
	if strings.TrimSpace(in.Name) == "" {
		for _, line := range strings.Split(body, "\n") {
			l := strings.TrimSpace(line)
			if strings.HasPrefix(l, "#") {
				title := strings.TrimSpace(strings.TrimLeft(l, "#"))
				if title != "" {
					in.Name = title
					break
				}
			}
		}
	}
	if strings.TrimSpace(in.Name) == "" {
		in.Name = "未命名 Skill"
	}
	return in, nil
}

func parseFrontmatter(lines []string, in *UpsertInput) {
	currentListKey := ""
	for _, rawLine := range lines {
		line := strings.TrimRight(rawLine, " \t")
		trim := strings.TrimSpace(line)
		if trim == "" || strings.HasPrefix(trim, "#") {
			continue
		}
		// List item under previous key: "  - value"
		if strings.HasPrefix(trim, "- ") && currentListKey != "" {
			val := unquoteYAML(strings.TrimSpace(trim[2:]))
			if val != "" {
				switch currentListKey {
				case "triggers", "keywords", "tags":
					in.Triggers = append(in.Triggers, val)
				case "examples":
					in.Examples = append(in.Examples, val)
				}
			}
			continue
		}
		idx := strings.IndexByte(trim, ':')
		if idx <= 0 {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(trim[:idx]))
		val := strings.TrimSpace(trim[idx+1:])
		currentListKey = ""

		if val == "" {
			// Multiline list follows
			currentListKey = key
			continue
		}
		switch key {
		case "name", "title":
			in.Name = unquoteYAML(val)
		case "slug", "command", "id":
			in.Slug = unquoteYAML(val)
		case "description", "desc", "summary":
			in.Description = unquoteYAML(val)
		case "category":
			in.Category = unquoteYAML(val)
		case "trigger_mode", "mode", "activation":
			in.TriggerMode = unquoteYAML(val)
		case "triggers", "keywords", "tags":
			in.Triggers = append(in.Triggers, parseInlineList(val)...)
		case "examples":
			in.Examples = append(in.Examples, parseInlineList(val)...)
		case "preferred_mode":
			in.Config.PreferredMode = unquoteYAML(val)
		case "aspect_ratio":
			in.Config.AspectRatio = unquoteYAML(val)
		case "resolution":
			in.Config.Resolution = unquoteYAML(val)
		case "image_model":
			in.Config.ImageModel = unquoteYAML(val)
		case "video_model":
			in.Config.VideoModel = unquoteYAML(val)
		case "text_style":
			in.Config.TextStyle = unquoteYAML(val)
		}
	}
}

func parseInlineList(val string) []string {
	s := strings.TrimSpace(val)
	if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
		s = s[1 : len(s)-1]
	}
	parts := strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == '，' })
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if u := unquoteYAML(strings.TrimSpace(p)); u != "" {
			out = append(out, u)
		}
	}
	return out
}

func unquoteYAML(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 {
		if (s[0] == '"' && s[len(s)-1] == '"') || (s[0] == '\'' && s[len(s)-1] == '\'') {
			s = s[1 : len(s)-1]
			s = strings.ReplaceAll(s, `\"`, `"`)
			s = strings.ReplaceAll(s, `\'`, `'`)
		}
	}
	return strings.TrimSpace(s)
}

func quoteYAMLScalar(s string) string {
	s = strings.ReplaceAll(s, "\n", " ")
	if strings.ContainsAny(s, ":#[]{}'\",&*!|>%@`") || strings.HasPrefix(s, "-") || strings.HasPrefix(s, " ") || strings.HasSuffix(s, " ") {
		return fmt.Sprintf("%q", s)
	}
	return s
}

// FormatSkillMarkdown serializes a Skill into a clean, portable SKILL.md document.
func FormatSkillMarkdown(s Skill) string {
	if s.isFilmSource() {
		return s.Instructions
	}
	var b strings.Builder
	b.WriteString("---\n")
	b.WriteString("name: " + quoteYAMLScalar(s.Name) + "\n")
	b.WriteString("slug: " + quoteYAMLScalar(s.Slug) + "\n")
	if s.Description != "" {
		b.WriteString("description: " + quoteYAMLScalar(s.Description) + "\n")
	}
	b.WriteString("category: " + quoteYAMLScalar(s.Category) + "\n")
	b.WriteString("trigger_mode: " + quoteYAMLScalar(s.TriggerMode) + "\n")
	if len(s.Triggers) > 0 {
		b.WriteString("triggers:\n")
		for _, t := range s.Triggers {
			b.WriteString("  - " + quoteYAMLScalar(t) + "\n")
		}
	}
	if len(s.Examples) > 0 {
		b.WriteString("examples:\n")
		for _, ex := range s.Examples {
			b.WriteString("  - " + quoteYAMLScalar(ex) + "\n")
		}
	}
	if s.Config.PreferredMode != "" {
		b.WriteString("preferred_mode: " + quoteYAMLScalar(s.Config.PreferredMode) + "\n")
	}
	if s.Config.AspectRatio != "" {
		b.WriteString("aspect_ratio: " + quoteYAMLScalar(s.Config.AspectRatio) + "\n")
	}
	if s.Config.Resolution != "" {
		b.WriteString("resolution: " + quoteYAMLScalar(s.Config.Resolution) + "\n")
	}
	if s.Config.TextStyle != "" {
		b.WriteString("text_style: " + quoteYAMLScalar(s.Config.TextStyle) + "\n")
	}
	b.WriteString("---\n\n")
	b.WriteString(strings.TrimSpace(s.Instructions))
	b.WriteString("\n")
	return b.String()
}
