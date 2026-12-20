import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import ts from 'typescript'
import { createServer } from 'vite'

// Only inspect copy rendered in the UI. Model instructions, IDs and user input
// must retain their original wording regardless of the interface language.
export function appMessages(schema, catalog) {
  const messages = new Set()
  const add = value => {
    if (typeof value === 'string' && /[\u4e00-\u9fff]/.test(value)) messages.add(value.trim())
    else if (value && typeof value === 'object') Object.values(value).forEach(add)
  }
  add(catalog?.brief)
  add(catalog?.category)
  const visit = obj => {
    if (!obj || typeof obj !== 'object') return
    for (const [key, value] of Object.entries(obj)) {
      if (['label', 'labels', 'limitMessage', 'title', 'group', 'hint', 'hints', 'placeholder', 'guide', 'help', 'description', 'o'].includes(key)) add(value)
      else if (!['instructions', 'guidance', 'editPresets', 'values', 'd'].includes(key)) visit(value)
    }
  }
  visit(schema)
  for (const options of Object.values(schema.lookbook ?? {})) {
    for (const [label] of Object.values(options)) add(label)
  }
  return messages
}

// This app uses React controls instead of a JSON schema. Include option labels
// passed to t() dynamically and the errors/status messages returned by Go.
function viralVideoMessages() {
  const messages = new Set([
    // Graph labels and live checkpoints come from the run snapshot. Exercise
    // the numbered templates with actual source times and FFmpeg frame counts.
    '出镜配角', '统一参考图', '试穿定妆图', '原创开场首帧',
    '爆款拆解与脚本 · 1', '复刻同款视频 · 1', '第 2 镜首帧', '第 2 镜视频', '第 2 段视频',
    '原片动作引导成片', '逐镜成片合成', '成片',
    '排队中', '解析提示词', '提交任务', '生成中', '渲染中', '上传结果', '完成', '处理中', '上游重试中',
    '已请求停止，正在确认已提交任务的结果…', '连接中断，正在重新获取后台进度…',
    '正在读取参考视频…', '正在原速截取参考片段 1.25–5.00 秒…', '正在原速提取开头 10.00 秒…',
    '正在拆解参考视频分镜与运镜节奏…', '已识别 8 个镜头，正在分析动作节奏…',
    '正在提取分镜参考帧…', '正在提炼爆款逻辑并重写目标语言口播…',
    '正在编写口播台词…', '脚本格式有误，正在重新解析…', '正在核对脚本与画面来源…',
    '正在原速截取前 10.00 秒参考视频，保留原有声音…',
    '参考视频共 30 秒，正在自动截取前 10 秒黄金片段以匹配模型上限…',
    '正在优化参考视频封装格式以兼容视频引擎…', '正在准备原速参考片段 1.25–5.00 秒…',
    '正在准备参考图 1/3…', '正在提交视频任务…', '正在保存视频…', '正在核对视频尺寸并提取封面…',
    '正在合成视频与音轨 · 已编码 521/1044 帧', '正在校对第 2/4 段时长与音轨',
    '正在对照原片校准动作与切点', '正在按原速合成视频和音轨', '正在核对成片时长和音轨',
    '校准合成未成功，正在用原片段重新拼接', '正在保存成片并提取封面',
    '听辨未完成，请稍后重试',
    '听辨模型暂不可用',
    '已达到费用上限',
    '处理参考视频失败',
    '无法核对逐镜分析，请检查视频后重试',
    '无法读取参考视频',
    '无法预留积分',
    '暂时无法估算积分',
    '积分估算已更新，请重新确认',
    '积分结算失败',
    '请先完成原片分析',
    '请按原片时长重新分析分镜',
    '参考视频区间无效，请检查起止时间和模型时长上限',
    '无法截取原速参考片段，请检查视频文件后重试',
    '原速复刻需要 1 至 8 个片段，每段 2 至 15.15 秒',
    '原速复刻的参考区间与生成片段不一致，请重新编排',
    '仅可合成本次项目下本人生成的视频',
    '生成片段过短，请重试对应片段',
    '原速成片时长异常，请重试合成',
    '正在校对片段时长',
    '正在按原速合成视频和口播',
    '正在对齐镜头动作、停顿与台词…',
    '正在逐镜检查成片',
    '试穿定妆图与商品的一致性未能确认，已停止生成视频。请检查商品图和定妆图',
    '试穿定妆图需要跟随原片并选择出镜人物',
    '首段确认已失效，请刷新任务后重试',
    '当前任务不支持首段预览',
    '商品的服装识别结果缺失或分段不一致，未提交视频生成。请检查商品图并重新拆解',
    '服装复刻需要使用视频拆解的完整视频提示词，请检查连线',
    '分镜台词（en）：Example',
    '重写口播（en）：Example',
  ])
  const components = readdirSync('src/components/video').filter(f => /^Viral.*\.tsx$/.test(f))
  components.push('VideoLinkImportDialog.tsx', 'CommunityVideoPickerDialog.tsx', 'useViralStream.ts')
  const files = ['src/PublicViralShare.tsx', 'src/views/ViralVideoAppView.tsx', 'src/lib/viralDirection.ts', 'src/lib/viralProgress.ts',
    ...components.map(f => 'src/components/video/' + f)]
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = node => {
      // In viralDirection.ts only validation returns are user-facing. The
      // remaining strings are model instructions or data used by the compiler.
      if (ts.isStringLiteralLike(node) && /[\u4e00-\u9fff]/.test(node.text) &&
          (!file.endsWith('viralDirection.ts') || ts.isReturnStatement(node.parent))) messages.add(node.text)
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return messages
}

export async function checkAppLocales(server, schema, catalog) {
  const { LOCALES, loadLocaleDict, translateText } = await server.ssrLoadModule('/src/i18n/index.ts')
  const messages = schema.id === 'viral-video' ? viralVideoMessages() : appMessages(schema, catalog)
  const placeholders = value => (value.match(/\{\w+\}/g) ?? []).sort()
  const missing = []
  for (const { code } of LOCALES) {
    if (code === 'zh') continue
    const dict = await loadLocaleDict(code)
    for (const key of messages) {
      const text = translateText(key, code, dict)
      if (!text.trim() || (code === 'ja' ? !dict[key] && text === key : /[\u4e00-\u9fff]/.test(text))) missing.push(code + ' ' + key)
      if (key.includes('{') || text.includes('{')) {
        assert.deepEqual(placeholders(text), placeholders(key), `${schema.id} ${code} 占位符不一致 ${key}`)
      }
      // Numbered templates in polling/stream messages must preserve every
      // timestamp, frame count and total, even if their order changes.
      if (schema.id === 'viral-video' && /\d/.test(key) && !key.includes('{')) {
        let index = 0
        const template = key.replace(/\d+(?:\.\d+)?/g, () => '{' + index++ + '}')
        if (dict[template]) assert.deepEqual(placeholders(dict[template]), placeholders(template),
          `${schema.id} ${code} 占位符不一致 ${template}`)
      }
    }
  }
  assert.equal(missing.length, 0, schema.id + ' 缺少翻译\n' + missing.join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom' })
  try {
    const read = path => JSON.parse(readFileSync(path, 'utf8'))
    const catalog = read('src/lib/capeApps.json')
    let checked = 0
    if (!process.argv[2] || process.argv[2] === 'viral-video') {
      await checkAppLocales(server, { id: 'viral-video' })
      checked++
    }
    for (const file of readdirSync('src/schemas/apps').filter(f => f.endsWith('.json'))) {
      const schema = read('src/schemas/apps/' + file)
      if (process.argv[2] && process.argv[2] !== schema.id) continue
      checked++
      await checkAppLocales(server, schema, catalog.find(c => c.id === schema.id))
    }
    assert.ok(checked, 'No matching app schema')
  } finally {
    await server.close()
  }
}
