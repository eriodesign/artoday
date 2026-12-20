import type { ServerGraph } from '@/lib/flowGraph'
import type { FlowValue } from '@/api/flows'
import type { Recipe } from '@/lib/recipes'
import type { TemplateShape } from '@/lib/templateApp'
import type { ParamSpec } from '@/lib/opNodes'

/**
 * Batch one product per spreadsheet row. Accept pasted Excel TSV or uploaded CSV, match headers
 * automatically and allow manual mapping. Override individual photos or groups per row and inherit the
 * form when blank.
 */

/**
 * Parse quoted CSV or TSV, including embedded commas, newlines and escaped double quotes. Tabs indicate
 * pasted spreadsheet data.
 */
export function parseTable(text: string): string[][] {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const firstLine = src.split('\n', 1)[0] ?? ''
  const sep = firstLine.includes('\t')
    ? '\t'
    : firstLine.includes(',')
      ? ','
      : firstLine.includes(';')
        ? ';'
        : firstLine.includes('；')
          ? '；'
          : ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === sep) {
      row.push(cell)
      cell = ''
    } else if (c === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ''))
}

export type BatchTarget =
  | { id: string; kind: 'slot'; label: string; slot: string; mode: 'single' | 'batch' | 'multi'; optional: boolean; max: number }
  | { id: string; kind: 'text'; label: string; ref: string }
  | { id: string; kind: 'field'; label: string; ref: string; spec: ParamSpec }

/**
 * Allow per-row overrides for batch uploads, text and exposed settings. Share the model and talent across
 * the batch.
 */
export function batchTargets(shape: TemplateShape): BatchTarget[] {
  return [
    ...shape.slots
      .filter((s) => s.kind === 'image')
      .map((s) => ({
        id: `slot:${s.key}`,
        kind: 'slot' as const,
        label: s.label,
        slot: s.key,
        mode: s.mode,
        optional: s.optional,
        max: s.mode === 'multi' ? (s.max ?? 8) : 1,
      })),
    ...shape.texts.map((t) => ({ id: `text:${t.ref}`, kind: 'text' as const, label: t.label, ref: t.ref })),
    ...shape.fields
      .filter((f) => f.spec.type !== 'model' && f.spec.type !== 'talent')
      .map((f) => ({
        id: `field:${f.ref}.${f.spec.key}`,
        kind: 'field' as const,
        label: f.spec.label,
        ref: f.ref,
        spec: f.spec,
      })),
  ]
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_（）()·:：*]/g, '')

/** Match headers exactly or by inclusion after ignoring spaces and parentheses. */
export function autoMap(headers: string[], targets: BatchTarget[]): Record<string, number> {
  const out: Record<string, number> = {}
  const used = new Set<number>()
  // Match all full headers first so short names cannot claim another field's dedicated column.
  for (const t of targets) {
    const i = headers.findIndex((h, j) => !used.has(j) && norm(h) === norm(t.label))
    if (i >= 0) {
      out[t.id] = i
      used.add(i)
    }
  }
  for (const t of targets) {
    if (t.id in out) continue
    const want = norm(t.label)
    const short = norm(t.label.replace(/[（(].*?[）)]/g, '').replace(/^SKU\s*/i, ''))
    const i = headers.findIndex(
      (h, j) =>
        !used.has(j) && norm(h) && (t.kind === 'slot' ? norm(h) === short : norm(h).includes(want) || want.includes(norm(h))),
    )
    if (i >= 0) {
      out[t.id] = i
      used.add(i)
    }
  }
  const images = targets.filter((t) => t.kind === 'slot')
  if (images.length === 1 && images[0].mode === 'batch' && !(images[0].id in out)) {
    const i = headers.findIndex((h, j) => !used.has(j) && /图|image|img|photo/i.test(h))
    if (i >= 0) out[images[0].id] = i
  }
  return out
}

/** Convert a cell to a parameter or return an error for invalid values. */
export function cellToArg(spec: ParamSpec, raw: string): { value?: any; error?: string } {
  const v = raw.trim()
  if (!v) return {}
  if (spec.type === 'select' || spec.type === 'segment') {
    const opts = spec.options as Array<{ value: string | number; label: string }>
    const hit = opts.find((o) => String(o.value) === v || o.label === v || norm(o.label) === norm(v))
    return hit ? { value: hit.value } : { error: `「${spec.label}」只能是 ${opts.map((o) => o.label || o.value).join(' / ')}` }
  }
  if (spec.type === 'number') {
    const n = Number(v)
    if (!Number.isFinite(n)) return { error: `「${spec.label}」要填数字` }
    return { value: Math.min(spec.max, Math.max(spec.min, n)) }
  }
  if (spec.type === 'toggle') return { value: /^(1|true|是|开|yes|y)$/i.test(v) }
  return { value: v }
}

export interface BatchRow {
  index: number
  /** Filename or link for each batch upload slot. */
  images: Record<string, string>
  overrides: Record<string, Record<string, any>>
  errors: string[]
}

export function buildRows(
  table: string[][],
  hasHeader: boolean,
  mapping: Record<string, number>,
  targets: BatchTarget[],
): BatchRow[] {
  const body = hasHeader ? table.slice(1) : table
  return body.map((cells, index) => {
    const row: BatchRow = { index, images: {}, overrides: {}, errors: [] }
    for (const t of targets) {
      const col = mapping[t.id]
      if (col == null || col < 0) continue
      const raw = cells[col] ?? ''
      if (t.kind === 'slot') {
        if (raw) {
          const names = imageNames(raw)
          if (names.length > t.max || !names.length) row.errors.push(`「${t.label}」每行需填 1–${t.max} 张图片`)
          row.images[t.slot] = raw
        } else if (t.mode === 'batch' && !t.optional) row.errors.push(`没有「${t.label}」`)
      } else if (t.kind === 'text') {
        if (raw) row.overrides[t.ref] = { ...row.overrides[t.ref], template: raw }
      } else {
        const r = cellToArg(t.spec, raw)
        if (r.error) row.errors.push(r.error)
        else if (r.value !== undefined) row.overrides[t.ref] = { ...row.overrides[t.ref], [t.spec.key]: r.value }
      }
    }
    return row
  })
}

export function validateBatchFields(rows: BatchRow[], shape: TemplateShape, graph: ServerGraph) {
  const nodes = new Map(graph.nodes.map((node) => [node.ref, node]))
  for (const row of rows) {
    const value = (ref: string, key: string) => row.overrides[ref]?.[key] ?? nodes.get(ref)?.args[key]
    for (const t of shape.texts) {
      if (t.required && !String(value(t.ref, 'template') ?? '').trim()) row.errors.push('请填写「' + t.label + '」')
    }
    for (const { ref, spec, required } of shape.fields) {
      const prompt = spec.key === 'prompt' && ['generate_image', 'generate_video'].includes(nodes.get(ref)?.tool ?? '')
      if ((required || prompt || spec.type === 'talent') && !String(value(ref, spec.key) ?? '').trim())
        row.errors.push('请填写「' + spec.label + '」')
    }
  }
}

/** Download a CSV template with form field headers and a BOM for Excel. */
export function templateCsv(recipe: Recipe, targets: BatchTarget[]) {
  const head = targets.map((t) => t.label)
  const sample = targets.map((t) => (t.kind !== 'slot' ? '' : t.mode === 'multi' ? '正面.jpg | 侧面.jpg' : '商品1.jpg'))
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const csv = '﻿' + [head, sample].map((r) => r.map(esc).join(',')).join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  a.download = `${recipe.name}-批量模板.csv`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** Match files by basename without case sensitivity. */
export function matchFile(files: File[], name: string): File | undefined {
  const base = name.split(/[\\/]/).pop()!.toLowerCase()
  return (
    files.find((f) => f.name.toLowerCase() === base) ??
    files.find((f) => f.name.toLowerCase().replace(/\.[a-z0-9]+$/, '') === base.replace(/\.[a-z0-9]+$/, ''))
  )
}

export const chunk = <T>(list: T[], n: number) =>
  Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n))

export function imageNames(cell: string) {
  return cell
    .split(/[|\n]/)
    .map((v) => v.trim())
    .filter(Boolean)
}

export function mergeBatchFiles(current: File[], added: File[]) {
  const files = new Map(current.map((file) => [file.name.toLowerCase(), file]))
  for (const file of added) files.set(file.name.toLowerCase(), file)
  return [...files.values()]
}

/** Require a primary image per row. Blank references inherit the entire reference group. */
export function rowSlots(shape: TemplateShape, mapping: Record<string, number>, rows: BatchRow[], shared: string[]) {
  const keys: string[] = []
  for (const slot of shape.slots) {
    if (slot.kind !== 'image' || !(mapping['slot:' + slot.key] >= 0)) continue
    if (slot.optional && !shared.includes(slot.key) && rows.every((r) => !r.images[slot.key])) continue
    keys.push(slot.key)
    if (slot.mode !== 'batch' && shared.includes(slot.key)) continue
    for (const row of rows) {
      if (!row.images[slot.key] && (slot.optional || slot.mode !== 'batch'))
        row.errors.push('请补充「' + slot.label + '」或取消该列')
    }
  }
  return keys
}

// Expand each batch in selection order without mixing references across rows. Only multi-image inputs need extra grouping.
export function batchBindings(
  graph: ServerGraph,
  rows: BatchRow[],
  defaults: Record<string, FlowValue[]>,
  imported: Map<string, FlowValue>,
) {
  const bindings = { ...defaults }
  const slots = graph.slots.map((slot) => {
    const key = slot.key
    if (!graph.fanout?.includes(key)) return slot
    const groups = rows.map((row) => {
      if (!row.images[key]) {
        if (!defaults[key]?.length) throw new Error('第 ' + (row.index + 1) + ' 行缺少「' + (slot.label || key) + '」')
        return defaults[key]
      }
      return imageNames(row.images[key]).map((name): FlowValue => {
        if (name.startsWith('/storage/')) return { kind: 'image', url: name }
        const value = imported.get(name)
        if (!value?.url) throw new Error('图片导入失败：' + name)
        return value
      })
    })
    bindings[key] = groups.flat()
    const sizes = groups.map((group) => group.length)
    return sizes.some((n) => n > 1) ? { ...slot, group_sizes: sizes } : slot
  })
  return { graph: { ...graph, slots }, bindings }
}

/** Compare effective inherited values so independent rows remain stable when the master form changes. */
export function batchSignature(
  row: BatchRow,
  graph: ServerGraph,
  defaults: Record<string, FlowValue[]>,
  files: File[],
  digests?: Map<File, string>,
) {
  const slots = graph.slots.map(({ key }) => {
    const cell = row.images[key]
    if (!cell) return [key, defaults[key] ?? []]
    const images = imageNames(cell).map((name) => {
      const local = /^https?:|^\/storage\//i.test(name) ? undefined : matchFile(files, name)
      return local && digests?.has(local) ? [name, digests.get(local)] : [name, local?.size, local?.lastModified]
    })
    return images.length === 1 ? [key, ...images[0]] : [key, images]
  })
  const nodes = graph.nodes.map((n) => ({ ...n, args: { ...n.args, ...row.overrides[n.ref] } }))
  return JSON.stringify([slots, nodes, graph.outputs])
}

export function matchBaseline(previous: string[], current: string[]) {
  const remaining = new Map<string, number>()
  for (const id of previous) remaining.set(id, (remaining.get(id) ?? 0) + 1)
  return current.map((id) => {
    const n = remaining.get(id) ?? 0
    if (!n) return false
    remaining.set(id, n - 1)
    return true
  })
}

export async function hashRow(payload: string | ArrayBuffer) {
  const bytes = typeof payload === 'string' ? new TextEncoder().encode(payload) : payload
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('')
}
