import type { BoardElement, FilmElement } from '@/types/board'
import type { Episode } from './episode'
import { placeRow } from './boardLayout'

export function filmReferences(plan: Episode) {
  return [...new Set([...plan.cast, ...plan.sets, ...(plan.props ?? [])]
    .flatMap(r => [r.image, r.portrait, r.fullBody, ...Object.values(r.views ?? {})]).filter((id): id is string => !!id))]
}

export function createFilm(id: string, plan: Episode, elements: BoardElement[], origin?: { x: number; y: number }): FilmElement {
  const size = { w: 340, h: 196 }
  const [position] = placeRow(elements, [size], { origin })
  return { id, kind: 'film', plan, ...size, ...position, createdAt: Date.now() }
}
