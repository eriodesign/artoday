import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { formSpecs, defaults } = await load('marketKit')
const { compileMarket, checkMarketInputs, parseScreens } = await load('marketFlow')
const { restoreMarketRun, detailRound, marketPlanText } = await load('marketSession')
const { marketFrames } = await load('marketFrames')
const { detailReferenceFrame } = await load('productDetail')
const { letteringStyles } = await load('displayLettering')
const { detailLayout } = await load('detailBoard')
const spec = formSpecs.get('product_detail')
const photo = name => ({ kind: 'image', url: '/storage/' + name + '.webp', width: 800, height: 800 })
const chair = {
  ...defaults(spec), mainTitle: '一把燕麦色绒布椅', outputLanguage: '中文',
  imageCount: 5, aspectRatio: '3:4', resolution: '2K',
  customDirection: '主题绿 #8FAF5E，圆体标题。首屏侧前方拍摄，手绘标注，末屏用室内远景。',
}
const compile = (patch = {}, assets = { primary: [photo('product')] }, stage = 'image', phase) =>
  compileMarket(spec, { ...chair, ...patch }, assets, stage, phase).request

test('each independent pass reads the real inputs, but only the reviewed plan reaches renders', () => {
  const assets = { primary: [photo('front'), photo('back')], reference: [photo('board')] }
  const request = compile({ styleInput: 'inactive style', referenceRoles: ['layout'] }, assets)
  const [research, direction, plan, ...screens] = request.graph.nodes
  assert.deepEqual([research, direction, plan].map(n => n.ref), ['research', 'direction', 'plan'])
  assert.deepEqual([research, direction, plan].map(n => n.args.market_stage), ['detail_research', 'detail_direction', 'image'])
  for (const pass of [research, direction, plan]) {
    assert.equal(pass.tool, 'analyze_image')
    assert.equal(pass.text_key, 'question')
    assert.equal(pass.args.screen_count, 5)
    assert.equal(pass.args.question.split(chair.customDirection).length, 2)
    assert.doesNotMatch(pass.args.question, /inactive style|极简高级|VISIBLE_TEXT_OVERLAY/)
    assert.deepEqual(pass.args.market_refs, ['primary', 'primary', 'layout'])
    assert.deepEqual(pass.inputs.slice(0, 3).map(v => v.from), ['slot:primary_1', 'slot:primary_2', 'slot:reference_1'])
    assert.match(pass.args.question, /排版参考1/)
  }
  assert.equal(research.inputs.length, 3)
  assert.match(research.args.question, /产品类型.*用途/)
  assert.match(research.args.question, /比较.*设计倾向/)
  assert.match(research.args.question, /重复区段只计一次/)
  assert.match(direction.args.question, /分镜草案/)
  assert.match(plan.args.question, /重写重复屏/)
  assert.equal(plan.args.detail_review, true)
  for (const [pass, from] of [[direction, 'node:research'], [plan, 'node:direction']]) {
    assert.deepEqual(pass.inputs.slice(3), [{ arg: 'prompt_in', from, pick: 'text' }])
    assert.equal(pass.args.question.split('{1}').length, 2)
  }
  assert.equal(screens.length, 5)
  for (const [i, screen] of screens.entries()) {
    assert.equal(screen.tool, 'generate_image')
    assert.equal(screen.args.market_screen, i + 1)
    assert.deepEqual(screen.inputs.filter(l => l.from.startsWith('node:')), [{ arg: 'prompt_in', from: 'node:plan', pick: 'text' }])
    assert.match(screen.args.prompt, /^\{1\}\n【本次生成要求】/)
    assert.doesNotMatch(screen.args.prompt, /主题绿|实物主体|人物自然使用|微距|手绘|待审设计|商品分析摘要/)
  }
  const state = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
  assert.equal(state.f.customDirection, chair.customDirection)
  assert.deepEqual(compileMarket(spec, state.f, state.assets).request.graph, request.graph)
  assert.ok(!checkMarketInputs(request, 8))
})

test('changing the product, language of its name or style words cannot select a hardcoded shot list', () => {
  for (const imageCount of [3, 5, 9, 14]) {
    const normalized = (value) => {
      const fields = { imageCount, mainTitle: value, productName: value, subTitle: value, customDirection: value }
      const { graph } = compile(fields)
      assert.equal(graph.nodes.length, imageCount + 3)
      const serialized = JSON.stringify(graph)
      assert.ok(serialized.includes(value))
      return serialized.replaceAll(value, '__literal__')
    }
    const baseline = normalized('Arbitrary X1')
    for (const value of ['青提色绒布贝壳花瓣椅', '中古原木伞形吊灯', '北国雪松香水', '复古军工鼠标', 'Cedar perfume', 'شاشة 731', '山で暮らす', '新设计 QZ-5541', '仅首张不出现人物，不要手绘']) {
      assert.equal(normalized(value), baseline)
    }
  }
})

const artAssets = {
  primary: [{ ...photo('wide'), width: 610, height: 327 }],
  reference: [{ ...photo('portrait'), width: 900, height: 1200 }],
}
const artFields = { imageCount: 3, customDirection: '', aspectRatio: 'auto' }
const reopen = req => restoreMarketRun(spec, { ...req, items: [{ inputs: req.bindings }] })

test('lettering studies survive restore without adding calls, example glyphs or reference images', () => {
  const automatic = compile(artFields, artAssets)
  const clean = (graph) => graph.nodes.map(n => [n.tool, n.inputs, n.args.market_refs])
  assert.equal(new Set(letteringStyles.map(style => style.id)).size, 8)
  for (const { id, label, rule } of letteringStyles) {
    const request = compile({ ...artFields, detailLettering: id }, artAssets)
    assert.deepEqual(clean(request.graph), clean(automatic.graph))
    assert.deepEqual(request.bindings, automatic.bindings)
    for (const [i, n] of request.graph.nodes.entries()) {
      const prompt = n.args.question ?? n.args.prompt
      assert.ok(prompt.includes(rule), id + ' missing at ' + i)
      assert.equal(prompt.split(rule).length, 2)
      assert.doesNotMatch(prompt, /光合/)
      if (i < 3) assert.ok(automatic.graph.nodes[i].args.question.includes(label))
    }
    const restored = reopen(request)
    assert.equal(restored.f.detailLettering, id)
    assert.deepEqual(compileMarket(spec, restored.f, restored.assets).request.graph, request.graph)
  }
})

test('a display study cannot override white backgrounds, text-free plates, a preset or approved copy', () => {
  const fields = { ...artFields, detailLettering: 'open' }
  const confirmed = [1, 2, 3].map(i => ({ visual: '保留光场' + i, copy: '原稿 ' + i }))
  const selected = compile({ ...fields, confirmed }, artAssets, 'image', 'first').graph.nodes[0]
  assert.match(selected.args.prompt, /发丝般的等宽单线/)
  assert.match(selected.args.prompt, /保留光场1[\s\S]*【用户最终确认文案｜最高优先级】\n原稿 1/)
  for (const f of [{ ...fields, confirmed, layerCopy: true }, { ...fields, fontPresetEnabled: true }]) {
    for (const node of compile(f, artAssets).graph.nodes)
      assert.doesNotMatch(node.args.prompt ?? node.args.question, /用户指定的标题造字方向/)
  }
  const white = compile({ ...fields, shots: [{ kind: '白底主图' }] }, artAssets).graph.nodes[3]
  assert.doesNotMatch(white.args.prompt, /几何断笔/)
  const invalid = compile({ ...artFields, detailLettering: 'a user string' }, artAssets)
  assert.deepEqual(invalid.graph, compile(artFields, artAssets).graph)
  assert.equal(reopen(invalid).f.detailLettering, undefined)
})

test('a portrait style reference survives all planning and rendering steps with a landscape original', () => {
  for (const stage of ['review', 'image']) {
    const request = compile(artFields, artAssets, stage)
    assert.equal(request.meta.input.aspectRatio, 'auto')
    const [research, direction, plan, ...renders] = request.graph.nodes
    for (const node of request.graph.nodes) {
      const text = node.args.question ?? node.args.prompt
      assert.deepEqual(node.args.market_refs, ['primary', 'reference'])
      assert.match(text, /3:4/)
      assert.match(text, /反差与戏剧强度/)
      assert.match(text, /笔画构造/)
      assert.doesNotMatch(text, /鼠标|电脑|帧同步|ATK|雪松/)
    }
    assert.match(research.args.question, /具体受众/)
    assert.match(research.args.question, /最常见的用法.*兴趣活动/)
    assert.match(research.args.question, /全情参与.*高潮/)
    assert.match(research.args.question, /动势和结果.*光影或空间/)
    assert.match(direction.args.question, /日常用途原创环境/)
    assert.match(direction.args.question, /动作引起的可见变化/)
    assert.match(direction.args.question, /小标题.*说明/)
    assert.match(plan.args.question, /概念标题.*核心主张.*完整段落/)
    assert.match(plan.args.question, /原始委托.*用字范围/)
    assert.match(plan.args.question, /接触关系与使用对象/)
    assert.match(plan.args.question, /观察方向.*可见范围.*裁掉/)
    assert.match(plan.args.question, /标题原文.*哪一笔/)
    assert.equal(renders.length, stage === 'review' ? 0 : 3)
    for (const n of renders) {
      assert.equal(n.args.aspect_ratio, '3:4')
      assert.match(n.args.prompt, /不能退回孤立摆拍/)
      assert.match(n.args.prompt, /随观察角度真实变化/)
    }
    if (renders.length) {
      assert.deepEqual(marketFrames(request.graph, request.bindings, request.meta.input).map(f => f.ratio), [0.75, 0.75, 0.75])
      const state = reopen(request)
      assert.deepEqual(compileMarket(spec, state.f, state.assets).request.graph, request.graph)
    }
  }
})

test('the layout role takes priority, while separate lighting, scene and type studies do not set framing', () => {
  const assets = { ...artAssets, reference: [...artAssets.reference, { ...photo('page'), width: 1599, height: 900 }] }
  assert.deepEqual(detailReferenceFrame(spec, { referenceRoles: ['reference', 'layout'] }, assets),
    { ratio: '16:9', index: 2, role: 'layout' })
  for (const role of ['lighting', 'scene', 'pose', 'wordmark', 'typography']) {
    const fields = { ...artFields, referenceRoles: [role] }
    assert.equal(detailReferenceFrame(spec, fields, artAssets), undefined)
    const screen = compile(fields, artAssets).graph.nodes[3]
    assert.equal(screen.args.aspect_ratio, 'auto')
    assert.doesNotMatch(screen.args.prompt, /笔画构造|仅沿用配色/)
    assert.equal(screen.args.prompt.includes('反差与戏剧强度'), role === 'lighting')
  }
  for (const size of [{ height: 0 }, { width: undefined }, { height: 16000 }, { width: Infinity }]) {
    assert.equal(detailReferenceFrame(spec, artFields, { reference: [{ ...photo('invalid'), ...size }] }), undefined)
  }
})

test('manual and per-shot choices override automatic framing and the original-ratio setting round trips', () => {
  const ratios = req => req.graph.nodes.filter(n => n.tool === 'generate_image').map(n => n.args.aspect_ratio)
  const retained = compile({ ...artFields, detailUseProductRatio: true }, artAssets)
  assert.deepEqual(ratios(retained), ['auto', 'auto', 'auto'])
  const state = reopen(retained)
  assert.equal(state.f.detailUseProductRatio, true)
  assert.deepEqual(compileMarket(spec, state.f, state.assets).request.graph, retained.graph)
  const shots = [{ ratio: '1:1' }, { ratio: 'auto' }]
  const manual = compile({ ...artFields, shots, aspectRatio: '16:9' }, artAssets)
  assert.deepEqual(ratios(manual), ['1:1', 'auto', '16:9'])
  assert.match(manual.graph.nodes[2].args.question, /第2屏优先要求：跟随商品原图比例/)
  const confirmed = [1, 2, 3].map(i => ({ visual: '确认画面' + i, copy: '原文' + i }))
  const approved = compile({ ...artFields, shots, confirmed }, artAssets)
  assert.deepEqual(ratios(approved), ['1:1', 'auto', '3:4'])
  assert.match(approved.graph.nodes[2].args.prompt, /已确认设计优先/)
  assert.doesNotMatch(approved.graph.nodes[2].args.prompt, /不能退回孤立摆拍/)
})

test('screen count changes the output contract without rationing the copy or assigning page roles', () => {
  const instructions = imageCount => {
    const nodes = compile({ imageCount, customDirection: '', subTitle: '按实物介绍，不编参数。' }).graph.nodes
    return nodes.slice(0, 3).map(({ args }) => {
      assert.equal(args.screen_count, imageCount)
      assert.doesNotMatch(args.question, /每屏限|四层合计约|一至两条短图注|\d+\s*字(?:左右|以内|，|。)|不要重复输出文案清单、解释/)
      return args.question
        .replace('本次张数：' + imageCount, '本次张数：N')
        .replace('严格按顺序输出 ' + imageCount + ' 段，编号从1连续到' + imageCount, '连续编号')
    })
  }
  const base = instructions(spec.counts[0])
  for (const count of spec.counts.slice(1)) assert.deepEqual(instructions(count), base)
})

test('review and direct generation draft reader-facing copy before the final layout', () => {
  const fields = { customDirection: '视觉极简，说明要写全。', subTitle: '合上时收起两侧支架，打开后可分别调节。', imageCount: 3 }
  const direct = compile(fields).graph.nodes
  const review = compile(fields, undefined, 'review').graph.nodes
  assert.deepEqual(review.map(n => n.args.question), direct.slice(0, 3).map(n => n.args.question))
  const [analysis, draft, final] = review.map(n => n.args.question)
  const detailLabel = spec.fields.find(field => field.n === 'subTitle').label
  for (const pass of [analysis, draft, final]) {
    assert.ok(pass.includes(fields.customDirection))
    const brief = pass.split('【用户输入信息】')[1]?.split('【用户输入结束】')
    assert.equal(brief?.length, 2)
    assert.ok(brief[0].includes(detailLabel + '：' + fields.subTitle))
    assert.doesNotMatch(brief[0], /按阅读顺序|可见文案使用|核实商品事实/)
    assert.doesNotMatch(pass, /副标题或卖点/)
    assert.match(pass, /用户明确提供.*数值.*不补造/)
    assert.match(pass, /买家.*核心用途.*字标.*选题/)
  }
  assert.match(analysis, /购买疑问.*依据.*缺口/)
  assert.match(analysis, /视觉偏好.*少字/)
  for (const pass of [draft, final]) {
    assert.match(pass, /范围外.*本屏无文字.*完全相等/)
    assert.match(pass, /信息缺口.*排版说明.*内部处理/)
    assert.match(pass, /局部时.*正常撰写/)
    assert.match(pass, /静态.*依据/)
    assert.ok(pass.includes('{1}'))
    assert.ok(pass.indexOf('{1}') < pass.indexOf('【任务'))
    assert.ok(pass.indexOf('【任务') < pass.indexOf(fields.subTitle))
    assert.equal(pass.split(fields.subTitle).length, 2)
  }
  assert.match(draft, /标识本身.*详情正文/)
  assert.match(draft, /无字.*仅用指定原文.*自由撰稿/)
  assert.match(draft, /说明段.*新的信息/)
  assert.match(draft, /取材.*用户原句.*可见细节.*购买问题/)
  assert.match(draft, /刊登稿.*买家.*图注/)
  const parts = draft.split('【整页刊登稿】')
  assert.equal(parts.length, 2)
  const [direction, manuscript] = parts
  assert.match(direction, /分镜草案.*字重.*字距.*正文的可读性/)
  assert.match(direction, /不逐屏列清单.*不规定配文/)
  assert.match(manuscript, /不按屏数凑段落/)
  assert.match(manuscript, /留给照片.*文字解释/)
  assert.match(manuscript, /刊登稿写完即停/)
  assert.ok(draft.indexOf(fields.subTitle) < draft.indexOf('【交稿前复核】'))
  assert.ok(final.indexOf('【交稿前复核】') < final.indexOf('【最终依据】'))
  assert.ok(final.indexOf('【最终依据】') < final.indexOf(fields.subTitle))
  assert.match(final, /刊登稿.*完整上图文案/)
  assert.match(final, /分镜说明不属于刊登稿/)
  assert.match(final, /逐段安排.*正文和图注.*明确去处/)
  assert.ok(final.indexOf('逐段安排') < final.indexOf('根据段落的任务设计分镜'))
  assert.match(final, /标识本身.*详情正文/)
  assert.match(final, /连读各屏文案层.*具体情境.*首屏/)
  assert.match(final, /用户明确要求重复.*跨屏不重复/)
  assert.match(final, /少字.*无字/)
  assert.match(final, /本屏无文字.*互斥/)
  assert.equal(final.match(/【第 N 屏 · 名称】/g)?.length, 1)
  assert.deepEqual(final.match(/^(文案|字体|场景|内容)层：/gm), ['文案层：', '字体层：', '场景层：', '内容层：'])
  assert.match(final, /文案层.*成段正文.*图注/)
  for (const screen of direct.slice(3)) {
    assert.match(screen.args.prompt, /正文.*图注.*对应画面/)
    assert.ok(!screen.args.prompt.includes(fields.subTitle))
  }
})

test('approved multiline explanations survive editing, rendering and transfer to editable text', () => {
  const lines = [
    '雨停之后',
    '从门口走到院子，隔着一扇半开的窗，屋里和屋外闻到的气息有些不同。',
    '廊下',
    '木板还湿着，风从廊下穿过，把木头和雨水混在一起的气息送到窗前。',
    '庭中',
    '转过墙角，花开在墙的另一边。先闻到一点清甜，抬头才看见枝头的白花。',
  ]
  const copy = lines.join('\n')
  const confirmed = parseScreens([copy, '本屏无文字', 'Original {1}'].map((text, i) => [
    '【第 ' + (i + 1) + ' 屏 · 章节】',
    '场景层：实景' + i, '内容层：对应文字紧邻局部' + i, '文案层：', text, '字体层：左上·细宋体·#213432·8%·常规。',
  ].join('\n')).join('\n'), 3)
  assert.equal(confirmed[0].copy, copy)
  assert.ok(!confirmed[0].visual.includes('廊下'))
  for (const layerCopy of [false, true]) {
    const nodes = compile({ imageCount: 3, layerCopy, confirmed }).graph.nodes
    assert.equal(nodes.length, 3)
    const [first, pause, last] = nodes.map(n => n.args)
    assert.equal(first.prompt.split(copy).length - 1, layerCopy ? 0 : 1)
    assert.equal(first.design_copy, layerCopy ? copy : undefined)
    assert.ok(pause.prompt.includes('本屏无文字'))
    if (layerCopy) assert.equal(pause.design_copy, '本屏无文字')
    assert.ok((last.design_copy ?? last.prompt).includes('Original {1}'))
    assert.ok(!last.prompt.includes('廊下'))
  }
})

test('campaign and negative directions are requirements for the planner, not keyword branches', () => {
  const nodes = compile({ activity: '新春上新', customDirection: '不要出现人物或贴纸', shots: [{}, {}, { kind: '白底主图' }] }).graph.nodes
  for (const p of nodes.slice(0, 3)) {
    assert.match(p.args.question, /新春上新/)
    assert.match(p.args.question, /不要出现人物或贴纸/)
    assert.doesNotMatch(p.args.question, /有活动输入时放入第三屏/)
  }
  assert.match(nodes[5].args.prompt, /本屏无文字/)
  assert.doesNotMatch(nodes[5].args.prompt, /新春上新|活动信息/)
})

test('history and progress resolve the actual pass, including partial and retried runs', () => {
  const review = compile({}, undefined, 'review')
  const steps = []
  const run = { ...review, status: 'running', items: [{ steps }] }
  const add = (ref, text, status = 'done') => steps.push({ ref, text, status })
  assert.equal(detailRound(run).index, 1)
  add('research', 'analysis')
  assert.equal(detailRound(run).index, 2)
  assert.equal(marketPlanText(run), '')
  add('plan', 'not accepted', 'failed')
  add('direction', 'draft')
  assert.equal(marketPlanText(run), '')
  assert.equal(detailRound(run).index, 3)
  add('plan', 'reviewed')
  assert.equal(marketPlanText(run), 'reviewed')
  assert.equal(detailRound(run), undefined)
  assert.equal(marketPlanText({ items: [{ steps: [{ text: 'legacy' }] }] }), 'legacy')
})

test('custom style, explicit roles, fonts, ratios and a reviewed proof take precedence', () => {
  const styleInput = '象牙色底搭配细宋体'
  const assets = { primary: [photo('chair')], reference: [photo('studio'), photo('light')] }
  const fields = {
    customDirection: '', styleId: 'custom', styleInput, outputLanguage: '英文',
    imageCount: 3, referenceRoles: ['scene', 'lighting'], fontPresetEnabled: true,
    shots: [{ kind: '白底主图', ratio: '1:1' }, { kind: '模特展示' }, { kind: '材质特写' }],
  }
  const [, , plan, white, person, surface] = compile(fields, assets).graph.nodes
  assert.equal(plan.args.question.split(styleInput).length, 2)
  assert.match(plan.args.question, /可见文案使用英文/)
  assert.match(white.args.prompt, /白底主图/)
  assert.equal(white.args.aspect_ratio, '1:1')
  assert.doesNotMatch(white.args.prompt, /主视觉|字体预设/)
  assert.deepEqual(person.args.market_refs, ['primary', 'scene', 'lighting'])
  assert.match(person.args.prompt, /人物自然使用实物/)
  assert.doesNotMatch(person.args.prompt, /服装轮廓|触感微距|象牙色底/)
  assert.match(surface.args.prompt, /不出现人物/)
  assert.match(surface.args.prompt, /字体预设/)
  assert.deepEqual(surface.args.market_refs, ['primary'])
  const review = compile(fields, assets, 'review')
  assert.equal(review.graph.nodes.length, 3)
  assert.equal(review.graph.nodes[2].args.question, plan.args.question)
  const confirmed = [1, 2, 3].map(n => ({ visual: '经确认的剪影' + n, copy: 'Approved ' + n }))
  const proof = compile({ imageCount: 3, confirmed }, assets, 'image', photo('proof'))
  assert.equal(proof.graph.nodes.length, 2)
  assert.match(proof.graph.nodes[0].args.prompt, /经确认的剪影2/)
  assert.match(proof.graph.nodes[0].args.prompt, /Approved 2/)
  assert.match(proof.graph.nodes[0].args.prompt, /随观察角度真实变化/)
  assert.doesNotMatch(proof.graph.nodes[0].args.prompt, /本屏取景|手绘标注|触感微距/)
  assert.equal(proof.graph.nodes[0].args.market_refs.at(-1), 'anchor')
})

test('still life and approved compositions never inherit an unwanted model or art direction', () => {
  const confirmed = [1, 2, 3].map(n => ({ visual: '审核后画面' + n, copy: '文案' + n }))
  const [person] = compile({ imageCount: 3, confirmed, direction: '极简棚拍',
    shots: [{ kind: '模特展示', ratio: '4:5' }] }).graph.nodes
  assert.match(person.args.prompt, /审核后画面1/)
  assert.match(person.args.prompt, /人物自然使用实物/)
  assert.match(person.args.prompt, /4:5/)
  assert.doesNotMatch(person.args.prompt, /浅灰无缝背景|服装轮廓|手绘标注/)
})

const panels = (...heights) => heights.map((height, i) => ({
  number: i + 1, image: { ...photo('s' + i), width: 750, height },
}))
const order = layout => layout.columns.map(c => c.tiles.map(t => t.number))

test('portfolio board uses three ordered columns, aligned gutters and no implicit repeats', () => {
  const pages = panels(...Array(9).fill(1000))
  const grid = detailLayout(pages, 750, {}, true)
  assert.equal(grid.width, 2442)
  assert.equal(grid.gap, 96)
  assert.equal(grid.height, 3000)
  assert.equal(grid.overlap, 0)
  assert.deepEqual(order(grid), [[1, 2, 3], [4, 5, 6], [7, 8, 9]])
  assert.deepEqual(order(detailLayout(pages, 750, {}, true, true)), order(grid))
  const reordered = [pages[5], pages[1], pages[0], pages[2]]
  const single = detailLayout(reordered, 1080, {}, false, true)
  assert.equal(single.height, 5760)
  assert.equal(single.overlap, 0)
  assert.deepEqual(order(single), [[6, 2, 1, 3]])
})

test('an optional overlap repeats only a full boundary page when it improves alignment', () => {
  const pages = panels(960, 960, 960, 960, 960)
  const plain = detailLayout(pages, 750, {}, true)
  const bridged = detailLayout(pages, 750, {}, true, true)
  assert.deepEqual(order(plain).flat(), [1, 2, 3, 4, 5])
  assert.equal(bridged.overlap, 1)
  assert.deepEqual(bridged.columns.map(c => c.height), [1920, 1920, 1920])
  const [a, b, c] = order(bridged)
  assert.ok(a.at(-1) === b[0] || b.at(-1) === c[0])
  assert.deepEqual([...new Set(order(bridged).flat())], [1, 2, 3, 4, 5])
})

test('mixed ratios are measured from delivered images without letting invalid data break the preview', () => {
  const pages = panels(500, undefined, 1500, 250, 250, 1000)
  const pending = detailLayout(pages, 750, { 2: Infinity }, true)
  assert.equal(pending.measured, false)
  assert.ok(Number.isFinite(pending.height))
  assert.equal(detailLayout([], 750, {}, true).measured, false)
  const measured = detailLayout(pages, 750, { 1: 0.667, 2: 4 / 3 }, true)
  assert.equal(measured.measured, true)
  assert.equal(measured.height, 1500)
  assert.deepEqual(order(measured), [[1, 2], [3], [4, 5, 6]])
  for (let n = 3; n <= 14; n++) {
    const p = panels(...Array.from({ length: n }, (_, i) => (i % 3 + 1) * 640))
    for (const bridge of [false, true]) {
      const result = detailLayout(p, 1440, {}, true, bridge)
      const groups = order(result)
      assert.ok(groups.every(g => g.length > 0))
      assert.deepEqual([...new Set(groups.flat())], p.map(v => v.number))
      assert.ok(result.overlap <= (bridge ? 2 : 0))
      assert.ok(groups.slice(1).every((g, i) => g[0] === groups[i].at(-1) + 1 || bridge && g[0] === groups[i].at(-1)))
    }
  }
})

test('brand artwork stays distinct from analysis-only font samples in review, proof and delivery', async () => {
  const { purposesFor } = await load('shotSpecs')
  const assets = { primary: [photo('item')], reference: [photo('type'), photo('logo'), photo('side-light')] }
  const fields = { referenceRoles: ['typography', 'wordmark', 'lighting'], customDirection: '', shots: [{}, { kind: '材质特写' }] }
  assert.equal(purposesFor('product_detail').wordmark, '品牌标识')
  assert.equal(purposesFor('product_detail', false).typography, undefined)
  assert.equal(purposesFor('product_main').wordmark, undefined)
  const req = compile(fields, assets)
  const review = compile(fields, assets, 'review')
  assert.equal(review.graph.nodes.length, 3)
  for (const node of [...req.graph.nodes.slice(0, 3), ...review.graph.nodes]) {
    assert.deepEqual(node.args.market_refs, ['primary', 'typography', 'wordmark', 'lighting'])
    assert.match(node.args.question, /字体参考1、品牌标识参考2、光影参考3/)
    assert.match(node.args.question, /只.*字形|笔画粗细对比/)
    assert.match(node.args.question, /不沿用原稿/)
  }
  const confirmed = Array.from({ length: 5 }, (_, i) => ({ visual: '字体层：疏排小字' + i, copy: 'Line ' + i }))
  const proofs = [undefined, 'first', photo('anchor')].map(phase => compile({ ...fields, confirmed }, assets, 'image', phase))
  for (const graph of [req, ...proofs]) {
    for (const node of graph.graph.nodes.filter(n => n.tool === 'generate_image')) {
      const isolated = node.ref === 'screen2'
      const anchored = graph.meta.phase === 'rest' && !isolated
      const expected = isolated ? ['slot:primary_1'] : ['slot:primary_1', 'slot:reference_2', 'slot:reference_3', ...(anchored ? ['slot:anchor_1'] : [])]
      assert.deepEqual(node.inputs.filter(i => i.arg === 'reference_images').map(i => i.from), expected)
      assert.deepEqual(node.args.market_refs, isolated ? ['primary'] : ['primary', 'wordmark', 'lighting', ...(anchored ? ['anchor'] : [])])
    }
  }
  const restored = restoreMarketRun(spec, { app_id: req.app_id, meta: req.meta, items: [{ inputs: req.bindings }] })
  assert.deepEqual(restored.f.referenceRoles, fields.referenceRoles)
  assert.deepEqual(compileMarket(spec, restored.f, restored.assets).request.graph, req.graph)
  assert.ok(!checkMarketInputs(req, 3))
})
