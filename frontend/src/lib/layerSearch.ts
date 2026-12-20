import { layerName } from './layers'
import { opTitle } from './opNodes'
import type { BoardElement } from '@/types/board'

/** Share display names between Layers and element search. Use step names for AI nodes. */
export function layerDisplayName(el: BoardElement) {
  return layerName(el, el.kind === 'op' ? opTitle(el) : undefined)
}

/**
 * Match translated names, original names or image numbers. A suffix such as #2 selects the second
 * duplicate.
 */
export function layerMatches(query: string, el: BoardElement, name: string, translated?: string, ordinal?: number) {
  if (!query) return true
  if (ordinal != null && query === '#' + ordinal) return true
  return [name, translated, el.label].some((value) => value?.toLowerCase().includes(query))
}
