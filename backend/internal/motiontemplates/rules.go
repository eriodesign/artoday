// Structured motion design and audio-visual rules adapted from:
// - LottieFiles/motion-design-skill (MIT License, Copyright 2025 LottieFiles, commit d77a9fc8)
// - heygen-com/hyperframes skills/hyperframes/references/{motion,sound}.md (Apache-2.0, Copyright 2026 HeyGen, Inc., commit 3b13ee8c)
package motiontemplates

import "strings"

// MotionPersonality defines one brand motion archetype.
type MotionPersonality struct {
	Archetype  string `json:"archetype"`
	LabelZh    string `json:"label_zh"`
	DurationMS string `json:"duration_ms"`
	Easing     string `json:"easing"`
	GSAPEase   string `json:"gsap_ease"`
	Overshoot  string `json:"overshoot"`
	Keywords   string `json:"keywords"`
}

// DurationRule maps UI/video element categories to target durations.
type DurationRule struct {
	Element   string `json:"element"`
	Duration  string `json:"duration"`
	Rationale string `json:"rationale"`
}

// EasingRule maps animation roles to easing curves.
type EasingRule struct {
	Role        string `json:"role"`
	CSSBezier   string `json:"css_bezier"`
	GSAP        string `json:"gsap"`
	Description string `json:"description"`
}

// EmotionRule maps emotional intent to motion path and curve.
type EmotionRule struct {
	Emotion   string `json:"emotion"`
	Character string `json:"character"`
	Path      string `json:"path"`
	Easing    string `json:"easing"`
	Duration  string `json:"duration"`
}

// SFXRule maps visual cues to transient-aligned sound effects.
type SFXRule struct {
	Sound   string `json:"sound"`
	Trigger string `json:"trigger"`
	Timing  string `json:"timing"`
}

// MotionDesignRules bundles all structured motion & sound rules.
type MotionDesignRules struct {
	Topic          string              `json:"topic"`
	Personalities  []MotionPersonality `json:"personalities,omitempty"`
	Durations      []DurationRule      `json:"durations,omitempty"`
	Easings        []EasingRule        `json:"easings,omitempty"`
	Emotions       []EmotionRule       `json:"emotions,omitempty"`
	Choreography   []string            `json:"choreography,omitempty"`
	CriticalRules  []string            `json:"critical_rules,omitempty"`
	SoundRules     []string            `json:"sound_rules,omitempty"`
	SFXCues        []SFXRule           `json:"sfx_cues,omitempty"`
	RemakeWorkflow []string            `json:"remake_workflow,omitempty"`
	Attribution    []string            `json:"attribution"`
}

// Rules returns structured motion/sound/remake design guidelines filtered by topic.
func Rules(topic string) MotionDesignRules {
	t := strings.ToLower(strings.TrimSpace(topic))
	if t == "" {
		t = "all"
	}
	res := MotionDesignRules{
		Topic: t,
		Attribution: []string{
			"LottieFiles/motion-design-skill · Copyright (c) 2025 LottieFiles · MIT License",
			"heygen-com/hyperframes · Copyright 2026 HeyGen, Inc. · Apache-2.0",
			"JuneYaooo/rea-video · Copyright 2026 JuneYaooo · Apache-2.0",
		},
	}

	if t == "all" || t == "motion" {
		res.Personalities = []MotionPersonality{
			{Archetype: "Playful", LabelZh: "俏皮活泼", DurationMS: "150–300ms", Easing: "cubic-bezier(0.175,0.885,0.32,1.275)", GSAPEase: "back.out(1.7)", Overshoot: "10–20%", Keywords: "趣味、弹跳、潮玩、生活方式、插画"},
			{Archetype: "Premium", LabelZh: "高端克制", DurationMS: "350–600ms", Easing: "cubic-bezier(0.4,0,0.2,1)", GSAPEase: "expo.out / power4.out", Overshoot: "0%", Keywords: "优雅、极简、奢侈品、质感、无回弹"},
			{Archetype: "Corporate", LabelZh: "专业清晰", DurationMS: "200–400ms", Easing: "cubic-bezier(0.2,0,0,1)", GSAPEase: "power3.out", Overshoot: "0–3%", Keywords: "商业、产品演示、数据图表、知识讲解"},
			{Archetype: "Energetic", LabelZh: "动感高能", DurationMS: "100–250ms", Easing: "cubic-bezier(0.16,1,0.3,1)", GSAPEase: "expo.out / back.out(2.0)", Overshoot: "15–30%", Keywords: "快剪、带货、促销、卡点、强冲击"},
		}
		res.Durations = []DurationRule{
			{Element: "微反馈 / 角标弹跳", Duration: "80–180ms", Rationale: "瞬间响应，避免拖泥带水"},
			{Element: "图标 / 字幕逐词切换", Duration: "150–250ms", Rationale: "状态变化清晰，节奏利落"},
			{Element: "卡片 / 人名条入场", Duration: "200–400ms", Rationale: "建立空间层次，退场缩短 30–50%"},
			{Element: "镜头切换 / 场景转场", Duration: "300–600ms", Rationale: "承载上下文切换，匹配运镜速度"},
			{Element: "大字标题 / 戏剧揭晓", Duration: "600–1200ms", Rationale: "需要阅读停留（基础 0.5s + 每词 0.3s）"},
		}
		res.Easings = []EasingRule{
			{Role: "入场（Arrive slow）", CSSBezier: "cubic-bezier(0.16,1,0.3,1)", GSAP: "expo.out / power4.out", Description: "快起慢落，长尾平滑着陆，避免生硬急停"},
			{Role: "退场（Leave clean）", CSSBezier: "cubic-bezier(0.3,0,1,1)", GSAP: "power3.in / power2.in", Description: "加速离开，时长比入场短 40–50%，一气呵成"},
			{Role: "运镜 / 色彩铺满", CSSBezier: "cubic-bezier(0.4,0,0.2,1)", GSAP: "power2.inOut", Description: "起止均平滑，用于画面内部位移动态"},
			{Role: "弹性强调（仅位置/缩放）", CSSBezier: "cubic-bezier(0.175,0.885,0.32,1.275)", GSAP: "back.out(1.4) / elastic.out(1,0.5)", Description: "阻尼 0.7–0.85 显高级，0.4–0.6 显活泼；透明度和颜色绝不回弹"},
			{Role: "匀速（仅旋转/进度条）", CSSBezier: "linear", GSAP: "none", Description: "空间位移禁用 linear，仅限旋转、计时进度与恒速滚动"},
		}
		res.Emotions = []EmotionRule{
			{Emotion: "欢快 / 种草 (Joy)", Character: "弹性弧线", Path: "向上弧线", Easing: "back.out(1.7)", Duration: "200–400ms"},
			{Emotion: "沉静 / 质感 (Calm)", Character: "柔缓流动", Path: "平缓曲线", Easing: "sine.inOut", Duration: "500–1000ms"},
			{Emotion: "紧迫 / 促销 (Urgency)", Character: "凌厉迅捷", Path: "直线直切", Easing: "expo.out", Duration: "100–200ms"},
			{Emotion: "惊喜 / 揭晓 (Surprise)", Character: "骤然扩张", Path: "由中心放射", Easing: "expo.out", Duration: "150–300ms"},
			{Emotion: "高端 / 优雅 (Elegance)", Character: "舒展克制", Path: "长弧零过冲", Easing: "power4.out", Duration: "400–700ms"},
		}
		res.Choreography = []string{
			"三层动效结构：主层（视线焦点）+ 次层（阴影/副标跟进）+ 环境层（背景光感/微弱流动），缺层会显得廉价扁平。",
			"1/3 距离法则：单段无中间关键帧的位移不超过画面宽/高的 1/3。",
			"1/3 并发法则：3 个以上元素同屏时，同时处于运动状态的元素不超过 1/3。",
			"交错预算（Stagger）：列表/卡片间隔 40–100ms，逐词 60–120ms，总交错时间严格控制在 500ms 以内。",
			"衔接重叠：下一元素在前一元素完成 30–50% 时切入；完全串行显得机械，完全齐发显得廉价。",
			"标题落地即静止：标题入场后保持完全静止以便阅读，把后续运动交给下一个元素、镜头或背景。",
		}
		res.CriticalRules = []string{
			"严禁对空间位移使用 linear 缓动（旋转与进度条除外）。",
			"严禁仅靠 opacity 淡入淡出完成重要状态切换，必须配合位移、缩放或模糊（blur 6–8px → 0）。",
			"拒绝 AI 生成感默认值：不要全片所有元素都用同一套 0.5s power2.out + 上滑淡入，不要给静止标题加循环呼吸/漂浮。",
			"切镜放在运动最快帧（match velocity），进出方向与速度匹配；单部成片转场种类控制在 3–5 种且有视觉诱因。",
		}
	}

	if t == "all" || t == "sound" {
		res.SoundRules = []string{
			"时钟基准：有口播/旁白时「人声即时钟」，文字与画面落点对齐锚点词；纯配乐时「节拍即时钟」（framesPerBeat = fps * 60 / BPM，由索引取整避免累计漂移），切镜跟随运动而非死踩鼓点。",
			"15 秒以上叙事/宣传/拆解片默认配置完整音景（BGM 铺底 + 视觉诱因 SFX）；静音自动播放信息流除外。",
			"响度与动态标准：社媒成片综合响度控制在 -16 至 -14 LUFS，真峰值 <= -1 dBTP，杜绝削波失真（对应 Artoday 四总线混音导出默认 -16 LUFS）。",
			"人声闪避（Ducking）：人声发声期间 BGM 压低约 16–18 dB（约 0.14 音量），停顿处平滑回升；优先保证 150Hz 以上中频能量以便手机外放听清。",
			"音效轮换原则：同一类重复转场准备 2–3 条变体音效轮换，每个切镜都用完全相同的 whoosh 会显出强烈模板感。",
		}
		res.SFXCues = []SFXRule{
			{Sound: "click（轻脆点击）", Trigger: "画面中出现真实光标点击或按钮按下", Timing: "瞬态落在视觉帧后 +1 帧（光先声后）"},
			{Sound: "whoosh（空气划过）", Trigger: "快速切镜、甩镜（whip）或大卡片高速滑入", Timing: "峰值对齐运动最快帧，高出 BGM 3–6 dB"},
			{Sound: "soft key tick（轻键音）", Trigger: "逐字打字机或逐行文字出现", Timing: "与字符节拍对齐，强音乐下可省去"},
			{Sound: "pop（轻弹音）", Trigger: "徽章、标签、数据数字弹出落地", Timing: "落在视觉弹出后 +1 帧"},
			{Sound: "riser into impact（上升接重击）", Trigger: "全片核心高潮、揭晓或品牌 Logo 落版（全片仅用 1 次）", Timing: "riser 铺垫至高潮帧，impact 峰值与揭晓帧重合"},
		}
	}

	if t == "all" || t == "remake" {
		res.RemakeWorkflow = []string{
			"1. 先测后做：对参考视频调用 video_analyze（0 积分），获取真实镜头切点、12 类转场、镜头内动效事件、交错序列、主色板与 Artoday 分镜蓝图。",
			"2. 精准测曲线：对参考视频里的关键动效元素（标题/卡片/图标）划定 ROI 调用 video_measure_curve，获取精确 GSAP 缓动（如 back.out(1.4) / expo.out）、过冲比例与帧数。",
			"3. 选模板或建分镜：纯动效/字幕/数据段调用 motion_templates 选用 Apache-2.0 可编辑 HTML/GSAP 模板；真人/商品/叙事段通过 video_analyze(applyToFilm=true) 一键落地 Artoday 影视工作台分镜。",
			"4. 声画闭环与复核：用 film_voices / film_mix 对齐人声语速、四总线配乐与 +1 帧瞬态音效；导出前可用 video_measure_curve(compareVideoId=...) 量化比对复刻与原片的曲线 RMSE。",
		}
	}

	return res
}
