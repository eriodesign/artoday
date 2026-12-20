import type { BoardElement, ImageElement, VideoElement } from '@/types/board'

type Media = ImageElement | VideoElement
type RecordPart = { elementIds: string[]; savedMedia?: Media[] }

// Local signatures can change. Query parameters on external URLs may distinguish assets.
export function mediaKey(url: string) {
  return url.startsWith('/storage/') ? url.split(/[?#]/)[0] : url
}

// Every chat card locates its results on each board change. Index ids once per board version.
const idIndex = new WeakMap<BoardElement[], Map<string, BoardElement>>()
function byId(elements: BoardElement[], id: string) {
  let index = idIndex.get(elements)
  if (!index) {
    index = new Map(elements.map((el) => [el.id, el]))
    idIndex.set(elements, index)
  }
  return index.get(id)
}

export function locateResults(part: RecordPart, elements: BoardElement[]) {
  const saved = new Map(part.savedMedia?.map((el) => [el.id, el]))
  const located = new Map<string, BoardElement>()
  const used = new Set<string>()
  const ids = [...new Set(part.elementIds)]
  const matches = (el: BoardElement, original: Media) =>
    (el.kind === 'image' || el.kind === 'video') && el.kind === original.kind && mediaKey(el.url) === mediaKey(original.url)

  // Match the original index first, then search for the same file at other indices to avoid counting one image twice.
  for (const id of ids) {
    const el = byId(elements, id)
    const original = saved.get(id)
    if (el && (!original || matches(el, original))) {
      located.set(id, el)
      used.add(el.id)
    }
  }
  for (const id of ids) {
    const original = saved.get(id)
    if (!original || located.has(id)) continue
    const copy = elements.find((el) => !used.has(el.id) && matches(el, original))
    if (copy) {
      located.set(id, copy)
      used.add(copy.id)
    }
  }
  const missing = ids.filter((id) => !located.has(id))
  return {
    live: ids.flatMap((id) => located.get(id) ?? []),
    missing,
    removed: missing.flatMap((id) => saved.get(id) ?? []),
  }
}
