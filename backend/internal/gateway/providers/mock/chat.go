// Package mock is the gateway's offline demo provider. It answers every
// protocol call without a network or a key: chat replies follow the prompt
// shapes Artoday's planners use, images are drawn (or derived from the input
// image for edits), videos and speech are small built-in files.
package mock

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/wire"
)

type Provider struct {
	provider.Base
	seq atomic.Int64
}

func New() *Provider { return &Provider{} }

func (*Provider) Name() string { return "mock" }

var (
	labelRe     = regexp.MustCompile(`[图圖]\s*(\d+)`)
	refListRe   = regexp.MustCompile(`@([图圖]\d+) \(image`)
	countRe     = regexp.MustCompile(`本次张数[：:]\s*(\d+)`)
	screensRe   = regexp.MustCompile(`屏数[：:]\s*(\d+)`)
	exactRe     = regexp.MustCompile(`正好 (\d+)`)
	shotsRe     = regexp.MustCompile(`镜头数[：:]\s*(\d+)`)
	candidateRe = regexp.MustCompile(`is CANDIDATE (\d+)`)
)

func (p *Provider) Chat(_ context.Context, _ catalog.Model, req *wire.ChatRequest, _ wire.ChunkWriter) (*wire.ChatResponse, error) {
	var system, user strings.Builder
	var lastUser string
	for _, m := range req.Messages {
		switch m.Role {
		case "system":
			system.WriteString(m.Text() + "\n")
		case "user":
			user.WriteString(m.Text() + "\n")
			lastUser = m.Text()
		}
	}
	prompt := strings.TrimSpace(user.String())
	resp := &wire.ChatResponse{Usage: wire.Usage{PromptTokens: len([]rune(system.String() + prompt)), CompletionTokens: 0}}
	if tools := req.ToolNames(); len(tools) > 0 {
		if last := req.Messages[len(req.Messages)-1]; last.Role == "tool" {
			if done := p.finishPlan(req); done != nil {
				resp.ToolCalls = []wire.ToolCall{*done}
			} else {
				resp.Content = "已按要求完成，结果在画布上。（演示模式）"
			}
		} else if calls := p.plan(tools, lastUser, system.String()+"\n"+prompt); len(calls) > 0 {
			resp.ToolCalls = calls
		} else {
			resp.Content = "好的。（演示模式没有调用模型）"
		}
		resp.Usage.CompletionTokens = len([]rune(resp.Content)) + 40*len(resp.ToolCalls)
		return resp, nil
	}
	resp.Content = reply(system.String(), prompt, req.HasImages(), req.WantsJSON())
	resp.Usage.CompletionTokens = len([]rune(resp.Content))
	return resp, nil
}

// plan picks tool calls for the agent loop from the request's own tools.
func (p *Provider) plan(tools map[string]bool, text, context string) []wire.ToolCall {
	lower := strings.ToLower(text)
	images := availableImages(text, context)
	var calls []wire.ToolCall
	add := func(name string, args map[string]any) {
		if tools[name] {
			calls = append(calls, p.call(name, args))
		}
	}
	has := func(words ...string) bool {
		for _, w := range words {
			if strings.Contains(text, w) || strings.Contains(lower, w) {
				return true
			}
		}
		return false
	}
	labels := labelRe.FindAllStringSubmatch(text, -1)
	switch {
	case has("ppt", "演示文稿", "幻灯片", "图文方案", "方案文档", "word") && tools["compose_document"]:
		format := "slides"
		if has("word", "文档", "图文方案") {
			format = "doc"
		}
		add("compose_document", map[string]any{"prompt": text, "format": format, "reference_images": images})
	case has("换到") && len(labels) >= 3 && tools["reference_transfer"]:
		targets := []string{}
		for _, l := range labels[1:] {
			targets = append(targets, "图"+l[1])
		}
		add("reference_transfer", map[string]any{"reference": "图" + labels[0][1], "target": targets[0], "targets": targets, "aspect": "hair", "instruction": text})
	case has("换成", "換成") && len(labels) >= 2 && tools["reference_transfer"]:
		add("reference_transfer", map[string]any{"target": "图" + labels[0][1], "reference": "图" + labels[1][1], "aspect": "hair", "instruction": text})
	case has("视频", "短片", "运镜", "video") && tools["generate_video"]:
		args := map[string]any{"prompt": text, "duration": 5}
		if len(images) > 0 {
			args["first_frame"] = images[0]
		}
		add("generate_video", args)
	case len(images) > 0 && isEdit(text) && tools["edit_image"]:
		add("edit_image", map[string]any{"image": images[0], "mode": editMode(text), "instruction": text})
	case has("文案", "小红书", "脚本", "标题", "slogan") && tools["generate_text"]:
		add("generate_text", map[string]any{"instruction": text, "style": "general", "title": "创意文案"})
	default:
		if has("海报", "poster") && tools["update_plan"] {
			add("update_plan", map[string]any{"title": "创作计划", "steps": []any{map[string]any{"title": "生成海报", "status": "running"}}})
		}
		add("generate_image", map[string]any{"prompt": text, "reference_images": images, "aspect_ratio": "3:4"})
	}
	return calls
}

// finishPlan marks the plan this conversation opened as done, once, after
// the other tools have returned.
func (p *Provider) finishPlan(req *wire.ChatRequest) *wire.ToolCall {
	if !req.ToolNames()["update_plan"] {
		return nil
	}
	var plan map[string]any
	for i := len(req.Messages) - 1; i >= 0; i-- {
		m := req.Messages[i]
		if m.Role != "assistant" {
			continue
		}
		for _, tc := range m.ToolCalls {
			if tc.Function.Name != "update_plan" {
				continue
			}
			var args map[string]any
			if json.Unmarshal([]byte(tc.Function.Arguments), &args) != nil {
				continue
			}
			steps, _ := args["steps"].([]any)
			for _, st := range steps {
				if s, ok := st.(map[string]any); ok && s["status"] == "done" {
					return nil // already closed
				}
			}
			if plan == nil {
				plan = args
			}
		}
	}
	if plan == nil {
		return nil
	}
	steps, _ := plan["steps"].([]any)
	for _, st := range steps {
		if s, ok := st.(map[string]any); ok {
			s["status"] = "done"
		}
	}
	call := p.call("update_plan", plan)
	return &call
}

func (p *Provider) call(name string, args map[string]any) wire.ToolCall {
	raw, _ := json.Marshal(args)
	var tc wire.ToolCall
	tc.ID = fmt.Sprintf("call_mock_%d_%d", time.Now().UnixMilli(), p.seq.Add(1))
	tc.Type = "function"
	tc.Function.Name = name
	tc.Function.Arguments = string(raw)
	return tc
}

func availableImages(text, context string) []string {
	seen := map[string]bool{}
	var out []string
	for _, src := range []*regexp.Regexp{labelRe, refListRe} {
		target := text
		if src == refListRe {
			target = context
		}
		for _, m := range src.FindAllStringSubmatch(target, -1) {
			label := m[0]
			if src == labelRe {
				label = "图" + m[1]
			} else {
				label = strings.Replace(m[1], "圖", "图", 1)
			}
			if !seen[label] {
				seen[label] = true
				out = append(out, label)
			}
		}
	}
	return out
}

func isEdit(text string) bool {
	for _, kw := range []string{"改图", "修改", "换背景", "抠图", "去背", "放大", "扩图", "风格", "重绘", "修复", "改成", "加上", "去掉"} {
		if strings.Contains(text, kw) {
			return true
		}
	}
	return false
}

func editMode(text string) string {
	switch {
	case strings.Contains(text, "抠图") || strings.Contains(text, "去背"):
		return "remove_bg"
	case strings.Contains(text, "放大"):
		return "upscale"
	case strings.Contains(text, "扩图"):
		return "outpaint"
	case strings.Contains(text, "风格"):
		return "style_transfer"
	}
	return "edit"
}

func number(re *regexp.Regexp, s string, def int) int {
	if m := re.FindStringSubmatch(s); m != nil {
		var n int
		if _, err := fmt.Sscan(m[1], &n); err == nil && n > 0 {
			return min(n, 30)
		}
	}
	return def
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// reply answers the structured prompts of Artoday's planners and reviewers
// with well-formed output, and anything else with a short placeholder.
func reply(system, user string, hasImage, wantsJSON bool) string {
	both := user + "\n" + system
	switch {
	case strings.HasPrefix(user, "你负责商品与需求分析。"):
		return "演示模式。仅测试商品与需求分析的流程，未识别商品。"
	case strings.HasPrefix(user, "你负责整页美术指导。"):
		return "演示模式。仅测试分镜流程，未生成实际设计。"
	case strings.HasPrefix(user, "【待审设计草案】") && countRe.MatchString(user):
		var b strings.Builder
		for i := 1; i <= min(number(countRe, user, 1), 14); i++ {
			fmt.Fprintf(&b, "【第 %d 屏 · 演示】\n文案层：本屏无文字\n字体层：无\n场景层：演示背景\n内容层：流程测试样例 %d\n", i, i)
		}
		return b.String()
	case countRe.MatchString(both):
		n := number(countRe, both, 1)
		var b strings.Builder
		for i := 1; i <= n; i++ {
			fmt.Fprintf(&b, "【第 %d 屏 · 商品展示】\n文案层：\n本屏无文字\n字体层：清晰易读\n场景层：自然光，浅灰背景\n内容层：第 %d 张，主体居中，保留产品细节\n", i, i)
		}
		return b.String()
	case strings.Contains(user, "逐行输出 产品名称、视觉风格"):
		return "产品名称：城市机能夹克\n视觉风格：自然光，简洁背景\n核心卖点：防泼水\n节日主题：\n价格标签：\n促销活动：\n其他元素：柔和投影"
	case strings.Contains(system, "identity description of a fashion model"):
		return "Woman in her early 30s, deep brown skin with warm undertone, oval face, almond-shaped dark brown eyes, full lips, high cheekbones, slim build."
	case strings.Contains(user, "Classify the head orientation"):
		return mustJSON(map[string]any{"pose": "front"})
	case strings.Contains(user, "e-commerce photo QA reviewer"):
		return mustJSON(map[string]any{"identity": 8.6, "product": 9.1, "realism": 8.3, "issues": []string{"演示模式：未做真实质检"}, "summary_zh": "演示模式：质检通过"})
	case strings.Contains(user, "one product photo set"):
		return mustJSON(map[string]any{"identity": 8.8, "outfit": 9.1, "outliers": []any{}, "summary_zh": "演示模式：整组一致"})
	case strings.Contains(system, "e-commerce art director"):
		n := number(screensRe, user, 5)
		roles := []string{"cover", "selling_point", "material", "scene", "spec", "size_chart", "detail", "service"}
		heads := []string{"焕新上市", "一整天轻盈", "精选材质", "通勤约会都合适", "规格参数", "尺码对照", "细节特写", "售后无忧"}
		screens := make([]any, n)
		for i := range screens {
			screens[i] = map[string]any{"role": roles[i%8], "headline": heads[i%8], "copy": fmt.Sprintf("第 %d 屏的说明文字", i+1), "visual": fmt.Sprintf("screen %d visual", i+1)}
		}
		return mustJSON(map[string]any{"title": "演示详情页", "product": "the product", "look": "clean warm studio", "screens": screens})
	case strings.Contains(system, "senior presentation designer"):
		n := number(exactRe, user, 5)
		theme := map[string]any{"palette": []string{"#F7F5F0", "#1A1A1A", "#B45309", "#0F766E"}, "font_style": "modern_sans"}
		layouts := []string{"cover"}
		for i := 0; i < max(0, n-2); i++ {
			layouts = append(layouts, []string{"title_bullets", "image_left", "image_right", "quote", "full_image"}[i%5])
		}
		layouts = append(layouts, "closing")
		slides := []any{}
		for i, lay := range layouts[:min(n, len(layouts))] {
			s := map[string]any{"layout": lay, "title": fmt.Sprintf("第 %d 页", i+1), "subtitle": "", "bullets": []string{}, "notes": "讲稿", "image_prompt": ""}
			switch lay {
			case "cover", "quote", "closing":
				s["subtitle"] = "副标题"
			case "title_bullets", "image_left", "image_right":
				s["bullets"] = []string{"要点 1", "要点 2", "要点 3"}
			}
			if lay == "cover" || lay == "image_left" || lay == "image_right" || lay == "full_image" {
				s["image_prompt"] = fmt.Sprintf("slide %d visual", i+1)
			}
			slides = append(slides, s)
		}
		return mustJSON(map[string]any{"title": "演示文稿", "theme": theme, "slides": slides})
	case strings.Contains(system, "senior editor and document designer"):
		n := number(exactRe, user, 5)
		theme := map[string]any{"palette": []string{"#F7F5F0", "#1A1A1A", "#B45309", "#0F766E"}, "font_style": "modern_sans"}
		secs := make([]any, n)
		for i := range secs {
			sec := map[string]any{"heading": fmt.Sprintf("第 %d 节", i+1), "paragraphs": []string{fmt.Sprintf("第 %d 节的正文段落。", i+1)}, "bullets": []string{}, "image_prompt": ""}
			if i%2 == 1 {
				sec["bullets"] = []string{"要点 A", "要点 B"}
			} else {
				sec["image_prompt"] = fmt.Sprintf("section %d visual", i+1)
			}
			secs[i] = sec
		}
		return mustJSON(map[string]any{"title": "图文文档", "theme": theme, "sections": secs})
	case strings.Contains(system, "storyboard artist"):
		n := number(shotsRe, user, 3)
		names := []string{"清晨醒来", "出门通勤", "咖啡时刻", "街角回眸", "夕阳收尾", "产品特写"}
		motions := []string{"slow push-in", "tracking shot", "gentle orbit", "crane up", "pull out", "static macro"}
		shots := make([]any, n)
		for i := range shots {
			shots[i] = map[string]any{"title": names[i%6], "image_prompt": fmt.Sprintf("shot %d keyframe", i+1), "motion": motions[i%6], "duration": 5}
		}
		return mustJSON(map[string]any{"title": "演示分镜", "cast": "a young woman in a beige trench coat", "look": "soft morning light, warm film tones", "shots": shots})
	case strings.Contains(user, "it is the product being sold"):
		return mustJSON(map[string]any{"spec": "the product exactly as shown: shape, color, texture and details unchanged"})
	case strings.Contains(user, "layer editing in a design tool"):
		return mustJSON(map[string]any{"subject": "the main subject", "subject_box": []int{300, 200, 700, 900}, "background": "plain studio wall",
			"texts": []any{map[string]any{"text": "演示文字", "box": []int{100, 40, 900, 140}, "color": "#FFFFFF", "weight": "bold", "font": "sans", "align": "center"}}})
	case candidateRe.MatchString(user):
		n := len(candidateRe.FindAllString(user, -1))
		scores := make([]any, n)
		for i := range scores {
			scores[i] = map[string]any{"candidate": i + 1, "overall": 8.7 - float64(i)*0.6, "fidelity": 8.5 - float64(i)*0.6, "identity": 9.0, "realism": 8.2, "issues": []string{}}
		}
		return mustJSON(map[string]any{"scores": scores, "best": 1, "summary_zh": "演示模式：第 1 张最接近参考"})
	case strings.Contains(user, "reference_box"):
		return mustJSON(map[string]any{"summary_zh": "演示模式：按参考迁移", "attribute_spec": "as in the reference", "preserve_spec": "face identity, pose, background", "ignore": "", "reference_box": []int{150, 40, 900, 950}, "target_box": []int{100, 0, 900, 800}})
	case strings.Contains(user, "attribute_fidelity"):
		return mustJSON(map[string]any{"attribute_fidelity": 8.4, "identity_preservation": 8.8, "realism": 8.1, "issues": []string{}, "fix": ""})
	case wantsJSON:
		return "{}"
	case hasImage:
		return "演示模式的图片描述：主体居中，自然光，背景简洁。Prompt: a clean product photo, soft daylight, minimal background"
	}
	snippet := []rune(strings.TrimSpace(user))
	if len(snippet) > 40 {
		snippet = snippet[:40]
	}
	return "演示模式文本：" + string(snippet)
}
