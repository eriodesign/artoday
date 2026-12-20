-- Load the short-form commerce video skill on demand in chat and on the home page.
INSERT IGNORE INTO ai_skills (
  scope, user_id, slug, name, description, category,
  instructions, trigger_mode, triggers_json, examples_json, config_json, enabled, sort_order, version
) VALUES (
  'system', 0, 'tiktok-viral-clone',
  'TikTok 带货视频爆款复刻',
  '拆解爆款参考视频的钩子、运镜与带货节奏，替换为你的商品、出镜角色与目标语言口播，产出原创不判重的同款带货短视频。',
  'video',
  '# TikTok 带货视频爆款复刻执行规范

## 核心原则
复刻的是**已验证的爆款结构、钩子、镜头节奏和演示动作**，绝不简单照搬原视频商品、品牌、人物或文案，确保成片 100% 原创不判重。

## 标准工作流
1. **先拆解再生成**：
   - 画布上已有参考视频（如 `@视频1`）和商品图（如 `@图1`）时，**先调用 `analyze_video`**（传入 `video`、`reference_images`、目标 `language`、`duration`、`aspect_ratio`、以及文本卡中的原字幕或用户补充要求）。
   - 向用户简要呈现拆解出的「爆款钩子」和「目标语言口播稿」，若用户在确认模式或要求先看脚本则等待调整；否则紧接着进入生成。
2. **按模型能力自动最优路由**：
   - **支持参考视频的模型**（优先性价比高的 `minimax-h3-v2`——参考视频不额外收费；或用户指定的 `seedance-2.0-mini` / `seedance-2.5-flash` / `seedance-2.5` / `gemini-omni-1.2-flash` / `kling-4.0`）：
     - 直接调用 `generate_video`，把参考视频放入 `reference_videos`，把商品图与角色参考图放入 `reference_images`（**禁止同时传 `first_frame` / `last_frame`**），开启 `generate_audio: true` 原生口播。
   - **不支持参考视频的模型**（如 `Veo 3.1` / `Sora 2` / `Grok 1.5`）：
     - 先用 `analyze_video` 返回的 `first_frame_prompt` + 商品/角色 `reference_images` 调用 `generate_image` 生成原创开场首帧；
     - 再用该首帧作为 `first_frame` 调用 `generate_video` 完成动态演示与目标语言口播。
3. **合规与卖点约束**：
   - 严禁编造未经证实的疗效、销量或品牌背书；画面保持干净，不烧录多余水印或乱码字幕。',
  'auto',
  '["爆款复刻","复刻视频","同款视频","TikTok带货","抖音带货","带货复刻","参考视频"]',
  '["帮我把这条 TikTok 爆款视频复刻成我的产品同款英语带货短视频"]',
  '{"preferred_mode":"agent","aspect_ratio":"9:16","duration":10,"resolution":"720p"}',
  1,
  18,
  1
);
