import type { Assets, Fields, MarketFormSpec } from './marketKit'
import type { RecipeLink, RecipeNode } from './recipes'
import { editFieldIssue, imageEditArgs } from './marketImageEdit'
import { isLookbook, lookFrame, validateLooks } from './lookbook'
import { validateWig, wigFrame } from './wigTryon'
import { cameraArgs, defaultCamera, validCamera } from './panorama'
import { curveArgs, validCurve } from './toneCurve'
import { frameZone, storyOptics, storyOpticsArgs, storyPrompt, storyRoles } from './storyFrames'

export interface MarketIssue { field: string; message: string; draftable?: boolean }
export type RendererName = 'lookbook' | 'wig' | 'story' | 'curves' | 'panorama' | 'editor' | 'prompt'
type FrameContext = { spec: MarketFormSpec; f: Fields; zones: Record<string, string[]>; i: number; rest?: boolean }
type Validation = { spec: MarketFormSpec; f: Fields; assets: Assets; slots: MarketFormSpec['assets']; n: number; maxRefs?: number }

// Templates, execution and single-frame restoration must agree on the tool.
// Independent renderers own their input checks and frame builder as a pair.
interface Renderer {
  tool: 'generate_image' | 'edit_image' | 'transform_image'
  seed: (spec: MarketFormSpec, fields: Fields, plan: boolean) => Fields
  directPrompt?: boolean
  independent?: {
    validate: (ctx: Validation) => MarketIssue | undefined
    frame: (ctx: FrameContext) => Pick<RecipeNode, 'name' | 'links' | 'args'>
    sequence?: 'views' | 'frames'
  }
}

export function inputLinks(keys: string[], port = 'refs'): RecipeLink[] {
  return keys.map(key => ({ port, from: 'in:' + key }))
}

const issue = (field: string, message: string, draftable = false) => ({ field, message, draftable })

function invalidAsset({ assets, slots }: Validation) {
  for (const { zone } of slots) {
    if (assets[zone]?.some(v => !v.url || v.kind !== 'image')) return issue(zone, '素材不可用，请重新选择')
  }
}

function validatePanorama({ spec, f, n, assets }: Validation) {
  const file = assets.primary?.[0]
  if (!file?.url || file.kind !== 'image') return issue('primary', '请添加一张全景图')
  if (file.width && file.height && Math.abs(file.width / file.height - 2) > .02) {
    return issue('primary', '请选择 2:1 的等距柱状全景图，例如 4096 × 2048')
  }
  if (!spec.ratios.includes(f.aspectRatio)) return issue('aspectRatio', '请选择有效的机位画幅')
  if (!Array.isArray(spec.counts) || !spec.counts.includes(n)) return issue('imageCount', '请选择 1–6 个机位')
  if (!Array.isArray(f.views) || f.views.length < n || !f.views.slice(0, n).every(validCamera)) {
    return issue('views', '请检查每个机位的方向、俯仰角和视场')
  }
}

function validateStory(ctx: Validation) {
  const invalid = invalidAsset(ctx)
  if (invalid) return invalid
  const { spec, f, n, assets, maxRefs } = ctx
  if (!spec.ratios.includes(f.aspectRatio)) return issue('aspectRatio', '请选择有效的画幅比例')
  if (!Array.isArray(spec.counts) || !spec.counts.includes(n)) return issue('imageCount', '请选择 1–6 个镜头')
  if (!f.story?.trim() || f.story.length > 1200) return issue('story', '请填写故事与画面风格，最多 1200 字', true)
  const angles = spec.fields.find(field => field.n === 'frames')?.angles
  for (let i = 0; i < n; i++) {
    const frame = f.frames[i]
    if (!angles?.includes(frame?.angle) || !frame?.action?.trim() || frame.action.length > 500 ||
      storyRoles.some(({ key }) => !['shared', 'own', 'off'].includes(frame[key]))) {
      return issue('frames', '请检查镜头 ' + (i + 1) + ' 的机位、动作和参考图设置')
    }
    if (storyOptics.some(({ key, options }) => !options.some(option => option.value === (frame[key] ?? 'auto')))) {
      return issue('frames', '请检查镜头 ' + (i + 1) + ' 的焦距与光圈')
    }
    const urls = storyRoles.flatMap(({ key }) => assets[frameZone(frame, i, key)]?.map(v => v.url) ?? [])
    if (new Set(urls).size !== urls.length) return issue('frames', '镜头 ' + (i + 1) + ' 不同用途请使用不同的参考图')
    if (maxRefs && urls.length > maxRefs) return issue('modelId', '镜头 ' + (i + 1) + ' 超出模型参考图上限')
  }
}

function validateEdit({ spec, assets, f }: Validation) {
  if (assets.primary.some((file) => file.kind !== 'image' || !file.url)) return issue('primary', '原图缺失，请重新选择')
  if (!spec.ratios.includes(f.aspectRatio)) return issue('aspectRatio', '请选择有效的画幅比例')
  return editFieldIssue(spec, f)
}

const generate: Renderer = { tool: 'generate_image', seed: (_, __, plan) => ({ prompt: plan ? '{1}' : '' }) }
const renderers: Record<RendererName | 'catalog' | 'perImage', Renderer> = {
  catalog: generate,
  lookbook: {
    tool: 'edit_image', seed: (spec, f) => lookFrame({ spec, f, i: 0 }).args,
    independent: { validate: ctx => invalidAsset(ctx) ?? validateLooks(ctx), frame: lookFrame },
  },
  wig: {
    tool: 'edit_image', seed: (spec, f) => wigFrame({ spec, f, i: 0 }).args,
    independent: { validate: ctx => invalidAsset(ctx) ?? validateWig(ctx), frame: wigFrame },
  },
  prompt: { ...generate, directPrompt: true },
  editor: { tool: 'edit_image', seed: () => ({ instruction: '' }), directPrompt: true },
  perImage: {
    tool: 'edit_image', seed: imageEditArgs,
    independent: {
      validate: validateEdit,
      frame: ({ spec, f, zones, i }) => ({
        name: spec.title + ' · 第 ' + (i + 1) + ' 张',
        links: inputLinks([zones.primary[i]], 'image'), args: imageEditArgs(spec, f),
      }),
    },
  },
  curves: {
    tool: 'transform_image', seed: (_, f) => curveArgs(f.curve),
    independent: {
      validate: ctx => invalidAsset(ctx) ?? (validCurve(ctx.f.curve) ? undefined : issue('curve', '曲线控制点须为 0–255 的整数')),
      frame: ({ f, zones, i }) => ({
        name: '曲线调色 · 第 ' + (i + 1) + ' 张',
        links: inputLinks([zones.primary[i]], 'image'), args: curveArgs(f.curve),
      }),
    },
  },
  panorama: {
    tool: 'transform_image', seed: spec => cameraArgs(defaultCamera, spec.ratios[0]),
    independent: {
      sequence: 'views', validate: validatePanorama,
      frame: ({ f, zones, i }) => ({
        name: '机位 ' + (i + 1) + ' · ' + f.views[i].yaw + '°',
        links: inputLinks([zones.primary[0]], 'image'), args: cameraArgs(f.views[i], f.aspectRatio),
      }),
    },
  },
  story: {
    ...generate,
    independent: {
      sequence: 'frames', validate: validateStory,
      frame({ spec, f, zones, i }) {
        const frame = f.frames[i]
        const refs = storyRoles.flatMap(({ key, role }) =>
          (zones[frameZone(frame, i, key)] ?? []).map(slot => ({ slot, role })))
        return {
          name: '镜头 ' + (i + 1) + ' · ' + frame.angle,
          links: inputLinks(refs.map(r => r.slot)), args: {
            prompt: storyPrompt(f.story, frame), ...storyOpticsArgs(frame), market_app: spec.id, market_refs: refs.map(r => r.role),
            model: f.modelId, resolution: f.resolution, aspect_ratio: f.aspectRatio, count: 1, raw: true,
          },
        }
      },
    },
  },
}

export function rendererFor(spec: MarketFormSpec, f?: Fields): Renderer {
  if (f && isLookbook(spec, f)) return renderers.lookbook
  return renderers[spec.imageEdit ? 'perImage' : spec.renderer ?? 'catalog']
}
