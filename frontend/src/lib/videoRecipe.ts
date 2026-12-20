import presets from '@/schemas/videoPresets.json'
import type { Recipe, RecipeNode } from './recipes'
import type { ClipEdit } from './timeline'

export const framings = {
  wide: 'Wide establishing shot. Show the spatial relationship between the subjects and their surroundings.',
  full: 'Full shot. Keep the entire figure in view, with headroom and feet visible.',
  medium: 'Medium shot, framed from the waist up.',
  close: 'Close-up. Fill the frame with the subject’s face or the main object.',
  detail: 'Extreme close-up. Isolate the specific detail described in the action.',
}
export type ShotDirection = {
  framing?: keyof typeof framings
  join?: 'reference' | 'match'
}

export type VideoShot = ShotDirection & {
  clipRefs?: string[]
  title: string
  refs: string[]
  frame: RecipeNode['args']
  clip: RecipeNode['args']
  frameRole?: RecipeNode['ugcRole']
  role?: RecipeNode['ugcRole']
  overlay?: boolean
  subtitle?: string
  edit?: ClipEdit
}

/** Presets only supply shot descriptions. Every branch compiles to the same editable graph. */
export function videoRecipe(base: Omit<Recipe, 'nodes'>, shots: VideoShot[], t: (s: string) => string,
  metadata: Pick<RecipeNode, 'ugc' | 'drama'> = {}): Recipe {
  const nodes: RecipeNode[] = []
  const levels: number[] = []
  // Reference continuity is frame -> frame. A match cut shares one image
  // between two clips, so it never introduces a clip -> clip cycle.
  const refs = shots.map((shot, i) => i && shot.join === 'reference'
    ? [...new Set([...shot.refs, 'op:frame' + (i - 1)])] : shot.refs)
  for (const inputs of refs) {
    const parents = inputs.filter(ref => ref.startsWith('op:frame')).map(ref => Number(ref.slice(8)))
    if (parents.some(i => levels[i] == null)) throw new Error(t('请检查分镜脚本'))
    levels.push(Math.max(-1, ...parents.map(i => levels[i])) + 1)
  }
  const lane = (Math.max(0, ...levels) + 1) * 980
  const gap = shots.some(s => s.clip.aspect_ratio === '9:16') ? 970 : 760
  const links: RecipeNode['links'] = []
  shots.forEach((shot, i) => {
    const last = shots[i + 1]?.join === 'match'
    const framing = shot.framing && framings[shot.framing]
    const framePrompt = [shot.frame.prompt, framing, i > 0 && shot.join === 'reference' &&
      'Use the final reference for spatial continuity with the preceding shot. Preserve lighting, prop positions and screen direction. Follow the new framing and cast.']
    const clipPrompt = [shot.clip.prompt, framing, last && 'Finish in the supplied end frame with natural motion. No dissolve or scene cut.']
    nodes.push({
      ref: 'frame' + i, tool: 'generate_image', name: shot.title + ' · ' + t('关键帧'),
      dx: levels[i] * 980, dy: i * gap, links: refs[i].map(from => ({ port: 'refs', from })),
      ...(shot.frameRole ? { ugcRole: shot.frameRole } : {}),
      args: { raw: true, text: '', count: 1, resolution: '2K', ...shot.frame,
        prompt: framePrompt.filter(Boolean).join('\n') },
    }, {
      ref: 'clip' + i, tool: 'generate_video', name: shot.title + ' · ' + shot.clip.duration + 's',
      dx: lane, dy: i * gap, links: [
        { port: 'first', from: 'op:frame' + i },
        ...(last ? [{ port: 'last', from: 'op:frame' + (i + 1) }] : []),
        ...(shot.clipRefs ?? []).map(from => ({ port: 'refs', from })),
      ],
      ...(shot.role ? { ugcRole: shot.role } : {}),
      args: { resolution: '720p', ...shot.clip, prompt: clipPrompt.filter(Boolean).join('\n') },
    })
    links.push({
      port: shot.overlay ? 'cutaway' : 'clips', from: 'op:clip' + i,
      ...(shot.overlay ? {} : { subtitle: shot.subtitle ?? '' }),
      ...(shot.edit ? { edit: shot.edit } : {}),
    })
  })
  nodes.push({
    ref: metadata.drama ? 'episode' : 'final', tool: 'concat_video', name: base.name + ' · ' + t('成片'),
    args: { fps: 30, ...(metadata.ugc?.insert ? { ugc_cutaway: true } : {}) },
    dx: lane + 1100, dy: (shots.length - 1) * gap / 2, links, ...structuredClone(metadata),
  })
  return { ...base, nodes }
}

// A runway subject may wear different clothes in their profile. Apply the separate garment reference when provided.
const LOOKBOOK_FRAME = 'Single opening frame. Image 1 is the model: keep that exact face, body and identity. '
  + 'If a second reference image is given, it is the garment: dress the model in exactly that garment (same cut, fit, colour, fabric texture, print and details) instead of the clothing in image 1. No text overlays. '

export function videoPresets(t: (s: string) => string): Recipe[] {
  return presets.map(p => {
    const lookbook = p.id === 'lookbook'
    return videoRecipe({
    id: p.id, name: t(p.title), desc: t(p.description), category: '视频',
    inputs: lookbook
      ? [{ key: 'source', label: t('角色参考图'), kind: 'image', person: true }, { key: 'outfit', label: t('服装图（可选）'), kind: 'image', optional: true }]
      : [{ key: 'source', label: t('商品原图'), kind: 'image' }],
  }, p.shots.map(([title, camera, action], i) => ({
    title: '0' + (i + 1) + ' · ' + t(title),
    refs: lookbook ? ['in:source', 'in:outfit'] : ['in:source'],
    frame: { aspect_ratio: '9:16', prompt: (lookbook ? LOOKBOOK_FRAME : 'Single opening frame. Preserve the exact identity, scale, material, markings and color of the reference. No text overlays. ') + action },
    clip: { camera, motion: 'subtle', duration: '5', aspect_ratio: '9:16', generate_audio: false,
      prompt: 'One continuous take. Keep all shapes, faces, visible markings and lighting consistent with the opening frame. ' + action },
  })), t)
  })
}
