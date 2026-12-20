import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { libraryKind, fileExtension, canPickAsset, uploadKind, acceptsLibraryFile, matchesLibraryFilter } = await server.ssrLoadModule('/src/lib/libraryMedia.ts')
const refs = await server.ssrLoadModule('/src/lib/referenceLibrary.ts')

test('typed assets, signed URLs and older sound effects use the correct preview', () => {
  const audio = { type: 'image', url: '/sounds/theme.MP3?signature=123', name: 'Theme' }
  assert.equal(libraryKind(audio), 'audio')
  assert.equal(fileExtension(audio), 'MP3')
  assert.equal(libraryKind({ ...audio, url: '/storage/id', name: '声音.M4A' }), 'audio')
  assert.equal(libraryKind({ type: 'other', name: 'book', url: '/1.pdf#page=2' }), 'pdf')
  assert.equal(libraryKind({ type: 'other', name: 'book', url: '/1', mime_type: 'application/pdf; version=1.5' }), 'pdf')
  assert.equal(libraryKind({ type: 'other', name: 'Notes', url: '/1.txt' }), 'file')
  assert.equal(uploadKind({ type: 'audio/mp4', name: 'sound.mp4' }), 'audio')
  assert.equal(uploadKind({ type: '', name: 'sound.flac' }), 'audio')
})

test('the image picker rejects videos and the canvas accepts only images and videos', () => {
  for (const type of ['image', 'audio', 'pdf', 'video', 'other']) {
    const file = { type, name: 'test', url: '/1' }
    assert.equal(canPickAsset(file), type === 'image')
    assert.equal(canPickAsset(file, true), type === 'image' || type === 'video')
  }
  assert.equal(canPickAsset({ type: 'image', url: '/track.mp3', name: 'test' }, true), false)
})

test('navigation preserves each source once and partitions the original clothing catalog', { skip: !existsSync('public/references/seedance/clothing.json') && 'reference catalogs are not installed' }, () => {
  const groups = refs.referenceFamilies.flatMap(f => f.groups)
  assert.deepEqual(groups.sort(), Object.keys(refs.collections).sort())
  const rows = JSON.parse(readFileSync('public/references/seedance/clothing.json', 'utf8'))
  const street = rows.filter(r => refs.inClothingStyle(r, true))
  const thematic = rows.filter(r => refs.inClothingStyle(r, false))
  assert.ok(street.length && thematic.length)
  assert.equal(street.length + thematic.length, rows.length)
  assert.ok(street.every(r => r[1] === '街头潮流'))
  assert.ok(thematic.every(r => r[1] !== '街头潮流'))
})

test('inspiration tags preserve lookup keys, style aliases and searchable attributes', () => {
  const row = ['id1', '春季', '春季 外套', '针织 外套', '', 1, 1]
  const tags = refs.buildReferenceTags('anime', 'id1', row).split(' ')
  assert.deepEqual(tags, ['id1', '服装', '二次元', '动漫', '春季', '外套', '针织'])
  assert.deepEqual(refs.filterReferences([row], '服装 二次元 针织', '春季', '', 'anime'), [row])
  assert.deepEqual(refs.filterReferences([row], '动漫', '夏季', '', 'anime'), [])
  assert.equal(refs.matchesReference({ name: 'renamed', tags: tags.join(' ') }, 'id1.webp'), true)
})

test('Other includes TXT and ZIP, excludes PDF and never places files as images', () => {
  for (const suffix of ['txt', 'ZIP']) {
    const file = { url: '/files/book.' + suffix + '?key=1', name: 'book.' + suffix, type: 'image' }
    assert.equal(acceptsLibraryFile({ name: file.name, type: '' }), true)
    assert.equal(matchesLibraryFilter(file, 'other'), true)
    assert.equal(canPickAsset(file, true), false)
  }
  const pdf = { url: '/files/book.pdf', name: 'book', type: 'other' }
  assert.equal(matchesLibraryFilter(pdf, 'other'), false)
  assert.equal(matchesLibraryFilter(pdf, 'pdf'), true)
  assert.equal(matchesLibraryFilter(pdf, 'all'), true)
})

test('combined results retain distinct sources for repeated IDs across catalogs', () => {
  const a = ['same', '春季', '外套', '针织', '', 10, 20]
  const b = [...a]
  const c = ['third', '春季', '背心', '针织', '', 10, 20]
  const { rows, source } = refs.blendReferences(['real', 'anime'], [[a, c], [b]])
  assert.deepEqual(rows.map(row => source.get(row)), ['real', 'anime', 'real'])
  assert.equal(rows.length, 3)
  assert.notEqual(refs.referenceMediaUrl(source.get(a), a), refs.referenceMediaUrl(source.get(b), b))
})
