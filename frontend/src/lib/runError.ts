/**
 * Translate provider/worker runtime errors into actionable Chinese messages.
 *
 * The router / providers return English error strings (e.g. "openai api_key
 * missing", "no provider could handle t2i") that mean little to a non-dev
 * user. We map the most common patterns to concrete next steps.
 */

interface Translation {
  match: RegExp | ((s: string) => boolean)
  to: (raw: string, m?: RegExpMatchArray) => string
}

const RULES: Translation[] = [
  {
    match: /^insufficient_credits.*?(\d+(?:\.\d+)?)/i,
    to: (_raw, m) => `积分不足：本次需要 ${m?.[1] ?? '若干'} 积分。请点击左下角头像旁的积分补充余额。`,
  },
  {
    match: /(\w+)\s*api[_ ]?key\s*missing/i,
    to: (_raw, m) => {
      const provider = (m?.[1] ?? '').toLowerCase()
      const label: Record<string, string> = {
        openai: 'OpenAI', anthropic: 'Anthropic Claude', deepseek: 'DeepSeek',
        google: 'Google AI', fal: 'Fal.ai', replicate: 'Replicate',
        flux: 'Flux (BFL)', stability: 'Stability AI', volcengine: '火山引擎',
      }
      const name = label[provider] || provider.toUpperCase()
      return `未配置 ${name} 凭证。请打开左侧"设置 → AI 凭证管理"绑定 API key。`
    },
  },
  {
    match: /no provider could handle/i,
    to: () => `没有可用的 provider 处理该节点。请检查节点配置的 model 字段，或在"设置 → AI 凭证管理"中绑定一个支持该能力的 provider。`,
  },
  {
    match: /节点运行超时|task .* poll timeout|timed out/i,
    to: () => `节点运行超时。视频/大图生成可能需要更长时间——稍后重试，或检查 provider 是否健康。`,
  },
  {
    match: /^节点已跳过/,
    to: (raw) => raw,
  },
  {
    match: /工作流尚未保存/,
    to: (raw) => raw,
  },
  {
    match: /node_not_found/i,
    to: () => '节点尚未保存到后端，请先按 ⌘S / Ctrl+S 保存工作流，再运行。',
  },
  {
    match: /workflow_not_found/i,
    to: () => '工作流未找到，请刷新页面或返回项目列表重新进入。',
  },
  {
    match: /project_not_found/i,
    to: () => '项目无访问权限，请确认登录账户。',
  },
  {
    match: /forbidden|callback_disabled/i,
    to: () => `内部回调被拒。请检查 backend 和 worker 的 WORKER_CALLBACK_TOKEN 是否一致。`,
  },
  {
    match: /storage|upload|b64/i,
    to: (raw) => `图像落盘失败：${raw}`,
  },
]

export function translateRunError(raw: string): string {
  const text = (raw ?? '').trim()
  if (!text) return '运行失败'
  for (const rule of RULES) {
    if (rule.match instanceof RegExp) {
      const m = text.match(rule.match)
      if (m) return rule.to(text, m)
    } else if (rule.match(text)) {
      return rule.to(text)
    }
  }
  return text
}
