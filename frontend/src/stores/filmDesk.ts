import { useBoardStore } from './board'
import { currentLocale } from './locale'
import { createFilm, filmReferences } from '@/lib/film'
import { newEpisode, type Episode } from '@/lib/episode'
import { effectiveLocked, frameOwnerMap } from '@/lib/layers'
import type { FilmElement } from '@/types/board'

const board = useBoardStore.getState
type State = ReturnType<typeof board>
export const findFilm = (s: State) => s.elements.find((el): el is FilmElement => el.kind === 'film' && el.id === s.filmId)
const key = (s: State) => 'film:open:' + (s.draftScope || s.projectId)

export function openFilm(initial?: Episode, id?: string, restore = false) {
  const st = board()
  if (!st.projectId || st.loading || st.teamRole === 'viewer') return
  const films = st.elements.filter((el): el is FilmElement => el.kind === 'film')
  let film = id ? films.find(e => e.id === id) : findFilm(st) || films.find(e => st.selectedIds.includes(e.id)) || films[0]
  if (id && !film) return
  if (!film || initial) {
    film = createFilm(st.newId(), initial ?? newEpisode(currentLocale()), st.elements, st.viewCenter)
    st.addElements([film])
    st.saveSoon()
  }
  if (effectiveLocked(film, frameOwnerMap(st.elements))) return
  useBoardStore.setState({ filmId: film.id })
  try { localStorage.setItem(key(st), film.id) } catch { /* optional view preference */ }
  if (!restore) {
    st.setSelection([film.id])
    st.focus([film.id, ...filmReferences(film.plan)])
  }
}

export function restoreFilm() {
  const st = board()
  try {
    const id = localStorage.getItem(key(st))
    if (id) openFilm(undefined, id, true)
  } catch { /* storage disabled */ }
}

export function closeFilm() {
  const st = board()
  try { localStorage.removeItem(key(st)) } catch { /* storage disabled */ }
  useBoardStore.setState({ filmId: undefined })
  if (st.dirty) {
    st.backup()
    st.saveSoon()
  }
}

// Coalesce consecutive keystrokes. Never replace a newer plan from an async callback.
let previous: { id: string; at: number; plan: Episode; past: State['past'] } | undefined
export function writePlan(id: string, before: Episode, updates: Partial<Episode>, sync = false) {
  const st = board()
  const film = st.get(id)
  if (film?.kind !== 'film' || (film.plan !== before && !film.chapters?.includes(before)) || st.loading || !st.projectId || st.teamRole === 'viewer'
    || effectiveLocked(film, frameOwnerMap(st.elements))) return
  const plan = { ...before, ...updates }
  const at = Date.now()
  const group = previous?.id === id && previous.plan === before && previous.past === st.past && at - previous.at < 650
  const change = film.plan === before ? { plan } : { chapters: film.chapters!.map(e => e === before ? plan : e) }
  st.updateElement(id, change, { history: !group && !sync })
  previous = sync ? undefined : { id, at, plan, past: board().past }
  st.saveSoon()
}
