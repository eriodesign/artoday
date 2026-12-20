import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const {
  autoMap,
  batchTargets,
  buildRows,
  parseTable,
  rowSlots,
  batchBindings,
  validateBatchFields,
  hashRow,
  mergeBatchFiles,
  batchSignature,
} = await server.ssrLoadModule('/src/lib/tableBatch.ts')
const shape = {
  slots: [
    { key: 'item', label: '商品图', kind: 'image', mode: 'batch' },
    { key: 'model', label: '模特图', kind: 'image', mode: 'single' },
    { key: 'set', label: '参考组', kind: 'image', mode: 'multi' },
  ],
  texts: [{ ref: 'caption', label: '标题' }],
  fields: [],
}
const targets = batchTargets(shape)
const data = parseTable('商品图,模特图,标题\na.jpg,,"a,b"\nb.jpg,m.jpg,b')
const mapping = autoMap(data[0], targets)
test('pairs by row and inherits blank single-image cells', () => {
  const rows = buildRows(data, true, mapping, targets)
  assert.deepEqual(rowSlots(shape, mapping, rows, ['model']), ['item', 'model'])
  assert.equal(rows[0].overrides.caption.template, 'a,b')
  assert.deepEqual(rows[0].errors, [])
  assert.equal(rows[1].images.model, 'm.jpg')
  assert.equal(targets.length, 4)
})
test('missing defaults block affected rows and unrelated images never auto-bind', () => {
  const rows = buildRows(data, true, mapping, targets)
  rowSlots(shape, mapping, rows, [])
  assert.equal(rows[0].errors.length, 1)
  assert.deepEqual(rows[1].errors, [])
  assert.deepEqual(autoMap(['模特图'], targets), { 'slot:model': 0 })
  assert.deepEqual(autoMap(['尺码图'], targets), {})
})

test('only inherited rows are affected by a changed master image', async () => {
  const { batchSignature } = await server.ssrLoadModule('/src/lib/tableBatch.ts')
  const rows = buildRows(data, true, mapping, targets)
  const graph = { slots: shape.slots, nodes: [{ ref: 'caption', args: {} }] }
  const key = (i, url) => batchSignature(rows[i], graph, { model: [{ url }] }, [])
  assert.notEqual(key(0, 'before'), key(0, 'after'))
  assert.equal(key(1, 'before'), key(1, 'after'))
})

test('SKU aliases bind references by row, retaining all images of an inherited group', () => {
  const sku = {
    ...shape,
    slots: [
      { key: 'master', label: '母版（参考版式）', kind: 'image', mode: 'multi', max: 8 },
      { key: 'item', label: 'SKU 商品图', kind: 'image', mode: 'batch' },
    ],
  }
  const columns = batchTargets(sku)
  const csv = parseTable('商品图;母版;标题\n/storage/a.jpg;;白\n/storage/b.jpg;a.png | b.png;蓝\n/storage/c.jpg;single.png;橙')
  const map = autoMap(csv[0], columns)
  assert.equal(map['slot:master'], 1)
  assert.equal(map['slot:item'], 0)
  const rows = buildRows(csv, true, map, columns)
  const graph = { slots: sku.slots, nodes: [], fanout: rowSlots(sku, map, rows, ['master']) }
  const images = (urls) => urls.map((url) => ({ kind: 'image', url }))
  const defaults = { master: images(['white-1', 'white-2']) }
  const files = new Map(images(['a.png', 'b.png', 'single.png']).map((v) => [v.url, v]))
  const batch = batchBindings(graph, rows, defaults, files)
  assert.deepEqual(batch.bindings.master, images(['white-1', 'white-2', 'a.png', 'b.png', 'single.png']))
  assert.deepEqual(batch.graph.slots[0].group_sizes, [2, 2, 1])
  assert.equal(graph.slots[0].group_sizes, undefined)
  const single = batchBindings(graph, [rows[2]], defaults, files)
  assert.equal(single.graph.slots[0].group_sizes, undefined)
  assert.deepEqual(single.bindings.item, images(['/storage/c.jpg']))
  assert.throws(() => batchBindings(graph, [rows[1]], defaults, new Map()), /图片导入失败/)
  const changed = { master: images(['new']) }
  assert.notEqual(batchSignature(rows[0], graph, defaults, []), batchSignature(rows[0], graph, changed, []))
  assert.equal(batchSignature(rows[1], graph, defaults, []), batchSignature(rows[1], graph, changed, []))
})

test('invalid group sizes and missing required caption affect only their own rows', () => {
  const table = parseTable(
    '商品图,参考组,标题\na.jpg,b.jpg,\nb.jpg,x|y,有标题\nc.jpg,1|2|3|4|5|6|7|8|9,超量\nd.jpg|e.jpg,1,多张主图',
  )
  const rows = buildRows(table, true, autoMap(table[0], targets), targets)
  validateBatchFields(
    rows,
    { ...shape, texts: [{ ...shape.texts[0], required: true }] },
    { nodes: [{ ref: 'caption', args: {} }] },
  )
  assert.deepEqual(
    rows.map((r) => r.errors.length),
    [1, 0, 1, 1],
  )
})

test('a replacement file with the same name, size and timestamp changes the comparison', async () => {
  const file = (content) => new File([content], 'same.png', { lastModified: 1 })
  const first = file('a')
  const second = file('b')
  const row = { images: { item: 'same.png' }, overrides: {} }
  const signature = async (f) =>
    batchSignature(row, { slots: [{ key: 'item' }], nodes: [] }, {}, [f], new Map([[f, await hashRow(await f.arrayBuffer())]]))
  assert.notEqual(await signature(first), await signature(second))
  assert.deepEqual(mergeBatchFiles([first], [second]), [second])
})
