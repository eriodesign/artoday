package workflow

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
)

// CatalogNodeSpec describes a workflow node definition served at GET /api/node-catalog.
type CatalogNodeSpec struct {
	Type          string           `json:"type"`
	Label         string           `json:"label"`
	Category      string           `json:"category"`
	Description   string           `json:"description,omitempty"`
	Color         string           `json:"color,omitempty"`
	Execution     string           `json:"execution"` // "inline" | "rust_ai" | "worker"
	Capability    string           `json:"capability,omitempty"`
	DefaultModel  string           `json:"default_model,omitempty"`
	Inputs        []map[string]any `json:"inputs"`
	Outputs       []map[string]any `json:"outputs"`
	DefaultConfig map[string]any   `json:"default_config,omitempty"`
	Source        string           `json:"source,omitempty"` // "builtin" | "db"
}

// BuiltinCatalog returns the canonical backend node registry, covering all
// first-class AI nodes + legacy & frontend canvas node types.
func BuiltinCatalog() []CatalogNodeSpec {
	port := func(id, label, typ string, required bool) map[string]any {
		return map[string]any{"id": id, "label": label, "type": typ, "required": required}
	}
	return []CatalogNodeSpec{
		// ---- First-class AI Nodes ----
		{
			Type:          "rust_ai_llm",
			Label:         "AI 对话 / 推理",
			Category:      "rust_ai",
			Description:   "直连线上 AI 引擎，支持 14+ 顶级大语言模型流式输出（DeepSeek / Gemini / Claude / GPT / Qwen）",
			Color:         "#0284c7",
			Execution:     "rust_ai",
			Capability:    "llm_chat",
			DefaultModel:  "auto",
			Inputs:        []map[string]any{port("prompt", "提示词", "text", false), port("context", "上下文", "text", false)},
			Outputs:       []map[string]any{port("text", "输出文本", "text", false)},
			DefaultConfig: map[string]any{"model": "auto", "system_prompt": "", "prompt": "", "temperature": 0.7, "max_tokens": 2048, "json_mode": false},
			Source:        "builtin",
		},
		{
			Type:          "rust_ai_vision",
			Label:         "AI 视觉解析",
			Category:      "rust_ai",
			Description:   "多模态视觉理解节点：识别图像构图、主体卖点、风格参数或反推提示词",
			Color:         "#0d9488",
			Execution:     "rust_ai",
			Capability:    "vision",
			DefaultModel:  "vision/default",
			Inputs:        []map[string]any{port("image", "参考图像", "image", true), port("prompt", "分析指令", "text", false)},
			Outputs:       []map[string]any{port("text", "视觉分析", "text", false), port("prompt", "反推提示词", "text", false)},
			DefaultConfig: map[string]any{"model": "vision/default", "prompt": "请详细分析这张图片的视觉风格、主体构图、光影氛围，并输出一段可直接用于文生图的高质量英文提示词。", "temperature": 0.4},
			Source:        "builtin",
		},
		{
			Type:          "rust_ai_image",
			Label:         "AI 图像引擎",
			Category:      "rust_ai",
			Description:   "统一调用线上 21+ 图像模型（Nano Banana Pro / Seedream / Flux / GPT Image / Ideogram），自动支持文生图与多图参考生图",
			Color:         "#d97706",
			Execution:     "rust_ai",
			Capability:    "t2i",
			DefaultModel:  "image/default",
			Inputs:        []map[string]any{port("prompt", "提示词", "text", false), port("image", "参考图", "image", false), port("mask", "蒙版", "mask", false)},
			Outputs:       []map[string]any{port("image", "生成图像", "image", false)},
			DefaultConfig: map[string]any{"model": "image/default", "prompt": "", "aspect": "1:1", "resolution": "2K", "count": 1},
			Source:        "builtin",
		},
		{
			Type:          "rust_ai_video",
			Label:         "AI 视频引擎",
			Category:      "rust_ai",
			Description:   "统一调用线上 13+ 视频模型（Kling 2.6 / Veo 3 / Sora / Seedance / Luma），自动轮询异步渲染进度",
			Color:         "#f59e0b",
			Execution:     "rust_ai",
			Capability:    "t2v",
			DefaultModel:  "video/default",
			Inputs:        []map[string]any{port("prompt", "镜头描述", "text", false), port("image", "首帧图像", "image", false)},
			Outputs:       []map[string]any{port("video", "生成视频", "video", false)},
			DefaultConfig: map[string]any{"model": "video/default", "prompt": "", "aspect": "16:9", "duration": 5, "resolution": "720p"},
			Source:        "builtin",
		},
		{
			Type:          "rust_ai_qa",
			Label:         "AI 视觉质检",
			Category:      "rust_ai",
			Description:   "基于视觉大模型对生成图进行自动化商业质检，输出结构化评分、缺陷清单与优化建议",
			Color:         "#10b981",
			Execution:     "rust_ai",
			Capability:    "vision",
			DefaultModel:  "vision/default",
			Inputs:        []map[string]any{port("image", "待检图像", "image", true), port("prompt", "质检标准", "text", false)},
			Outputs:       []map[string]any{port("text", "质检报告", "text", false), port("image", "通过图像", "image", false)},
			DefaultConfig: map[string]any{"model": "vision/default", "prompt": "请作为资深电商视觉总监审核此图：1) 主体完整性与清晰度(0-10) 2) 光影与质感(0-10) 3) 构图与商业可用性(0-10) 4) 给出改进建议。", "json_mode": false},
			Source:        "builtin",
		},

		// ---- Inputs & Briefs ----
		{Type: "text_prompt", Label: "提示词", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("text", "文本", "text", false)}, DefaultConfig: map[string]any{"text": ""}, Source: "builtin"},
		{Type: "prompt", Label: "提示词", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("prompt", "提示词", "text", false)}, DefaultConfig: map[string]any{"text": ""}, Source: "builtin"},
		{Type: "design_brief", Label: "设计需求 Brief", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("text", "需求文案", "text", false)}, DefaultConfig: map[string]any{"text": ""}, Source: "builtin"},
		{Type: "upload_image", Label: "上传图像", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("image", "图像", "image", false)}, Source: "builtin"},
		{Type: "image_upload", Label: "上传图像", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("image", "图像", "image", false)}, Source: "builtin"},
		{Type: "upload_video", Label: "上传视频", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("video", "视频", "video", false)}, Source: "builtin"},
		{Type: "upload_file", Label: "上传文件", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("image", "文件", "image", false)}, Source: "builtin"},
		{Type: "product_image", Label: "商品主体图", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("image", "商品图", "image", false)}, Source: "builtin"},
		{Type: "reference_image", Label: "参考图", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("image", "参考图", "image", false)}, Source: "builtin"},
		{Type: "brand_kit", Label: "品牌套件", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("brand_kit", "品牌", "brand_kit", false)}, Source: "builtin"},
		{Type: "color_palette", Label: "色板", Category: "input", Execution: "inline", Inputs: []map[string]any{}, Outputs: []map[string]any{port("palette", "色板", "palette", false)}, Source: "builtin"},

		// ---- Prompt & LLM ----
		{Type: "prompt_concatenator", Label: "提示词拼接", Category: "prompt", Execution: "inline", Inputs: []map[string]any{port("a", "文本 A", "text", false), port("b", "文本 B", "text", false)}, Outputs: []map[string]any{port("text", "拼接文本", "text", false)}, Source: "builtin"},
		{Type: "prompt_enhancer", Label: "提示词增强", Category: "prompt", Execution: "rust_ai", Capability: "llm_chat", DefaultModel: "auto", Inputs: []map[string]any{port("prompt", "原始提示词", "text", false)}, Outputs: []map[string]any{port("text", "增强提示词", "text", false)}, Source: "builtin"},
		{Type: "llm_prompt_expand", Label: "AI 提示词扩写", Category: "llm", Execution: "rust_ai", Capability: "llm_chat", DefaultModel: "auto", Inputs: []map[string]any{port("prompt", "简短需求", "text", false)}, Outputs: []map[string]any{port("text", "扩写提示词", "text", false)}, Source: "builtin"},
		{Type: "llm_copywriter", Label: "AI 营销文案", Category: "llm", Execution: "rust_ai", Capability: "llm_chat", DefaultModel: "auto", Inputs: []map[string]any{port("prompt", "商品卖点", "text", false)}, Outputs: []map[string]any{port("text", "营销文案", "text", false)}, Source: "builtin"},
		{Type: "run_any_llm", Label: "通用大语言模型", Category: "llm", Execution: "rust_ai", Capability: "llm_chat", DefaultModel: "auto", Inputs: []map[string]any{port("prompt", "提示词", "text", false), port("image", "图像", "image", false)}, Outputs: []map[string]any{port("text", "输出", "text", false)}, Source: "builtin"},
		{Type: "image_describer", Label: "图像反推提示词", Category: "llm", Execution: "rust_ai", Capability: "vision", DefaultModel: "vision/default", Inputs: []map[string]any{port("image", "图像", "image", true)}, Outputs: []map[string]any{port("text", "描述", "text", false)}, Source: "builtin"},

		// ---- Image Generation & Editing ----
		{Type: "image_gen", Label: "文生图", Category: "image", Execution: "rust_ai", Capability: "t2i", DefaultModel: "image/default", Inputs: []map[string]any{port("prompt", "提示词", "text", false), port("image", "参考图", "image", false)}, Outputs: []map[string]any{port("image", "图像", "image", false)}, Source: "builtin"},
		{Type: "image_edit", Label: "AI 图像编辑", Category: "image", Execution: "rust_ai", Capability: "i2i", DefaultModel: "image/default", Inputs: []map[string]any{port("image", "原图", "image", true), port("prompt", "编辑指令", "text", false), port("mask", "蒙版", "mask", false)}, Outputs: []map[string]any{port("image", "结果图", "image", false)}, Source: "builtin"},
		{Type: "inpaint", Label: "局部重绘", Category: "image", Execution: "rust_ai", Capability: "inpaint", DefaultModel: "image/default", Inputs: []map[string]any{port("image", "原图", "image", true), port("mask", "蒙版", "mask", false), port("prompt", "重绘内容", "text", false)}, Outputs: []map[string]any{port("image", "重绘图", "image", false)}, Source: "builtin"},
		{Type: "outpaint", Label: "智能扩图", Category: "image", Execution: "rust_ai", Capability: "outpaint", DefaultModel: "image/default", Inputs: []map[string]any{port("image", "原图", "image", true), port("prompt", "扩展描述", "text", false)}, Outputs: []map[string]any{port("image", "扩图", "image", false)}, Source: "builtin"},
		{Type: "remove_bg", Label: "AI 抠图去背", Category: "image", Execution: "rust_ai", Capability: "remove_bg", DefaultModel: "image/default", Inputs: []map[string]any{port("image", "原图", "image", true)}, Outputs: []map[string]any{port("image", "抠图", "image", false)}, Source: "builtin"},
		{Type: "upscale", Label: "高清放大", Category: "image", Execution: "rust_ai", Capability: "upscale", DefaultModel: "image/default", Inputs: []map[string]any{port("image", "原图", "image", true)}, Outputs: []map[string]any{port("image", "高清图", "image", false)}, Source: "builtin"},
		{Type: "model_nano_banana", Label: "Nano Banana Pro", Category: "image", Execution: "rust_ai", Capability: "t2i", DefaultModel: "argolink-image-nano-banana-pro", Inputs: []map[string]any{port("prompt", "提示词", "text", false), port("image", "参考图", "image", false)}, Outputs: []map[string]any{port("image", "图像", "image", false)}, Source: "builtin"},
		{Type: "model_flux_pro", Label: "Flux Pro", Category: "image", Execution: "rust_ai", Capability: "t2i", DefaultModel: "image/default", Inputs: []map[string]any{port("prompt", "提示词", "text", false), port("image", "参考图", "image", false)}, Outputs: []map[string]any{port("image", "图像", "image", false)}, Source: "builtin"},
		{Type: "model_gpt_image", Label: "GPT Image", Category: "image", Execution: "rust_ai", Capability: "t2i", DefaultModel: "image/default", Inputs: []map[string]any{port("prompt", "提示词", "text", false), port("image", "参考图", "image", false)}, Outputs: []map[string]any{port("image", "图像", "image", false)}, Source: "builtin"},
		{Type: "model_seedream", Label: "Seedream", Category: "image", Execution: "rust_ai", Capability: "t2i", DefaultModel: "image/default", Inputs: []map[string]any{port("prompt", "提示词", "text", false), port("image", "参考图", "image", false)}, Outputs: []map[string]any{port("image", "图像", "image", false)}, Source: "builtin"},

		// ---- Video Generation ----
		{Type: "video_gen", Label: "AI 视频生成", Category: "video", Execution: "rust_ai", Capability: "t2v", DefaultModel: "video/default", Inputs: []map[string]any{port("prompt", "提示词", "text", false), port("image", "首帧", "image", false)}, Outputs: []map[string]any{port("video", "视频", "video", false)}, Source: "builtin"},
		{Type: "model_kling", Label: "Kling 2.6 Pro", Category: "video", Execution: "rust_ai", Capability: "i2v", DefaultModel: "wavespeed-video-kling26-pro", Inputs: []map[string]any{port("prompt", "镜头描述", "text", false), port("image", "首帧", "image", false)}, Outputs: []map[string]any{port("video", "视频", "video", false)}, Source: "builtin"},
		{Type: "model_veo", Label: "Veo 3", Category: "video", Execution: "rust_ai", Capability: "t2v", DefaultModel: "video/default", Inputs: []map[string]any{port("prompt", "镜头描述", "text", false), port("image", "首帧", "image", false)}, Outputs: []map[string]any{port("video", "视频", "video", false)}, Source: "builtin"},
		{Type: "model_sora", Label: "Sora", Category: "video", Execution: "rust_ai", Capability: "t2v", DefaultModel: "video/default", Inputs: []map[string]any{port("prompt", "镜头描述", "text", false), port("image", "首帧", "image", false)}, Outputs: []map[string]any{port("video", "视频", "video", false)}, Source: "builtin"},
		{Type: "model_luma", Label: "Luma Dream", Category: "video", Execution: "rust_ai", Capability: "i2v", DefaultModel: "video/default", Inputs: []map[string]any{port("prompt", "镜头描述", "text", false), port("image", "首帧", "image", false)}, Outputs: []map[string]any{port("video", "视频", "video", false)}, Source: "builtin"},
		{Type: "model_seedance", Label: "Seedance", Category: "video", Execution: "rust_ai", Capability: "i2v", DefaultModel: "video/default", Inputs: []map[string]any{port("prompt", "镜头描述", "text", false), port("image", "首帧", "image", false)}, Outputs: []map[string]any{port("video", "视频", "video", false)}, Source: "builtin"},

		// ---- Post-process & Utility (Native Go) ----
		{Type: "crop", Label: "裁剪", Category: "edit", Execution: "inline", Inputs: []map[string]any{port("image", "图像", "image", true)}, Outputs: []map[string]any{port("image", "结果", "image", false)}, Source: "builtin"},
		{Type: "resize", Label: "缩放尺寸", Category: "edit", Execution: "inline", Inputs: []map[string]any{port("image", "图像", "image", true)}, Outputs: []map[string]any{port("image", "结果", "image", false)}, Source: "builtin"},
		{Type: "rotate_flip", Label: "旋转 / 翻转", Category: "edit", Execution: "inline", Inputs: []map[string]any{port("image", "图像", "image", true)}, Outputs: []map[string]any{port("image", "结果", "image", false)}, Source: "builtin"},
		{Type: "color_adjust", Label: "色彩调整", Category: "edit", Execution: "inline", Inputs: []map[string]any{port("image", "图像", "image", true)}, Outputs: []map[string]any{port("image", "结果", "image", false)}, Source: "builtin"},
		{Type: "blur", Label: "模糊", Category: "edit", Execution: "inline", Inputs: []map[string]any{port("image", "图像", "image", true)}, Outputs: []map[string]any{port("image", "结果", "image", false)}, Source: "builtin"},
		{Type: "invert", Label: "反色", Category: "edit", Execution: "inline", Inputs: []map[string]any{port("image", "图像", "image", true)}, Outputs: []map[string]any{port("image", "结果", "image", false)}, Source: "builtin"},
		{Type: "layer_compose", Label: "图层合成", Category: "edit", Execution: "inline", Inputs: []map[string]any{port("base", "底图", "image", true), port("overlay", "前景", "image", false)}, Outputs: []map[string]any{port("image", "合成图", "image", false)}, Source: "builtin"},
		{Type: "router", Label: "路由分支", Category: "utility", Execution: "inline", Inputs: []map[string]any{port("in", "输入", "any", false)}, Outputs: []map[string]any{port("out", "输出", "any", false)}, Source: "builtin"},
		{Type: "preview", Label: "预览输出", Category: "output", Execution: "inline", Inputs: []map[string]any{port("in", "输入", "any", false)}, Outputs: []map[string]any{port("out", "输出", "any", false)}, Source: "builtin"},
		{Type: "export", Label: "导出成果", Category: "output", Execution: "inline", Inputs: []map[string]any{port("in", "输入", "any", false)}, Outputs: []map[string]any{port("out", "输出", "any", false)}, Source: "builtin"},
	}
}

// MergedCatalog merges builtin node definitions with DB rows from `ai_node_definitions`.
func MergedCatalog(ctx context.Context, db *sql.DB) []map[string]any {
	byType := map[string]map[string]any{}
	order := []string{}
	for _, spec := range BuiltinCatalog() {
		raw, _ := json.Marshal(spec)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		byType[spec.Type] = m
		order = append(order, spec.Type)
	}

	if db != nil {
		rows, err := db.QueryContext(ctx, `SELECT type, label, category, spec_json, enabled, sort_order, version FROM ai_node_definitions WHERE enabled = 1 ORDER BY sort_order ASC, id ASC`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var typ, label, category, specJSON string
				var enabled, sortOrder, version int
				if err := rows.Scan(&typ, &label, &category, &specJSON, &enabled, &sortOrder, &version); err != nil {
					continue
				}
				var m map[string]any
				_ = json.Unmarshal([]byte(specJSON), &m)
				if m == nil {
					m = map[string]any{}
				}
				m["type"] = typ
				m["label"] = label
				m["category"] = category
				m["sort_order"] = sortOrder
				m["version"] = version
				m["source"] = "db"
				if _, exists := byType[typ]; !exists {
					order = append(order, typ)
				}
				byType[typ] = m
			}
		}
	}

	out := make([]map[string]any, 0, len(order))
	for _, t := range order {
		if m, ok := byType[t]; ok {
			out = append(out, m)
		}
	}
	return out
}

// BuiltinTemplates returns curated multi-modal workflow templates powered by the model gateway.
func BuiltinTemplates() []map[string]any {
	templates := []map[string]any{
		{
			"id":          -101,
			"category":    "ecommerce",
			"name":        "电商爆款主图 + 卖点文案全自动流",
			"description": "一句话商品需求 → AI LLM 扩写商业摄影提示词 → AI 图像引擎生成 2K 主图 → AI 视觉质检自动打分与文案输出",
			"is_public":   true,
			"is_builtin":  true,
			"tags":        []string{"AI", "电商主图", "多模态", "推荐"},
			"workflow_json": map[string]any{
				"nodes": []map[string]any{
					{"node_key": "brief_1", "type": "text_prompt", "position_x": 60, "position_y": 160, "config_json": map[string]any{"text": "轻奢磨砂玻璃精华液瓶，极简北欧冷白大理石台面，清晨柔光水珠，高级护肤广告大片"}},
					{"node_key": "llm_1", "type": "rust_ai_llm", "position_x": 380, "position_y": 120, "config_json": map[string]any{"model": "auto", "system_prompt": "你是资深商业摄影提示词专家，请将用户的中文需求转化为一段高精度的英文商业摄影生图提示词，直接输出提示词不要多余解释。", "temperature": 0.6}},
					{"node_key": "img_1", "type": "rust_ai_image", "position_x": 740, "position_y": 120, "config_json": map[string]any{"model": "image/default", "aspect": "3:4", "resolution": "2K", "count": 1}},
					{"node_key": "qa_1", "type": "rust_ai_qa", "position_x": 1100, "position_y": 120, "config_json": map[string]any{"model": "vision/default"}},
				},
				"edges": []map[string]any{
					{"source_node_key": "brief_1", "target_node_key": "llm_1", "source_handle": "text", "target_handle": "prompt"},
					{"source_node_key": "llm_1", "target_node_key": "img_1", "source_handle": "text", "target_handle": "prompt"},
					{"source_node_key": "img_1", "target_node_key": "qa_1", "source_handle": "image", "target_handle": "image"},
				},
			},
		},
		{
			"id":          -102,
			"category":    "video",
			"name":        "商品图 → 商业广告短视频 (图生视频)",
			"description": "上传参考商品图 → AI 视觉理解反推分镜脚本 → AI 视频引擎生成电影级运镜视频",
			"is_public":   true,
			"is_builtin":  true,
			"tags":        []string{"AI", "视频生成", "Kling/Veo"},
			"workflow_json": map[string]any{
				"nodes": []map[string]any{
					{"node_key": "up_1", "type": "upload_image", "position_x": 60, "position_y": 160, "config_json": map[string]any{}},
					{"node_key": "vis_1", "type": "rust_ai_vision", "position_x": 380, "position_y": 80, "config_json": map[string]any{"model": "vision/default", "prompt": "根据这张商品图设计一段5秒电影感慢动作推镜头的英文视频生成提示词，强调材质光泽和光影流动。"}},
					{"node_key": "vid_1", "type": "rust_ai_video", "position_x": 760, "position_y": 150, "config_json": map[string]any{"model": "video/default", "aspect": "16:9", "duration": 5, "resolution": "720p"}},
				},
				"edges": []map[string]any{
					{"source_node_key": "up_1", "target_node_key": "vis_1", "source_handle": "image", "target_handle": "image"},
					{"source_node_key": "vis_1", "target_node_key": "vid_1", "source_handle": "text", "target_handle": "prompt"},
					{"source_node_key": "up_1", "target_node_key": "vid_1", "source_handle": "image", "target_handle": "image"},
				},
			},
		},
		{
			"id":          -103,
			"category":    "social",
			"name":        "视觉风格拆解 + 裂变重绘 (Vision → Image)",
			"description": "上传爆款参考图 → AI 视觉引擎提取构图与光影基因 → 并行输出社媒文案与风格化新作",
			"is_public":   true,
			"is_builtin":  true,
			"tags":        []string{"AI", "风格迁移", "小红书"},
			"workflow_json": map[string]any{
				"nodes": []map[string]any{
					{"node_key": "ref_1", "type": "upload_image", "position_x": 60, "position_y": 180, "config_json": map[string]any{}},
					{"node_key": "vis_1", "type": "rust_ai_vision", "position_x": 380, "position_y": 180, "config_json": map[string]any{"model": "vision/default"}},
					{"node_key": "img_1", "type": "rust_ai_image", "position_x": 760, "position_y": 80, "config_json": map[string]any{"model": "image/default", "aspect": "3:4", "resolution": "2K", "count": 1}},
					{"node_key": "copy_1", "type": "rust_ai_llm", "position_x": 760, "position_y": 340, "config_json": map[string]any{"model": "auto", "system_prompt": "你是小红书爆款内容运营，根据视觉解析结果撰写标题+正文+标签。"}},
				},
				"edges": []map[string]any{
					{"source_node_key": "ref_1", "target_node_key": "vis_1", "source_handle": "image", "target_handle": "image"},
					{"source_node_key": "vis_1", "target_node_key": "img_1", "source_handle": "text", "target_handle": "prompt"},
					{"source_node_key": "ref_1", "target_node_key": "img_1", "source_handle": "image", "target_handle": "image"},
					{"source_node_key": "vis_1", "target_node_key": "copy_1", "source_handle": "text", "target_handle": "prompt"},
				},
			},
		},
		{
			"id":          -104,
			"category":    "ads",
			"name":        "多尺寸广告物料一键裁剪流水线",
			"description": "AI 生成高清主视觉 → 并行输出 1:1 / 16:9 / 9:16 渠道尺寸",
			"is_public":   true,
			"is_builtin":  true,
			"tags":        []string{"广告投放", "批处理", "Go 图像处理"},
			"workflow_json": map[string]any{
				"nodes": []map[string]any{
					{"node_key": "p_1", "type": "text_prompt", "position_x": 60, "position_y": 200, "config_json": map[string]any{"text": "Futuristic wireless headphones floating over glowing neon liquid metal, ultra sharp studio product photography, 8k"}},
					{"node_key": "img_1", "type": "rust_ai_image", "position_x": 380, "position_y": 200, "config_json": map[string]any{"model": "image/default", "aspect": "1:1", "resolution": "2K", "count": 1}},
					{"node_key": "sz_sq", "type": "resize", "position_x": 760, "position_y": 60, "config_json": map[string]any{"width": 1080, "height": 1080}},
					{"node_key": "sz_wide", "type": "resize", "position_x": 760, "position_y": 220, "config_json": map[string]any{"width": 1920, "height": 1080}},
					{"node_key": "sz_story", "type": "resize", "position_x": 760, "position_y": 380, "config_json": map[string]any{"width": 1080, "height": 1920}},
				},
				"edges": []map[string]any{
					{"source_node_key": "p_1", "target_node_key": "img_1", "source_handle": "text", "target_handle": "prompt"},
					{"source_node_key": "img_1", "target_node_key": "sz_sq", "source_handle": "image", "target_handle": "image"},
					{"source_node_key": "img_1", "target_node_key": "sz_wide", "source_handle": "image", "target_handle": "image"},
					{"source_node_key": "img_1", "target_node_key": "sz_story", "source_handle": "image", "target_handle": "image"},
				},
			},
		},
	}
	sort.SliceStable(templates, func(i, j int) bool {
		return templates[i]["id"].(int) > templates[j]["id"].(int)
	})
	return templates
}
