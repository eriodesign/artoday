import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()

const i18n = await server.ssrLoadModule('/src/i18n/index.ts')
const localeStore = await server.ssrLoadModule('/src/stores/locale.ts')
const models = await server.ssrLoadModule('/src/lib/models.ts')

const TARGETS = ['en', 'ko', 'ja', 'es', 'fr', 'de']

test('all 7 locales are registered with distinct codes and BCP-47 tags', () => {
  assert.deepEqual(i18n.LOCALES.map(l => l.code), ['zh', ...TARGETS])
  assert.equal(new Set(i18n.LOCALES.map(l => l.bcp47)).size, 7)
  for (const loc of i18n.LOCALES) {
    assert.ok(loc.native.length > 0 && loc.short.length > 0)
  }
})

test('every target locale loads with full key parity and valid non-empty translations', async () => {
  const dicts = {}
  for (const code of TARGETS) {
    dicts[code] = await i18n.loadLocaleDict(code)
    assert.ok(Object.keys(dicts[code]).length >= 3000, `${code} should have >=3000 keys, got ${Object.keys(dicts[code]).length}`)
  }
  const baseKeys = Object.keys(dicts.en)
  for (const code of TARGETS) {
    assert.equal(Object.keys(dicts[code]).length, baseKeys.length, `${code} key count must match en (${baseKeys.length})`)
    for (const key of baseKeys) {
      assert.equal(typeof dicts[code][key], 'string', `${code} missing key: ${key}`)
      assert.ok(dicts[code][key].trim().length > 0, `${code} empty value for key: ${key}`)
    }
  }
  const coreKeys = ['创作首页', '无限画布', '应用中心', '图片编辑', '产品主图', '图层', '节点库', '设计助手', '界面语言', '保存更改']
  for (const code of TARGETS) {
    for (const key of coreKeys) {
      const translated = i18n.translateText(key, code, dicts[code])
      assert.notEqual(translated, key, `${code} must translate "${key}"`)
    }
  }
})

test('dynamic patterns, composite phrases, and whitespace preservation work across all 6 target locales', async () => {
  const samples = [
    '查看全部 13 项功能',
    '共 13 项功能 · 支持单张与批量',
    '本月已用 120 积分',
    '正在处理 3 个任务',
    '渲染中 56%',
    '删除「咖啡海报」？',
    '镜头 2',
    '搭配试穿 · 批量',
    '收藏 (5)',
    '  保存更改  ',
    '回车：新建画布 → 空白画布',
    '可跨图库选择，按点击顺序放入，最多 12 张。',
    '1407 张 · 选用后保存到素材库',
    '来源与授权 ↗',
    '+ 选用',
    '透明抠图',
    '电商白底图',
    '颜色替换器',
    '视频增强',
    '写实服装',
    '灵感图库',
    '个性穿搭',
    '开始创作',
    ' · 图片上传中…',
    ' · 还需要：白底图',
    '查看同款 · 动漫服装',
    '↵ 开始',
    '2 套',
    '移除第 1 套',
    '每张预估 · 按 1 张参考图计算 · 按实际用量结算',
    '当前时间 2026-12-13 22:16 · 任务与账单按此时区显示',
    'AI 模特 · 9/9 个视角',
    'AI 模特 · 9 个视角',
    '回车：新建画布 → 空白画布 · 模特 Amara',
    '3 个文件夹 · 12 个项目',
    '3 张 · 约 2 分钟 · 上限 25 credits',
    '第 2 版',
    '多选对比 ≤4',
    '批量 ×3',
  ]
  for (const code of TARGETS) {
    const dict = await i18n.loadLocaleDict(code)
    for (const s of samples) {
      const out = i18n.translateText(s, code, dict)
      assert.notEqual(out, s, `${code} should translate pattern/composite: ${s}`)
      if (code !== 'ja' && !s.includes('「')) assert.doesNotMatch(out, /[\u4e00-\u9fff]/, `${code} leaked Han characters for: ${s} => ${out}`)
      if (s.startsWith('  ')) assert.ok(out.startsWith('  ') && out.endsWith('  '), `${code} should preserve outer whitespace`)
    }
  }
  assert.equal(i18n.translateText('查看全部 13 项功能', 'zh'), '查看全部 13 项功能')
})

test('locale store switches cleanly across languages and updates localized credit formatting', async () => {
  const store = localeStore.useLocaleStore
  await store.getState().setLocale('en')
  assert.equal(localeStore.currentLocale(), 'en')
  assert.notEqual(localeStore.t('应用中心'), '应用中心')
  assert.equal(models.formatCost(0.01), '1 credit')
  assert.match(models.formatCost(0.06), /credits$/)

  await store.getState().setLocale('ja')
  assert.equal(localeStore.currentLocale(), 'ja')
  assert.match(models.formatCost(0.06), /クレジット$/)

  await store.getState().setLocale('ko')
  assert.match(models.formatCost(0.06), /크레딧$/)

  await store.getState().setLocale('zh')
  assert.equal(localeStore.currentLocale(), 'zh')
  assert.equal(localeStore.t('应用中心'), '应用中心')
  assert.match(models.formatCost(0.06), /积分$/)
})

test('application presets, shortcuts and variable messages translate without changing names or counts', async () => {
  for (const locale of TARGETS) {
    const dict = await i18n.loadLocaleDict(locale)
    const t = (text) => i18n.translateText(text, locale, dict)
    for (const text of ['画布快捷键', '团队协作', '流程进度', '商业摄影', '黏土定格', '描述主体、构图、光线与风格', '输入描述，一次生成多张图，也可逐张填写提示词。']) {
      assert.notEqual(t(text), text, locale + ' ' + text)
    }
    for (const [key, value] of Object.entries(dict)) {
      const slots = (s) => s.match(/\{\d+\}/g)?.sort() ?? []
      assert.deepEqual(slots(value), slots(key), locale + ' ' + key)
    }
    const name = '春季 2026 · A/B $&'
    const message = `已复制项目「${name}」`
    assert.notEqual(t(message), message)
    assert.ok(t(message).includes(name))
    assert.equal(t(name), name)
    assert.equal(i18n.translateText(message, 'zh'), message)
    assert.match(t('保存整个流程（37 个节点）'), /37/)
    assert.notEqual(t('保存整个流程（37 个节点）'), '保存整个流程（37 个节点）')
  }
})

test('media prices distinguish per-image estimates, starting prices and totals', async () => {
  for (const code of TARGETS) {
    const dict = await i18n.loadLocaleDict(code)
    const t = (text) => i18n.translateText(text, code, dict)
    assert.ok(t('原比例').length <= 8, code)
    for (const key of ['原比例', '剪切', '粘贴', '预计 2 积分/张', '预计 2 积分起', '预计 2 积分']) {
      assert.notEqual(t(key), key, code + ' ' + key)
    }
    assert.equal(new Set(['预计 2 积分/张', '预计 2 积分起', '预计 2 积分'].map(t)).size, 3)
    if (code === 'en') {
      assert.equal(t('预计 1 积分/张'), '~1 credit/image')
      assert.equal(t('预计 2 积分/张'), '~2 credits/image')
      assert.equal(t('预计 6 积分起'), 'From 6 credits')
      assert.equal(t('1 积分'), '1 credit')
      assert.equal(t('2K · ≈ 25 credits / 张'), '2K · ≈ 25 credits / image')
      assert.equal(t('2K · 约 25 credits / 张'), '2K · ≈ 25 credits / image')
    }
  }
})

test('prompt versions retain original content and fall back across legacy and multilingual records', async () => {
  const { promptLanguage, promptTitle, promptText } = await server.ssrLoadModule('/src/api/prompts.ts')
  const p = { title: '原文', zh_text: '', en_text: '', translations: { ja: { text: '  水彩画  ', title: '水彩' } } }
  assert.equal(promptLanguage(p, 'de'), 'ja')
  assert.equal(promptTitle(p, 'de'), '水彩')
  assert.equal(promptText(p, 'ja'), '  水彩画  ')
  p.en_text = 'Watercolor'
  assert.equal(promptText(p, 'fr'), 'Watercolor')
  assert.equal(promptText(p, 'ja'), '  水彩画  ')
  assert.equal(promptText({ zh_text: '原始提示词' }, 'ko'), '原始提示词')
})

test('built-in skill names, descriptions, instructions, examples and tags have localized copy', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const migrations = new URL('../../backend/database/migrations/', import.meta.url)
  const messages = new Set()
  for (const file of readdirSync(migrations).filter(f => f.endsWith('_skills.sql'))) {
    const sql = readFileSync(new URL(file, migrations), 'utf8')
    const rows = sql.matchAll(/\(\s*'system',\s*0,\s*'.*?'\s*,\s*'(.*?)'\s*,\s*'(.*?)'\s*,\s*'.*?'\s*,\s*'(.*?)'\s*,\s*'(?:auto|manual|always)'\s*,\s*'(.*?)'\s*,\s*'(.*?)'/gs)
    for (const [, name, desc, instructions, tags, examples] of rows) {
      for (const value of [name, desc, instructions.replaceAll('\\n', '\n'), ...JSON.parse(tags), ...JSON.parse(examples)]) {
        if (/\p{Script=Han}/u.test(value)) messages.add(value)
      }
    }
  }
  assert.ok(messages.size >= 50)
  for (const code of TARGETS) {
    const dict = await i18n.loadLocaleDict(code)
    for (const key of messages) assert.ok(dict[key]?.trim(), code + ' ' + key.slice(0, 45))
  }
})

test('costs already written in the interface language still match a Chinese 积分 template', async () => {
  // formatCost() localizes the unit before the sentence reaches the DOM translator.
  const cases = {
    en: ['预计 5 credits，3 次模型调用，按引擎标价预估。', 'Estimated 5 credits, 3 model calls'],
    de: ['预计 1.5 Credits，2 次模型调用，按引擎标价预估。', '1.5'],
    ja: ['（预计 12 クレジット，按引擎标价）', '12'],
  }
  for (const [code, [text, expected]] of Object.entries(cases)) {
    const dict = await i18n.loadLocaleDict(code)
    const out = i18n.translateText(text, code, dict)
    // Japanese legitimately keeps kanji; elsewhere no Chinese may remain.
    assert.ok(out.includes(expected) && out !== text && (code === 'ja' || !/\p{Script=Han}/u.test(out)), code + ': ' + out)
  }
  const en = await i18n.loadLocaleDict('en')
  assert.equal(i18n.translateText('上传中 45%', 'en', en), 'Uploading 45%')
  assert.equal(i18n.translateText('已撤销「Codex · 配音」', 'en', en), 'Revoked “Codex · 配音”')
  assert.equal(i18n.translateText('图3 作为首帧，图4 作为尾帧', 'en', en), '图3 as the first frame, 图4 as the last frame')
  // An overdrawn account shows negative balances; they translate like any other amount.
  assert.equal(i18n.translateText('剩余积分 -1,437', 'en', en), '-1,437 credits remaining')
  assert.equal(i18n.translateText('可用积分 -1,437 · 余额 -1,437 · 预留 0', 'en', en), 'Available -1,437 · Balance -1,437 · Reserved 0')
})

test('board ports, result cards and server summaries are composed from translated parts', async () => {
  const en = await i18n.loadLocaleDict('en')
  const de = await i18n.loadLocaleDict('de')
  assert.equal(i18n.translateText('图片输出 · 拖到空白处添加下游', 'en', en), 'Image output · drag to an empty spot to add a downstream node')
  assert.equal(i18n.translateText('参考图 · 图片输入，拖到空白处添加上游', 'en', en), 'Reference Image · Image input · drag to an empty spot to add an upstream node')
  assert.ok(i18n.translateText('参考图 · 图片输入，拖到空白处添加上游', 'de', de).startsWith('Referenzbild · Eingang Bild'))
  assert.equal(i18n.translateText('改图、遮罩调整 等已完成。', 'en', en), 'Completed: Edit Image, Refine Mask and more.')
  assert.equal(i18n.translateText('对齐度 0.99（阈值 0.60）', 'en', en), 'Alignment 0.99 (threshold 0.60)')
  assert.equal(i18n.translateText('模特「Amara」· front / left profile', 'en', en), 'Model “Amara” · front / left profile')
  // A label nobody translated steps aside instead of being half-translated or blocking later steps.
  assert.equal(i18n.translateText('某某输入', 'en', en), '某某输入')
  // General rules run after registered templates, which keep winning.
  assert.equal(i18n.translateText('批量 7 张目标 · 共用一次分析', 'en', en), 'Batch of 7 targets · one shared analysis')
  assert.equal(i18n.translateText('7 个节点 · 7 输入 · 7 输出', 'en', en), '7 nodes · 7 inputs · 7 outputs')
  assert.equal(i18n.translateText('搭配试穿 · 第 1 张的更多操作', 'en', en), 'More actions for Outfit Try-On · Image 1')
  assert.equal(i18n.translateText('打开批量搭配试穿', 'en', en), 'Open Outfit Try-On (batch)')
  assert.equal(i18n.translateText('添加到我的常用 · 批量隐形人台', 'en', en), 'Pin to my apps · Ghost Mannequin (batch)')
})

test('sentences built around names and counts read naturally', async () => {
  const en = await i18n.loadLocaleDict('en')
  const ja = await i18n.loadLocaleDict('ja')
  assert.equal(i18n.translateText('运行此流程 · 6 步，预计 12 credits？', 'en', en), 'Run this workflow · 6 steps, about 12 credits?')
  assert.equal(i18n.translateText('先上传「商品图」，选择模特', 'en', en), 'Upload “Product Image”, choose a model first')
  assert.equal(i18n.translateText('先写画面描述', 'ja', ja), '先にシーンの説明を入力してください')
  assert.equal(i18n.translateText('已带入首页的 2 张图、3 项设置，检查一下再开始。', 'en', en), 'Filled in 2 images and 3 settings from Home. Check them before you start.')
  assert.equal(i18n.translateText('「生成图像」改用 Nano Banana 3，下游用这张', 'en', en), '“Generate Image” now uses Nano Banana 3; downstream steps use this image')
  assert.equal(i18n.translateText('改图失败', 'en', en), 'Edit Image failed')
  assert.equal(i18n.translateText('添加商品图', 'en', en), 'Add Product Image')
  assert.equal(i18n.translateText('正在生成 4 个视图', 'en', en), 'Generating 4 views')
  // A user's own name is left alone rather than wrapped in half-translated English.
  assert.equal(i18n.translateText('某某失败', 'en', en), '某某失败')
})

test('product plan errors keep the affected screens and the original claim in every locale', async () => {
  const errors = [
    '请核对品牌标识和字体参考图的用途，字体图只用于策划',
    '第 11 屏缺少场景或画面内容，请重新策划',
    '第 11 屏与第 3 屏的构图重复，请重新策划或开启生成前确认文案',
    '第 11 屏文案中的「12.5 kg」缺少商品依据，请补充资料或开启生成前确认文案',
    '策划与要求的 11 屏不一致，请重新策划，尚未开始生图',
    '策划缺少第 11 屏或编号重复，尚未开始生图',
    '逐屏策划数量无效',
    '本屏缺少文案，请补全策划或明确填写「本屏无文字」',
  ]
  for (const code of TARGETS) {
    const dict = await i18n.loadLocaleDict(code)
    for (const message of errors) {
      const localized = i18n.translateText(message, code, dict)
      assert.notEqual(localized, message, code + ' ' + message)
      assert.doesNotMatch(localized, /\{\d+\}|请重新策划|尚未开始生图/)
      for (const value of ['11', '3', '12.5 kg']) {
        if (message.includes(value)) assert.ok(localized.includes(value), localized)
      }
    }
  }
})
