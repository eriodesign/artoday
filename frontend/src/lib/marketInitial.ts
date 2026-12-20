import { rendererFor } from './marketRenderers'
import { isMediaPreset } from '@/lib/mediaRouting'
import { useEngineStore } from '@/stores/engine'
import { findModel } from './models'
import { marketResolutions } from './modelCaps'
import { useStudioStore } from '@/stores/studio'
import { nodeDefaults } from './creationDefaults'
import { defaults, formSpecs } from './marketKit'
import { OP_BY_TOOL } from './opNodes'

/** Shared by the form and the direct-to-canvas shortcut. Saved inputs take precedence. */
export function marketInitial(id: string) {
  const spec = formSpecs.get(id)!
  const f = defaults(spec)
  const { tool } = rendererFor(spec)
  if (tool === 'transform_image') return f
  const prefs = useStudioStore.getState().prefs
  const image = nodeDefaults(OP_BY_TOOL[tool], prefs)
  f.modelId = isMediaPreset(id) ? '' : f.modelId || image.model || ''
  if (spec.imageEdit?.mode !== 'upscale') {
    if (image.resolution && image.resolution !== 'auto') f.resolution = image.resolution
    else if (prefs.resolution === '4K') f.resolution = '4K'
  }
  const resolutions = marketResolutions(findModel(useEngineStore.getState().models, f.modelId), f.modelId)
  if (!resolutions.includes(f.resolution)) f.resolution = resolutions[0]
  f.llmModelId = nodeDefaults(OP_BY_TOOL.analyze_image, prefs).model || ''
  return f
}
