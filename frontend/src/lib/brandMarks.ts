// Each row names one bundled SVG, its display name, then alternative client/model IDs.
// This registry is for presentation only. Never use a self-reported name for authorization.
export const brandMarks: [string, string, ...string[]][] = [
  ['antigravity', 'Antigravity', 'google-antigravity', 'agy'],
  ['codex', 'Codex', 'openai-codex'],
  ['claudecode', 'Claude Code', 'anthropic-claude-code', 'claude-cli'],
  ['geminicli', 'Gemini CLI', 'google-gemini-cli'],
  ['vscode', 'VS Code', 'visual-studio-code'],
  ['github', 'GitHub'],
  ['amp', 'Amp', 'sourcegraph-amp'],
  ['cursor', 'Cursor', 'cursor-ai'],
  ['windsurf', 'Windsurf', 'codeium'],
  ['githubcopilot', 'GitHub Copilot', 'copilot-cli', 'vscode-copilot'],
  ['copilot', 'Copilot', 'microsoft-copilot'],
  ['cline', 'Cline'],
  ['roocode', 'Roo Code', 'roo-cline'],
  ['kilocode', 'Kilo Code'],
  ['opencode', 'OpenCode'],
  ['openhands', 'OpenHands'],
  ['kiro', 'Kiro', 'aws-kiro'],
  ['junie', 'Junie', 'jetbrains-junie'],
  ['trae', 'TRAE'],
  ['qoder', 'Qoder'],
  ['codebuddy', 'CodeBuddy', 'tencent-codebuddy'],
  ['devin', 'Devin'],
  ['openclaw', 'OpenClaw'],
  ['hermesagent', 'Hermes Agent', 'hermes'],
  ['manus', 'Manus'],
  ['cherrystudio', 'Cherry Studio'],
  ['lmstudio', 'LM Studio'],
  ['ollama', 'Ollama'],
  ['openwebui', 'Open WebUI'],
  ['lobehub', 'LobeHub', 'lobechat'],
  ['dify', 'Dify'],
  ['n8n', 'n8n'],
  ['coze', 'Coze', '扣子'],

  ['openai', 'OpenAI', 'chatgpt', 'gpt', 'azure-openai', 'o1', 'o3', 'o4', 'dall-e'],
  ['claude', 'Claude', 'claude-desktop', 'claude-ai', 'anthropic-claude', 'sonnet', 'opus', 'haiku'],
  ['anthropic', 'Anthropic'],
  ['gemini', 'Gemini', 'google-gemini', 'bard', 'imagen', 'veo'],
  ['google', 'Google'],
  ['gemma', 'Gemma', 'google-gemma'],
  ['notebooklm', 'NotebookLM'],
  ['xai', 'Grok', 'xAI', 'xai-grok'],
  ['meta', 'Meta', 'llama', 'meta-llama', 'codellama'],
  ['metaai', 'Meta AI'],
  ['mistral', 'Mistral', 'mixtral', 'codestral', 'ministral', 'magistral', 'le-chat'],
  ['perplexity', 'Perplexity', 'sonar', 'pplx'],
  ['cohere', 'Cohere', 'command-r', 'command-a'],
  ['apple', 'Apple', 'apple-intelligence'],
  ['azureai', 'Azure AI', 'azure'],
  ['bedrock', 'Amazon Bedrock', 'aws-bedrock'],
  ['yandex', 'Yandex', 'yandexgpt', 'alice-ai'],
  ['microsoft', 'Microsoft', 'phi'],
  ['nova', 'Amazon Nova'],
  ['ibm', 'IBM', 'granite'],
  ['nvidia', 'NVIDIA', 'nemotron'],
  ['ai21', 'AI21', 'jamba'],
  ['tii', 'TII', 'falcon'],
  ['ai2', 'Ai2', 'olmo', 'allenai'],
  ['huggingface', 'Hugging Face'],
  ['deepseek', 'DeepSeek', '深度求索'],
  ['qwen', 'Qwen', '通义', '通义千问', '千问', '阿里通义', 'alibaba-qwen', 'qwq', 'qvq', 'wan', '万相'],
  ['kimi', 'Kimi', 'moonshot', 'moonshotai', '月之暗面'],
  ['zhipu', '智谱', 'glm', 'chatglm', '智谱清言', '智谱AI', 'zhipuai', 'zai-glm'],
  ['zai', 'Z.ai'],
  ['minimax', 'MiniMax', '稀宇科技'],
  ['bytedance', 'ByteDance', '字节跳动', 'seedream', 'seedance'],
  ['doubao', '豆包', 'bytedance-doubao'],
  ['huawei', '华为', 'pangu', '盘古', '华为盘古'],
  ['tencent', '腾讯'],
  ['baidu', '百度', 'qianfan', '百度千帆'],
  ['ling', 'Ling', '蚂蚁百灵'],
  ['hunyuan', '腾讯混元', '混元', 'tencent-hunyuan'],
  ['yuanbao', '腾讯元宝', '元宝'],
  ['wenxin', '文心一言', '文心', 'ernie', 'baidu-ernie'],
  ['spark', '讯飞星火', '星火', 'iflytek-spark'],
  ['stepfun', '阶跃星辰', 'step', '阶跃'],
  ['xiaomimimo', 'Xiaomi MiMo', 'mimo', '小米mimo'],
  ['baichuan', '百川', '百川智能'],
  ['yi', 'Yi', '零一万物', '01-ai'],
  ['longcat', 'LongCat', 'meituan-longcat'],
  ['internlm', '书生浦语'],
  ['sensenova', '商汤日日新'],

  ['nanobanana', 'Nano Banana'],
  ['sora', 'Sora'],
  ['midjourney', 'Midjourney'],
  ['flux', 'FLUX', 'black-forest-labs', 'bfl'],
  ['stability', 'Stability AI', 'stable-diffusion', 'sdxl'],
  ['ideogram', 'Ideogram'],
  ['recraft', 'Recraft'],
  ['adobefirefly', 'Adobe Firefly', 'firefly'],
  ['sand', 'Sand AI', 'magi'],
  ['kling', '可灵', '快手可灵'],
  ['jimeng', '即梦', '即梦AI'],
  ['hailuo', '海螺', '海螺AI'],
  ['runway', 'Runway'],
  ['luma', 'Luma', 'dream-machine'],
  ['pika', 'Pika'],
  ['vidu', 'Vidu'],
  ['suno', 'Suno'],
  ['elevenlabs', 'ElevenLabs', 'eleven-v'],
  ['sync', 'Sync'],
]

function key(text: string) {
  return text.toLowerCase().replace(/[\s_.-]+/g, '')
}

type Brand = { mark: string; label: string }
const aliases = new Map<string, Brand>()
for (const [mark, label, ...names] of brandMarks) {
  const brand = { mark, label }
  for (const name of [mark, label, ...names]) aliases.set(key(name), brand)
}

// Prefer the most specific leading name (Claude Code before Claude). Match versioned
// names such as Qwen3 but do not search free-form task descriptions for brand names.
export function brandFor(value: string) {
  const parts = value.normalize('NFKC').trim().toLowerCase()
    .replace(/^@?(?:mcp[./_-]|anthropic-ai\/|google\/|openai\/)/, '')
    .split(/[\s_./·:()（）-]+/, 4)
  if (!parts[0]) return
  while (parts.length) {
    const name = parts.join('')
    const family = name.match(/^([a-z]+)\d/)?.[1]
    const brand = aliases.get(name) ?? (family && aliases.get(family))
    if (brand) return brand
    parts.pop()
  }
}

export function assistantIdentity({ client, name }: { client: string; name: string }) {
  const [prefix, ...rest] = name.split(/\s*[·•|｜]\s*/)
  const stated = brandFor(prefix)
  const brand = brandFor(client) ?? stated
  const split = rest.length > 0 && (stated === brand || key(prefix) === key(client))
  const title = split ? prefix : brand?.label || (client === 'mcp' ? name : client)
  const detail = split ? rest.join(' · ') : key(name) === key(title) ? '' : name
  return { mark: brand?.mark, title, detail }
}
