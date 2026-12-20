// Regenerate the server allowlist after changing OpSpec controls.
import { build } from 'esbuild'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const result = await build({
  entryPoints: ['src/lib/opNodes.ts'],
  bundle: true,
  platform: 'node',
  write: false,
  external: ['lucide-react'],
})
const module = {}
new Function('require', 'module', result.outputFiles[0].text)(createRequire(import.meta.url), module)
const schema = {}
for (const { tool, params } of module.exports.OP_SPECS) {
  const fields = {}
  for (const p of params) {
    if (['text', 'prompt', 'talent'].includes(p.type)) continue
    fields[p.key] = p.options
      ? p.options.map((o) => o.value)
      : p.type === 'number'
        ? { min: p.min, max: p.max, step: p.step ?? 1 }
        : p.type
  }
  if (Object.keys(fields).length) schema[tool] = fields
}
writeFileSync(
  '../backend/internal/handlers/node_defaults.json',
  '{\n' +
    Object.entries(schema)
      .map(([k, v]) => '  "' + k + '": ' + JSON.stringify(v))
      .join(',\n') +
    '\n}\n',
)
