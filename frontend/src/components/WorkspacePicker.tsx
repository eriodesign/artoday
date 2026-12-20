import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Building2, Check, ChevronDown, ChevronRight, Layers, Plus, Search, Settings, UserRound, UsersRound, X } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useT } from '@/stores/locale'
import { useAuthStore } from '@/stores/auth'
import { switchWorkspace, useWorkspace, useWorkspaceDirectory, type Workspace } from '@/stores/workspacePrefs'
import { companyDirectory, displaySpace, workspaceDestination, workspaceTree } from '@/lib/workspaceTree'
import '@/styles/workspaceDesk.css'

export function WorkspacePicker({ desk = false }: { desk?: boolean }) {
  const user = useAuthStore(s => s.user)
  const active = useWorkspace()
  const { list: directory } = useWorkspaceDirectory()
  const list = companyDirectory(directory)
  const [open, toggle] = useState(false)
  const [query, search] = useState('')
  const [company, choose] = useState('')
  const [expanded, expand] = useState<Set<string>>(new Set())
  const navigate = useNavigate()
  const location = useLocation()
  const companies = workspaceTree(list, query, user?.id)
  const current = companies.find(c => c.id === company) || companies[0]
  const multi = new Set(list.map(s => s.enterprise_id)).size > 1
  const searching = !!query.trim()
  const t = useT()
  // Translate the built-in label only. Custom workspace names are user content.
  const spaceName = (s: Workspace) => !s.id && s.name === '个人工作空间' ? t('个人工作空间') : displaySpace(s)
  const label = [active.enterprise_name, spaceName(active)].filter(Boolean).join(' / ')
  const row = (space: Workspace) => {
    const here = (space.id || '') === (active.id || '')
    const Icon = space.common ? Building2 : space.group_space ? UsersRound : space.member_home ? UserRound : Layers
    return <button className="ws-option" aria-current={here || undefined} title={space.common ? '本企业全体成员可见的工作空间' : spaceName(space)} onClick={() => {
      toggle(false)
      if (!user || here) return
      switchWorkspace(navigate, user.id, space, '已切换工作空间', space.collaboration ? workspaceDestination(location.pathname, location.search) : '/')
    }}>
      <Icon size={15} /><span data-i18n-skip>{spaceName(space)}</span>
      {space.common && <small>全公司可见</small>}
      {space.owner_id === user?.id && space.member_home && <small>我的</small>}
      {here && <Check size={16} aria-label="当前" />}
    </button>
  }
  return <Popover open={open} onOpenChange={value => {
    toggle(value)
    if (value) {
      choose(active.enterprise_id || '')
      search('')
      expand(new Set([active.parent_space_id, active.group_space && active.id].filter(Boolean) as string[]))
    }
  }}>
    <PopoverTrigger className={desk ? 'desk-trail' : 'workspace-picker'} title={label} aria-label={label + ' · ' + t('切换工作空间')}>
      <Layers size={desk ? 14 : 16} />
      {desk && active.enterprise_name && <><span data-i18n-skip>{active.enterprise_name}</span><ChevronRight size={12} /></>}
      <span data-i18n-skip>{desk ? spaceName(active) : label}</span><ChevronDown size={14} />
    </PopoverTrigger>
    <PopoverContent align="start" collisionPadding={10} sideOffset={10} className={'ws-panel' + (multi ? ' ws-multi' : '')} aria-label="切换工作空间">
      {(multi || list.length > 3) && <div className="ws-search">
        <Search size={16} /><input type="search" placeholder="搜索企业、团队或工作空间" aria-label="搜索工作空间"
          value={query} onChange={e => search(e.target.value)} />
        {query && <button aria-label="清除搜索" onClick={() => search('')}><X size={15} /></button>}
      </div>}
      <div className="ws-columns">
        {multi && !searching && <div className="ws-companies" role="group" aria-label="选择企业">
          {companies.map(c => <button key={c.id} aria-pressed={c.id === current?.id} onClick={() => choose(c.id)}>
            <Building2 size={15} /><span data-i18n-skip>{c.name}</span><ChevronRight size={14} />
          </button>)}
        </div>}
        <div className="ws-tree" key={current?.id}>
          {!current ? <p>没有匹配的工作空间</p> : (searching ? companies : [current]).map(c =>
            <section key={c.id} aria-label={c.name}>
              {(c.id || multi) && <div className="ws-caption" data-i18n-skip>{c.name}</div>}
              {c.branches.map(({ space, children }) => {
                const id = space.id || ''
                const show = searching || expanded.has(id)
                return <div key={id}>
                  <div className="ws-line">
                    {row(space)}
                    {!!children.length && !searching && <button className="ws-expand" aria-expanded={show} aria-label={(show ? '收起' : '展开') + space.name + '的成员空间'}
                      onClick={() => expand(prev => {
                        const next = new Set(prev)
                        if (show) next.delete(id)
                        else next.add(id)
                        return next
                      })}>
                      {children.length}<ChevronRight size={14} />
                    </button>}
                  </div>
                  {show && !!children.length && <div className="ws-children">{children.map(child => <div key={child.id}>{row(child)}</div>)}</div>}
                </div>
              })}
            </section>)}
        </div>
      </div>
      <footer>
        <Link onClick={() => toggle(false)} to="/settings/workspace"><Settings size={15} />空间设置</Link>
        {user?.enterprise_id && <Link onClick={() => toggle(false)} to="/settings/workspace?create=1"><Plus size={15} />新建工作空间</Link>}
      </footer>
    </PopoverContent>
  </Popover>
}
