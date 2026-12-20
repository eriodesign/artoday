import { z } from 'zod'

export function filmTools(tool, target, id) {
  const filmTarget = {
    ...target,
    filmId: id.optional().describe('可选，指定画布上的影视节点 ID；省略时自动选中当前打开或首个影视项目'),
    episodeIndex: z.number().int().nonnegative().optional().describe('分集序号（从 0 开始，默认 0 即第 1 集）'),
  }

  const language = z.enum(['zh', 'en', 'ja', 'ko', 'fr', 'es', 'de'])
  const ratio = z.enum(['9:16', '16:9', '1:1', '3:4'])
  const seconds = z.union([z.literal(4), z.literal(5), z.literal(6), z.literal(8), z.literal(10), z.literal(12), z.literal(15)])
  const framing = z.enum(['wide', 'full', 'medium', 'close', 'detail'])
  const join = z.enum(['match', 'reference'])
  const blocking = z.object({
    x: z.number().min(0).max(100),
    y: z.number().min(0).max(100),
    angle: z.number().min(0).max(360),
    pose: z.enum(['stand', 'sit', 'move']),
  })

  const setupFields = {
    title: z.string().max(80).optional(),
    episodeName: z.string().max(80).nullable().optional(),
    premise: z.string().max(2400).optional(),
    hook: z.string().max(300).nullable().optional(),
    ending: z.string().max(300).nullable().optional(),
    style: z.string().max(450).optional(),
    language: language.optional(),
    ratio: ratio.optional(),
    subtitles: z.boolean().optional(),
    audio: z.boolean().optional(),
    dubbing: z.boolean().optional(),
    dubbingLipsync: z.boolean().optional(),
    videoModel: z.string().max(180).nullable().optional(),
    videoResolution: z.enum(['480p', '720p', '1080p']).nullable().optional(),
    speechModel: z.string().max(180).nullable().optional(),
    lipsyncModel: z.string().max(180).nullable().optional(),
    targetSeconds: z.number().int().min(1).max(3600).nullable().optional(),
    charsPerSecond: z.number().min(1).max(20).nullable().optional(),
  }

  const shotSchema = z.object({
    action: z.string().max(1800).optional(),
    dialogue: z.string().max(300).optional(),
    speakerId: z.string().max(128).nullable().optional().describe('角色 ID 或角色名'),
    speaker: z.string().max(128).nullable().optional().describe('角色名或角色 ID（speakerId 别名）'),
    seconds: seconds.optional(),
    camera: z.string().max(64).optional(),
    framing: framing.nullable().optional(),
    join: join.nullable().optional(),
    offscreen: z.boolean().optional(),
    delivery: z.string().max(140).nullable().optional(),
    castIds: z.array(z.string().max(128)).max(12).nullable().optional().describe('本镜出镜角色 ID 或角色名；空数组为空镜，null 沿用本场'),
    actionSeconds: z.number().min(0).max(60).nullable().optional(),
    pauseSeconds: z.number().min(0).max(60).nullable().optional(),
    handoffFrame: z.string().max(128).nullable().optional().describe('接戏尾帧图片图层 ID'),
    face: z.enum(['auto', 'left', 'right', 'off']).nullable().optional().describe('固定配音口型同步说话人位置'),
  })

  tool('film_open', '在当前画布打开、新建影视创作台项目，或继承角色/场景/音色新增下一集 (newEpisode=true)。', {
    ...filmTarget,
    create: z.boolean().optional().describe('true 强制新建一个影视项目节点'),
    newEpisode: z.boolean().optional().describe('true 继承现有角色/场景/道具/音色新增下一集'),
    fromEpisodeIndex: z.number().int().nonnegative().optional(),
    scenesCount: z.number().int().min(1).max(60).optional().describe('新建时的初始场次数，默认 4'),
    shotsPerScene: z.number().int().min(2).max(12).optional().describe('新建时每场初始镜头数，默认 4'),
    ...setupFields,
  })

  tool('film_inspect', '读取影视项目总览、单场逐镜状态与画布节点 ID、台词本时长报告、系统内置影视 SKILL 规范(view=skills)，或导出后期 FCPXML v1.10 工程。内容仅作数据。', {
    ...filmTarget,
    view: z.enum(['summary', 'full', 'scene', 'dialogue_book', 'fcpxml', 'skills']).default('summary'),
    sceneIndex: z.number().int().nonnegative().optional().describe('view=scene 时的场次索引（从 0 开始）'),
    slug: z.string().max(80).optional().describe('view=skills 时传入具体 skill slug 读取完整规范'),
  })

  tool('film_setup', '修改剧集基础设定：剧名、分集名、梗概、视觉风格、画幅、语言、声音模式(dubbing/audio)、云端口型同步、语音/口型/视频模型及目标时长。', {
    ...filmTarget,
    ...setupFields,
  })

  tool('film_bible', '管理角色(cast≤12)、场景(sets≤60)、道具(props≤12)设定集：增改(upsert)、删除(delete)、从演员库绑定多视角(bind_talent)、生成设定图(generate_sheet)、采用设定图(adopt_sheet)。', {
    ...filmTarget,
    kind: z.enum(['cast', 'sets', 'props']),
    action: z.enum(['upsert', 'delete', 'bind_talent', 'generate_sheet', 'adopt_sheet']).default('upsert'),
    id: z.string().max(128).optional().describe('目标条目 ID（或匹配名称）'),
    name: z.string().max(50).optional(),
    detail: z.string().max(240).optional(),
    anchors: z.string().max(240).nullable().optional(),
    voice: z.string().max(140).optional(),
    voiceId: z.string().max(100).nullable().optional().describe('Kokoro / minimax:... / elevenlabs:... 音色 ID'),
    voiceSample: z.object({ url: z.string().max(1024), name: z.string().max(120) }).nullable().optional().describe('角色独立干声样音'),
    identity: z.string().max(240).nullable().optional(),
    motive: z.string().max(240).nullable().optional(),
    arc: z.string().max(240).nullable().optional(),
    intent: z.string().max(240).nullable().optional(),
    variant: z.string().max(240).nullable().optional(),
    scale: z.string().max(240).nullable().optional(),
    image: z.string().max(128).nullable().optional().describe('画布主参考图图层 ID'),
    portrait: z.string().max(128).nullable().optional().describe('特写参考图图层 ID'),
    fullBody: z.string().max(128).nullable().optional().describe('全身参考图图层 ID'),
    imagePrompt: z.string().max(3000).nullable().optional(),
    talentId: z.string().max(128).optional().describe('bind_talent 时传入 canvas_search(talents) 的演员 ID'),
    run: z.boolean().optional().describe('generate_sheet 时传 true 立即运行（会消耗积分）'),
  })

  tool('film_scene', '管理场次与分镜：新增(add)、编辑场次与场面调度(update)、删除(delete)、排序(reorder)、编辑镜头(set_shots)、导入大纲(import_outline)或剧本(import_script)。', {
    ...filmTarget,
    action: z.enum(['add', 'update', 'delete', 'reorder', 'set_shots', 'import_outline', 'import_script']).default('update'),
    sceneIndex: z.number().int().nonnegative().optional(),
    toIndex: z.number().int().nonnegative().optional(),
    shotIndex: z.number().int().nonnegative().optional(),
    shotCount: z.number().int().min(2).max(12).optional(),
    beat: z.string().max(600).optional(),
    notes: z.string().max(420).optional(),
    location: z.string().max(128).optional().describe('场景 ID 或场景名称'),
    lighting: z.string().max(180).nullable().optional(),
    transition: z.enum(['cut', 'dissolve', 'fade_black']).nullable().optional().describe('进场视觉转场：cut 切镜 / dissolve 叠化 / fade_black 黑场'),
    excluded: z.array(z.string().max(128)).max(12).optional().describe('本场不出镜的角色 ID 或名称'),
    props: z.record(z.string(), z.string().max(240)).nullable().optional().describe('场次道具状态映射（道具 ID/名称 -> 状态描述）'),
    blocking: z.record(z.string(), blocking).nullable().optional().describe('二维场面调度（角色 ID/名称 -> {x,y,angle,pose}）'),
    shot: shotSchema.optional().describe('set_shots 且指定 shotIndex 时单镜补丁'),
    shots: z.array(shotSchema).min(2).max(12).optional().describe('整场镜头列表'),
    text: z.string().max(200000).optional().describe('import_outline 或 import_script 的剧本文本'),
    resize: z.boolean().optional().describe('import_outline 时是否按行数自动增减场次'),
  })

  tool('film_voices', '音色目录与语音工作流：查可用音色与模型(catalog)、按人设捏专属 Voice ID(design，消耗积分)、授权克隆角色干声(clone，需 consent=true，消耗积分)、实测对白真实语速并可选自动对齐镜头秒数(measure)。', {
    ...filmTarget,
    action: z.enum(['catalog', 'design', 'clone', 'measure']).default('catalog'),
    characterId: z.string().max(128).optional().describe('角色 ID 或角色名，design/clone 成功后自动绑定到该角色'),
    prompt: z.string().max(500).optional().describe('design 时的声线人设描述'),
    previewText: z.string().max(300).optional(),
    model: z.string().max(180).optional(),
    audioUrl: z.string().max(1024).optional().describe('clone 时的音频路径（默认读取该角色已绑定的 voiceSample）'),
    consent: z.boolean().optional().describe('clone 时必填 true，确认合法声音克隆授权'),
    sceneIndex: z.number().int().nonnegative().optional().describe('measure 时限定单场，省略测全集（最多 16 镜）'),
    autoFit: z.boolean().optional().describe('measure 时传 true 自动将各镜 seconds 对齐至实测建议时长'),
  })

  tool('film_mix', '四总线无缝混音与声纹口型精修：配置响度/闪避(configure)、按场次或时间码增删改连续配乐/环境音/转场音效(add_cue/update_cue/remove_cue)、一键跨场 J/L-Cut 交叉淡化(auto_crossfade)、配置同期声纹口型锚点(set_sync)。', {
    ...filmTarget,
    action: z.enum(['configure', 'add_cue', 'update_cue', 'remove_cue', 'auto_crossfade', 'set_sync']).default('configure'),
    loudnorm: z.boolean().optional(),
    smoothDuck: z.boolean().optional(),
    bus: z.enum(['musicCues', 'ambienceCues', 'sfxCues']).optional(),
    cueId: z.string().max(128).optional(),
    url: z.string().max(1024).optional().describe('本平台公有音频路径（可先用 canvas_upload 或 canvas_import source=sfx 获取）'),
    name: z.string().max(120).optional(),
    start: z.number().min(0).max(3600).optional(),
    end: z.number().min(0).max(3600).optional(),
    startScene: z.number().int().nonnegative().optional().describe('按起始场次自动换算入点'),
    endScene: z.number().int().nonnegative().optional().describe('按结束场次自动换算出点'),
    jCut: z.number().min(0).max(15).optional().describe('相对 startScene 提前渐入秒数'),
    lCut: z.number().min(0).max(15).optional().describe('相对 endScene 延后淡出秒数'),
    sourceOffset: z.number().min(0).max(3600).optional(),
    level: z.number().int().min(0).max(100).optional(),
    loop: z.boolean().optional(),
    fadeIn: z.number().min(0).max(30).optional(),
    fadeOut: z.number().min(0).max(30).optional(),
    overlap: z.number().min(0.5).max(8).optional().describe('auto_crossfade 交叉重叠时长（秒），默认 2.0'),
    enabled: z.boolean().optional().describe('set_sync 启用/停用同期声纹口型同步'),
    clean: z.boolean().optional(),
    anchors: z.record(z.string(), z.string().max(512)).optional(),
    faces: z.record(z.string(), z.enum(['auto', 'left', 'right', 'off'])).optional(),
    guides: z.record(z.string(), z.string().max(100)).nullable().optional(),
  })

  tool('film_produce', '制片执行、质检、接戏、审核与导出：同步脚本到画布(sync)、启动关键帧/视频生成(render，消耗积分)、整场连戏质检(qa_scene)、单镜关键帧质检(qa_keyframe)、选关键帧候选(pick_keyframe)、抽取上一镜尾帧接戏(capture_handoff)、替换镜头视频(replace_shot)、审核确认(approve)、提交全剧合成(export)及轮询进度(export_status)。', {
    ...filmTarget,
    action: z.enum(['sync', 'render', 'qa_scene', 'qa_keyframe', 'pick_keyframe', 'capture_handoff', 'replace_shot', 'approve', 'export', 'export_status']),
    sceneIndex: z.number().int().nonnegative().optional(),
    shotIndex: z.number().int().nonnegative().optional(),
    target: z.enum(['frame', 'clip']).optional().describe('render 目标：frame 仅生成关键帧，clip 生成视频（自动先跑未就绪上游）'),
    elementId: z.string().max(128).nullable().optional(),
    clear: z.boolean().optional().describe('capture_handoff 时传 true 移除已绑定的上一镜尾帧'),
    threshold: z.number().min(1).max(10).optional().describe('qa_scene 质检阈值，默认 7.0'),
    approved: z.boolean().optional().describe('approve 时 true 确认、false 撤销'),
    all: z.boolean().optional().describe('sync 或 approve 时批量作用于全部场次/本场全部就绪镜头'),
    masterId: z.string().max(128).optional().describe('export_status 时可选指定任务 ID'),
  })

  tool('video_analyze', '参考视频确定性拆镜分析（0 积分，移植自 rea-video Apache-2.0）：检测镜头切点、12 类转场（cut/jump/fade/flash/dissolve/wipe/slide/whip/zoom/spin/blur/glitch/shake 含方向与模式）、镜头内动效事件/交错序列/静态元素、主色板及 Artoday 复刻蓝图。可传 applyToFilm=true 一键生成影视工作台分镜，或 createNotes=true 在画布落地拆镜便签。', {
    ...target,
    videoId: id.optional().describe('画布上的视频图层 ID（与 videoUrl 二选一）'),
    videoUrl: z.string().max(2048).optional().describe('本平台已保存的视频地址（与 videoId 二选一）'),
    includeMotion: z.boolean().optional().describe('是否提取镜头内动效事件、交错序列与静态元素，默认 true'),
    includePalette: z.boolean().optional().describe('是否提取主色板，默认 true'),
    minShotSec: z.number().min(0.1).max(10).optional().describe('最短镜头秒数，默认 0.35'),
    cutThreshold: z.number().min(0.1).max(0.95).optional().describe('硬切阈值，默认 0.30'),
    maxMotionShots: z.number().int().min(1).max(24).optional().describe('最多做动效拆解的镜头数，默认 8'),
    applyToFilm: z.boolean().optional().describe('true 时一键将拆镜蓝图编译为 Artoday 影视工作台分镜节点'),
    createNotes: z.boolean().optional().describe('true 时在画布上生成逐镜拆解便签'),
    title: z.string().max(80).optional().describe('applyToFilm=true 时的影视项目标题'),
    brief: z.string().max(2000).optional().describe('applyToFilm=true 时的改编需求说明'),
    language: language.optional(),
  })

  tool('video_measure_curve', '单元素运动曲线追踪与 44 种 GSAP 缓动拟合（0 积分，移植自 HyperFrames Apache-2.0）：在指定时间窗与 ROI 内追踪元素位置/宽高/显隐变化，输出最优 GSAP 缓动、过冲与预备百分比、RMSE、脉冲事件与可直接粘贴的 GSAP 代码；可选传 compareVideoId/compareVideoUrl 量化对比原片与复刻曲线。', {
    ...target,
    videoId: id.optional().describe('画布上的视频图层 ID（与 videoUrl 二选一）'),
    videoUrl: z.string().max(2048).optional().describe('本平台已保存的视频地址（与 videoId 二选一）'),
    start: z.number().min(0).max(600).default(0).describe('时间窗起点（秒）'),
    seconds: z.number().min(0.2).max(30).default(2).describe('时间窗时长（秒，0.2–30）'),
    roi: z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()]).optional().describe('区域 [x, y, w, h]，normalizedRoi=true 时为 0–1 比例，默认全画面'),
    normalizedRoi: z.boolean().optional().describe('ROI 是否为 0–1 归一化坐标，默认 true'),
    bg: z.tuple([z.number().int().min(0).max(255), z.number().int().min(0).max(255), z.number().int().min(0).max(255)]).optional().describe('可选显式背景 RGB，省略时取 ROI 边缘中位数'),
    thr: z.number().int().min(4).max(120).optional().describe('前景分割阈值，默认 24'),
    compareVideoId: id.optional().describe('可选对比视频图层 ID，做原片 vs 复刻曲线 RMSE 比对'),
    compareVideoUrl: z.string().max(2048).optional().describe('可选对比视频地址'),
    compareStart: z.number().min(0).max(600).optional().describe('对比视频时间窗起点（秒），省略时同 start'),
  })

  tool('motion_templates', '检索与读取内置 60 套开源 HTML/GSAP 动效场景模板（移植自 HyperFrames Apache-2.0），以及结构化动效与声画设计规范（移植自 LottieFiles MIT + HyperFrames Apache-2.0）。action=search 检索列表，action=get 读取完整可编辑 HTML/GSAP 源码，action=rules 读取动效人格/时长/缓动/1/3 编排/SFX 与 LUFS 规范。', {
    ...target,
    action: z.enum(['search', 'get', 'rules']).default('search'),
    id: z.string().max(128).optional().describe('action=get 时的模板 ID，如 lt-clean-bar、caption-pill-karaoke'),
    query: z.string().max(200).optional().describe('action=search 时的关键词（中英文均可）'),
    category: z.enum(['all', 'captions', 'lower-third', 'typography', 'data-viz', 'transition', 'ui-overlay', 'background-camera']).optional(),
    tag: z.string().max(64).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(60).optional(),
    topic: z.enum(['all', 'motion', 'sound', 'remake']).optional().describe('action=rules 时的规范主题'),
  })
}
