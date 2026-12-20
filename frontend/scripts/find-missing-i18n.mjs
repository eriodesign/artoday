// Lists UI copy in src/ that would stay Chinese in another interface language.
// Run from frontend: node scripts/find-missing-i18n.mjs [out.json]
// Strings sent to models, search keywords and brand names are excluded (SKIP_FILES / SKIP_TEXT):
// they must keep their original wording. Template strings are probed with numbers in place of ${…},
// so a name inserted without 「」 shows up here even though no dictionary key can match it.
import ts from 'typescript'
import { createServer } from 'vite'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = process.cwd()
const SKIP_FILES = ['src/i18n/', 'src/lib/marketPlanning.ts', 'src/lib/brandMarks.ts', 'src/previews/', 'src/lib/canvasFilm.ts',
  'src/lib/recipes.ts', 'src/lib/market.ts', 'src/components/video/entries.ts', 'src/lib/marketKit.ts', 'src/lib/canvasPairing.ts',
  'src/lib/apiSpec.ts', 'src/lib/marketFlow.ts', 'src/components/auth/AccessHeadline.tsx', 'src/components/home/ParticleTitle.tsx',
  'src/components/skills/SkillEditorDialog.tsx', 'src/components/studio/EpisodeVoices.tsx', 'src/components/market/VisionAction.tsx',
  'src/components/CommandPalette.tsx']
const SKIP_TEXT = [/^curl /, /只输出四行中文/, /仅返回不超过12个中文搜索标签/, /^请详细分析这张图片/, /^请作为资深电商视觉总监/]

const CJK = /[一-鿿]/
const files = []
const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) { if (!['locales', 'node_modules'].includes(f)) walk(p) } else if (/\.(tsx?|)$/.test(f) && !/\.d\.ts$/.test(f) && /\.tsx?$/.test(f)) files.push(p) } }
walk(join(root, 'src'))

// Strings sent to models or kept verbatim are not UI copy.
const SKIP_CALLEE = /^(console\.|fetch|http\.|new RegExp|RegExp|test|match|replace|startsWith|endsWith|includes|split|indexOf)/
const found = new Map() // text -> [{file,line,kind}]
const add = (text, file, line, kind) => {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t || !CJK.test(t)) return
  const list = found.get(t) ?? []
  if (list.length < 3) list.push({ file: relative(root, file), line, kind })
  found.set(t, list)
}
function insideSkip(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isJsxElement(p) || ts.isJsxSelfClosingElement(p)) {
      const attrs = (ts.isJsxElement(p) ? p.openingElement : p).attributes.properties
      if (attrs.some(a => ts.isJsxAttribute(a) && a.name.getText() === 'data-i18n-skip')) return true
    }
  }
  return false
}
function calleeName(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) return p.expression.getText()
    if (ts.isBlock(p) || ts.isSourceFile(p)) return ''
  }
  return ''
}
for (const file of files) {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const line = n => src.getLineAndCharacterOfPosition(n.getStart()).line + 1
  const visit = n => {
    if (ts.isJsxText(n)) { if (!insideSkip(n)) add(n.text, file, line(n), 'jsx') }
    else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      const p = n.parent
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || (ts.isPropertyAssignment(p) && p.name === n)) { /* keys */ }
      else if (!insideSkip(n) && !SKIP_CALLEE.test(calleeName(n))) add(n.text, file, line(n), 'str')
    } else if (ts.isTemplateExpression(n)) {
      // Template with substitutions: record the head/tail pieces as a hint only.
      const key = n.head.text + n.templateSpans.map((s, i) => '{' + i + '}' + s.literal.text).join('')
      if (!insideSkip(n)) add(key, file, line(n), 'tpl')
    }
    ts.forEachChild(n, visit)
  }
  visit(src)
}

const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true }, logLevel: 'silent' })
const { LOCALES, loadLocaleDict, translateText } = await server.ssrLoadModule('/src/i18n/index.ts')
const dicts = {}
for (const { code } of LOCALES) if (code !== 'zh') dicts[code] = await loadLocaleDict(code)
const missing = []
for (const [text, where] of found) {
  if (SKIP_FILES.some(f => where[0].file.startsWith(f)) || SKIP_TEXT.some(re => re.test(text))) continue
  const kind = where[0].kind
  const probe = kind === 'tpl' ? text.replace(/\{\d+\}/g, '7') : text
  const bad = Object.keys(dicts).filter(code => {
    const out = translateText(probe, code, dicts[code])
    // 图N layer names and the 算汐 brand stay as they are in every language.
    return code === 'ja' ? (!dicts[code][text] && out === probe) : CJK.test(out.replace(/@?(图|视频|文本)(\d+|\{\d+\})/g, '').replace(/算汐/g, ''))
  })
  if (bad.length) missing.push({ text, kind, bad, where })
}
await server.close()
const out = process.argv[2]
if (out) writeFileSync(out, JSON.stringify(missing, null, 1))
const byKind = missing.reduce((m, x) => (m[x.kind] = (m[x.kind] || 0) + 1, m), {})
console.log('candidates', found.size, 'missing', missing.length, byKind)
const byFile = {}
for (const m of missing) for (const w of m.where.slice(0, 1)) byFile[w.file] = (byFile[w.file] || 0) + 1
console.log(Object.entries(byFile).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([f, n]) => n + '\t' + f).join('\n'))
