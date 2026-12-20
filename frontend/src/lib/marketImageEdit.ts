import type { Fields, MarketFormSpec } from './marketKit'
import { isHexColor } from './productColors'

export function editFieldIssue(spec: MarketFormSpec, fields: Fields) {
  for (const field of spec.fields) {
    const value = fields[field.n]
    const issue = (message: string) => ({ field: field.n, message, draftable: !!field.required })
    if (field.o && !field.o.includes(value)) return issue('请选择' + field.label)
    if (!field.o && (typeof value !== 'string' || Array.from(value).length > 500)) return issue('请将文字限制在 500 字以内')
    if (field.required && !value.trim()) return issue('请填写必填文字')
    if (field.differentFrom && value.trim() === fields[field.differentFrom]?.trim()) return issue('新文字不能和原文相同')
    if ((field.widget === 'color' || (field.format === 'hex' && value.trim())) && !isHexColor(value.trim())) {
      return issue('请输入六位 HEX 色值，如 #E9692C')
    }
  }
}

function editRules(spec: MarketFormSpec, fields: Fields) {
  return spec.fields.map((field) => {
    const value = String(fields[field.n] ?? '').trim()
    if (field.n === 'subject' || !value) return ''
    if (field.o) return field.guidance?.[value] ?? ''
    return (field.label || field.n).replace('（选填）', '') + '：' + (field.literal ? JSON.stringify(value) : value)
  })
}

// Only replace whole generated lines. A manually rewritten sentence is user
// content, even if it happens to contain the previous option or color.
export function updateEditInstruction(spec: MarketFormSpec, text: string, before: Fields, after: Fields) {
  return updateInstructionLines(text, editRules(spec, before), editRules(spec, after))
}

export function updateInstructionLines(text: string, previous: string[], next: string[]) {
  let result = '\n' + text + '\n'
  for (const [i, rule] of next.entries()) {
    const old = previous[i]
    if (rule === old) continue
    const exact = '\n' + old + '\n'
    if (old && result.includes(exact)) result = result.replace(exact, () => rule ? '\n' + rule + '\n' : '\n')
    else if (rule && !result.includes('\n' + rule + '\n')) result += rule + '\n'
  }
  return result.slice(1, -1)
}

export function imageEditArgs(spec: MarketFormSpec, fields: Fields) {
  const { mode, instruction } = spec.imageEdit!
  const rules = editRules(spec, fields)
  const subject = mode === 'remove_bg' ? fields.subject?.trim() : ''
  return {
    mode, raw: false, resolution: fields.resolution, model: fields.modelId || '', count: 1,
    ...(fields.aspectRatio && fields.aspectRatio !== 'auto' ? { aspect_ratio: fields.aspectRatio } : {}),
    market_app: spec.id, market_refs: ['primary'],
    market_fields: Object.fromEntries(spec.fields.map(({ n, d }) => [n, fields[n] ?? d])),
    instruction: [instruction, ...rules].filter(Boolean).join('\n'),
    ...(subject ? { subject } : {}),
  }
}
