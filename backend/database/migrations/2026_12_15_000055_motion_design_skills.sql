-- Artoday built-in motion design, audio-visual craft, and video remake analysis skills.
-- Adapted from:
--   * LottieFiles/motion-design-skill (MIT, commit d77a9fc8cb371cab1ba5420df5bfd232cd14c9bb)
--   * heygen-com/hyperframes (Apache-2.0, commit 3b13ee8c26e23c803dec9952694b0cca7886d187)
--   * JuneYaooo/rea-video (Apache-2.0, commit db44e3a1490b46250e48dd54df1d7ddc0d386e8b)
-- See third_party/{motion-design-skill,hyperframes,rea-video}/.
-- Preserve any system definitions customized before this migration.
INSERT IGNORE INTO ai_skills
(scope,user_id,slug,name,description,category,instructions,trigger_mode,triggers_json,examples_json,config_json,enabled,sort_order,version)
VALUES
('system',0,'motion-design','动效设计与曲线规范','基于三支柱、四种动效人格、缓动时长表与 1/3 编排法则设计高质感动画与转场。','film',
'在 Artoday 视频与动效创作中，动效设计必须先满足「三支柱」再选技术参数：情绪意图（观众感受）、视觉叙事（起承转合微故事）、动效工艺（物理感、次级动效与路径）。

一、动效人格（单项目统一选用 1 种）：
- Playful（俏皮活泼）：150–300ms，back.out(1.7)，过冲 10–20%，适合潮玩/插画/种草。
- Premium（高端克制）：350–600ms，expo.out / power4.out，0% 过冲，适合品牌/极简/高客单。
- Corporate（专业清晰）：200–400ms，power3.out，过冲 0–3%，适合产品演示/数据图表/讲解。
- Energetic（动感高能）：100–250ms，expo.out / back.out(2.0)，过冲 15–30%，适合带货/卡点快剪。

二、时长与缓动硬规则：
- 微反馈/角标 80–180ms；图标/字幕切换 150–250ms；卡片/人名条 200–400ms；场景转场 300–600ms；大字揭晓 600–1200ms（阅读停留约 0.5s + 每词 0.3s）。
- 方向缓动：入场减速（expo.out / power4.out，长尾平滑着陆），退场加速（power3.in，时长比入场短 40–50%），画面内运镜用 power2.inOut。
- 严禁空间位移使用 linear（仅限旋转、进度条与恒速滚动）；严禁仅靠 opacity 淡入淡出完成重要切换，需配合位移/缩放/模糊（blur 6–8px → 0）；透明度和颜色绝不做弹性回弹。
- 标题落地即静止以便阅读，拒绝全片千篇一律 0.5s power2.out + 上滑淡入或无意义的循环呼吸漂浮。

三、三层动效与 1/3 编排法则：
- 完整画面包含主层（视线焦点）+ 次层（阴影/副标跟进）+ 环境层（背景微动）。
- 1/3 距离法则：无中间关键帧的单段位移不超过画面 1/3；1/3 并发法则：3 个以上元素同屏时同时运动不超过 1/3。
- 交错预算（Stagger）：列表 40–100ms、逐词 60–120ms，总交错不超过 500ms；后一元素在前一元素完成 30–50% 时切入。
- 可调用 Artoday 的 motion_templates 检索内置 Apache-2.0 动效模板，或调用 video_measure_curve 实测参考视频单元素的精确 GSAP 缓动与过冲。

改编自 LottieFiles/motion-design-skill（MIT）与 heygen-com/hyperframes（Apache-2.0）
https://github.com/LottieFiles/motion-design-skill · https://github.com/heygen-com/hyperframes','manual',
'["动效设计", "motion-design", "缓动曲线", "GSAP", "转场编排", "动画规范"]','["按高端克制风格为产品发布视频设计三段标题入场、数据卡片交错节奏与转场方案。"]','{"preferred_mode": "agent"}',1,117,1),

('system',0,'video-sound-design','声画同步与混音规范','按时钟基准、瞬态 +1 帧音效落点、人声闪避与 -16 LUFS 响度标准设计视频音轨。','film',
'在 Artoday 影视工作台（film_voices / film_mix）中，声音决定成片一半的观感，需在分镜阶段同步规划音景：

一、时钟与默认音景：
- 有口播/旁白时「人声即时钟」，画面与文字落点对齐关键锚点词；纯配乐时「节拍即时钟」（framesPerBeat = fps * 60 / BPM，按索引取整避免累计漂移），切镜跟随动作速度而非死踩鼓点。
- 15 秒以上的叙事/宣传/知识片默认配置 BGM 铺底与视觉诱因 SFX；纯静音自动播放信息流除外。

二、音效落点（少而准，每条音效必须有画面诱因）：
- click：真实光标点击或按钮按下；
- whoosh：快切、甩镜（whip）或大卡片高速滑入；
- soft key tick：逐字打字机或逐行文字出现；
- pop：徽章、数字或标签落地；
- riser into impact：全片高潮或品牌落版（全片仅用 1 次）。
- 瞬态对齐原则：光先声后，音效首处强瞬态落在视觉触发帧后 +1 帧；riser 例外，其峰值与揭晓帧重合。
- 同类重复转场轮换 2–3 条不同音效（可用 canvas_search(source="sfx") 挑选），避免全片同款 whoosh 产生模板感。

三、响度与四总线混音：
- BGM 在人声期间闪避压低 16–18 dB（约 0.14 音量），优先保留 150Hz 以上中频以便手机外放听清；单条 SFX 高出 BGM 3–6 dB。
- 成片综合响度控制在 -16 至 -14 LUFS，真峰值 <= -1 dBTP，跨场采用 J/L-Cut 平滑衔接。

改编自 heygen-com/hyperframes/skills/hyperframes/references/sound.md（Apache-2.0）与 LottieFiles/motion-design-skill（MIT）
https://github.com/heygen-com/hyperframes · https://github.com/LottieFiles/motion-design-skill','manual',
'["声画同步", "音效设计", "配乐混音", "LUFS", "sound-design", "BGM"]','["为这条 30 秒带货短片规划 BGM 情绪、人声闪避与转场音效落点，并直接写入四总线混音。"]','{"preferred_mode": "agent"}',1,118,1),

('system',0,'video-remake-measure','参考视频拆镜与复刻','先用确定性算法实测切点、12 类转场、动效事件与缓动曲线，再落入 Artoday 影视分镜复刻。','film',
'复刻任意参考视频时，先测量客观事实再做内容改编，不凭肉眼猜测切点、时长或缓动：

1. 全片拆镜测量（0 积分）：调用 video_analyze（传入画布 videoId 或已上传 videoUrl），读取真实分镜列表、12 类转场（cut/jump/fade/flash/dissolve/wipe/slide/whip/zoom/spin/blur/glitch/shake 含方向与模式）、镜头内动效事件（出现/消失/滑动/擦除/缩放与颜色）、交错序列（stagger）、主色板及 Artoday 分镜蓝图。
2. 关键元素曲线拟合（0 积分）：对重点动效或标题区域指定 ROI 调用 video_measure_curve，获取 44 种 GSAP 缓动最小二乘拟合结果、过冲/预备百分比、脉冲检测与可直接复用的 GSAP 代码；复刻完成后可传 compareVideoId 做量化 RMSE 对比。
3. 模板与分镜双轨落地：
   - 动效字幕、人名条、数据图表、UI 叠加层与转场段：调用 motion_templates 检索内置 60 套 Apache-2.0 可编辑 HTML/GSAP 模板；
   - 真人/商品/剧情/口播镜头：通过 video_analyze(..., applyToFilm=true) 一键生成 Artoday 影视工作台分镜，再结合 film_bible 锁定主角/商品、film_voices/film_mix 对齐声画、film_produce 生成审核。

改编自 JuneYaooo/rea-video（Apache-2.0）与 heygen-com/hyperframes（Apache-2.0）
https://github.com/JuneYaooo/rea-video · https://github.com/heygen-com/hyperframes','manual',
'["视频复刻", "拆镜", "拉片", "转场识别", "曲线拟合", "video-remake"]','["帮我拆解画布上这条参考视频的切点、转场和动效节奏，并一键导入影视工作台生成同款分镜。"]','{"preferred_mode": "agent"}',1,119,1);
