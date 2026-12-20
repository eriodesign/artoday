package agent

// ToolSchemasFor returns OpenAI-compatible function-calling schemas for the
// given surface: "board" (design board agent) or anything else (workflow
// node editor).
func ToolSchemasFor(surface string) []map[string]any {
	if surface == "board" {
		return boardToolSchemas()
	}
	return workflowToolSchemas()
}

func fnSchema(name, desc string, props map[string]any, req []string) map[string]any {
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        name,
			"description": desc,
			"parameters": map[string]any{
				"type":       "object",
				"properties": props,
				"required":   req,
			},
		},
	}
}

func strProp(desc string) map[string]any {
	return map[string]any{"type": "string", "description": desc}
}
func numProp(desc string) map[string]any {
	return map[string]any{"type": "number", "description": desc}
}
func boolProp(desc string) map[string]any {
	return map[string]any{"type": "boolean", "description": desc}
}
func enumProp(desc string, vals ...string) map[string]any {
	return map[string]any{"type": "string", "description": desc, "enum": vals}
}
func strListProp(desc string) map[string]any {
	return map[string]any{"type": "array", "description": desc, "items": map[string]any{"type": "string"}}
}

func videoSourcesProp() map[string]any {
	return strProp("仅用于带货视频复刻及其首帧。与 reference_images 一一对应，以英文逗号分隔，商品 product 必须在首位。可在全部商品图后连接一张试穿定妆图 look，仅限拆解及直接参考视频。场景 scene、服装 outfit、主角 presenter 均可选。配角 supporting 需有 presenter 且必须放最后，仅在指定镜头互动，默认只在开场出镜，不佩戴商品。同一商品或主角的多个视角连续标注 product 或 presenter，每图一项，遵守所选模型的图片数量上限。拆解与生成使用同一图片顺序。")
}

var imageAspectEnum = []string{"1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "4:5", "5:4", "21:9", "1:4", "4:1", "1:8", "8:1"}

// textStyleProp selects a typography preset from textStyles in imaging.go.
func textStyleProp() map[string]any {
	return enumProp("可选：画面文字的字体风格（modern_sans 现代通用黑 / luxury_serif 轻奢衬线 / humanist_kai 温润人文楷 / heavy_display 强势标题黑 / logo 品牌 Logo 感 / rounded 圆润亲和体 / brush 毛笔楷书感 / jp_mincho 日系装饰明朝），省略则由模型按设计搭配",
		"modern_sans", "luxury_serif", "humanist_kai", "heavy_display", "logo", "rounded", "brush", "jp_mincho")
}

func boardToolSchemas() []map[string]any {
	return []map[string]any{
		fnSchema("activate_skill", "加载技能目录中指定 Skill 的完整专业规范（SOP / 提示词标准 / 工具策略）。当用户需求与「可按需加载的 Skill 目录」中的某个技能高度匹配时先调用它，零积分开销。", map[string]any{
			"slug": strProp("目录中列出的 Skill 标识，如 ecommerce-main-set"),
		}, []string{"slug"}),

		fnSchema("update_plan", "创建或更新本轮创作计划（展示给用户的任务清单）。多交付物 / 多步骤需求先调用它列出步骤，执行过程中再调用它更新每一步的状态。", map[string]any{
			"title": strProp("计划标题（简短中文）"),
			"steps": map[string]any{
				"type":        "array",
				"description": "完整的步骤列表（每次都传全部步骤）",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"title":  strProp("步骤描述（简短中文）"),
						"status": enumProp("步骤状态", "pending", "running", "done", "error"),
					},
					"required": []string{"title", "status"},
				},
			},
		}, []string{"steps"}),

		fnSchema("generate_image", "生成 1~4 张图像（文生图；传入 reference_images 即为以图生图 / 多图融合 / 参考风格），结果自动放到画布上。", map[string]any{
			"prompt":           strProp("详细英文画面描述：主体、构图、光线、材质、镜头、色彩、风格；需要出现在画面中的文字保留原文并加引号"),
			"negative_prompt":  strProp("可选：需要避免的元素"),
			"aspect_ratio":     enumProp("画幅比例，省略则用用户默认（1:4 / 4:1 / 1:8 / 8:1 等超长画幅只有 Nano Banana 系列支持）", imageAspectEnum...),
			"resolution":       enumProp("清晰度，省略则用用户默认", "1K", "2K", "4K"),
			"count":            numProp("张数 1-4，省略则用用户默认"),
			"text":             strProp("可选：画面里必须出现的文字（标题、Slogan、价格），原文照写，模型会逐字渲染"),
			"text_style":       textStyleProp(),
			"model":            strProp("可选：模型 code，仅在用户指定或任务明确需要时填写"),
			"reference_images": strListProp("可选：参考图引用标签列表，如 [\"图1\",\"生成图2\"]；同一人物 / 商品多角度参考可一起传（Nano Banana 最多 14 张）"),
			"reference_roles":  videoSourcesProp(),
		}, []string{"prompt"}),

		fnSchema("edit_image", "编辑画布上已有的图片：指令改图、局部重绘（配合圈选标注图）、去背景（输出透明 PNG）、高清放大、扩图、风格迁移、生成变体、改文字 / 翻译图中文字（retext）、换镜头角度与光影（camera）、换模特且商品不变（model_swap）；"+
			"电商改图：换商品（replace_product）、换服装（replace_clothing）、换成参考图里的人物（replace_person）、换背景（replace_background，参考图或文字描述）、消除物体（remove_object）、添加物体（add_object）、克隆版式（copy_layout：按参考图的版式重新排这张图的商品）。", map[string]any{
			"image":            strProp("要编辑的图片引用标签，如 \"图1\""),
			"subject":          strProp("remove_bg 模式可选，指定需要保留的前景主体，例如左侧蓝色手提包"),
			"mode":             enumProp("编辑模式", "edit", "inpaint", "remove_bg", "upscale", "outpaint", "style_transfer", "variation", "retext", "camera", "model_swap", "replace_product", "replace_clothing", "replace_person", "replace_background", "remove_object", "add_object", "copy_layout"),
			"model_desc":       strProp("model_swap 模式：新模特的描述，如 \"a Black woman in her 30s with natural makeup\""),
			"keep":             enumProp("model_swap 模式：必须保持不变的商品（hair = 假发 / 头发，outfit = 服装，hair_outfit = 两者，product = 手持商品），默认 hair_outfit", "hair", "outfit", "hair_outfit", "product"),
			"lock":             boolProp("model_swap 模式：把原图商品像素贴回结果（保证发质 / 面料完全一致），默认 true"),
			"instruction":      strProp("编辑指令（英文效果更好），如 change the background to white marble；remove_object 写要去掉的东西，add_object 写要加的东西和位置，replace_background 没有参考图时写新背景"),
			"text_edits":       map[string]any{"type": "array", "description": "retext 模式：要替换的文字 [{\"from\":\"原文字\",\"to\":\"新文字\"}]，to 为空表示删除", "items": map[string]any{"type": "object", "properties": map[string]any{"from": strProp("图中原文字"), "to": strProp("替换成的文字")}}},
			"translate_to":     strProp("retext 模式：把图中所有文字翻译成该语言，如 English / 日本語"),
			"text":             strProp("copy_layout 模式：新版式里要逐字渲染的文字（标题 / 卖点），省略则模型按商品自拟短文案"),
			"layout_source":    enumProp("copy_layout 模式：refs（默认）= image 是我们的商品、reference_images 是要模仿的版式；image = 反过来，image 是要模仿的版式（如竞品详情页切出来的一段），reference_images 是我们的商品实拍图（画幅跟随版式图，原图的品牌、Logo、价格和文字全部替换）", "refs", "image"),
			"text_style":       textStyleProp(),
			"camera_angle":     enumProp("camera 模式：镜头角度", "auto", "front", "three_quarter", "side", "high", "low", "top", "closeup", "wide"),
			"lighting":         enumProp("camera 模式：光线", "auto", "softbox", "window", "golden", "backlight", "dramatic", "overcast", "neon"),
			"focus":            enumProp("camera 模式：景深", "auto", "shallow", "deep", "macro"),
			"color_grade":      enumProp("camera 模式：调色", "auto", "clean", "film", "muted", "warm", "cool", "bw"),
			"mark_image":       strProp("inpaint 模式：用红色圈出修改区域的标注图引用标签"),
			"style_image":      strProp("style_transfer 模式：风格参考图引用标签"),
			"reference_images": strListProp("可选：其它参考图引用标签（如要放进画面的商品、人物）；replace_product / replace_clothing / replace_person / copy_layout 必填（第一张是要换上的商品 / 服装 / 人物，或要模仿的版式），replace_background / add_object 可选"),
			"aspect_ratio":     enumProp("输出比例；默认沿用原图比例（copy_layout 默认跟随版式参考图），outpaint 时为扩展目标比例", imageAspectEnum...),
			"resolution":       enumProp("清晰度", "1K", "2K", "4K"),
			"model":            strProp("可选：模型 code"),
		}, []string{"image", "mode"}),

		fnSchema("reference_transfer", "参考迁移：把参考图里的发型 / 服装 / 商品 / 妆容 / 背景 / 风格换到目标图上（如“把图5的假发换成图1的”）。先用一次视觉分析写出属性细节并裁出参考区域，再生成。默认单模型单张、不质检，省资源；用户明确要多张或要对比时才调大 candidates，需要挑选时再调用 rank_candidates。凡是“把 A 的某部分换成 B 的”都用它。", map[string]any{
			"target":       strProp("要被修改的目标图引用标签，如 \"图5\""),
			"targets":      strListProp("可选：同一参考要换到多张目标图时列出全部目标标签（共享一次分析），如 [\"图2\",\"图3\"]"),
			"reference":    strProp("提供属性的参考图引用标签，如 \"图1\""),
			"aspect":       enumProp("要迁移的属性", "hair", "outfit", "product", "makeup", "background", "style", "custom"),
			"instruction":  strProp("用户的原始要求与补充说明，如 只换发型，保持脸和衣服不变"),
			"candidates":   numProp("生成张数 1-4，默认 1"),
			"model":        strProp("可选：图像模型 code"),
			"analyze":      boolProp("是否先做细节分析与参考裁剪，默认 true"),
			"aspect_ratio": enumProp("输出比例，默认沿用目标图比例", imageAspectEnum...),
		}, []string{"target", "reference"}),

		fnSchema("rank_candidates", "一次性对比多张候选图并打分（可提供参考图作为标准），分数会标在画布上，帮助用户挑选。只在用户要求比较 / 挑选，或刚生成了多张候选需要排序时使用。", map[string]any{
			"candidates": strListProp("候选图引用标签列表，如 [\"图6\",\"图7\"]"),
			"reference":  strProp("可选：作为标准的参考图引用标签"),
			"aspect":     enumProp("可选：对比关注的属性", "hair", "outfit", "product", "makeup", "background", "style", "custom"),
			"criteria":   strProp("可选：额外评判标准"),
		}, []string{"candidates"}),

		fnSchema("generate_video", "生成视频：文生视频、图生视频（first_frame）、首尾帧过渡（first_frame + last_frame）、参考视频爆款复刻（reference_videos + reference_images，不可与首尾帧混用）、视频延长（first_frame 为上一段尾帧，op=extend）。", map[string]any{
			"prompt":           strProp("英文镜头描述：运镜、主体动作、节奏、光线氛围与目标语言口播指令"),
			"first_frame":      strProp("可选：首帧图片引用标签（与 reference_videos 互斥）"),
			"last_frame":       strProp("可选：尾帧图片引用标签（首尾帧过渡）"),
			"reference_images": strListProp("可选：商品图 / 场景图 / 服装图 / 角色参考图引用标签列表"),
			"reference_roles":  videoSourcesProp(),
			"reference_videos": strListProp("可选：参考视频引用标签列表（如 [\"视频1\"]），用于复刻运镜、节奏与动作结构（MiniMax H3 V2 不额外收参考视频费；Seedance 2.x 计入参考视频秒数）"),
			"reference_start":  numProp("可选：原速参考片段起点秒数（包含，可为 0），与拆解节点一致，必须配合 reference_end"),
			"reference_end":    numProp("可选：原速参考片段终点秒数（不包含），与拆解节点一致，区间最长 15.15 秒"),
			"language":         strProp("可选：目标口播/对白语言，如 English / 中文 / Español / 日本語"),
			"duration":         numProp("时长秒数 4-15，省略则用用户默认"),
			"aspect_ratio":     enumProp("视频比例", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"),
			"resolution":       enumProp("分辨率", "480p", "720p", "768p", "1080p"),
			"generate_audio":   boolProp("是否生成原生音频与同期口播"),
			"camera":           enumProp("可选：运镜预设", "auto", "static", "push_in", "pull_out", "pan", "orbit", "crane", "tracking", "handheld", "dolly_zoom", "aerial"),
			"motion":           enumProp("可选：动作幅度", "auto", "subtle", "medium", "strong"),
			"model":            strProp("可选：视频模型 code"),
			"op":               enumProp("视频类型", "video", "transition", "extend", "reference_video"),
		}, []string{"prompt"}),

		fnSchema("analyze_video", "爆款视频拆解与复刻脚本：抽帧分析参考视频的爆款钩子、分镜节拍与运镜，结合用户商品图、角色和目标语言，重写原创口播脚本与可直接喂给 generate_video 的复刻提示词。", map[string]any{
			"video":            strProp("参考视频引用标签，如 \"视频1\""),
			"reference_start":  numProp("可选：原速参考片段起点秒数（包含，可为 0），必须配合 reference_end"),
			"reference_end":    numProp("可选：原速参考片段终点秒数（不包含），区间最长 15.15 秒"),
			"reference_images": strListProp("可选：商品图 / 场景图 / 服装图 / 角色参考图引用标签列表"),
			"reference_roles":  videoSourcesProp(),
			"direction":        strProp("可选：指定借鉴的风格、出镜规则、场景、服装及分镜。每镜单独一行，按 Shot 1 [0-3s]: 运镜、动作、口播 格式依序排列。"),
			"language":         strProp("目标口播语言，如 English / 中文 / Español / 日本語 / 한국어"),
			"duration":         numProp("目标输出视频时长秒数 4-15，默认 10"),
			"aspect_ratio":     enumProp("目标画幅比例", "9:16", "16:9", "1:1", "3:4", "4:3"),
			"brief":            strProp("可选：用户的补充商品卖点或风格要求"),
			"transcript":       strProp("可选：原参考视频字幕或文案"),
			"mode":             enumProp("输出模式：r2v（直接参考视频生视频提示词，默认）或 first_frame（兼容不支持参考视频的模型，先出原创首帧）", "r2v", "first_frame"),
			"reference_intent": enumProp("分镜策略，与输出模式独立。shots 按原片分镜并只替换指定内容，style 仅在用户明确选择时提取风格", "shots", "style"),
			"target_model":     strProp("可选：目标视频模型 code，用于自动适配引用语法"),
			"model":            strProp("可选：视觉分析模型 code"),
		}, []string{"video"}),

		fnSchema("split_layers", "拆分图层：把一张图拆成可单独编辑的图层——干净背景、透明主体、可编辑文字。用户说“拆图层 / 分层 / 把文字和背景分开 / 抠出来单独调整”时使用。", map[string]any{
			"image":   strProp("要拆分的图片引用标签"),
			"subject": boolProp("是否拆出主体，默认 true"),
			"target":  strProp("可选，只分离描述的一个物体，说明位置与外观，最多 200 字"),
			"texts":   boolProp("是否拆出文字，默认 true"),
			"model":   strProp("可选：图像模型 code"),
		}, []string{"image"}),

		fnSchema("storyboard", "分镜短片：把一个视频创意拆成 2-6 个镜头，按镜头生成角色 / 商品一致的关键帧（每张带运镜描述），之后可一键批量转视频并拼接成片。用户要“短片 / 广告片 / 多镜头视频 / 分镜”时优先用它。", map[string]any{
			"brief":            strProp("短片创意与要点（中文即可）"),
			"shots":            numProp("镜头数 2-6，默认 4"),
			"aspect_ratio":     enumProp("画幅", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"),
			"reference_images": strListProp("可选：角色 / 商品参考图引用标签，保持每个镜头一致"),
			"model":            strProp("可选：图像模型 code"),
		}, []string{"brief"}),

		fnSchema("detail_page", "电商详情页：按平台和品类规划 3-8 屏（首屏、卖点、材质、场景、规格 / 尺码表…），每屏带商品参考图生成一张竖图，标题和文案逐字渲染；之后可用 stitch_images 把各屏拼成一张长图。用户要“详情页 / 商品详情 / A+ 页面 / 卖点长图”时使用。", map[string]any{
			"prompt":           strProp("商品信息与卖点（中文即可）：品名、材质、规格、核心卖点、目标人群、尺码数据等"),
			"reference_images": strListProp("商品参考图引用标签（多角度可一起传），保证每一屏的商品一致"),
			"screens":          numProp("屏数 3-8，默认 5"),
			"kind":             enumProp("详情页类型：product 通用商品 / garment 服装（版型、面料、尺码表）/ extreme 极致详情（材质工艺特写、信息密度高）", "product", "garment", "extreme"),
			"platform":         enumProp("投放平台，影响版式和默认语言（amazon 默认英文，其它默认中文）", "taobao", "jd", "amazon", "xiaohongshu"),
			"language":         strProp("可选：文案语言，默认中文（amazon 默认 English）"),
			"text_style":       textStyleProp(),
			"aspect_ratio":     enumProp("每屏画幅，默认 3:4", "3:4", "2:3", "4:5", "9:16", "1:1"),
			"plan_only":        boolProp("先出文案给用户确认：true 时只规划每屏的标题 / 文案 / 画面描述（只花一次文本调用），不出图；用户确认或修改后再正常调用（不传 plan_only）出图。用户说“先看文案 / 先确认文案再出图”时使用"),
			"model":            strProp("可选：图像模型 code"),
		}, []string{"prompt"}),

		fnSchema("compose_document", "演示文稿 / 图文文档：先规划一份可编辑的 PPT（slides：标题、主题色、每页版式、要点、演讲备注）或 Word 式图文文档（doc：章节标题、段落、要点），再给需要配图的页 / 节各生成一张配图（图里不放文字，文字保持可编辑）。用户要“PPT / 演示文稿 / 幻灯片 / 汇报 / 路演 / Word 文档 / 方案文档 / 图文方案 / 报告”时使用。", map[string]any{
			"prompt":           strProp("主题与要点（中文即可）：目的、受众、必须包含的事实和数据；工具只会使用这里给出的事实，不会编造"),
			"format":           enumProp("slides 演示文稿（默认）/ doc 图文文档", "slides", "doc"),
			"count":            numProp("页数（slides 4-12，默认 6）或章节数（doc 3-10，默认 5）"),
			"style":            enumProp("视觉风格：business 商务（默认）/ minimal 极简 / editorial 杂志 / ecommerce 电商", "business", "minimal", "editorial", "ecommerce"),
			"language":         strProp("可选：文字语言，默认简体中文"),
			"aspect_ratio":     enumProp("配图画幅，默认 16:9", "16:9", "4:3", "3:2", "1:1", "3:4", "2:3", "9:16"),
			"with_images":      boolProp("是否生成配图，默认 true；只要文字大纲时传 false（只花一次文本调用）"),
			"plan_only":        boolProp("先出文案给用户确认：true 时只规划标题 / 要点 / 段落（只花一次文本调用），不出图；用户确认或修改后再正常调用（不传 plan_only）生成配图。用户说“先看大纲 / 先确认文案”时使用"),
			"reference_images": strListProp("可选：商品 / 品牌参考图引用标签，配图里出现的商品保持一致"),
			"model":            strProp("可选：配图用的图像模型 code"),
			"text_model":       strProp("可选：规划用的文本模型 code"),
		}, []string{"prompt"}),

		fnSchema("stitch_images", "拼接长图（本地处理，不消耗额度）：把 2-14 张图按顺序竖向（或横向）拼成一张，统一宽度，可加间距和底色。详情页各屏拼成一张长图时使用。", map[string]any{
			"images":     strListProp("按顺序排列的图片引用标签，如 [\"生成图1\",\"生成图2\",\"生成图3\"]"),
			"direction":  enumProp("拼接方向，默认 vertical（竖向）", "vertical", "horizontal"),
			"width":      numProp("竖向拼接的统一宽度 px（320-2000），默认第一张图的宽度"),
			"height":     numProp("横向拼接的统一高度 px（320-2000），默认第一张图的高度"),
			"gap":        numProp("图片间距 px（0-80），默认 0"),
			"background": strProp("间距与底色，十六进制颜色，默认 #FFFFFF"),
		}, []string{"images"}),

		fnSchema("slice_image", "切图（本地免费处理）。按行拆出四宫格或九宫格的独立图片，也可把详情页、长海报按留白、段数或固定高度切分，再逐段改图或克隆版式。", map[string]any{
			"image":      strProp("要切的图片引用标签"),
			"direction":  enumProp("切割方向：vertical 从上到下切成横条（默认）/ horizontal 从左到右切成竖条", "vertical", "horizontal"),
			"mode":       enumProp("grid2 拆四宫格或商品四视图，grid3 拆九宫格，宫格按行输出并忽略方向和段数。长图用 count 等分（默认）、height 按固定高度或 auto 按留白分隔", "count", "height", "auto", "grid2", "grid3"),
			"count":      numProp("等分段数 2-14，默认 4（auto 识别不到分隔时也按它等分）"),
			"height":     numProp("mode=height 时每段的长度 px（200-4000）"),
			"min_gap":    numProp("mode=auto 时分隔留白的最小厚度 px，默认 12"),
			"max_pieces": numProp("最多切成几段，默认 14（上限 14）"),
		}, []string{"image"}),

		fnSchema("fit_canvas", "白底主图（本地处理，不消耗额度）：把商品按占比居中放到精确尺寸的纯色画布上，用于淘宝 / 京东 / 亚马逊主图（如 800×800、2000×2000、商品占 85%）。输入最好是去背景后的透明图，还没抠图就先调用 edit_image mode=remove_bg。", map[string]any{
			"image":      strProp("商品图引用标签（建议是透明抠图）"),
			"width":      numProp("画布宽 px（200-4000），默认 2000"),
			"height":     numProp("画布高 px（200-4000），默认 2000"),
			"fill":       numProp("商品外框长边占画布的比例 0.3-1，默认 0.85"),
			"background": strProp("底色十六进制颜色，默认 #FFFFFF（亚马逊主图要求纯白）"),
			"align":      enumProp("位置：center 居中 / bottom 落在底部留白线上（鞋、瓶子等立放商品）", "center", "bottom"),
		}, []string{"image"}),

		fnSchema("generate_text", "撰写文字内容（营销文案、小红书笔记、分镜脚本、Slogan、标题、提示词等），结果作为文本卡片放到画布上。", map[string]any{
			"title":       strProp("卡片标题（简短中文）"),
			"instruction": strProp("写作需求、受众与要点"),
			"style":       enumProp("文风或用途", "xiaohongshu", "ecommerce", "storyboard", "drama", "ugc", "image_prompt", "slogan", "rewrite", "general"),
			"source_text": strProp("可选：需要改写 / 润色的原文"),
			"model":       strProp("可选：文本模型 code"),
		}, []string{"instruction"}),

		fnSchema("analyze_image", "用视觉模型解析图片：描述内容、反推生图提示词、商业质检、提炼卖点。", map[string]any{
			"image":    strProp("图片引用标签，如 \"图1\""),
			"task":     enumProp("解析任务", "describe", "reverse_prompt", "qa_audit", "selling_points"),
			"question": strProp("可选：具体问题"),
			"model":    strProp("可选：视觉模型 code"),
		}, []string{"image"}),

		fnSchema("transform_image", "本地像素处理（不消耗额度）：改尺寸、居中裁剪、旋转翻转、调色、模糊、反色、等比缩放、色阶、黑白、二值化、像素化、锐化、裁掉透明边、从 2:1 等距柱状全景图中提取透视画面。", map[string]any{
			"image":           strProp("图片引用标签"),
			"operation":       enumProp("处理操作", "resize", "crop", "rotate_flip", "color_adjust", "blur", "invert", "resize_fit", "levels", "curves", "panorama", "grayscale", "threshold", "pixelate", "sharpen", "trim_alpha", "alpha_mask", "luma_mask"),
			"width":           numProp("目标宽度（resize/crop）"),
			"height":          numProp("目标高度（resize/crop）"),
			"rotate":          numProp("旋转角度 0/90/180/270"),
			"flip_h":          boolProp("是否水平翻转"),
			"brightness":      numProp("亮度 -100~100"),
			"contrast":        numProp("对比度 -100~100"),
			"saturation":      numProp("饱和度 -100~100"),
			"radius":          numProp("模糊半径 1-12"),
			"flip_v":          boolProp("垂直翻转"),
			"curve_black":     numProp("曲线黑场 0–255"),
			"curve_low":       numProp("曲线阴影 0–255"),
			"curve_mid":       numProp("曲线中间调 0–255"),
			"curve_high":      numProp("曲线高光 0–255"),
			"yaw":             numProp("全景水平方向 -180 至 180 度"),
			"pitch":           numProp("全景俯仰 -90 至 90 度"),
			"fov":             numProp("全景水平视场 30 至 120 度"),
			"aspect_ratio":    enumProp("全景取景画幅", "16:9", "9:16", "3:4", "4:3", "1:1", "4:5", "3:2", "2:3", "5:4"),
			"curve_white":     numProp("曲线白场 0–255"),
			"black_point":     numProp("色阶黑场 0-254"),
			"white_point":     numProp("色阶白场 1-255，需大于黑场"),
			"gamma":           numProp("中间调 0.1-5"),
			"block_size":      numProp("像素块边长 2-256"),
			"strength":        numProp("锐化强度 0-200"),
			"threshold":       numProp("二值化阈值 0-255"),
			"alpha_threshold": numProp("裁掉透明边的透明度阈值 0-254"),
		}, []string{"image", "operation"}),
	}
}

func workflowToolSchemas() []map[string]any {
	return []map[string]any{
		fnSchema("generate_text", "撰写高质量创意文字：营销文案、小红书笔记、短视频分镜脚本、广告 Slogan、或专业英文生图提示词，并自动在画布上创建可编辑的文本节点。", map[string]any{
			"title":       strProp("节点标题（简短中文）"),
			"instruction": strProp("创作需求与目标受众"),
			"style":       enumProp("文风或用途", "xiaohongshu", "ecommerce", "storyboard", "drama", "ugc", "image_prompt", "slogan", "rewrite", "general"),
			"source_text": strProp("可选：需要润色/改写/扩写的原文"),
			"model":       strProp("可选：文本模型 code，默认 auto"),
		}, []string{"instruction"}),

		fnSchema("generate_image", "生成 1~4 张高清图像（支持文生图与参考图生图），自动持久化并放置到画布上。", map[string]any{
			"prompt":          strProp("详细的画面描述提示词（建议英文或中英结合，包含主体、光影、材质、镜头构图）"),
			"negative_prompt": strProp("可选：需要避免的元素"),
			"aspect_ratio":    enumProp("画幅比例", "1:1", "3:4", "4:3", "9:16", "16:9"),
			"resolution":      enumProp("清晰度", "1K", "2K", "4K"),
			"count":           numProp("生成张数（1-4，默认1）"),
			"model":           strProp("可选：指定图像模型 code，默认 image/default"),
			"reference_image": strProp("可选：参考图片 URL（来自画布节点或用户上传）"),
			"source_node_key": strProp("可选：如果参考了画布上的某个节点，填写其 node_key 以便自动连线"),
		}, []string{"prompt"}),

		fnSchema("edit_image", "对画布上已有图片或用户上传图片进行 AI 智能编辑：局部改图、换背景、去背抠图、高清放大、扩图、风格迁移，并自动与原图节点连线。", map[string]any{
			"mode":            enumProp("编辑模式", "edit", "remove_bg", "upscale", "outpaint", "style_transfer", "variation"),
			"image_url":       strProp("要编辑的原图 URL（从画布上下文或附件获取）"),
			"instruction":     strProp("具体编辑指令（例如：更换为极简冷白大理石背景并增加清晨柔光）"),
			"aspect_ratio":    enumProp("输出比例（可选）", "1:1", "3:4", "4:3", "9:16", "16:9"),
			"resolution":      enumProp("清晰度", "1K", "2K", "4K"),
			"model":           strProp("可选：图像模型 code，默认 image/default"),
			"source_node_key": strProp("可选：原图所在画布节点的 node_key，用于自动连线"),
		}, []string{"mode", "image_url"}),

		fnSchema("transform_image", "零消耗本地极速图像处理：裁剪、改尺寸（如小红书 1080x1440 / 横版 1920x1080 / 竖版 1080x1920）、旋转翻转、亮度对比度饱和度调色、模糊、反色、等比缩放、色阶、黑白、二值化、像素化、锐化、裁掉透明边、从 2:1 等距柱状全景图中提取透视画面。", map[string]any{
			"operation":       enumProp("像素处理操作", "resize", "crop", "rotate_flip", "color_adjust", "blur", "invert", "resize_fit", "levels", "curves", "panorama", "grayscale", "threshold", "pixelate", "sharpen", "trim_alpha", "alpha_mask", "luma_mask"),
			"image_url":       strProp("输入图像 URL"),
			"width":           numProp("目标宽度（resize/crop 时使用）"),
			"height":          numProp("目标高度（resize/crop 时使用）"),
			"rotate":          numProp("旋转角度 0/90/180/270"),
			"flip_h":          boolProp("是否水平翻转"),
			"brightness":      numProp("亮度调节 -100 到 100"),
			"contrast":        numProp("对比度调节 -100 到 100"),
			"saturation":      numProp("饱和度调节 -100 到 100"),
			"radius":          numProp("模糊半径 1-12"),
			"flip_v":          boolProp("垂直翻转"),
			"curve_black":     numProp("曲线黑场 0–255"),
			"curve_low":       numProp("曲线阴影 0–255"),
			"curve_mid":       numProp("曲线中间调 0–255"),
			"curve_high":      numProp("曲线高光 0–255"),
			"yaw":             numProp("全景水平方向 -180 至 180 度"),
			"pitch":           numProp("全景俯仰 -90 至 90 度"),
			"fov":             numProp("全景水平视场 30 至 120 度"),
			"aspect_ratio":    enumProp("全景取景画幅", "16:9", "9:16", "3:4", "4:3", "1:1", "4:5", "3:2", "2:3", "5:4"),
			"curve_white":     numProp("曲线白场 0–255"),
			"black_point":     numProp("色阶黑场 0-254"),
			"white_point":     numProp("色阶白场 1-255，需大于黑场"),
			"gamma":           numProp("中间调 0.1-5"),
			"block_size":      numProp("像素块边长 2-256"),
			"strength":        numProp("锐化强度 0-200"),
			"threshold":       numProp("二值化阈值 0-255"),
			"alpha_threshold": numProp("裁掉透明边的透明度阈值 0-254"),
			"source_node_key": strProp("可选：原图节点 node_key"),
		}, []string{"operation", "image_url"}),

		fnSchema("analyze_image", "使用多模态视觉模型深度解析图片：提取构图/光影/卖点、反推生图提示词、或执行商业视觉质检打分。", map[string]any{
			"image_url":       strProp("待分析图片 URL"),
			"task":            enumProp("分析任务", "describe", "reverse_prompt", "qa_audit", "selling_points"),
			"question":        strProp("可选：用户的特定分析问题"),
			"model":           strProp("可选：视觉模型 code，默认 vision/default"),
			"source_node_key": strProp("可选：原图节点 node_key"),
		}, []string{"image_url"}),

		fnSchema("generate_video", "生成文生视频或图生视频，实时推送渲染进度并自动上画布。", map[string]any{
			"prompt":          strProp("详细的镜头运镜、主体动态与光影描述"),
			"image_url":       strProp("可选：首帧图片 URL（传入即自动开启图生视频）"),
			"aspect_ratio":    enumProp("视频比例", "16:9", "9:16", "1:1"),
			"duration":        numProp("视频时长秒数（4-15，默认5）"),
			"resolution":      enumProp("分辨率", "480p", "720p", "1080p"),
			"generate_audio":  boolProp("是否生成原生音频，默认 true"),
			"model":           strProp("可选：视频模型 code，默认 video/default"),
			"source_node_key": strProp("可选：首帧图节点 node_key，用于自动连线"),
		}, []string{"prompt"}),

		fnSchema("build_workflow", "根据用户意图一键在画布上搭建完整的自动化多节点 DAG 工作流（自动计算布局坐标并连接端口），用户可随时微调或一键运行。", map[string]any{
			"title":   strProp("工作流主题名称"),
			"replace": boolProp("是否清空当前画布替换为新工作流（默认 false 追加到画布右侧）"),
			"nodes": map[string]any{
				"type":        "array",
				"description": "节点列表",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"key":    strProp("唯一节点 key，如 brief_1 / img_1 / vid_1"),
						"type":   enumProp("节点类型", "text_prompt", "upload_image", "prompt_concatenator", "rust_ai_llm", "rust_ai_vision", "rust_ai_image", "rust_ai_video", "rust_ai_qa", "resize", "color_adjust", "preview"),
						"config": map[string]any{"type": "object", "description": "节点配置参数（text/prompt/model/aspect/resolution/duration/width/height等）"},
					},
					"required": []string{"key", "type"},
				},
			},
			"edges": map[string]any{
				"type":        "array",
				"description": "连线列表",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"source":        strProp("源节点 key"),
						"target":        strProp("目标节点 key"),
						"source_handle": strProp("源端口（text/prompt/image/video）"),
						"target_handle": strProp("目标端口（prompt/image/video）"),
					},
					"required": []string{"source", "target"},
				},
			},
		}, []string{"title", "nodes"}),

		fnSchema("update_canvas_node", "精确修改画布上指定节点的参数（提示词、模型、比例、分辨率、时长等），不重建节点，实现 100% 可控的微调。", map[string]any{
			"node_key": strProp("要修改的画布节点 node_key"),
			"patch":    map[string]any{"type": "object", "description": "要合并更新的 config_json 字段"},
		}, []string{"node_key", "patch"}),
	}
}

// boardToolNames is the set of tools the board planner may execute.
var boardToolNames = map[string]bool{
	"activate_skill": true, "update_plan": true, "generate_image": true, "edit_image": true, "generate_video": true,
	"generate_text": true, "analyze_image": true, "analyze_video": true, "transform_image": true, "reference_transfer": true, "rank_candidates": true,
	"split_layers": true, "storyboard": true, "detail_page": true, "stitch_images": true, "fit_canvas": true,
	"compose_document": true, "slice_image": true,
}

// ToolDisplayTitle is the generic card title for a tool.
func ToolDisplayTitle(name string) string {
	switch name {
	case "activate_skill":
		return "加载 Skill"
	case "generate_text":
		return "文案创作"
	case "generate_image":
		return "图像生成"
	case "edit_image":
		return "智能改图"
	case "reference_transfer":
		return "参考迁移"
	case "rank_candidates":
		return "候选评分"
	case "talent_pack":
		return "模特"
	case "qa_check":
		return "质量检测"
	case "split_layers":
		return "拆分图层"
	case "storyboard":
		return "分镜短片"
	case "detail_page":
		return "电商详情页"
	case "compose_document":
		return "演示文稿 / 文档"
	case "transform_image":
		return "图像处理"
	case "key_mask", "mask_adjust", "mask_combine", "place_on_screen", "composite", "stitch_images", "fit_canvas", "slice_image":
		return pixelOpTitles[name]
	case "analyze_image":
		return "视觉解析"
	case "analyze_video":
		return "爆款视频拆解"
	case "generate_video":
		return "视频生成"
	case "enhance_prompt":
		return "提示词优化"
	case "update_plan":
		return "更新计划"
	case "build_workflow":
		return "编排工作流"
	case "update_canvas_node":
		return "更新节点参数"
	default:
		return name
	}
}

// toolCardTitle refines the card title using the call's args (edit mode, video op…).
func toolCardTitle(name string, args map[string]any) string {
	if name == "edit_image" {
		switch strArg(args, "market_app") {
		case "remove_watermark":
			return "去水印"
		case "batch_cutout":
			return "批量抠图"
		case "batch_upscale":
			return "高清增强"
		}
	}
	switch name {
	case "edit_image":
		if l := editModeLabel(strArg(args, "mode")); l != "" {
			return l
		}
	case "generate_video":
		switch strArg(args, "op") {
		case "transition":
			return "首尾帧视频"
		case "extend":
			return "视频延长"
		case "reference_video":
			return "爆款同款视频"
		}
		if len(stringList(args["reference_videos"])) > 0 || strArg(args, "reference_video") != "" {
			return "爆款同款视频"
		}
		if strArg(args, "first_frame") != "" || strArg(args, "image_url") != "" {
			return "图生视频"
		}
	case "analyze_image":
		return analyzeTaskTitle(strArg(args, "task"))
	case "detail_page":
		if boolArg(args, "plan_only", false) {
			return "详情页文案"
		}
	case "compose_document":
		suffix := ""
		if boolArg(args, "plan_only", false) {
			suffix = "文案"
		}
		if strArg(args, "format") == "doc" {
			return "图文文档" + suffix
		}
		return "演示文稿" + suffix
	case "reference_transfer":
		a := strArg(args, "aspect")
		if _, ok := transferAspects[a]; !ok {
			a = inferTransferAspect(strArg(args, "instruction"))
		}
		return "参考迁移 · " + transferAspects[a].zh
	}
	return ToolDisplayTitle(name)
}

func editModeLabel(mode string) string {
	switch mode {
	case "inpaint":
		return "局部重绘"
	case "remove_bg":
		return "智能抠图"
	case "upscale":
		return "高清放大"
	case "outpaint":
		return "智能扩图"
	case "style_transfer":
		return "风格迁移"
	case "variation":
		return "生成变体"
	case "retext":
		return "改文字"
	case "camera":
		return "镜头光影"
	case "model_swap":
		return "换模特"
	case "replace_product":
		return "换商品"
	case "replace_clothing":
		return "换服装"
	case "replace_person":
		return "换人物"
	case "replace_background":
		return "换背景"
	case "remove_object":
		return "消除物体"
	case "add_object":
		return "添加物体"
	case "copy_layout":
		return "克隆版式"
	case "edit":
		return "智能改图"
	default:
		return ""
	}
}

func analyzeTaskTitle(task string) string {
	switch task {
	case "reverse_prompt":
		return "反推提示词"
	case "qa_audit":
		return "视觉质检"
	case "selling_points":
		return "卖点提炼"
	default:
		return "图像解析"
	}
}
