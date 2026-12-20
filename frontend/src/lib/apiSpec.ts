import type { SpecField, SpecSlot } from '@/api/openapi'
import type { Recipe } from '@/lib/recipes'
import { compileTemplateApp, templateShape } from '@/lib/templateApp'
import type { ServerGraph } from '@/lib/flowGraph'

/**
 * Build the API spec from the form. Uploads become inputs and exposed controls and text become settings.
 * Required batch uploads create one item per image. Compile here where port specs live and validate on
 * the server.
 */
export function buildAppSpec(recipe: Recipe, defaultModel?: (m: 'image' | 'video' | 'text' | 'vision') => string | undefined):
  { title: string; graph: ServerGraph; fields: SpecField[]; slots: SpecSlot[] } {
  const shape = templateShape(recipe)
  if (shape.blocked) throw new Error(shape.blocked)
  const batch = shape.slots.filter((s) => s.mode === 'batch' && !s.optional).map((s) => s.key)
  const graph = compileTemplateApp(recipe, {}, batch, defaultModel)
  const used = new Set<string>()
  const nameFor = (key: string, ref: string) => {
    const n = used.has(key) ? `${key}_${ref}` : key
    used.add(n)
    return n
  }
  const fields: SpecField[] = [
    ...shape.texts.map((t) => ({ name: nameFor(`text_${t.ref}`, t.ref), label: t.label, ref: t.ref, key: 'template', type: 'text' })),
    ...shape.fields.map((f) => ({
      name: nameFor(f.spec.key, f.ref),
      label: f.spec.label,
      ref: f.ref,
      key: f.spec.key,
      type: f.spec.type,
      ...(f.spec.type === 'select' || f.spec.type === 'segment' ? { options: (f.spec.options as Array<{ value: string | number }>).map((o) => o.value) } : {}),
    })),
  ]
  const slots: SpecSlot[] = shape.slots.map((s) => ({ key: s.key, label: s.label, kind: s.kind, mode: s.mode, required: !s.optional, max: s.max }))
  return { title: recipe.name, graph, fields, slots }
}

/** Human-readable request example. */
export function curlExample(base: string, appId: string, slots: SpecSlot[], fields: SpecField[]) {
  const inputs = Object.fromEntries(slots.filter((s) => s.required || slots.length === 1).map((s) => [s.key, s.kind === 'text'
    ? '商品卖点…'
    : s.mode === 'single' ? 'https://你的图床/商品图.jpg' : ['https://你的图床/1.jpg', 'https://你的图床/2.jpg']]))
  const f = fields.find((x) => x.options?.length)
  const body = { inputs, ...(f ? { settings: { [f.name]: f.options![0] } } : {}), webhook: 'https://你的系统/creator-callback' }
  return `curl -X POST ${base}/api/v1/apps/${appId}/runs \\
  -H "Authorization: Bearer ck_你的密钥" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body, null, 2).replace(/'/g, "'\\''")}'`
}
