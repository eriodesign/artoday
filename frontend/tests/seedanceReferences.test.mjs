import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()

const refLib = await server.ssrLoadModule('/src/lib/referenceLibrary.ts')
const i18n = await server.ssrLoadModule('/src/i18n/index.ts')

const SEEDANCE_DIR = path.resolve('public/references/seedance')
// The built-in Seedance catalogs are local data, not part of the repository.
const noCatalogs = !fs.existsSync(path.join(SEEDANCE_DIR, 'characters.json')) && 'Seedance reference catalogs are not installed'

const EXPECTED_COUNTS = {
  characters: 10270,
  faces: 2651,
  clothing: 2958,
  animals: 3228,
  scenes: 613,
  props: 584,
  creatures: 366,
  styles: 240,
  hair: 258,
  sfx: 127,
  voices: 367,
}

test('all 11 Seedance built-in catalogs and NOTICE.txt exist with complete valid entries', { skip: noCatalogs }, () => {
  assert.ok(fs.existsSync(path.join(SEEDANCE_DIR, 'NOTICE.txt')))
  let total = 0
  for (const [group, expectedCount] of Object.entries(EXPECTED_COUNTS)) {
    const file = path.join(SEEDANCE_DIR, `${group}.json`)
    assert.ok(fs.existsSync(file), `missing ${group}.json`)
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(rows.length, expectedCount, `${group} count mismatch`)
    total += rows.length
    const ids = new Set()
    for (const row of rows) {
      assert.equal(row.length, 8, `${group} tuple length`)
      assert.match(row[0], /^[a-zA-Z0-9_-]+$/, `${group} id format`)
      assert.ok(!ids.has(row[0]), `duplicate id ${row[0]} in ${group}`)
      ids.add(row[0])
      const url = refLib.referenceMediaUrl(group, row, { large: true })
      assert.match(url, /^https:\/\/cdn\.example\.com\/assets\/creator\/references\/seedance\/media\//, `${group}/${row[0]} resolved full URL`)
      if (!refLib.isAudioCollection(group)) {
        const thumb = refLib.referenceMediaUrl(group, row, { large: false })
        assert.match(thumb, /^https:\/\/cdn\.example\.com\/assets\/creator\/references\/seedance\/(media|thumbs)\//, `${group}/${row[0]} resolved thumb URL`)
      }
    }
  }
  assert.equal(total, 21662)
})

test('character multi-view URLs decode prefixes, append WebP thumb query, and switch views', { skip: noCatalogs }, () => {
  const rows = JSON.parse(fs.readFileSync(path.join(SEEDANCE_DIR, 'characters.json'), 'utf8'))
  const withAllViews = rows.find(r => refLib.availableCharacterViews(r).length === 4)
  assert.ok(withAllViews, 'expected character with all 4 views')
  for (const view of ['s', 'p', 'r', 'e']) {
    const thumb = refLib.referenceMediaUrl('characters', withAllViews, { large: false, view })
    const full = refLib.referenceMediaUrl('characters', withAllViews, { large: true, view })
    assert.ok(thumb.startsWith('https://cdn.example.com/assets/creator/references/seedance/thumbs/') && thumb.endsWith('.webp'), `expected R2 WebP thumb for ${view}`)
    assert.ok(full.startsWith('https://cdn.example.com/assets/creator/references/seedance/media/'), `expected R2 full original for ${view}`)
    assert.ok(refLib.referenceName('characters', withAllViews, false, view).includes(refLib.characterViews[view]))
  }
})

test('filterReferences searches across extra.en, extra.desc, and extra.prompt', { skip: noCatalogs }, () => {
  const hairRows = JSON.parse(fs.readFileSync(path.join(SEEDANCE_DIR, 'hair.json'), 'utf8'))
  assert.ok(refLib.filterReferences(hairRows, 'wispy bangs', '', '').length > 0)
  assert.ok(refLib.filterReferences(hairRows, 'Light Bangs Straight', '精选发型', '').length > 0)
  assert.ok(refLib.filterReferences(hairRows, '', '多发色参考', '金色').length === 36)

  const charRows = JSON.parse(fs.readFileSync(path.join(SEEDANCE_DIR, 'characters.json'), 'utf8'))
  assert.ok(refLib.filterReferences(charRows, '齐胸襦裙', '古代历史', '女').length > 0)
})

test('styling collections and audio/visual partitions work cleanly', () => {
  assert.ok(!refLib.visualCollections.includes('sfx'))
  assert.ok(!refLib.visualCollections.includes('voices'))
  assert.ok(refLib.visualCollections.includes('characters'))
  assert.ok(refLib.visualCollections.includes('scenes'))

  const charRow = ['sd_02', '古代历史', '盛唐牡丹仕女', '唐宋', '女', 1024, 1536, { v: { s: 's:a.jpg' } }]
  const clothRow = ['cloth_1', '中式传统', '汉服', 'hanfu', '正面', 1024, 1536, { u: 's:b.jpg' }]
  let tray = refLib.toggleLook([], 'clothing', clothRow)
  tray = refLib.toggleLook(tray, 'characters', charRow, 'p')
  assert.deepEqual(tray.map(i => [i.group, i.row[0], i.view]), [
    ['characters', 'sd_02', 'p'],
    ['clothing', 'cloth_1', undefined],
  ])
  assert.equal(refLib.tryOnForm('characters', { url: '/storage/a.jpg', name: 'a' }).values.primary.length, 1)
  assert.equal(refLib.tryOnForm('clothing', { url: '/storage/b.jpg', name: 'b' }).values.aux.length, 1)
})

test('i18n formats Seedance gallery counts and translates collection labels in all 6 locales', async () => {
  for (const locale of ['en', 'ko', 'ja', 'es', 'fr', 'de']) {
    const dict = await i18n.loadLocaleDict(locale)
    assert.notEqual(i18n.translateText('人物角色', locale, dict), '人物角色')
    assert.notEqual(i18n.translateText('音效库', locale, dict), '音效库')
    assert.notEqual(i18n.translateText('2,651 张', locale, dict), '2,651 张')
    assert.notEqual(i18n.translateText('10,270 位角色', locale, dict), '10,270 位角色')
    assert.notEqual(i18n.translateText('367 条音频', locale, dict), '367 条音频')
  }
})
