import { useBoardStore } from '@/stores/board'
import { OP_WIDTH, useStudioStore } from '@/stores/studio'
import type { OpElement, OpInput } from '@/types/board'
import { nodeDefaults } from './creationDefaults'
import { OP_BY_TOOL, pickedOutput, wouldCycle } from './opNodes'
import { placeRow } from './boardLayout'
import { updateTrack, upstreamGraph } from './videoGraph'

/** A new branch and its connection form one undo step. Keep existing assets and historical takes. */
export function appendShot(final: OpElement, prompt: string, imageId: string, overlay: boolean, name: string, generateFrame: boolean) {
  const st = useBoardStore.getState()
  if (st.teamRole === 'viewer' || st.get(final.id) !== final || final.locked || !prompt.trim()) return
  const prefs = useStudioStore.getState().prefs
  const example = final.inputs.map(i => st.get(i.fromOp)).find((o): o is OpElement => o?.kind === 'op' && o.tool === 'generate_video')
  const aspect_ratio = example?.args.aspect_ratio || final.drama?.ratio || '9:16'
  const nodes: OpElement[] = []
  const source = st.get(imageId)
  if (imageId && (source?.kind !== 'image' || wouldCycle(final.id, imageId, st.elements))) return
  const position = placeRow(st.elements, [{ w: OP_WIDTH + (generateFrame ? 980 : 0), h: 850 }], {
    anchor: { ...final, x: final.x - (generateFrame ? 2350 : 1370), y: final.y + 930 }, origin: st.viewCenter,
  })[0]
  function make(tool: string, args: OpElement['args'], inputs: OpInput[]): OpElement {
    const node: OpElement = {
      kind: 'op', id: st.newId(), tool, name, args: { ...nodeDefaults(OP_BY_TOOL[tool], prefs), ...args },
      status: 'idle', createdAt: Date.now(), inputs, outputIds: [],
      x: position.x + 980 * nodes.length, y: position.y, w: OP_WIDTH, h: 330,
    }
    nodes.push(node)
    return node
  }
  const first: OpInput[] = []
  if (generateFrame) {
    const refs: OpInput[] = imageId ? [{ port: 'refs', elementId: imageId }] : []
    let direction = ''
    if (final.ugc && !imageId) {
      const opening = upstreamGraph(final, st.get).find(o => o.ugcRole === 'pair' || o.ugcRole === 'product')
      const product = opening?.inputs.find(i => i.port === 'refs')
      if (opening && product) {
        refs.push({ ...product })
        if (!overlay) refs.push({ port: 'refs', elementId: '', fromOp: opening.id })
        direction = 'Natural phone photo. Copy the exact product and markings from image 1. ' +
          (overlay ? 'Product detail only, no people. ' : 'Match the adult in image 2, their wardrobe, setting and lighting. ') +
          'Show the instant before the action. No captions. '
      }
    }
    const frame = make('generate_image', {
      raw: true, prompt: direction + prompt.trim(), aspect_ratio, text: '', count: 1, resolution: '2K',
      ...(final.ugc ? { model: final.ugc.imageModel, resolution: final.ugc.imageSize } : {}),
    }, refs)
    if (direction) frame.ugcRole = overlay ? 'detail' : 'continuity'
    first.push({ port: 'first', elementId: '', fromOp: frame.id })
  } else if (imageId) first.push({ port: 'first', elementId: imageId })
  const clip = make('generate_video', {
    prompt: prompt.trim(), aspect_ratio, duration: example?.args.duration ?? '5',
    resolution: example?.args.resolution ?? '720p', generate_audio: !overlay && (example?.args.generate_audio ?? true),
    ...(example?.args.model ? { model: example.args.model } : {}),
  }, first)
  if (final.ugc && first.length) clip.ugcRole = overlay ? 'cutaway' : 'speech'
  const next: OpInput = { port: overlay ? 'cutaway' : 'clips', fromOp: clip.id, elementId: '', subtitle: '' }
  st.replaceElement(final.id, [...nodes, { ...final, ...updateTrack(final, [...final.inputs, next]) }])
  st.setSelection([final.id])
  return true
}

export function videoSource(id: string, port: string, final: OpElement): OpInput | undefined {
  const st = useBoardStore.getState()
  const el = st.get(id)
  if (!el || wouldCycle(final.id, id, st.elements)) return
  if (el.kind === 'video') return { port, elementId: id }
  if (el.kind === 'op' && OP_BY_TOOL[el.tool]?.output === 'video') {
    return { port, fromOp: id, elementId: pickedOutput(el, st.get) ?? '', subtitle: '' }
  }
}
