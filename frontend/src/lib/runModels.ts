import type { Modality, ModelOption } from './models'
import type { BoardElement, OpElement } from '@/types/board'
import { downstreamOpIds, needsRun, OP_BY_TOOL, upstreamOpIds, opTitle } from './opNodes'

export type RunOverrides = Map<string, Record<string, string>>
export type ModelIssue = {
  id: string
  title: string
  field: string
  label: string
  code: string
  options: ModelOption[]
}

export function plannedOps(elements: BoardElement[], ids: string[], downstream = false) {
  const byId = new Map(elements.map((el) => [el.id, el]))
  const get = (id: string) => byId.get(id)
  const targets = new Set(ids)
  if (downstream) {
    for (const id of targets) for (const child of downstreamOpIds(id, elements)) targets.add(child)
  }
  const seen = new Set<string>()
  const ops: OpElement[] = []
  const visit = (id: string) => {
    const op = get(id)
    if (op?.kind !== 'op' || seen.has(id)) return
    seen.add(id)
    for (const parent of upstreamOpIds(op, get)) {
      const step = get(parent)
      if (step?.kind === 'op' && needsRun(step, get)) visit(parent)
    }
    ops.push(op)
  }
  targets.forEach(visit)
  return ops
}

export function modelIssues(ops: OpElement[], catalog: ModelOption[], defaults: Partial<Record<Modality, string>>, compareId?: string) {
  const issues: ModelIssue[] = []
  for (const op of ops) {
    const spec = OP_BY_TOOL[op.tool]
    if (!spec || spec.free || spec.local) continue
    const fields = spec.params.filter((p) => p.type === 'model')
    if (['detail_page', 'compose_document'].includes(op.tool) && !op.args.plan) {
      const hasImages = op.inputs.some((i) => i.port === 'refs') || op.args.reference_images?.length
      fields.push({ type: 'model', key: 'text_model', label: hasImages ? '图文规划模型' : '文案规划模型', modality: hasImages ? 'vision' : 'text' })
    }
    // Check known wire counts before upstream jobs run. The server rechecks
    // after resolving batches and expanding any multi-output references.
    const manual = !op.args.market_app && !op.args.reference_roles && !op.ugcRole
    const imageRefs = op.inputs.filter(i => i.port === 'refs').length
    const videoRefs = op.inputs.filter(i => i.port === 'ref_videos').length
    for (const p of fields) {
      if (p.when && !p.when(op.args)) continue
      if (op.id === compareId && p.key === 'model') continue
      if (op.tool === 'detail_page' && p.key === 'model' && op.args.confirm_plan && !op.args.plan) continue
      const code = String(op.args[p.key] || defaults[p.modality] || '')
      if (!code || code === 'auto' || code === p.modality + '/default') continue
      const options = catalog.filter((m) => {
        if (p.modality === 'vision') return m.modality === 'vision' || (m.modality === 'text' && m.vision)
        if (m.modality !== p.modality) return false
        if (manual && m.modality === 'image' && ['generate_image', 'edit_image'].includes(op.tool)) {
          const base = op.tool === 'edit_image' ? (op.args.mode === 'inpaint' ? 2 : 1) : 0
          if (m.maxRefs > 0 && imageRefs + base > m.maxRefs) return false
        }
        if (m.modality === 'video') {
          if (manual && op.tool === 'generate_video' && (imageRefs > m.maxRefs || videoRefs > m.maxReferenceVideos)) return false
          if (m.requiresImage && !op.inputs.some((i) => i.port === 'first') && !op.args.first_frame) return false
          if (!m.endFrame && (op.inputs.some((i) => i.port === 'last') || op.args.last_frame)) return false
        }
        return true
      })
      if (!options.some((m) => m.code === code || m.id === code)) {
        issues.push({ id: op.id, title: opTitle(op), field: p.key, label: p.label, code, options })
      }
    }
  }
  return issues
}
