export type ReportingMember = {
  user_id: string
  manager_id?: string | null
  role: 'owner' | 'editor' | 'viewer'
}

// Only confirmed membership is passed in. Invitation provenance and project
// groups are deliberately absent from the reporting tree.
export function reportingTree<T extends ReportingMember>(members: readonly T[]) {
  const byId = new Map(members.map(m => [m.user_id, m]))
  const children = new Map<string, T[]>()
  const parents = new Map<string, T>()
  const roots: T[] = []
  for (const m of members) {
    const parent = m.manager_id && byId.get(m.manager_id)
    if (m.role === 'owner' || !parent || parent.role === 'viewer' || parent === m) {
      roots.push(m)
      continue
    }
    const list = children.get(parent.user_id) ?? []
    list.push(m)
    children.set(parent.user_id, list)
    parents.set(m.user_id, parent)
  }
  const ordered = [...roots]
  for (const m of ordered) {
    for (const child of children.get(m.user_id) ?? []) ordered.push(child)
  }
  const totals = new Map<string, number>()
  for (const m of ordered.reverse()) {
    const parent = parents.get(m.user_id)
    if (parent) totals.set(parent.user_id, (totals.get(parent.user_id) ?? 0) + 1 + (totals.get(m.user_id) ?? 0))
  }
  function reports(id: string, direct = false) {
    const result = new Set<string>()
    const queue = [id]
    for (const current of queue) {
      for (const child of children.get(current) ?? []) {
        if (child.user_id === id || result.has(child.user_id)) continue
        result.add(child.user_id)
        if (!direct) queue.push(child.user_id)
      }
    }
    return result
  }
  return { byId, children, parents, roots, totals, reports }
}
