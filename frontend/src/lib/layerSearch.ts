import { layerName } from './layers'
import { opTitle } from './opNodes'
import type { BoardElement } from '@/types/board'

/** 图层面板和「跳到元素」共用的显示名：AI 节点用步骤名 */
export function layerDisplayName(el: BoardElement) {
  return layerName(el, el.kind === 'op' ? opTitle(el) : undefined)
}

/** 名字（或翻译后的名字）、编号「图N」包含关键词即命中；`#2` 命中同名元素里的第 2 个 */
export function layerMatches(query: string, el: BoardElement, name: string, translated?: string, ordinal?: number) {
  if (!query) return true
  if (ordinal != null && query === '#' + ordinal) return true
  return [name, translated, el.label].some((value) => value?.toLowerCase().includes(query))
}
