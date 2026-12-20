import type { NodeSpec } from '@/types/workflow'
import { ENGINE_NAME } from '@/lib/brand'

export const NODE_CATEGORIES = [
  { key: 'input', label: '输入', color: '#8b8b98' },
  { key: 'generate', label: 'AI 生成', color: '#ff7759' },
  { key: 'process', label: '图像处理', color: '#5690f6' },
  { key: 'output', label: '导出', color: '#22c55e' },
  { key: 'group', label: '节点组', color: '#f59e0b' },
] as const

export type NodeCategory = (typeof NODE_CATEGORIES)[number]['key']

type ModelKind = 'text' | 'text_to_image' | 'image_edit' | 'image_enhance' | 'text_or_image_to_video' | 'video_edit' | 'video_enhance' | 'three_d'

function modelSpec(
  type: string,
  label: string,
  shortcut: NonNullable<NodeSpec['shortcut']>,
  section: string,
  kind: ModelKind,
  apiModel: string,
  credits: NodeSpec['credits'] = { min: 1 },
): NodeSpec {
  const isVideo = kind.includes('video')
  const isImageEdit = kind === 'image_edit' || kind === 'image_enhance'
  const isText = kind === 'text'
  const is3d = kind === 'three_d'
  return {
    type,
    category: isImageEdit || kind === 'video_edit' || kind === 'video_enhance' ? 'process' : 'generate',
    shortcut,
    section,
    label,
    icon: isText ? 'MessageSquareText' : isVideo ? 'Film' : is3d ? 'Box' : 'Image',
    description: `${label} 模型节点。`,
    inputs: isText
      ? [{ key: 'prompt', type: 'prompt', label: '提示词', required: true }, { key: 'context', type: 'json', label: '上下文' }]
      : is3d
        ? [{ key: 'prompt', type: 'prompt', label: '提示词' }, { key: 'image', type: 'image', label: '参考图' }]
        : isVideo
          ? [{ key: 'prompt', type: 'prompt', label: '提示词' }, { key: 'image', type: 'image', label: '参考图' }, { key: 'video', type: 'video', label: '视频' }]
          : isImageEdit
            ? [{ key: 'image', type: 'image', label: '图像', required: true }, { key: 'prompt', type: 'prompt', label: '提示词' }, { key: 'mask', type: 'mask', label: '蒙版' }]
            : [{ key: 'prompt', type: 'prompt', label: '提示词', required: true }, { key: 'style', type: 'style', label: '风格' }, { key: 'image', type: 'image', label: '参考图' }],
    outputs: isText
      ? [{ key: 'text', type: 'text', label: '文本' }, { key: 'json', type: 'json', label: 'JSON' }]
      : is3d
        ? [{ key: 'model', type: 'model', label: '模型' }, { key: 'file', type: 'file', label: '文件' }]
        : isVideo
          ? [{ key: 'video', type: 'video', label: '视频' }]
          : [{ key: 'image', type: 'image', label: '图像' }],
    config: [
      // `model` is the worker router's model_hint. Format `provider/model-id`
      // pins the provider (anthropic / openai / google / deepseek / volcengine).
      // Rendered as a model_picker dropdown that lets the user switch within
      // the same capability without re-typing the full provider/model slug.
      { key: 'model', kind: 'model_picker', label: '模型', default: apiModel },
      ...(isVideo
        ? [
            { key: 'aspect', kind: 'aspect_ratio_select' as const, label: '比例', options: [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }, { value: '21:9', label: '21:9' }, { value: 'auto', label: '自动' }], default: '16:9' },
            { key: 'duration', kind: 'slider' as const, label: '时长', min: 4, max: 15, step: 1, default: 5 },
            { key: 'resolution', kind: 'select' as const, label: '分辨率', options: [{ value: '480p', label: '480p' }, { value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }], default: '720p' },
            { key: 'generate_audio', kind: 'checkbox' as const, label: '生成音频', default: true },
          ]
        : isText
          ? [
              { key: 'temperature', kind: 'slider' as const, label: '创意度', min: 0, max: 1, step: 0.05, default: 0.7 },
              { key: 'max_tokens', kind: 'number' as const, label: '长度', min: 128, max: 8192, step: 128, default: 2048 },
              { key: 'stream', kind: 'checkbox' as const, label: '流式输出', default: true },
              { key: 'json_mode', kind: 'checkbox' as const, label: 'JSON 模式', default: false },
            ]
          : [
              { key: 'aspect', kind: 'aspect_ratio_select' as const, label: '比例', options: [{ value: '1:1', label: '1:1' }, { value: '4:5', label: '4:5' }, { value: '9:16', label: '9:16' }, { value: '16:9', label: '16:9' }], default: '1:1' },
              { key: 'count', kind: 'slider' as const, label: '数量', min: 1, max: 4, step: 1, default: 1 },
              ...(isImageEdit
                ? [{ key: 'strength', kind: 'slider' as const, label: '强度', min: 0, max: 1, step: 0.05, default: 0.55 }]
                : []),
            ]),
      { key: 'seed', kind: 'seed', label: '种子', randomDefault: true, default: 42 },
    ],
    executor: 'worker',
    capability: {
      kind: isText ? 'llm_chat' : isVideo ? 'video_gen' : isImageEdit ? 'i2i' : 't2i',
      modality: isText ? 'llm' : isVideo ? 'video' : 'image',
    },
    credits,
  }
}

const RUST_AI_NODES: NodeSpec[] = [
  {
    type: 'rust_ai_llm',
    category: 'generate',
    shortcut: 'quick',
    section: ENGINE_NAME,
    label: 'AI 对话 / 推理',
    icon: 'Sparkles',
    description: `通过${ENGINE_NAME}调用 50+ 模型，支持 DeepSeek / Gemini / Claude / GPT / Qwen 实时流式输出。`,
    inputs: [
      { key: 'prompt', type: 'prompt', label: '提示词' },
      { key: 'context', type: 'text', label: '上下文' },
      { key: 'image', type: 'image', label: '参考图' },
    ],
    outputs: [
      { key: 'text', type: 'text', label: '文本' },
      { key: 'prompt', type: 'prompt', label: '提示词' },
    ],
    config: [
      { key: 'model', kind: 'model_picker', label: 'AI 模型', default: 'auto' },
      { key: 'system_prompt', kind: 'textarea', label: '系统指令', placeholder: '设定角色、风格或输出格式…', rows: 2 },
      { key: 'prompt', kind: 'textarea', label: '提示词', placeholder: '输入问题或指令，也可由上游节点传入…', rows: 3 },
      { key: 'temperature', kind: 'slider', label: '创意度', min: 0, max: 1, step: 0.05, default: 0.7 },
      { key: 'max_tokens', kind: 'number', label: '最大长度', min: 128, max: 8192, step: 128, default: 2048 },
      { key: 'json_mode', kind: 'checkbox', label: 'JSON 结构化输出', default: false },
    ],
    executor: 'worker',
    capability: { kind: 'llm_chat', modality: 'llm' },
    credits: { min: 1 },
  },
  {
    type: 'rust_ai_vision',
    category: 'generate',
    shortcut: 'quick',
    section: ENGINE_NAME,
    label: 'AI 视觉解析',
    icon: 'Eye',
    description: '调用线上多模态视觉模型分析图像构图、光影与卖点，或反推高质量英文生图提示词。',
    inputs: [
      { key: 'image', type: 'image', label: '图像', required: true },
      { key: 'prompt', type: 'prompt', label: '分析指令' },
    ],
    outputs: [
      { key: 'text', type: 'text', label: '解析结果' },
      { key: 'prompt', type: 'prompt', label: '反推提示词' },
    ],
    config: [
      { key: 'model', kind: 'model_picker', label: '视觉模型', default: 'vision/default' },
      { key: 'prompt', kind: 'textarea', label: '分析提示词', default: '请详细分析这张图片的视觉风格、主体构图、光影氛围，并输出一段可直接用于文生图的高质量英文提示词。', rows: 3 },
      { key: 'temperature', kind: 'slider', label: '创意度', min: 0, max: 1, step: 0.05, default: 0.4 },
    ],
    executor: 'worker',
    capability: { kind: 'vision', modality: 'llm' },
    credits: { min: 1 },
  },
  {
    type: 'rust_ai_image',
    category: 'generate',
    shortcut: 'quick',
    section: ENGINE_NAME,
    label: 'AI 图像生成',
    icon: 'Image',
    description: '统一接入 21+ 线上图像模型（Nano Banana Pro / Seedream / Flux / GPT Image / Ideogram），自动支持文生图与多图参考。',
    inputs: [
      { key: 'prompt', type: 'prompt', label: '提示词' },
      { key: 'image', type: 'image', label: '参考图' },
      { key: 'mask', type: 'mask', label: '蒙版' },
    ],
    outputs: [
      { key: 'image', type: 'image', label: '图像' },
    ],
    config: [
      { key: 'model', kind: 'model_picker', label: '图像模型', default: 'image/default' },
      { key: 'prompt', kind: 'textarea', label: '提示词', placeholder: '描述画面主体、光影、材质与摄影风格…', rows: 3 },
      { key: 'aspect', kind: 'aspect_ratio_select', label: '画幅比例', options: [{ value: '1:1', label: '1:1' }, { value: '3:4', label: '3:4' }, { value: '4:3', label: '4:3' }, { value: '9:16', label: '9:16' }, { value: '16:9', label: '16:9' }], default: '1:1' },
      { key: 'resolution', kind: 'select', label: '清晰度', options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }], default: '2K' },
      { key: 'count', kind: 'slider', label: '张数', min: 1, max: 4, step: 1, default: 1 },
      { key: 'seed', kind: 'seed', label: '种子', randomDefault: true, default: 42 },
    ],
    executor: 'worker',
    capability: { kind: 't2i', modality: 'image' },
    credits: { min: 1 },
  },
  {
    type: 'rust_ai_video',
    category: 'generate',
    shortcut: 'quick',
    section: ENGINE_NAME,
    label: 'AI 视频生成',
    icon: 'Film',
    description: '统一接入 13+ 线上视频模型（Kling 2.6 Pro / Veo 3 / Sora / Seedance / Luma），实时轮询异步渲染进度。',
    inputs: [
      { key: 'prompt', type: 'prompt', label: '镜头描述' },
      { key: 'image', type: 'image', label: '首帧图' },
    ],
    outputs: [
      { key: 'video', type: 'video', label: '视频' },
    ],
    config: [
      { key: 'model', kind: 'model_picker', label: '视频模型', default: 'video/default' },
      { key: 'prompt', kind: 'textarea', label: '运镜提示词', placeholder: '描述镜头运动、光影变化与主体动作…', rows: 3 },
      { key: 'aspect', kind: 'aspect_ratio_select', label: '比例', options: [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }], default: '16:9' },
      { key: 'duration', kind: 'slider', label: '时长（秒）', min: 4, max: 12, step: 1, default: 5 },
      { key: 'resolution', kind: 'select', label: '分辨率', options: [{ value: '480p', label: '480p' }, { value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }], default: '720p' },
      { key: 'generate_audio', kind: 'checkbox', label: '生成原生音频', default: true },
    ],
    executor: 'worker',
    capability: { kind: 'video_gen', modality: 'video' },
    credits: { min: 5 },
  },
  {
    type: 'rust_ai_qa',
    category: 'process',
    shortcut: 'quick',
    section: ENGINE_NAME,
    label: 'AI 视觉质检',
    icon: 'CheckCircle2',
    description: '对生成图像进行商业级视觉质检（清晰度/构图/光影/瑕疵检测）并透传原图至下游。',
    inputs: [
      { key: 'image', type: 'image', label: '待检图', required: true },
      { key: 'prompt', type: 'prompt', label: '质检标准' },
    ],
    outputs: [
      { key: 'text', type: 'text', label: '质检报告' },
      { key: 'image', type: 'image', label: '图像' },
    ],
    config: [
      { key: 'model', kind: 'model_picker', label: '质检模型', default: 'vision/default' },
      { key: 'prompt', kind: 'textarea', label: '审核维度', default: '请作为资深电商视觉总监审核此图：1) 主体完整性(0-10) 2) 光影与质感(0-10) 3) 商业可用性(0-10) 4) 给出改进建议。', rows: 3 },
    ],
    executor: 'worker',
    capability: { kind: 'vision', modality: 'llm' },
    credits: { min: 1 },
  },
]

const QUICK_ACCESS_NODES: NodeSpec[] = [
  {
    type: 'preview', category: 'output', shortcut: 'quick', section: '快速入口', label: '预览', icon: 'Eye',
    description: '在画布中预览任意图像、视频或文件。',
    inputs: [{ key: 'image', type: 'image', label: '图像' }, { key: 'video', type: 'video', label: '视频' }, { key: 'file', type: 'file', label: '文件' }],
    outputs: [{ key: 'canvas', type: 'canvas', label: '画布' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'import_model', category: 'input', shortcut: 'quick', section: '快速入口', label: '导入模型', icon: 'Download',
    description: '导入自定义模型。',
    inputs: [{ key: 'file', type: 'file', label: '文件' }],
    outputs: [{ key: 'model', type: 'model', label: '模型' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'import_lora', category: 'input', shortcut: 'quick', section: '快速入口', label: '导入 LoRA', icon: 'Download',
    description: '导入单个 LoRA。',
    inputs: [{ key: 'file', type: 'file', label: '文件' }],
    outputs: [{ key: 'lora', type: 'lora', label: 'LoRA' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'import_multiple_loras', category: 'input', shortcut: 'quick', section: '快速入口', label: '导入多个 LoRA', icon: 'Download',
    description: '批量导入 LoRA。',
    inputs: [{ key: 'file', type: 'file', label: '文件' }],
    outputs: [{ key: 'json', type: 'json', label: 'LoRA 列表' }],
    executor: 'in_process', credits: { min: 0 },
  },
]

const TOOLBOX_NODES: NodeSpec[] = [
  { type: 'rotate_flip', label: '旋转翻转', icon: 'RotateCw', section: '编辑', category: 'process', shortcut: 'toolbox', description: '旋转或翻转图像。', inputs: [{ key: 'image', type: 'image', label: '图像', required: true }], outputs: [{ key: 'image', type: 'image', label: '图像' }], config: [
    { key: 'rotation', kind: 'select', label: '旋转', options: [{ value: '0', label: '0°' }, { value: '90', label: '90°' }, { value: '180', label: '180°' }, { value: '270', label: '270°' }], default: '0' },
    { key: 'flip_x', kind: 'checkbox', label: '水平翻转', default: false },
    { key: 'flip_y', kind: 'checkbox', label: '垂直翻转', default: false },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'levels', label: '色阶', icon: 'SlidersHorizontal', section: '编辑', category: 'process', shortcut: 'toolbox', description: '调整图像色阶。', inputs: [{ key: 'image', type: 'image', label: '图像', required: true }], outputs: [{ key: 'image', type: 'image', label: '图像' }], config: [
    { key: 'linked', kind: 'checkbox', label: '联动 RGB', default: true },
    { key: 'r_black', kind: 'slider', label: 'R 黑场', min: 0, max: 255, step: 1, default: 10 },
    { key: 'r_gamma', kind: 'slider', label: 'R 中间调', min: 0.1, max: 4, step: 0.01, default: 1 },
    { key: 'r_white', kind: 'slider', label: 'R 白场', min: 0, max: 255, step: 1, default: 255 },
    { key: 'g_black', kind: 'slider', label: 'G 黑场', min: 0, max: 255, step: 1, default: 10 },
    { key: 'g_gamma', kind: 'slider', label: 'G 中间调', min: 0.1, max: 4, step: 0.01, default: 1 },
    { key: 'g_white', kind: 'slider', label: 'G 白场', min: 0, max: 255, step: 1, default: 255 },
    { key: 'b_black', kind: 'slider', label: 'B 黑场', min: 0, max: 255, step: 1, default: 10 },
    { key: 'b_gamma', kind: 'slider', label: 'B 中间调', min: 0.1, max: 4, step: 0.01, default: 1 },
    { key: 'b_white', kind: 'slider', label: 'B 白场', min: 0, max: 255, step: 1, default: 255 },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'compositor', label: '合成器', icon: 'Images', section: '编辑', category: 'process', shortcut: 'toolbox', description: '组合多张图像或图层。', inputs: [{ key: 'image', type: 'image', label: '图像' }, { key: 'canvas', type: 'canvas', label: '画布' }], outputs: [{ key: 'image', type: 'image', label: '图像' }, { key: 'canvas', type: 'canvas', label: '画布' }], executor: 'in_process', credits: { min: 0 } },
  { type: 'painter', label: '画笔', icon: 'Paintbrush', section: '编辑', category: 'process', shortcut: 'toolbox', description: '手动绘制蒙版或图层。', inputs: [{ key: 'image', type: 'image', label: '图像' }], outputs: [{ key: 'mask', type: 'mask', label: '蒙版' }, { key: 'image', type: 'image', label: '图像' }], executor: 'in_process', credits: { min: 0 } },
  { type: 'blur', label: '模糊', icon: 'Droplet', section: '编辑', category: 'process', shortcut: 'toolbox', description: '模糊图像或蒙版。', inputs: [{ key: 'image', type: 'image', label: '图像', required: true }], outputs: [{ key: 'image', type: 'image', label: '图像' }], config: [
    { key: 'mode', kind: 'select', label: '类型', options: [{ value: 'gaussian', label: '高斯' }, { value: 'motion', label: '运动' }, { value: 'box', label: '方框' }], default: 'gaussian' },
    { key: 'radius', kind: 'slider', label: '半径', min: 0, max: 100, step: 1, default: 12 },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'invert', label: '反相', icon: 'CircleHalf', section: '编辑', category: 'process', shortcut: 'toolbox', description: '反相图像或蒙版。', inputs: [{ key: 'image', type: 'image', label: '图像' }, { key: 'mask', type: 'mask', label: '蒙版' }], outputs: [{ key: 'image', type: 'image', label: '图像' }, { key: 'mask', type: 'mask', label: '蒙版' }], config: [
    { key: 'target', kind: 'select', label: '目标', options: [{ value: 'rgb', label: 'RGB' }, { value: 'alpha', label: 'Alpha' }, { value: 'mask', label: '蒙版' }], default: 'rgb' },
    { key: 'amount', kind: 'slider', label: '强度', min: 0, max: 100, step: 1, default: 100 },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'channels', label: '通道', icon: 'Blend', section: '编辑', category: 'process', shortcut: 'toolbox', description: '拆分或合并图像通道。', inputs: [{ key: 'image', type: 'image', label: '图像', required: true }], outputs: [{ key: 'image', type: 'image', label: '图像' }, { key: 'mask', type: 'mask', label: '蒙版' }], config: [
    { key: 'channel', kind: 'select', label: '通道', options: [{ value: 'luma', label: '亮度' }, { value: 'r', label: 'R' }, { value: 'g', label: 'G' }, { value: 'b', label: 'B' }, { value: 'a', label: 'Alpha' }], default: 'luma' },
    { key: 'invert', kind: 'checkbox', label: '反相', default: false },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'extract_video_frame', label: '提取视频帧', icon: 'PanelBottom', section: '视频工具', category: 'process', shortcut: 'toolbox', description: '从视频中提取单帧图像。', inputs: [{ key: 'video', type: 'video', label: '视频', required: true }], outputs: [{ key: 'image', type: 'image', label: '图像' }], config: [
    { key: 'time', kind: 'slider', label: '时间', min: 0, max: 30, step: 0.1, default: 0 },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'video_to_gif', label: '视频转 GIF', icon: 'FileVideo', section: '视频工具', category: 'process', shortcut: 'toolbox', description: '将视频转换为 GIF 文件。', inputs: [{ key: 'video', type: 'video', label: '视频', required: true }], outputs: [{ key: 'file', type: 'file', label: 'GIF' }], config: [
    { key: 'start', kind: 'slider', label: '起始秒', min: 0, max: 30, step: 0.1, default: 0 },
    { key: 'duration', kind: 'slider', label: '时长', min: 1, max: 10, step: 1, default: 3 },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'mask_by_text', label: '文本生成蒙版', icon: 'ScanSearch', section: '蒙版', category: 'process', shortcut: 'toolbox', description: '根据文本描述提取蒙版。', inputs: [{ key: 'image', type: 'image', label: '图像', required: true }, { key: 'prompt', type: 'prompt', label: '提示词', required: true }], outputs: [{ key: 'mask', type: 'mask', label: '蒙版' }], executor: 'worker', credits: { min: 1 } },
  { type: 'mask_extractor', label: '蒙版提取', icon: 'ScanLine', section: '蒙版', category: 'process', shortcut: 'toolbox', description: '从透明通道或颜色区域提取蒙版。', inputs: [{ key: 'image', type: 'image', label: '图像', required: true }], outputs: [{ key: 'mask', type: 'mask', label: '蒙版' }], executor: 'in_process', credits: { min: 0 } },
  { type: 'matte_grow_shrink', label: '蒙版扩张 / 收缩', icon: 'Expand', section: '蒙版', category: 'process', shortcut: 'toolbox', description: '扩张或收缩蒙版边界。', inputs: [{ key: 'mask', type: 'mask', label: '蒙版', required: true }], outputs: [{ key: 'mask', type: 'mask', label: '蒙版' }], config: [
    { key: 'amount', kind: 'slider', label: '扩张', min: -48, max: 48, step: 1, default: 8 },
    { key: 'softness', kind: 'slider', label: '柔化', min: 0, max: 24, step: 1, default: 2 },
  ], executor: 'in_process', credits: { min: 0 } },
  { type: 'prompt_concatenator', label: '提示词拼接', icon: 'ListPlus', section: '文本工具', category: 'process', shortcut: 'toolbox', description: '合并多个提示词。', inputs: [{ key: 'text', type: 'text', label: '文本' }, { key: 'prompt', type: 'prompt', label: '提示词' }], outputs: [{ key: 'prompt', type: 'prompt', label: '提示词' }], executor: 'in_process', credits: { min: 0 } },
  { type: 'run_any_llm', label: '运行任意 LLM', icon: 'Bot', section: '文本工具', category: 'generate', shortcut: 'toolbox', description: '调用文本模型处理提示词。', inputs: [{ key: 'prompt', type: 'prompt', label: '提示词', required: true }, { key: 'model', type: 'model', label: '模型' }], outputs: [{ key: 'text', type: 'text', label: '文本' }, { key: 'json', type: 'json', label: 'JSON' }], executor: 'worker', credits: { min: 1 } },
  { type: 'image_describer', label: '图像描述', icon: 'ScanText', section: '文本工具', category: 'generate', shortcut: 'toolbox', description: '把图像转成文字描述。', inputs: [{ key: 'image', type: 'image', label: '图像', required: true }], outputs: [{ key: 'prompt', type: 'prompt', label: '提示词' }, { key: 'text', type: 'text', label: '文本' }], executor: 'worker', credits: { min: 1 } },
  { type: 'router', label: '路由器', icon: 'GitBranch', section: '辅助', category: 'process', shortcut: 'toolbox', description: '按条件路由数据流。', inputs: [{ key: 'json', type: 'json', label: '输入' }], outputs: [{ key: 'a', type: 'json', label: '输出 A' }, { key: 'b', type: 'json', label: '输出 B' }], executor: 'in_process', credits: { min: 0 } },
  { type: 'sticky_note', label: '便签', icon: 'StickyNote', section: '辅助', category: 'input', shortcut: 'toolbox', description: '在画布上记录说明。', inputs: [], outputs: [{ key: 'text', type: 'text', label: '文本' }], config: [{ key: 'text', kind: 'textarea', label: '内容', rows: 4 }], executor: 'in_process', credits: { min: 0 } },
]

// LLM nodes — only models with a real provider implementation. config.model
// uses `provider/api-id` so worker router pins the right provider without
// going through DEFAULT_PRIORITY.
const TEXT_MODEL_NODES: NodeSpec[] = ([
  ['llm_gpt_5',              'GPT-5',              '对话与推理',   'openai/gpt-5'],
  ['llm_gpt_4_1',            'GPT-4.1',            '对话与推理',   'openai/gpt-4.1'],
  ['llm_gpt_4o_mini',        'GPT-4o mini',        '对话与推理',   'openai/gpt-4o-mini'],
  ['llm_claude_opus',        'Claude Opus 4.7',    '对话与推理',   'anthropic/claude-opus-4-7'],
  ['llm_claude_sonnet',      'Claude Sonnet 4.6',  '对话与推理',   'anthropic/claude-sonnet-4-6'],
  ['llm_gemini_pro',         'Gemini 2.0 Pro',     '对话与推理',   'google/gemini-2.0-flash'],
  ['llm_deepseek',           'DeepSeek Chat',      '对话与推理',   'deepseek/deepseek-chat'],
  ['llm_deepseek_reasoner',  'DeepSeek Reasoner',  '对话与推理',   'deepseek/deepseek-reasoner'],
  ['llm_prompt_enhancer',    '提示词增强器',         '文本工具',     'anthropic/claude-sonnet-4-6'],
  ['llm_translator',         '翻译模型',            '文本工具',     'openai/gpt-4o-mini'],
  ['llm_json_parser',        'JSON 解析器',         '文本工具',     'openai/gpt-4o-mini'],
] as const).map(([type, label, section, apiModel]) =>
  modelSpec(type, label, 'text_model', section, 'text', apiModel, { min: 0.05 }))

// Image generation / edit nodes. Each apiModel string is the worker router's
// `model_hint`; format is `<provider>/<rest>` where <rest> is whatever the
// provider's HTTP layer expects after stripping the provider prefix.
// fal auto-prefixes `fal-ai/` on single-segment slugs, so `fal/clarity-upscaler`
// resolves to `/fal-ai/clarity-upscaler`.
const IMAGE_MODEL_NODES: NodeSpec[] = ([
  // ----- Text-to-image -----
  ['model_chatgpt_images_2',    'ChatGPT 图像 2.0',     '文生图', 'text_to_image', 'openai/gpt-image-1'],
  ['model_nano_banana_t2i',     'Nano Banana 2',        '文生图', 'text_to_image', 'google/gemini-2.5-flash-image'],
  ['model_imagen_4',            'Imagen 4',             '文生图', 'text_to_image', 'google/imagen-4.0-generate-001'],
  ['model_imagen_3',            'Imagen 3',             '文生图', 'text_to_image', 'google/imagen-3.0-generate-001'],
  ['model_imagen_3_fast',       'Imagen 3 Fast',        '文生图', 'text_to_image', 'google/imagen-3.0-fast-generate-001'],
  ['model_flux_pro',            'Flux 1.1 Pro',         '文生图', 'text_to_image', 'flux/flux-pro-1.1'],
  ['model_flux_schnell',        'Flux Schnell',         '文生图', 'text_to_image', 'fal/fal-ai/flux/schnell'],
  ['model_stable_diffusion_35', 'Stable Diffusion 3.5', '文生图', 'text_to_image', 'stability/sd3.5-large'],
  // ----- Image edit -----
  ['model_chatgpt_images_edit', 'ChatGPT 图像编辑', '图像编辑', 'image_edit', 'openai/gpt-image-1'],
  ['model_nano_banana_edit',    'Nano Banana 编辑', '图像编辑', 'image_edit', 'google/gemini-2.5-flash-image'],
  ['model_flux_kontext',        'Flux Kontext Pro', '图像编辑', 'image_edit', 'fal/fal-ai/flux-pro/kontext'],
  // ----- Inpaint with mask -----
  ['model_flux_inpaint',        'Flux Pro 局部重绘', '局部重绘', 'image_edit', 'flux/flux-pro-1.0-fill'],
  // ----- Outpaint -----
  ['model_flux_outpaint',       'Flux Pro 扩图', '扩图', 'image_edit', 'flux/flux-pro-1.0-expand'],
  // ----- Remove background -----
  ['model_remove_bg',           'AI 抠图', '抠图', 'image_edit', 'fal/fal-ai/birefnet/v2'],
  // ----- Upscale -----
  ['model_upscale',             '智能超分', '图像增强', 'image_enhance', 'fal/fal-ai/clarity-upscaler'],
] as const).map(([type, label, section, kind, apiModel]) =>
  modelSpec(type, label, 'image_model', section, kind as ModelKind, apiModel, { min: 0.5, max: 4 }))

// Video models — only Seedance (ByteDance Doubao via Volcengine Ark) is wired
// up end-to-end. Other vendors will be added as their workers ship.
const VIDEO_MODEL_NODES: NodeSpec[] = ([
  ['model_seedance_pro',  'Seedance 1.0 Pro',  '文生/图生视频', 'text_or_image_to_video', 'volcengine/doubao-seedance-1-0-pro-250528'],
  ['model_seedance_lite', 'Seedance 1.0 Lite', '文生/图生视频', 'text_or_image_to_video', 'volcengine/doubao-seedance-1-0-lite-i2v-250428'],
] as const).map(([type, label, section, kind, apiModel]) =>
  modelSpec(type, label, 'video_model', section, kind as ModelKind, apiModel, { min: 3, max: 18 }))

// 3D models — none of the listed providers (Meshy / Tripo / Hunyuan-3D /
// Trellis / Rodin / SAM3D) have a worker implementation yet. The whole
// section is deferred until at least one provider ships.
const THREE_D_MODEL_NODES: NodeSpec[] = []

export const NODE_CATALOG: NodeSpec[] = [
  {
    type: 'group_node', category: 'group', label: '节点组', icon: 'Boxes',
    description: '封装一组节点，作为单个可连接节点复用。',
    inputs: [],
    outputs: [],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'prompt', category: 'input', shortcut: 'quick', section: '快速入口', label: '文本提示词', icon: 'FileText',
    description: '输入或粘贴一段 prompt。',
    inputs: [],
    outputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt' }],
    config: [{ key: 'text', kind: 'textarea', label: 'Prompt', rows: 6, placeholder: 'Hipster Sisyphus, cinematic fashion style...' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'upload_image', category: 'input', section: '快速入口', label: '导入图片', icon: 'Upload',
    description: '上传或选择一张本地图像。',
    inputs: [],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [{ key: 'files', kind: 'file_list', label: '图片', accept: 'image', multiple: true }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'upload_video', category: 'input', section: '快速入口', label: '导入视频', icon: 'FileVideo',
    description: '上传或选择一个本地视频。',
    inputs: [],
    outputs: [{ key: 'video', type: 'video', label: 'Video' }],
    config: [{ key: 'files', kind: 'file_list', label: '视频', accept: 'video', multiple: false }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'upload_file', category: 'input', shortcut: 'quick', section: '快速入口', label: '导入素材', icon: 'Upload',
    description: '上传任意图片、视频或文件，系统自动识别媒体类型。',
    inputs: [],
    outputs: [
      { key: 'image', type: 'image', label: 'Image' },
      { key: 'video', type: 'video', label: 'Video' },
      { key: 'file', type: 'file', label: 'File' },
    ],
    config: [{ key: 'files', kind: 'file_list', label: '文件', accept: 'any', multiple: true }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'reference_image', category: 'input', label: '参考图', icon: 'Image',
    description: '为生成节点提供视觉参考。',
    inputs: [],
    outputs: [{ key: 'image', type: 'image', label: 'Reference' }],
    config: [{ key: 'files', kind: 'file_list', label: '参考图', accept: 'image', multiple: true }, { key: 'weight', kind: 'slider', label: '权重', min: 0, max: 1, step: 0.05, default: 0.65 }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'brand', category: 'input', label: '品牌资料', icon: 'BadgeCheck',
    description: '品牌名称、调性、Logo 与规范。',
    inputs: [],
    outputs: [{ key: 'brand', type: 'brand', label: 'Brand' }],
    config: [{ key: 'name', kind: 'text', label: '品牌名' }, { key: 'tone', kind: 'text', label: '调性' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'product_image', category: 'input', label: '产品图', icon: 'Package',
    description: '产品一致性与商品图输入。',
    inputs: [],
    outputs: [{ key: 'image', type: 'image', label: 'Product' }],
    config: [{ key: 'files', kind: 'file_list', label: '产品图', accept: 'image', multiple: false }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'style_reference', category: 'input', label: '风格参考', icon: 'Sparkles',
    description: '提供风格、材质或调色方向。',
    inputs: [],
    outputs: [{ key: 'style', type: 'style', label: 'Style' }],
    config: [{ key: 'weight', kind: 'number', label: '权重', min: 0, max: 1, step: 0.05, default: 0.7 }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'character', category: 'input', label: '模特 / 角色', icon: 'User',
    description: '角色或模特参考。',
    inputs: [],
    outputs: [{ key: 'image', type: 'image', label: 'Character' }],
    config: [{ key: 'files', kind: 'file_list', label: '角色图', accept: 'image', multiple: true }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'color_palette', category: 'input', label: '色板', icon: 'Droplet',
    description: '品牌色或配色约束。',
    inputs: [],
    outputs: [{ key: 'palette', type: 'color_palette', label: 'Palette' }],
    config: [{ key: 'colors', kind: 'color_list', label: '色板', default: ['#ff7759', '#f7d6df', '#1a1a20'] }],
    executor: 'in_process', credits: { min: 0 },
  },

  {
    type: 'text_to_image', category: 'generate', label: '文生图', icon: 'Sparkles',
    description: '根据 prompt 生成图像。',
    inputs: [
      { key: 'prompt', type: 'prompt', label: 'Prompt', required: true },
      { key: 'style', type: 'style', label: 'Style' },
      { key: 'brand', type: 'brand', label: 'Brand' },
      { key: 'palette', type: 'color_palette', label: 'Palette' },
    ],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [
      { key: 'aspect', kind: 'aspect_ratio_select', label: '比例', options: [{ value: '1:1', label: '1:1' }, { value: '4:5', label: '4:5' }, { value: '9:16', label: '9:16' }, { value: '16:9', label: '16:9' }], default: '1:1' },
      { key: 'model', kind: 'select', label: '模型', options: [{ value: 'mock', label: 'Mock' }, { value: 'gpt-image-1', label: 'GPT Image' }, { value: 'flux', label: 'Flux' }] },
      { key: 'seed', kind: 'seed', label: '种子', randomDefault: true, default: 42 },
    ],
    executor: 'worker', capability: { kind: 't2i', modality: 'image' }, credits: { min: 1, max: 2 },
  },
  {
    type: 'image_to_image', category: 'generate', label: '图生图', icon: 'Wand2',
    description: '基于图像和 prompt 重新生成。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }, { key: 'prompt', type: 'prompt', label: 'Prompt' }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [{ key: 'strength', kind: 'number', label: '强度', min: 0, max: 1, step: 0.05, default: 0.55 }],
    executor: 'worker', capability: { kind: 'i2i', modality: 'image' }, credits: { min: 1, max: 3 },
  },
  {
    type: 'image_variation', category: 'generate', label: '图像变体', icon: 'Shuffle',
    description: '生成同构图的多种变化。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [{ key: 'count', kind: 'number', label: '数量', min: 1, max: 6, step: 1, default: 3 }],
    executor: 'worker', capability: { kind: 'variation', modality: 'image' }, credits: { min: 1, max: 3 },
  },
  {
    type: 'product_hero', category: 'generate', label: '产品主图', icon: 'PackageOpen',
    description: '把产品放入电商或广告场景。',
    inputs: [{ key: 'image', type: 'image', label: 'Product', required: true }, { key: 'prompt', type: 'prompt', label: 'Scene' }, { key: 'brand', type: 'brand', label: 'Brand' }],
    outputs: [{ key: 'image', type: 'image', label: 'Hero' }],
    executor: 'worker', capability: { kind: 'product_hero', modality: 'image' }, credits: { min: 1, max: 3 },
  },
  {
    type: 'virtual_model', category: 'generate', label: '虚拟模特', icon: 'UserCheck',
    description: '用角色参考生成模特场景。',
    inputs: [{ key: 'image', type: 'image', label: 'Character', required: true }, { key: 'prompt', type: 'prompt', label: 'Prompt' }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    executor: 'worker', capability: { kind: 'virtual_model', modality: 'image' }, credits: { min: 1, max: 4 },
  },
  {
    type: 'poster_generate', category: 'generate', label: '海报生成', icon: 'LayoutTemplate',
    description: '生成营销海报或 KV。',
    inputs: [{ key: 'prompt', type: 'prompt', label: 'Brief', required: true }, { key: 'brand', type: 'brand', label: 'Brand' }, { key: 'style', type: 'style', label: 'Style' }],
    outputs: [{ key: 'image', type: 'image', label: 'Poster' }],
    executor: 'worker', capability: { kind: 'poster', modality: 'image' }, credits: { min: 1, max: 4 },
  },
  {
    type: 'logo_generate', category: 'generate', label: 'Logo 生成', icon: 'Crown',
    description: '生成 Logo 候选。',
    inputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt', required: true }, { key: 'palette', type: 'color_palette', label: 'Palette' }],
    outputs: [{ key: 'image', type: 'image', label: 'Logo' }],
    executor: 'worker', capability: { kind: 'logo', modality: 'image' }, credits: { min: 1, max: 3 },
  },
  {
    type: 'text_to_video', category: 'generate', label: '文生视频', icon: 'Film',
    description: '根据 prompt 生成短视频。',
    inputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt', required: true }],
    outputs: [{ key: 'video', type: 'video', label: 'Video' }],
    config: [
      { key: 'aspect', kind: 'aspect_ratio_select', label: '比例', options: [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }], default: '16:9' },
      { key: 'duration', kind: 'slider', label: '秒数', min: 2, max: 10, step: 1, default: 5 },
      { key: 'seed', kind: 'seed', label: '种子', randomDefault: true, default: 42 },
    ],
    executor: 'worker', capability: { kind: 't2v', modality: 'video' }, credits: { min: 5, max: 15 },
  },
  {
    type: 'image_to_video', category: 'generate', label: '图生视频', icon: 'PlayCircle',
    description: '把静态图转成动态短视频。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }, { key: 'prompt', type: 'prompt', label: 'Motion' }],
    outputs: [{ key: 'video', type: 'video', label: 'Video' }],
    config: [
      { key: 'aspect', kind: 'aspect_ratio_select', label: '比例', options: [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }], default: '16:9' },
      { key: 'duration', kind: 'slider', label: '秒数', min: 2, max: 10, step: 1, default: 5 },
      { key: 'seed', kind: 'seed', label: '种子', randomDefault: true, default: 42 },
    ],
    executor: 'worker', capability: { kind: 'i2v', modality: 'video' }, credits: { min: 6, max: 18 },
  },
  {
    type: 'local_repaint', category: 'generate', label: '局部重绘', icon: 'Eraser',
    description: '使用 mask 和 prompt 重绘局部区域。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }, { key: 'mask', type: 'mask', label: 'Mask', required: true }, { key: 'prompt', type: 'prompt', label: 'Prompt' }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    executor: 'worker', capability: { kind: 'inpaint', modality: 'image' }, credits: { min: 1, max: 3 },
  },
  {
    type: 'prompt_optimize', category: 'generate', label: '文案优化', icon: 'WandSparkles',
    description: '优化 prompt 或文案表达。',
    inputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt', required: true }],
    outputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt' }],
    executor: 'worker', capability: { kind: 'llm_chat', modality: 'llm' }, credits: { min: 1 },
  },
  {
    type: 'translate_prompt', category: 'generate', label: '翻译', icon: 'Languages',
    description: '翻译 prompt 并保留生成关键词。',
    inputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt', required: true }],
    outputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt' }],
    executor: 'worker', capability: { kind: 'llm_chat', modality: 'llm' }, credits: { min: 1 },
  },

  {
    type: 'remove_bg', category: 'process', label: '抠图', icon: 'Scissors',
    description: '移除背景，输出透明图。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    executor: 'worker', capability: { kind: 'remove_bg', modality: 'image' }, credits: { min: 1 },
  },
  {
    type: 'smart_fill', category: 'process', label: '智能填充', icon: 'Paintbrush',
    description: '根据周围内容补全 mask 区域。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }, { key: 'mask', type: 'mask', label: 'Mask' }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    executor: 'worker', capability: { kind: 'fill', modality: 'image' }, credits: { min: 1 },
  },
  {
    type: 'outpaint', category: 'process', label: '扩图', icon: 'Maximize2',
    description: '扩展画面边界。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    executor: 'worker', capability: { kind: 'outpaint', modality: 'image' }, credits: { min: 1 },
  },
  {
    type: 'upscale', category: 'process', label: '超分放大', icon: 'ZoomIn',
    description: '2x/4x 放大图片。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [{ key: 'scale', kind: 'select', label: '倍数', options: [{ value: '2', label: '2x' }, { value: '4', label: '4x' }] }],
    executor: 'worker', capability: { kind: 'upscale', modality: 'image' }, credits: { min: 1 },
  },
  {
    type: 'face_restore', category: 'process', label: '人脸修复', icon: 'Smile',
    description: '修复人脸模糊和失真。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    executor: 'worker', capability: { kind: 'face_restore', modality: 'image' }, credits: { min: 1 },
  },
  {
    type: 'color_adjust', category: 'process', label: '调色', icon: 'SlidersHorizontal',
    description: '调整亮度、对比、饱和度。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [{ key: 'brightness', kind: 'number', label: '亮度', min: -100, max: 100, step: 1, default: 0 }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'crop', category: 'process', label: '裁剪', icon: 'Crop',
    description: '按比例或区域裁剪图像。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [
      { key: 'aspect', kind: 'aspect_ratio_select', label: '比例', options: [{ value: '21:9', label: '21:9' }, { value: '16:9', label: '16:9' }, { value: '4:3', label: '4:3' }, { value: '3:2', label: '3:2' }, { value: '1:1', label: '1:1' }, { value: '2:3', label: '2:3' }, { value: '3:4', label: '3:4' }, { value: '9:16', label: '9:16' }, { value: '9:21', label: '9:21' }], default: '4:3' },
      { key: 'crop_box', kind: 'crop_box', label: '裁剪区域', default: { x: 9, y: 9, width: 82, height: 82 } },
      { key: 'dimensions', kind: 'dimension_pair', label: '尺寸', default: { width: 1440, height: 1080 }, lockAspectDefault: true },
    ],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'resize', category: 'process', label: '改尺寸', icon: 'Scaling',
    description: '修改像素尺寸。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [
      { key: 'dimensions', kind: 'dimension_pair', label: '尺寸', default: { width: 1080, height: 1080 }, lockAspectDefault: true },
      { key: 'fit', kind: 'select', label: '适配', options: [{ value: 'contain', label: '等比适应' }, { value: 'cover', label: '等比填充' }, { value: 'stretch', label: '拉伸' }], default: 'contain' },
    ],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'add_text', category: 'process', label: '添加文字', icon: 'Type',
    description: '在图像上叠加文字。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'image', type: 'image', label: 'Image' }],
    config: [{ key: 'text', kind: 'text', label: '文字' }, { key: 'color', kind: 'color', label: '颜色', default: '#ffffff' }],
    executor: 'in_process', credits: { min: 0 },
  },

  {
    type: 'export_image', category: 'output', shortcut: 'quick', section: '快速入口', label: '导出图片', icon: 'Download',
    description: '导出 PNG/JPG/WebP。',
    inputs: [{ key: 'image', type: 'image', label: 'Image', required: true }],
    outputs: [{ key: 'file', type: 'file', label: 'File' }],
    config: [{ key: 'format', kind: 'select', label: '格式', options: [{ value: 'png', label: 'PNG' }, { value: 'jpg', label: 'JPG' }, { value: 'webp', label: 'WebP' }] }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'export_pdf', category: 'output', label: '导出 PDF', icon: 'FileText',
    description: '导出 PDF 文件。',
    inputs: [{ key: 'image', type: 'image', label: 'Image' }, { key: 'canvas', type: 'canvas', label: 'Canvas' }],
    outputs: [{ key: 'file', type: 'file', label: 'PDF' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'export_video', category: 'output', label: '导出视频', icon: 'FileVideo',
    description: '导出 MP4/WebM。',
    inputs: [{ key: 'video', type: 'video', label: 'Video', required: true }],
    outputs: [{ key: 'file', type: 'file', label: 'Video' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'export_json', category: 'output', label: '导出 JSON', icon: 'Braces',
    description: '导出工作流或上游结构化数据。',
    inputs: [{ key: 'json', type: 'json', label: 'JSON' }, { key: 'image', type: 'image', label: 'Image' }, { key: 'prompt', type: 'prompt', label: 'Prompt' }],
    outputs: [{ key: 'file', type: 'file', label: 'JSON' }],
    executor: 'in_process', credits: { min: 0 },
  },
  {
    type: 'save_prompt', category: 'output', label: '保存提示词', icon: 'BookmarkPlus',
    description: '保存 prompt 供复用。',
    inputs: [{ key: 'prompt', type: 'prompt', label: 'Prompt', required: true }],
    outputs: [{ key: 'json', type: 'json', label: 'Record' }],
    executor: 'in_process', credits: { min: 0 },
  },
  ...RUST_AI_NODES,
  ...QUICK_ACCESS_NODES,
  ...TOOLBOX_NODES,
  ...TEXT_MODEL_NODES,
  ...IMAGE_MODEL_NODES,
  ...VIDEO_MODEL_NODES,
  ...THREE_D_MODEL_NODES,
]

export const NODE_BY_TYPE: Record<string, NodeSpec> = Object.fromEntries(
  NODE_CATALOG.map((n) => [n.type, n]),
)
