// Export only the server's allowlist, never prompts, UI metadata or user input.
// Run from any directory. The snapshot is embedded in Go so the backend can ship alone.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
const destination = new URL('../../backend/internal/flowrun/market_catalog.json', import.meta.url)

export function marketContract(spec) {
  const { id, counts, assets, ratios, renderer, imageEdit, fields, placements, shotEditor, screenPrefix } = spec
  assert(!renderer || ['editor', 'prompt', 'wig', 'lookbook', 'story', 'curves', 'panorama'].includes(renderer), id + ': unknown renderer')
  assert(Array.isArray(ratios) && ratios.length && ratios.every(r => /^(auto|[1-9]\d*:[1-9]\d*)$/.test(r)), id + ': invalid ratios')
  if (Array.isArray(counts)) {
    assert(counts.length && counts.every(n => Number.isInteger(n) && n >= 1 && n <= 14), id + ': invalid counts')
    assert(spec.defaultCount == null || counts.includes(spec.defaultCount), id + ': invalid defaultCount')
  } else assert(['=原图数', '=参考图数', '=变体数+1'].includes(counts), id + ': unknown count rule')
  if (spec.planning && spec.planning !== true) {
    const { field, equals } = spec.planning
    assert(fields.some(f => f.n === field && f.o?.includes(equals)), id + ': invalid planning condition')
  }
  if (imageEdit) {
    assert(!renderer && ['edit', 'upscale', 'remove_bg', 'remove_object'].includes(imageEdit.mode), id + ': invalid edit mode')
    assert(assets.length === 1 && assets[0].required && assets[0].zone === 'primary' && counts === '=原图数', id + ': invalid per-image inputs')
  }
  const limits = {}
  for (const { zone, max } of assets) {
    assert(['primary', 'model', 'aux'].includes(zone) && !limits[zone] && Number.isInteger(max) && max > 0 && max <= 14, id + ': invalid slot ' + zone)
    limits[zone] = max
  }
  const enums = Object.create(null)
  for (const field of fields) {
    if (!field.validateOption && !(imageEdit && field.o)) continue
    const name = typeof field.validateOption === 'string' ? field.validateOption : field.n
    assert(!enums[name] && field.o?.length && field.o.includes(field.d) && new Set(field.o).size === field.o.length, id + ': invalid enum ' + name)
    enums[name] = field.o
  }
  const textFields = imageEdit && fields.filter(f => !f.o).map(f => {
    assert(f.t === 'string' && (!f.literal || f.label) && (!f.format || f.format === 'hex'), id + ': invalid text field ' + f.n)
    if (f.differentFrom) assert(fields.some(other => other.n === f.differentFrom && other !== f), id + ': unknown comparison field')
    return {
      name: f.n, required: f.required || f.widget === 'color' || undefined, differentFrom: f.differentFrom,
      hex: f.widget === 'color' || f.format === 'hex' || undefined,
      printedPrefix: f.literal ? f.label.replace('（选填）', '') + '：' : undefined,
      verifyInstruction: f.verifyInstruction,
    }
  })
  if (screenPrefix) {
    assert(shotEditor && spec.screenTypes?.length && fields.some(f => f.n === screenPrefix + 'ScreenTypePlan'), id + ': invalid screen plan')
  }
  const screens = spec.screenTypes?.map(({ label, max, limitMessage, kind }) => {
    assert(screenPrefix && label && (max == null || (Number.isInteger(max) && max > 0 && max <= 14 && limitMessage)), id + ': invalid quota')
    return { max: max ?? 14, kind }
  })
  if (placements) {
    assert(new Set(placements.map(p => p.id)).size === placements.length, id + ': duplicate placement')
    assert(placements.every(p => p.id && ratios.includes(p.ratio)), id + ': invalid placement ratio')
  }
  const options = name => fields.find(f => f.n === name)?.o
  if (spec.autoLanguageFrom) assert(options(spec.autoLanguageFrom)?.includes('amazon'), id + ': invalid language source')
  const { stageField, copyModeField } = spec
  const stages = stageField && options(stageField)
  if (stageField) assert(stages?.includes('image') && stages.every(Boolean), id + ': invalid stages')
  if (copyModeField) assert(options(copyModeField)?.includes('specified') && fields.some(f => f.n === 'specifiedCopies'), id + ': invalid copy mode')
  return {
    renderer, stageField, stages, copyModeField, editMode: imageEdit?.mode, limits, counts: Array.isArray(counts) ? counts : undefined, ratios,
    enums, textFields, verifyModel: imageEdit?.preferredModel ? true : undefined, shotEditor, screenPrefix, screens,
    lookStyles: spec.lookbook && Object.keys(spec.lookbook.styles),
    lookViews: spec.lookbook && Object.keys(spec.lookbook.views),
    wigScenes: renderer === 'wig' ? Object.keys(fields.find(field => field.n === 'scenes').labels) : undefined,
    wigStudioGazes: renderer === 'wig' ? fields.find(field => field.n === 'studioGaze').o : undefined,
    platforms: options('targetPlatform'), languages: options('outputLanguage'),
    placements: placements && Object.fromEntries(placements.map(p => [p.id, p.ratio])),
  }
}

export function catalogSnapshot() {
  const catalog = read('../src/lib/capeApps.json')
  const rows = catalog.map(({ id }) => {
    assert(/^[a-z][a-z0-9_]*$/.test(id))
    const spec = read('../src/schemas/apps/' + id + '.json')
    assert.equal(spec.id, id)
    return '  "' + id + '": ' + JSON.stringify(marketContract(spec))
  })
  assert.equal(new Set(catalog.map(a => a.id)).size, rows.length, 'duplicate app ID')
  return '{\n' + rows.join(',\n') + '\n}\n'
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const snapshot = catalogSnapshot()
  if (process.argv.includes('--check')) {
    if (readFileSync(destination, 'utf8') !== snapshot) throw new Error('Run node frontend/scripts/sync-market-catalog.mjs')
  } else writeFileSync(destination, snapshot)
}
