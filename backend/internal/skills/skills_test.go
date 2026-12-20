package skills

import (
	"strings"
	"testing"

	"creator-backend/internal/pubid"
)

func TestMarkdownRoundTrip(t *testing.T) {
	orig := Skill{
		Slug:         "minimalist-poster",
		Name:         "极简瑞士海报",
		Description:  "使用瑞士网格与高对比留白设计商业海报",
		Category:     "design",
		TriggerMode:  TriggerAuto,
		Triggers:     []string{"海报", "极简", "瑞士网格"},
		Examples:     []string{"做一张秋季新品极简海报"},
		Config:       SkillConfig{PreferredMode: "agent", AspectRatio: "3:4", Resolution: "2K", TextStyle: "modern_sans"},
		Instructions: "# 执行步骤\n\n1. 保留 30% 以上负空间。\n2. 标题文字逐字传入 text 参数。",
	}

	md := FormatSkillMarkdown(orig)
	parsed, err := ParseSkillMarkdown(md)
	if err != nil {
		t.Fatalf("ParseSkillMarkdown failed: %v", err)
	}
	if parsed.Name != orig.Name {
		t.Fatalf("name mismatch: got %q want %q", parsed.Name, orig.Name)
	}
	if parsed.Slug != orig.Slug {
		t.Fatalf("slug mismatch: got %q want %q", parsed.Slug, orig.Slug)
	}
	if parsed.Description != orig.Description {
		t.Fatalf("desc mismatch: got %q want %q", parsed.Description, orig.Description)
	}
	if parsed.Category != orig.Category || parsed.TriggerMode != orig.TriggerMode {
		t.Fatalf("category/trigger mismatch: %+v", parsed)
	}
	if len(parsed.Triggers) != 3 || parsed.Triggers[0] != "海报" {
		t.Fatalf("triggers mismatch: %+v", parsed.Triggers)
	}
	if len(parsed.Examples) != 1 || parsed.Examples[0] != orig.Examples[0] {
		t.Fatalf("examples mismatch: %+v", parsed.Examples)
	}
	if parsed.Config.AspectRatio != "3:4" || parsed.Config.TextStyle != "modern_sans" {
		t.Fatalf("config mismatch: %+v", parsed.Config)
	}
	if !strings.Contains(parsed.Instructions, "保留 30% 以上负空间") {
		t.Fatalf("instructions mismatch: %q", parsed.Instructions)
	}
}

func TestParsePlainSkillMarkdownWithoutSlug(t *testing.T) {
	raw := "---\nname: Custom Editorial Look\ndescription: High-fashion lookbook direction\ntriggers: [editorial, magazine]\n---\n\nAlways shoot on medium format."
	in, err := ParseSkillMarkdown(raw)
	if err != nil {
		t.Fatalf("parse failed: %v", err)
	}
	v, err := ValidateAndNormalize(in, "fallback-1")
	if err != nil {
		t.Fatalf("validate failed: %v", err)
	}
	if v.Slug != "custom-editorial-look" {
		t.Fatalf("expected derived slug custom-editorial-look, got %q", v.Slug)
	}
	if len(v.Triggers) != 2 {
		t.Fatalf("expected 2 triggers, got %v", v.Triggers)
	}
}

func TestResolveFromListPriorityAndDynamicActivation(t *testing.T) {
	all := []Skill{
		{
			ID: pubid.ID(1), Scope: ScopeSystem, Slug: "main-set", Name: "系统主图",
			Description: "系统内置主图专家", TriggerMode: TriggerAuto, Triggers: []string{"主图", "白底"},
			Instructions: "SYS_MAIN_RULES", Enabled: true, Config: SkillConfig{AspectRatio: "1:1"},
		},
		{
			ID: pubid.ID(2), Scope: ScopeUser, Slug: "main-set", Name: "我的定制主图",
			Description: "个人定制主图", TriggerMode: TriggerAuto, Triggers: []string{"主图"},
			Instructions: "USER_MAIN_RULES", Enabled: true, Config: SkillConfig{AspectRatio: "3:4"},
		},
		{
			ID: pubid.ID(3), Scope: ScopeUser, Slug: "brand-tone", Name: "品牌调性规范",
			Description: "始终保持极简调性", TriggerMode: TriggerAlways,
			Instructions: "ALWAYS_BRAND_TONE", Enabled: true,
		},
		{
			ID: pubid.ID(4), Scope: ScopeSystem, Slug: "video-dir", Name: "短视频导演",
			Description: "商业广告分镜与运镜", TriggerMode: TriggerAuto, Triggers: []string{"短视频", "分镜"},
			Instructions: "VIDEO_DIRECTOR_RULES", Enabled: true,
		},
		{
			ID: pubid.ID(5), Scope: ScopeSystem, Slug: "manual-only", Name: "手动大师",
			Description: "仅手动调用", TriggerMode: TriggerManual, Triggers: []string{"主图"},
			Instructions: "MANUAL_RULES", Enabled: true,
		},
	}

	// Test /slug override (user skill overrides system skill on same slug!) + always skill + catalog
	ts := ResolveFromList(all, nil, "/main-set 给这件外套出 4 张主图")
	if ts.CleanPrompt != "给这件外套出 4 张主图" {
		t.Fatalf("expected /main-set stripped, got %q", ts.CleanPrompt)
	}
	if !ts.HasExplicit() {
		t.Fatalf("expected HasExplicit=true for /slug invocation")
	}
	if len(ts.Active) < 2 {
		t.Fatalf("expected at least /main-set + always skill active, got %d", len(ts.Active))
	}
	if ts.Active[0].Skill.ID.Int64() != 2 || ts.Active[0].Reason != "slash" {
		t.Fatalf("expected user skill #2 to win /main-set slash, got id=%d reason=%s", ts.Active[0].Skill.ID.Int64(), ts.Active[0].Reason)
	}
	// Manual skill should NOT auto-activate even though its trigger matches "主图"
	for _, a := range ts.Active {
		if a.Skill.ID.Int64() == 5 {
			t.Fatalf("manual skill must not auto-activate")
		}
	}
	// Preferred defaults should pick user skill's 3:4
	if def := ts.PreferredDefaults(); def.AspectRatio != "3:4" {
		t.Fatalf("expected aspect ratio 3:4, got %q", def.AspectRatio)
	}
	// video-dir should sit in progressive-disclosure catalog
	foundCat := false
	for _, c := range ts.Catalog {
		if c.Slug == "video-dir" {
			foundCat = true
		}
	}
	if !foundCat {
		t.Fatalf("expected video-dir in progressive-disclosure catalog")
	}

	// Dynamic activation via activate_skill tool
	sk, ok := ts.ActivateBySlug("video-dir")
	if !ok || sk.ID.Int64() != 4 {
		t.Fatalf("expected ActivateBySlug(video-dir) to succeed")
	}
	// Catalog should no longer list video-dir
	for _, c := range ts.Catalog {
		if c.Slug == "video-dir" {
			t.Fatalf("video-dir should be removed from catalog after dynamic activation")
		}
	}

	promptSec := ts.BuildPromptSection(true)
	if !strings.Contains(promptSec, "USER_MAIN_RULES") || !strings.Contains(promptSec, "ALWAYS_BRAND_TONE") || !strings.Contains(promptSec, "VIDEO_DIRECTOR_RULES") {
		t.Fatalf("prompt section missing active instructions: %s", promptSec)
	}
}

func TestOriginalFilmSkillPreservesSource(t *testing.T) {
	doc := "---\nname: novel-script\n---\n" + strings.Repeat("原", 7300) + "\n附录结尾\n"
	s := Skill{ID: pubid.ID(1), Scope: ScopeSystem, Slug: "novel-script", Name: "剧本", Category: "film", Instructions: doc, Enabled: true}
	turn := ResolveFromList([]Skill{s}, nil, "/novel-script")
	if FormatSkillMarkdown(s) != doc || !strings.Contains(turn.BuildPromptSection(true), doc) || !strings.Contains(turn.BuildEnhanceGuidance(), doc) {
		t.Fatal("film skill front matter or appendix missing")
	}
	s.Scope = ScopeUser
	if strings.Contains(ResolveFromList([]Skill{s}, nil, "/novel-script").BuildPromptSection(true), "附录结尾") {
		t.Fatal("user-authored copy bypassed normal context limit")
	}
}
