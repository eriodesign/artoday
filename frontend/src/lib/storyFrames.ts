import schema from '@/schemas/apps/story_frames.json'
import type { FlowValue } from '@/api/flows'
import type { OpElement, OpInput } from '@/types/board'
import type { Fields } from './marketKit'

export const storyOptics = schema.fields.find(field => field.n === 'frames')!.optics!

export function storyOpticsArgs(frame: Fields) {
  return Object.fromEntries(storyOptics.map(({ key }) => [key, frame[key] ?? 'auto']))
}

export function storyOpticsLabel(frame: Fields) {
  const { focal_mm, aperture } = storyOpticsArgs(frame)
  return [focal_mm !== 'auto' && focal_mm + ' mm', aperture !== 'auto' && 'f/' + aperture].filter(Boolean).join(' · ')
}

// Mirror agent.StoryOptics. Keep this separate from editable prompt text so
// changing the lens on a connected canvas node never leaves a stale instruction.
export function storyOpticsNote(frame: Fields) {
  const { focal_mm, aperture } = storyOpticsArgs(frame)
  const settings = [
    focal_mm !== 'auto' && '全画幅等效焦距 ' + focal_mm + ' mm',
    aperture !== 'auto' && '光圈 f/' + aperture,
  ].filter(Boolean)
  return settings.length ? '按' + settings.join('、') + '，模拟镜头透视和景深，主体清晰，画面内不显示摄影参数。' : ''
}

export const storyRoles = [
  { key: 'model', label: '角色', role: 'model' },
  { key: 'aux', label: '场景', role: 'scene' },
  { key: 'primary', label: '道具', role: 'primary' },
] as const

// Each camera is a scene for one shot. Never infer the character or prop
// from the order of the output images.
export function panoramaScenes(images: FlowValue[], ratio?: string) {
  const scenes = images.slice(0, 6)
  return {
    values: Object.fromEntries(scenes.map((v, i) => ['aux' + (i + 1), [v]])),
    overrides: { image: { count: scenes.length, scenePerShot: true, aspect_ratio: ratio } },
  }
}

export function frameZone(frame: Fields, index: number, key: string) {
  if (frame[key] === 'off') return ''
  return frame[key] === 'own' ? key + (index + 1) : key
}

export function storyLabel(zone: string) {
  const who = storyRoles.find(r => zone.startsWith(r.key))
  if (!who) return zone
  const n = zone.slice(who.key.length)
  return (n ? '镜头 ' + n + ' · ' : '共用') + who.label
}

export function storyPrompt(story: string, frame: Fields) {
  return [story?.trim(), '机位与景别：' + frame.angle, '本镜头动作：' + frame.action?.trim(),
    '拍摄一张独立的电影画面，严格执行本镜头的动作和机位。不要拼图、分格、字幕、边框或镜头编号。'].filter(Boolean).join('\n')
}

export function storyWiring(op: OpElement, inputs: OpInput[]) {
  if (op.args.market_app !== 'story_frames') return op.args
  const previous = op.inputs.filter(i => i.port === 'refs')
  const roles = inputs.filter(i => i.port === 'refs').map(input => {
    const index = previous.findIndex(old => (old.fromOp ?? old.elementId) === (input.fromOp ?? input.elementId))
    return op.args.market_refs?.[index] ?? ''
  })
  return { ...op.args, market_refs: roles }
}
