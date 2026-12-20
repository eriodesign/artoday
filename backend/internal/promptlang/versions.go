package promptlang

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

type Version struct {
	Title    string `json:"title,omitempty"`
	Text     string `json:"text,omitempty"`
	Analysis string `json:"analysis,omitempty"`
}
type Versions map[string]Version

var Languages = []string{"zh", "en", "ja", "ko", "es", "fr", "de"}

func (v Versions) Valid() bool {
	for code, entry := range v {
		switch code {
		case "zh", "en", "ja", "ko", "es", "fr", "de":
		default:
			return false
		}
		if utf8.RuneCountInString(entry.Text) > 20000 || utf8.RuneCountInString(entry.Title) > 512 || utf8.RuneCountInString(entry.Analysis) > 20000 {
			return false
		}
	}
	return true
}

func (v Versions) First(zh, en string) string {
	for _, code := range Languages {
		if code == "zh" && strings.TrimSpace(zh) != "" {
			return zh
		}
		if code == "en" && strings.TrimSpace(en) != "" {
			return en
		}
		if text := v[code].Text; strings.TrimSpace(text) != "" {
			return text
		}
	}
	return ""
}

// Patch preserves omitted fields, including existing text on title-only updates.
func (v *Versions) Patch(raw any) bool {
	data, err := json.Marshal(raw)
	var updates map[string]json.RawMessage
	if err != nil || json.Unmarshal(data, &updates) != nil || updates == nil {
		return false
	}
	next := make(Versions)
	for code, original := range *v {
		next[code] = original
	}
	for code, change := range updates {
		entry := next[code]
		if string(change) == "null" || json.Unmarshal(change, &entry) != nil {
			return false
		}
		next[code] = entry
	}
	if !next.Valid() {
		return false
	}
	*v = next
	return true
}
