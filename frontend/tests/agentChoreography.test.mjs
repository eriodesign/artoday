import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)

const {
  burstSpeedMultiplier,
  curvedCursorPoint,
  easeInOutCubic,
  easeOutCubic,
  portPointForElement,
  resolveAgentPresentation,
  smoothWirePath,
  subscribeChoreography,
} = await server.ssrLoadModule('/src/lib/agentChoreography.ts')
const { canvasCommand } = await server.ssrLoadModule('/src/lib/canvasMcp.ts')
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { useStudioStore: studio } = await server.ssrLoadModule('/src/stores/studio.ts')
const { needsRun, resolvedPortIds, opSpecFor } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')

beforeEach(() => {
  globalThis.window = {
    location: { href: '/projects/P1', pathname: '/projects/P1', origin: 'http://127.0.0.1:5173' },
    setTimeout,
    clearTimeout,
    dispatchEvent: () => true,
  }
  board.setState({
    session: 1,
    projectId: 'P1',
    projectName: '动效演示画布',
    canvasId: 'C1',
    loading: false,
    saving: false,
    dirty: false,
    conflict: false,
    teamRole: 'owner',
    filmId: null,
    selectedIds: [],
    viewCenter: { x: 400, y: 300 },
    past: [],
    future: [],
    elements: [
      { id: 'img-1', kind: 'image', label: '图1', url: '/storage/a.png', x: 80, y: 120, w: 280, h: 320, createdAt: 1 },
      { id: 'txt-1', kind: 'text', label: '文1', title: '脚本', text: '开头', tone: 'note', x: 80, y: 480, w: 240, h: 180, createdAt: 2 },
      { id: 'txt-2', kind: 'text', label: '文2', title: '分镜', text: '中段', tone: 'note', x: 360, y: 480, w: 240, h: 180, createdAt: 3 },
      { id: 'txt-3', kind: 'text', label: '文3', title: '结尾', text: '收尾', tone: 'note', x: 640, y: 480, w: 240, h: 180, createdAt: 4 },
    ],
  })
})

test('curved cursor trajectory, wire bezier path, burst throttling, and agent presentation', () => {
  const start = { x: 100, y: 200 }
  const end = { x: 600, y: 260 }
  const p0 = curvedCursorPoint(start, end, 0)
  const mid = curvedCursorPoint(start, end, 0.5)
  const p1 = curvedCursorPoint(start, end, 1)

  assert.equal(p0.x, start.x)
  assert.equal(p0.y, start.y)
  assert.equal(p1.x, end.x)
  assert.equal(p1.y, end.y)
  // Midpoint curves organically off the straight line.
  const straightMidY = (start.y + end.y) / 2
  assert.notEqual(Math.round(mid.y), Math.round(straightMidY))

  assert.equal(easeOutCubic(0), 0)
  assert.equal(easeOutCubic(1), 1)
  assert.ok(easeOutCubic(0.5) > 0.5)
  assert.equal(easeInOutCubic(0), 0)
  assert.equal(easeInOutCubic(0.5), 0.5)
  assert.equal(easeInOutCubic(1), 1)

  const d = smoothWirePath(start, end)
  assert.match(d, /^M 100\.0 200\.0 C .* 600\.0 260\.0$/)

  assert.equal(burstSpeedMultiplier(1), 1)
  assert.ok(burstSpeedMultiplier(6) > 1)
  assert.ok(burstSpeedMultiplier(14) > burstSpeedMultiplier(6))

  const claude = resolveAgentPresentation({ id: 'a1', client: 'claude-code', name: 'Claude Code · 分镜' })
  const codex = resolveAgentPresentation({ id: 'a2', client: 'codex', name: 'Codex · 排版' })
  assert.equal(claude.mark, 'claudecode')
  assert.equal(codex.mark, 'codex')
  assert.notEqual(claude.color, codex.color)
  assert.equal(claude.label, 'Claude Code · 分镜')
})

test('a single edit is immediate and long microtask bursts yield without losing edits from either assistant', async () => {
  board.setState({ session: 10 })
  let nextTask = false
  setTimeout(() => { nextTask = true }, 0)
  const ids = []
  for (let i = 0; i < 46; i++) {
    const client = i % 2 ? 'codex' : 'antigravity'
    const pending = canvasCommand(10, 'canvas_add', { kind: 'text', text: String(i) }, () => {}, undefined,
      { id: client, client, name: client })
    if (i === 0) assert.equal(board.getState().elements.length, 5)
    ids.push((await pending).id)
    if (i === 0) assert.equal(nextTask, false)
  }
  assert.equal(nextTask, true)
  assert.deepEqual(board.getState().elements.slice(4).map(el => el.id), ids)
})

test('pending burst edits recheck cancellation, session and edit access before writing', async () => {
  for (const [index, reason] of ['cancel', 'session', 'viewer'].entries()) {
    const session = 20 + index
    board.setState({ session })
    for (let i = 0; i < 8; i++) {
      await canvasCommand(session, 'canvas_update', { id: 'txt-1', text: String(i) }, () => {})
    }
    let cancelled = false
    const pending = canvasCommand(session, 'canvas_update', { id: 'txt-1', text: 'blocked' }, () => {
      if (cancelled) throw new Error('cancelled')
    })
    if (reason === 'cancel') cancelled = true
    if (reason === 'session') board.setState({ session: session + 100 })
    if (reason === 'viewer') board.setState({ teamRole: 'viewer' })
    await assert.rejects(pending, reason === 'cancel' ? /cancelled/ : /当前画布不可用/)
    assert.equal(board.getState().get('txt-1').text, '7')
  }
})

test('canvas_workflow emits interleaved spawn and wire choreography with pre-paint masks', async () => {
  const events = []
  const unsub = subscribeChoreography(e => events.push(e))
  try {
    const agent = { id: 'ag-1', client: 'antigravity', name: 'Antigravity · 工作流' }
    const res = await canvasCommand(1, 'canvas_workflow', { imageId: 'img-1', brief: '夏日冰美式海报' }, () => {}, undefined, agent)
    assert.equal(res.added.length, 3)
    assert.equal(events.length, 1)

    const ev = events[0]
    assert.equal(ev.agent.mark, 'antigravity')
    assert.equal(ev.pins.hideNodes.size, 3)
    assert.equal(ev.pins.hideEdges.size, 4)

    // Expect interleaved spawn -> wire sequence matching topological creation.
    const kinds = ev.steps.map(s => s.kind)
    assert.deepEqual(kinds, ['spawn', 'wire', 'spawn', 'wire', 'spawn', 'wire', 'wire'])

    // Verify wire coordinates align with source output port and target input handle.
    const firstWire = ev.steps[1].wire
    const src = board.getState().get('img-1')
    const expectedOut = portPointForElement(src, 'out')
    assert.deepEqual(firstWire.from, expectedOut)
    assert.equal(firstWire.wireKind, 'image')
  } finally {
    unsub()
  }
})

test('canvas_update move, canvas_update wiring, canvas_arrange, select, delete, and read-only skip', async () => {
  const events = []
  const unsub = subscribeChoreography(e => events.push(e))
  const agent = { id: 'ag-2', client: 'codex', name: 'Codex · 画布' }

  try {
    // Read-only inspect emits nothing (0 overhead).
    await canvasCommand(1, 'canvas_inspect', {}, () => {}, undefined, agent)
    assert.equal(events.length, 0)

    // Move a single card -> FLIP drag step with exact reverse delta pin.
    await canvasCommand(1, 'canvas_update', { id: 'img-1', x: 420, y: 200 }, () => {}, undefined, agent)
    assert.equal(events.length, 1)
    assert.equal(events[0].steps.length, 1)
    assert.equal(events[0].steps[0].kind, 'drag')
    assert.deepEqual(events[0].pins.moves.get('img-1'), { dx: 80 - 420, dy: 120 - 200 })

    // Add an op node then wire it via canvas_update -> pure wire step without duplicate edit touch.
    const added = await canvasCommand(1, 'canvas_add', { kind: 'op', tool: 'analyze_image', x: 820, y: 200 }, () => {}, undefined, agent)
    assert.equal(events.length, 2)
    assert.equal(events[1].steps[0].kind, 'spawn')

    await canvasCommand(1, 'canvas_update', { id: added.id, inputs: [{ port: 'image', id: 'img-1' }] }, () => {}, undefined, agent)
    assert.equal(events.length, 3)
    assert.deepEqual(events[2].steps.map(s => s.kind), ['wire'])
    assert.equal(events[2].pins.hideEdges.size, 1)

    // Arrange 3 selected cards -> single staggered arrange step.
    await canvasCommand(1, 'canvas_select', { ids: ['txt-1', 'txt-2', 'txt-3'] }, () => {}, undefined, agent)
    assert.equal(events.length, 4)
    assert.equal(events[3].steps[0].kind, 'touch')
    assert.equal(events[3].steps[0].mode, 'select')

    await canvasCommand(1, 'canvas_arrange', { columns: 1 }, () => {}, undefined, agent)
    assert.equal(events.length, 5)
    assert.equal(events[4].steps[0].kind, 'arrange')
    assert.ok(events[4].pins.moves.size >= 2)

    // Delete a card -> delete ripple step.
    await canvasCommand(1, 'canvas_delete', { ids: ['txt-3'] }, () => {}, undefined, agent)
    assert.equal(events.length, 6)
    assert.equal(events[5].steps[0].kind, 'delete')
  } finally {
    unsub()
  }
})

test('canvas_run mock mode is strictly dev-only and drives real upstream progress, pending cards, outputs and failures', async () => {
  const events = []
  const unsub = subscribeChoreography(e => events.push(e))
  const agent = { id: 'ag-3', client: 'codex', name: 'Codex · 联调' }

  try {
    const analyze = await canvasCommand(1, 'canvas_add', {
      kind: 'op', tool: 'analyze_image', x: 420, y: 120,
      inputs: [{ port: 'image', id: 'img-1' }],
    }, () => {}, undefined, agent)
    const render = await canvasCommand(1, 'canvas_add', {
      kind: 'op', tool: 'generate_image', x: 820, y: 120,
      inputs: [{ port: 'refs', id: 'img-1' }, { port: 'prompt_in', id: analyze.id }],
    }, () => {}, undefined, agent)
    const video = await canvasCommand(1, 'canvas_add', {
      kind: 'op', tool: 'generate_video', x: 1220, y: 120,
      inputs: [{ port: 'first', id: render.id }],
    }, () => {}, undefined, agent)

    // Production origin MUST reject mock runs.
    globalThis.window.location = { href: 'https://artoday.app/projects/P1', pathname: '/projects/P1', origin: 'https://artoday.app' }
    await assert.rejects(
      canvasCommand(1, 'canvas_run', { id: video.id, mock: true, mockDurationMs: 400 }, () => {}, undefined, agent),
      /仅本机开发环境支持模拟运行/,
    )

    // Restore local dev origin and trigger chained mock run from terminal video node.
    globalThis.window.location = { href: 'http://127.0.0.1:5173/projects/P1', pathname: '/projects/P1', origin: 'http://127.0.0.1:5173' }
    events.length = 0
    let runPromise
    const started = await canvasCommand(
      1,
      'canvas_run',
      { id: video.id, mock: true, mockDurationMs: 400, mockText: '测试运镜模拟' },
      () => {},
      p => { runPromise = p },
      agent,
    )
    assert.deepEqual(started, { started: true, id: video.id, mock: true, poll: 'canvas_inspect' })
    assert.ok(runPromise)
    // Choreography classifies canvas_run cleanly as a 'run' touch step, never 'edit'.
    assert.equal(events.length, 1)
    assert.equal(events[0].steps[0].kind, 'touch')
    assert.equal(events[0].steps[0].mode, 'run')

    // Immediately after start, inspect exposes running status + pending card progress.
    await new Promise(resolve => setTimeout(resolve, 120))
    const mid = await canvasCommand(1, 'canvas_inspect', {}, () => {}, undefined, agent)
    const midAnalyze = mid.layers.find(l => l.id === analyze.id)
    const midPending = mid.layers.find(l => l.kind === 'pending')
    assert.equal(midAnalyze.status, 'running')
    assert.ok(midPending, 'expected a real pending placeholder during mock run')
    assert.equal(midPending.status, 'running')

    // Wait for full upstream-to-downstream completion.
    assert.equal(await runPromise, true)
    const after = await canvasCommand(1, 'canvas_inspect', {}, () => {}, undefined, agent)
    assert.equal(after.layers.filter(l => l.kind === 'pending').length, 0)
    for (const id of [analyze.id, render.id, video.id]) {
      const node = after.layers.find(l => l.id === id)
      assert.equal(node.status, 'success')
      assert.equal(node.progress, 100)
      assert.equal(node.outputs.length, 1)
    }
    const imgOut = board.getState().get(after.layers.find(l => l.id === render.id).outputs[0])
    const vidOut = board.getState().get(after.layers.find(l => l.id === video.id).outputs[0])
    assert.equal(imgOut.kind, 'image')
    assert.match(imgOut.url, /^data:image\/svg\+xml;charset=utf-8,/)
    assert.equal(vidOut.kind, 'video')
    assert.match(vidOut.posterUrl, /^data:image\/svg\+xml;charset=utf-8,/)

    // Mock failure mode sets error state cleanly.
    let failPromise
    await canvasCommand(
      1,
      'canvas_run',
      { id: render.id, mock: true, mockDurationMs: 400, mockFail: true, mockText: '配额不足（模拟）' },
      () => {},
      p => { failPromise = p },
      agent,
    )
    assert.equal(await failPromise, false)
    const failedOp = board.getState().get(render.id)
    assert.equal(failedOp.status, 'error')
    assert.equal(failedOp.error, '配额不足（模拟）')
  } finally {
    unsub()
  }
})

test('external agents can claim ops, push progress, fulfill text/image/video outputs, drive downstream graph and cancel cleanly', async () => {
  const events = []
  const unsub = subscribeChoreography(e => events.push(e))
  const antigravity = { id: 'ag-imagen', client: 'antigravity', name: 'Antigravity · Imagen' }
  const codex = { id: 'ag-codex', client: 'codex', name: 'Codex · ComfyUI' }
  const origPost = http.post
  const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]).toString('base64')
  const mp4Base64 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).toString('base64')

  try {
    // Works on production HTTPS origins too (unlike dev-only mock runs).
    globalThis.window.location = { href: 'https://artoday.app/projects/P1', pathname: '/projects/P1', origin: 'https://artoday.app' }
    // Give img-1 a signed URL to confirm resolvedInputs NEVER leaks signed URLs.
    board.getState().updateElement('img-1', { url: '/storage/private/a.png?sig=secret_token' })

    http.post = async url => {
      if (url === '/assets/upload') {
        return { id: 'asset_1', url: '/storage/uploads/imagen_1.png', type: 'image', mime_type: 'image/png', width: 1024, height: 1365 }
      }
      if (url === '/import/urls') {
        return [{ ok: true, asset: { url: '/storage/uploads/remote.png', width: 800, height: 800 } }]
      }
      return {}
    }

    const analyze = await canvasCommand(1, 'canvas_add', {
      kind: 'op', tool: 'analyze_image', x: 420, y: 120,
      inputs: [{ port: 'image', id: 'img-1' }],
    }, () => {}, undefined, antigravity)
    const render = await canvasCommand(1, 'canvas_add', {
      kind: 'op', tool: 'generate_image', x: 820, y: 120,
      inputs: [{ port: 'refs', id: 'img-1' }, { port: 'prompt_in', id: analyze.id }],
    }, () => {}, undefined, antigravity)
    const video = await canvasCommand(1, 'canvas_add', {
      kind: 'op', tool: 'generate_video', x: 1220, y: 120,
      inputs: [{ port: 'first', id: render.id }],
    }, () => {}, undefined, codex)

    // 1. One-shot text fulfillment on analyze_image -> downstream generate_image immediately resolves its text!
    const textDone = await canvasCommand(1, 'canvas_fulfill', {
      id: analyze.id,
      action: 'complete',
      provider: 'Codex · 推理',
      title: '画面拆解',
      text: '暖色日光桌面静物，柔焦奶油背景，主体居中突出质感',
    }, () => {}, undefined, codex)
    assert.equal(textDone.status, 'success')
    assert.equal(textDone.costUsd, 0)
    assert.equal(textDone.outputIds.length, 1)
    assert.equal(needsRun(board.getState().get(analyze.id), id => board.getState().get(id)), false)

    // 2. Claim generate_image with Antigravity Imagen -> returns resolved inputs (including upstream text, zero signed URLs).
    events.length = 0
    let runPromise
    const started = await canvasCommand(1, 'canvas_fulfill', {
      id: render.id,
      action: 'start',
      provider: 'Antigravity · Imagen 4',
      statusText: '正在调用 Imagen 4 生成…',
      progress: 12,
    }, () => {}, p => { runPromise = p }, antigravity)
    assert.equal(started.status, 'running')
    assert.ok(started.claimId.startsWith('ext_'))
    assert.equal(started.pendingIds.length, 1)
    assert.ok(runPromise)
    // Start emits a 'run' choreography pulse.
    assert.equal(events.length, 1)
    assert.equal(events[0].steps[0].kind, 'touch')
    assert.equal(events[0].steps[0].mode, 'run')
    // Resolved inputs contain upstream prompt text and NEVER leak ?sig= signed URLs.
    assert.ok(!JSON.stringify(started.resolvedInputs).includes('secret_token'))
    assert.ok(started.resolvedInputs.some(i => i.port === 'prompt_in' && String(i.text).includes('暖色日光')))

    // Another agent cannot hijack or complete the claimed node.
    await assert.rejects(
      canvasCommand(1, 'canvas_fulfill', { id: render.id, action: 'progress', progress: 50 }, () => {}, undefined, codex),
      /接管运行中/,
    )

    // Progress updates both op & pending card WITHOUT emitting jittery cursor events.
    events.length = 0
    await canvasCommand(1, 'canvas_fulfill', {
      id: render.id,
      action: 'progress',
      claimId: started.claimId,
      progress: 64,
      statusText: 'Imagen 采样精修中…',
    }, () => {}, undefined, antigravity)
    assert.equal(events.length, 0)
    assert.equal(board.getState().get(render.id).progress, 64)
    assert.equal(board.getState().get(started.pendingIds[0]).progress, 64)

    // Type mismatch: rejecting MP4 upload onto an image op before uploading.
    await assert.rejects(
      canvasCommand(1, 'canvas_upload', {
        name: 'bad.mp4',
        data: mp4Base64,
        opId: render.id,
        claimId: started.claimId,
      }, () => {}, undefined, antigravity),
      /要求产出图片/,
    )

    // 3. Fulfill via canvas_upload({ opId }) with data: URI prefix & newlines (same path used by CLI `--upload`).
    const uploaded = await canvasCommand(1, 'canvas_upload', {
      name: 'imagen_poster.png',
      data: `data:image/png;base64,\n${pngBase64}\n`,
      opId: render.id,
      claimId: started.claimId,
      provider: 'Antigravity · Imagen 4',
    }, () => {}, undefined, antigravity)
    assert.equal(uploaded.status, 'success')
    assert.equal(uploaded.costUsd, 0)
    assert.equal(await runPromise, true)
    assert.equal(board.getState().get(started.pendingIds[0]), undefined)
    const renderOp = board.getState().get(render.id)
    assert.equal(renderOp.status, 'success')
    assert.equal(renderOp.outputIds.length, 1)
    assert.equal(needsRun(renderOp, id => board.getState().get(id)), false)
    // Concrete upstream asset ID is snapshotted onto inputs for deletion provenance.
    const promptInput = renderOp.inputs.find(i => i.port === 'prompt_in')
    assert.equal(promptInput.elementId, textDone.outputIds[0])

    // Downstream video node automatically resolves the Imagen output as its first frame!
    const videoOp = board.getState().get(video.id)
    const firstPort = opSpecFor(videoOp).inputs.find(p => p.key === 'first')
    assert.deepEqual(resolvedPortIds(videoOp, firstPort, id => board.getState().get(id)), renderOp.outputIds)

    // Cycle check: attaching upstream output back onto render is allowed ONLY if not upstream of render; attaching img-1 fails!
    await assert.rejects(
      canvasCommand(1, 'canvas_fulfill', { id: render.id, action: 'complete', elementIds: ['img-1'] }, () => {}, undefined, antigravity),
      /上游/,
    )

    // Fail -> re-start must clear stale error PendingElement automatically.
    const failStart = await canvasCommand(1, 'canvas_fulfill', { id: video.id, action: 'start', provider: '本地 ComfyUI' }, () => {}, undefined, codex)
    await canvasCommand(1, 'canvas_fulfill', { id: video.id, action: 'fail', claimId: failStart.claimId, error: '显存不足' }, () => {}, undefined, codex)
    assert.equal(board.getState().get(failStart.pendingIds[0]).status, 'error')
    const retryStart = await canvasCommand(1, 'canvas_fulfill', { id: video.id, action: 'start', provider: '本地 ComfyUI' }, () => {}, undefined, codex)
    assert.equal(board.getState().get(failStart.pendingIds[0]), undefined)
    await canvasCommand(1, 'canvas_fulfill', { id: video.id, action: 'cancel', claimId: retryStart.claimId }, () => {}, undefined, codex)

    // 4. Standalone MP4 upload creates a VideoElement, and studio.stop() cancels an active external claim cleanly.
    http.post = async url => {
      if (url === '/assets/upload') {
        return { id: 'asset_vid', url: '/storage/uploads/comfy.mp4', type: 'video', mime_type: 'video/mp4', width: 1280, height: 720, duration: 5 }
      }
      return {}
    }
    const vidUp = await canvasCommand(1, 'canvas_upload', { name: 'comfy.mp4', data: mp4Base64 }, () => {}, undefined, codex)
    assert.equal(vidUp.videoIds.length, 1)
    assert.equal(board.getState().get(vidUp.videoIds[0]).kind, 'video')

    let stopPromise
    const vStart = await canvasCommand(1, 'canvas_fulfill', {
      id: video.id,
      action: 'start',
      provider: '本地 ComfyUI · Wan',
    }, () => {}, p => { stopPromise = p }, codex)
    assert.equal(board.getState().get(video.id).status, 'running')
    assert.equal(board.getState().get(vStart.pendingIds[0]).kind, 'pending')
    studio.getState().stop()
    assert.equal(await stopPromise, false)
    assert.equal(board.getState().get(video.id).status, 'idle')
    assert.equal(board.getState().get(vStart.pendingIds[0]), undefined)

    // 5. Switching board session automatically releases active claims from the previous session.
    let sessionPromise
    await canvasCommand(1, 'canvas_fulfill', { id: video.id, action: 'start', provider: '本地 ComfyUI' }, () => {}, p => { sessionPromise = p }, codex)
    board.setState({ session: 2 })
    assert.equal(await sessionPromise, false)
    board.getState().updateElement(video.id, { status: 'idle' })
    const afterSwitch = await canvasCommand(2, 'canvas_fulfill', { id: video.id, action: 'start', provider: '本地 ComfyUI' }, () => {}, undefined, codex)
    assert.equal(afterSwitch.status, 'running')
    await canvasCommand(2, 'canvas_fulfill', { id: video.id, action: 'cancel', claimId: afterSwitch.claimId }, () => {}, undefined, codex)
  } finally {
    http.post = origPost
    unsub()
  }
})
