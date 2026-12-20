// Package motiontemplates serves curated self-contained HTML/GSAP motion scene
// templates ported from heygen-com/hyperframes (Apache-2.0, commit 3b13ee8c)
// together with structured motion and sound design rules adapted from
// LottieFiles/motion-design-skill (MIT, commit d77a9fc8) and HyperFrames.
package motiontemplates

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/json"
	"io"
	"strings"
	"sync"
)

//go:embed catalog.json.gz
var catalogGZ []byte

// TemplateSummary holds searchable metadata without the HTML payload.
type TemplateSummary struct {
	ID            string   `json:"id"`
	Kind          string   `json:"kind"`
	Category      string   `json:"category"`
	Title         string   `json:"title"`
	TitleZh       string   `json:"title_zh"`
	Description   string   `json:"description"`
	Tags          []string `json:"tags"`
	Duration      float64  `json:"duration"`
	Width         int      `json:"width"`
	Height        int      `json:"height"`
	PreviewPoster string   `json:"preview_poster,omitempty"`
	PreviewVideo  string   `json:"preview_video,omitempty"`
	SourceURL     string   `json:"source_url"`
	License       string   `json:"license"`
}

// Template includes the editable self-contained HTML/GSAP composition source.
type Template struct {
	TemplateSummary
	HTML string `json:"html"`
}

// CategoryCount reports available templates per category.
type CategoryCount struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	LabelZh string `json:"label_zh"`
	Count   int    `json:"count"`
}

// SearchResult is returned by Search.
type SearchResult struct {
	Total      int               `json:"total"`
	Offset     int               `json:"offset"`
	Limit      int               `json:"limit"`
	Categories []CategoryCount   `json:"categories"`
	Items      []TemplateSummary `json:"items"`
	Upstream   string            `json:"upstream"`
	Commit     string            `json:"commit"`
	License    string            `json:"license"`
}

type catalogFile struct {
	Upstream  string     `json:"upstream"`
	Commit    string     `json:"commit"`
	License   string     `json:"license"`
	Copyright string     `json:"copyright"`
	Templates []Template `json:"templates"`
}

var (
	loadOnce sync.Once
	loaded   catalogFile
	byID     map[string]Template
)

var categoryOrder = []struct {
	id, en, zh string
}{
	{"captions", "Captions & Subtitles", "动态字幕"},
	{"lower-third", "Lower Thirds", "人名条 / 角标"},
	{"typography", "Typography & CTA", "标题与收尾卡"},
	{"data-viz", "Data & Charts", "数据图表"},
	{"transition", "Transitions", "动效转场"},
	{"ui-overlay", "UI & Overlays", "界面与叠加层"},
	{"background-camera", "Background & Camera", "背景与运镜"},
}

func ensureLoaded() {
	loadOnce.Do(func() {
		gz, err := gzip.NewReader(bytes.NewReader(catalogGZ))
		if err != nil {
			return
		}
		defer gz.Close()
		raw, err := io.ReadAll(gz)
		if err != nil {
			return
		}
		if err := json.Unmarshal(raw, &loaded); err != nil {
			return
		}
		byID = make(map[string]Template, len(loaded.Templates))
		for _, tpl := range loaded.Templates {
			byID[tpl.ID] = tpl
		}
	})
}

// Categories returns all category labels and counts.
func Categories() []CategoryCount {
	ensureLoaded()
	counts := make(map[string]int, len(categoryOrder))
	for _, tpl := range loaded.Templates {
		counts[tpl.Category]++
	}
	out := make([]CategoryCount, 0, len(categoryOrder))
	for _, c := range categoryOrder {
		out = append(out, CategoryCount{ID: c.id, Label: c.en, LabelZh: c.zh, Count: counts[c.id]})
	}
	return out
}

// Search filters curated motion templates by query, category, and tag.
func Search(query, category, tag string, offset, limit int) SearchResult {
	ensureLoaded()
	q := strings.ToLower(strings.TrimSpace(query))
	cat := strings.ToLower(strings.TrimSpace(category))
	tg := strings.ToLower(strings.TrimSpace(tag))
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = 30
	}
	if limit > 100 {
		limit = 100
	}

	var matched []TemplateSummary
	for _, tpl := range loaded.Templates {
		if cat != "" && cat != "all" && strings.ToLower(tpl.Category) != cat {
			continue
		}
		if tg != "" {
			hasTag := false
			for _, t := range tpl.Tags {
				if strings.ToLower(t) == tg {
					hasTag = true
					break
				}
			}
			if !hasTag {
				continue
			}
		}
		if q != "" {
			hay := strings.ToLower(tpl.ID + " " + tpl.Title + " " + tpl.TitleZh + " " + tpl.Description + " " + tpl.Category + " " + strings.Join(tpl.Tags, " "))
			tokens := strings.Fields(q)
			allHit := true
			for _, tok := range tokens {
				if !strings.Contains(hay, tok) {
					allHit = false
					break
				}
			}
			if !allHit {
				continue
			}
		}
		matched = append(matched, tpl.TemplateSummary)
	}

	total := len(matched)
	end := min(total, offset+limit)
	var page []TemplateSummary
	if offset < total {
		page = matched[offset:end]
	} else {
		page = []TemplateSummary{}
	}
	return SearchResult{
		Total:      total,
		Offset:     offset,
		Limit:      limit,
		Categories: Categories(),
		Items:      page,
		Upstream:   loaded.Upstream,
		Commit:     loaded.Commit,
		License:    loaded.License,
	}
}

// Get returns a single motion template including its editable HTML/GSAP source.
func Get(id string) (Template, bool) {
	ensureLoaded()
	tpl, ok := byID[strings.TrimSpace(id)]
	return tpl, ok
}
