import type { Workspace } from '@/stores/workspacePrefs'

export const deskViews = ['works', 'campaigns', 'canvas', 'apps', 'history', 'reviews', 'library'] as const
export type DeskView = typeof deskViews[number]
export const deskView = (value: string | null): DeskView => deskViews.find(v => v === value) ?? 'works'

export function workspaceDestination(path: string, query: string) {
  // Space-bound IDs, filters, search and open inspectors never cross companies.
  if (path === '/workspace') {
    const view = deskView(new URLSearchParams(query).get('view'))
    if (view === 'library') {
      const kind = new URLSearchParams(query).get('kind')
      return path + '?view=library' + (kind === 'talents' || kind === 'prompts' ? '&kind=' + kind : '')
    }
    return view === 'works' ? path : path + '?view=' + view
  }
  if (path === '/reviews') return '/workspace?view=reviews'
  if (path === '/tasks') return '/workspace?view=history'
  if (path === '/projects' || path === '/team/overview') return path
  return '/workspace'
}

export const displaySpace = (s: Workspace) => s.common ? '全员共享' : s.name
export const companyDirectory = (list: Workspace[]) => list.some(s => s.enterprise_id)
  ? list.filter(s => s.enterprise_id) : list

export type Branch = { space: Workspace; children: Workspace[] }
export function workspaceTree(list: Workspace[], search: string, uid?: string) {
  const companies = new Map<string, Workspace[]>()
  for (const space of list) {
    const id = space.enterprise_id || ''
    if (!companies.has(id)) companies.set(id, [])
    companies.get(id)!.push(space)
  }
  const query = search.trim().toLocaleLowerCase()
  return Array.from(companies, ([id, spaces]) => {
    const name = spaces[0].enterprise_name || (id ? '企业' : '其他空间')
    const match = (space: Workspace) => [name, space.name, displaySpace(space)].some(v => v.toLocaleLowerCase().includes(query))
    const teams = new Map<string, Branch>()
    for (const space of spaces) if (space.group_space && space.id) teams.set(space.id, { space, children: [] })
    const roots: Branch[] = []
    for (const space of spaces) {
      const parent = space.member_home && space.parent_space_id && teams.get(space.parent_space_id)
      if (parent) {
        if (match(space) || match(parent.space)) parent.children.push(space)
      } else if (!space.group_space && match(space)) roots.push({ space, children: [] })
    }
    const rank = (s: Workspace) => s.common ? 0 : s.member_home && s.owner_id === uid ? 1 : s.group_space ? 2 : s.member_home ? 3 : 4
    const branches = [...roots, ...Array.from(teams.values()).filter(b => match(b.space) || b.children.length)]
      .sort((a, b) => rank(a.space) - rank(b.space) || a.space.name.localeCompare(b.space.name, 'zh'))
    return { id, name, branches }
  }).filter(c => c.branches.length)
}
