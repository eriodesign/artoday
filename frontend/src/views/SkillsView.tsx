import { useT } from '@/stores/locale'
import { DraftInput } from '@/components/ui/DraftField'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useAuthStore } from '@/stores/auth'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { TrailTitle } from '@/components/market/Trail'
import type { Project } from '@/types/project'
import { useEffect, useMemo, useState } from 'react'
import { BookOpen, Copy, Download, Eye, FileCode2, Pencil, Pin, ArrowUpRight, Plus, Trash2 } from 'lucide-react'
import { useConfirm } from '@/components/ui/confirm'
import { downloadSkillMarkdown, SkillEditorDialog } from '@/components/skills/SkillEditorDialog'
import { exportSkill, type Skill, type SkillScope } from '@/api/skills'
import * as projectsApi from '@/api/projects'
import { categoryLabel, useSkillsStore } from '@/stores/skills'
import { useStudioStore } from '@/stores/studio'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'

type ViewTab = 'all' | 'system' | 'user' | 'admin'

const TRIGGER_BADGE: Record<string, { label: string; tone: 'default' | 'live' | 'panel' }> = {
  auto: { label: '自动匹配', tone: 'default' },
  always: { label: '始终生效', tone: 'live' },
  manual: { label: '手动调用', tone: 'panel' },
}

export default function SkillsView({ management = false }: { management?: boolean }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const translate = useT()
  const items = useSkillsStore((s) => s.items)
  const categories = useSkillsStore((s) => s.categories)
  const isAdmin = useSkillsStore((s) => s.isAdmin)
  const loaded = useSkillsStore((s) => s.loaded)
  const loading = useSkillsStore((s) => s.loading)
  const load = useSkillsStore((s) => s.load)
  const toggleEnabled = useSkillsStore((s) => s.toggleEnabled)
  const togglePinned = useSkillsStore((s) => s.togglePinned)
  const saveSkill = useSkillsStore((s) => s.saveSkill)
  const removeSkill = useSkillsStore((s) => s.removeSkill)
  const fork = useSkillsStore((s) => s.fork)
  const queueLaunch = useStudioStore((s) => s.queueLaunch)

  const [tab, setTab] = useState<ViewTab>(() => {
    if (management || params.get('tab') === 'admin' && useAuthStore.getState().user?.is_admin) return 'admin'
    const scope = params.get('tab')
    return scope === 'system' || scope === 'user' ? scope : 'all'
  })
  const [cat, setCat] = useState(() => params.get('category') || 'all')
  const [q, setQ] = useState('')
  const [launchingId, setLaunchingId] = useState<string | null>(null)
  const [editor, setEditor] = useState<{
    open: boolean
    skill: Skill | null
    scope: SkillScope
    initialTab: 'form' | 'import'
    readOnly: boolean
  }>({ open: false, skill: null, scope: 'user', initialTab: 'form', readOnly: false })
  const [ask, confirmDialog] = useConfirm()

  useEffect(() => {
    void load(false, true)
  }, [load])

  const counts = useMemo(() => {
    const sys = items.filter((x) => x.scope === 'system' && x.global_enabled).length
    const sysAll = items.filter((x) => x.scope === 'system').length
    const usr = items.filter((x) => x.scope === 'user').length
    const active = items.filter((x) => x.enabled && x.global_enabled).length
    return { sys, sysAll, usr, active }
  }, [items])

  const category = categories.some(c => c.key === cat) ? cat : 'all'
  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    return items.filter((sk) => {
      if (tab === 'admin') {
        if (sk.scope !== 'system') return false
      } else if (tab === 'system') {
        if (sk.scope !== 'system' || !sk.global_enabled) return false
      } else if (tab === 'user') {
        if (sk.scope !== 'user') return false
      } else {
        // 'all' view hides globally disabled system skills unless admin switches to 'admin'
        if (sk.scope === 'system' && !sk.global_enabled) return false
      }
      if (category !== 'all' && sk.category !== category) return false
      if (!kw) return true
      return (
        sk.name.toLowerCase().includes(kw) || (sk.scope === 'system' && [sk.name, sk.description, ...sk.triggers].some(text => translate(text).toLowerCase().includes(kw))) ||
        sk.slug.toLowerCase().includes(kw) ||
        sk.description.toLowerCase().includes(kw) ||
        sk.triggers.some((t) => t.toLowerCase().includes(kw))
      )
    })
  }, [items, tab, category, q, translate])

  const openCreate = (scope: SkillScope, initialTab: 'form' | 'import' = 'form') => {
    setEditor({ open: true, skill: null, scope, initialTab, readOnly: false })
  }

  const openInspectOrEdit = (sk: Skill, forceEdit = false) => {
    const readOnly = !forceEdit && !(sk.scope === 'user' || (sk.scope === 'system' && isAdmin && tab === 'admin'))
    setEditor({ open: true, skill: sk, scope: sk.scope, initialTab: 'form', readOnly })
  }

  const handleToggleEnabled = async (sk: Skill) => {
    try {
      // The admin maintenance view toggles global publication. Other views change only the current account's preference.
      if (tab === 'admin' && sk.scope === 'system' && isAdmin) {
        const updated = await saveSkill('system', sk.id, {
          slug: sk.slug,
          name: sk.name,
          description: sk.description,
          category: sk.category,
          instructions: sk.instructions,
          trigger_mode: sk.trigger_mode,
          triggers: sk.triggers,
          examples: sk.examples,
          config: sk.config,
          enabled: !sk.global_enabled,
          sort_order: sk.sort_order,
        })
        toast.success(updated.global_enabled ? `已全平台发布「${updated.name}」` : `已全平台下线「${updated.name}」`)
        return
      }
      const updated = await toggleEnabled(sk)
      toast.success(updated.enabled ? `已为当前账号启用「${updated.name}」` : `已为当前账号停用「${updated.name}」`)
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '操作失败')
    }
  }

  const handleTogglePin = async (sk: Skill) => {
    try {
      const updated = await togglePinned(sk)
      toast.success(updated.pinned ? `已置顶「${updated.name}」` : `已取消置顶`)
    } catch {
      toast.error('操作失败')
    }
  }

  const handleFork = async (sk: Skill) => {
    try {
      const created = await fork(sk.id)
      toast.success(`已复制为你的账户级 Skill「${created.name}」`)
      setParams({})
      setTab('user')
      setEditor({ open: true, skill: created, scope: 'user', initialTab: 'form', readOnly: false })
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '复制失败')
    }
  }

  const handleDelete = async (sk: Skill) => {
    const ok = await ask({
      title: sk.scope === 'system' ? `删除平台系统 Skill「${sk.name}」？` : `删除我的 Skill「${sk.name}」？`,
      description:
        sk.scope === 'system' ? '删除后全平台所有用户都将无法再使用此系统 Skill，且无法恢复。' : '删除后无法恢复。',
      confirm: '删除',
      danger: true,
    })
    if (!ok) return
    try {
      await removeSkill(sk)
      toast.success(`已删除「${sk.name}」`)
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '删除失败')
    }
  }

  const handleExport = async (sk: Skill) => {
    try {
      const res = await exportSkill(sk.id)
      downloadSkillMarkdown(res.filename, res.markdown)
      toast.success(`已导出 ${res.filename}`)
    } catch {
      toast.error('导出失败')
    }
  }

  const filters = { ...(tab !== 'all' && { tab }), ...(category !== 'all' && { category }) }
  const selected = management ? undefined : items.find((s) => s.id === params.get('skill') && (s.global_enabled || tab === 'admin'))
  const [editedDraft, setDraft] = useState<string>()
  const [destination, setDestination] = useState('')
  const [projects, setProjects] = useState<Project[]>([])
  const [projectError, setProjectError] = useState(false)
  const trial = (sk: Skill, example?: string) => {
    setEditor((e) => ({ ...e, open: false }))
    setParams({ ...filters, skill: sk.id, ...(example ? { example: String(sk.examples.indexOf(example)) } : {}) })
  }
  const selectedId = selected?.id
  const sourceDocument = selected?.scope === 'system' && selected.category === 'film'
    && selected.instructions.startsWith(`---\nname: ${selected.slug}\n`)
  const sourceExample = selected?.examples[Number(params.get('example'))] ?? selected?.examples[0] ?? ''
  const example = selected?.scope === 'system' ? translate(sourceExample) : sourceExample
  useEffect(() => {
    if (!selectedId) return
    setDraft(undefined)
    setDestination('')
  }, [selectedId, sourceExample])
  useEffect(() => {
    if (!selectedId) return
    let live = true
    setProjectError(false)
    projectsApi
      .listProjects()
      .then((list) => {
        if (live) setProjects(list)
      })
      .catch(() => {
        if (live) setProjectError(true)
      })
    return () => {
      live = false
    }
  }, [selectedId])
  const draft = editedDraft ?? example
  const useDraft = async (sk: Skill) => {
    if (launchingId || !sk.enabled || !sk.global_enabled) return
    setLaunchingId(sk.id)
    try {
      const id = destination || (await projectsApi.createProject({ name: sk.name + ' · 新画布' })).id
      queueLaunch({
        projectId: id,
        draftOnly: true,
        prompt: draft,
        mode: sk.config?.preferred_mode || 'agent',
        skillIds: [sk.id],
      })
      navigate('/projects/' + id)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '打开画布失败')
    } finally {
      setLaunchingId(null)
    }
  }

  const tabOptions = useMemo(() => {
    const base: Array<{ value: ViewTab; label: string }> = [
      { value: 'all', label: `全部 · ${counts.sys + counts.usr}` },
      { value: 'system', label: `内置 · ${counts.sys}` },
      { value: 'user', label: `我的 Skill · ${counts.usr}` },
    ]
    if (isAdmin) {
      base.push({ value: 'admin', label: `平台维护 · ${counts.sysAll}` })
    }
    return base
  }, [counts, isAdmin])

  const admin = management || (isAdmin && tab === 'admin')
  return (
    <>
      <div className="cape">
        <div className="page" aria-busy={loading}>
          {selected ? (
            <>
              <TrailTitle title={selected.name} sub={'技能市场　/　' + categoryLabel(selected.category, categories)}>
                <button className="action" onClick={() => setParams(filters)}>
                  返回市场
                </button>
              </TrailTitle>
              <div className="split">
                <div className="sheet col">
                  <div className="between">
                    <h2>执行指令</h2>
                    <span className="tag">{TRIGGER_BADGE[selected.trigger_mode].label}</span>
                  </div>
                  {sourceDocument ? <>
                    <div className="row actions">
                      <a className="hint" href={`https://github.com/eternityspring/shuohao-skills/tree/53a3cc91143840576ce23df4343dd053ca95321a/skills/${selected.slug}`} target="_blank" rel="noreferrer">
                        shuohao-skills / {selected.slug} ↗
                      </a>
                      <a className="hint" href="/third-party/shuohao-skills/shuohao-skills-53a3cc9.zip" download>
                        <Download size={14} />{translate('原版技能、参考资料与示例')} · ZIP
                      </a>
                      <a className="hint" href="/third-party/shuohao-skills/LICENSE.txt" target="_blank" rel="noreferrer">Apache-2.0</a>
                    </div>
                    <pre data-i18n-skip="" className="max-h-[48dvh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-panel p-4 font-mono text-xs leading-6">{selected.instructions}</pre>
                  </> : <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} data-i18n-skip="">
                    {selected.scope === 'system' ? translate(selected.instructions) : selected.instructions}
                  </p>}
                  <small>
                    /{selected.slug}　·　版本 {selected.version}
                  </small>
                  <div className="rule" />
                  <label className="setting">
                    <div>
                      <strong>启用</strong>
                      <small>允许画布助手使用此方法</small>
                    </div>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={selected.enabled}
                      onChange={() => void toggleEnabled(selected).catch(() => toast.error('启用状态更新失败'))}
                    />
                  </label>
                  <label className="setting">
                    <div>
                      <strong>置顶</strong>
                      <small>优先显示在选择列表中</small>
                    </div>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={selected.pinned}
                      onChange={() => void handleTogglePin(selected)}
                    />
                  </label>
                  <div className="row actions">
                    <button className="action" onClick={() => openInspectOrEdit(selected)}>
                      <Eye size={16} />
                      查看配置
                    </button>
                    <button className="action" onClick={() => void handleFork(selected)}>
                      <Copy size={16} />
                      复制并编辑
                    </button>
                    <button className="action" onClick={() => void handleExport(selected)}>
                      <Download size={16} />
                      导出
                    </button>
                  </div>
                </div>
                <div className="sheet col">
                  <h2>在画布试用</h2>
                  <label className="field">
                    目标项目
                    <select value={destination} onChange={(e) => setDestination(e.target.value)}>
                      <option value="">新建画布</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {projectError && <small>无法读取已有项目，仍可新建画布。</small>}
                  {selected.examples.length > 1 && (
                    <div className="wrap">
                      {selected.examples.map((ex, i) => (
                        <button className="pill" key={i} onClick={() => setDraft(selected.scope === 'system' ? translate(ex) : ex)}>
                          示例 {i + 1}
                        </button>
                      ))}
                    </div>
                  )}
                  <label className="field">
                    试用草稿
                    <textarea
                      value={draft}
                      rows={5}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder="写下这次的创作要求…"
                    />
                  </label>
                  <small>草稿可继续修改，不会自动发送。</small>
                  <button
                    className="action primary"
                    disabled={!selected.enabled || !selected.global_enabled || !!launchingId}
                    onClick={() => void useDraft(selected)}
                  >
                    {selected.enabled ? '带入画布' : '请先启用 Skill'}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <TrailTitle title={management ? '系统 Skill' : '技能市场'} sub={management ? '管理全平台技能、发布状态和执行指令。' : '为画布助手选择可复用的方法。试用会先填入草稿，由你确认发送。'}>
                <div className="row">
                  <button className="action" onClick={() => openCreate(admin ? 'system' : 'user', 'import')}>
                    <FileCode2 size={16} />
                    导入
                  </button>
                  <button className="action primary" onClick={() => openCreate(admin ? 'system' : 'user')}>
                    <Plus size={16} />
                    {admin ? '新建平台 Skill' : '新建 Skill'}
                  </button>
                </div>
              </TrailTitle>
              <div className="col">
                <div className="between filterbar">
                  <div className="tabs">
                    {tabOptions.filter(t=> !management || t.value==='admin').map((t) => (
                      <button
                        key={t.value}
                        className={tab === t.value ? 'active' : ''}
                        onClick={() => {
                          setTab(t.value)
                          setCat('all')
                          setParams(t.value === 'all' ? {} : { tab: t.value }, { replace: true })
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <label className="search row">
                    <BookOpen size={16} />
                    <DraftInput delay={260} type="search" placeholder="搜索 Skill" value={q} onCommit={setQ} />
                  </label>
                </div>
                <div className="wrap">
                  {[
                    { key: 'all', label: '全部' },
                    ...categories.filter((c) => items.some((s) => s.category === c.key)),
                  ].map((c) => (
                    <button
                      key={c.key}
                      className={category === c.key ? 'pill active' : 'pill'}
                      onClick={() => {
                        setCat(c.key)
                        setParams({ ...(tab !== 'all' && { tab }), ...(c.key !== 'all' && { category: c.key }) }, { replace: true })
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                {admin && <p className="hint">平台维护中的发布开关会影响所有用户。</p>}
                {!filtered.length && (
                  <div className="sheet">
                    {loading ? (
                      '正在加载…'
                    ) : loaded ? (
                      <div className="center empty col"><AnimatedEmpty scene="search" />没有匹配的 Skill</div>
                    ) : (
                      <button className="action" onClick={() => void load(true, true)}>
                        重新加载
                      </button>
                    )}
                  </div>
                )}
                <div className="three skill-grid">
                  {filtered.map((sk) => (
                    <div className="sheet col" key={sk.id}>
                      <div className="between">
                        <span className="tag on">{categoryLabel(sk.category, categories)}</span>
                        <span className="row">
                          <small>{TRIGGER_BADGE[sk.trigger_mode].label}</small>
                          {!admin && (
                            <button
                              className="ico skill-pin"
                              title={sk.pinned ? '取消置顶' : '置顶'}
                              onClick={() => void handleTogglePin(sk)}
                            >
                              <Pin size={16} fill={sk.pinned ? 'currentColor' : 'none'} />
                            </button>
                          )}
                        </span>
                      </div>
                      <h2 data-i18n-skip={sk.scope === 'user' ? '' : undefined}>{sk.name}</h2>
                      <p data-i18n-skip={sk.scope === 'user' ? '' : undefined}>{sk.description}</p>
                      <div className="setting between">
                        <label className="between" style={{ flex: 1 }}>
                          <strong>{admin ? '全平台发布' : '启用'}</strong>
                          <input
                            className="switch"
                            type="checkbox"
                            checked={admin ? sk.global_enabled : sk.enabled}
                            onChange={() => void handleToggleEnabled(sk)}
                          />
                        </label>
                        {(admin || sk.scope === 'user') && (
                          <div className="row">
                            <button className="ico" title="编辑" onClick={() => openInspectOrEdit(sk, true)}>
                              <Pencil size={16} />
                            </button>
                            <button className="ico" title="删除" onClick={() => void handleDelete(sk)}>
                              <Trash2 size={16} />
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="between">
                        <button className="blue" onClick={() => openInspectOrEdit(sk)}>
                          查看方法
                        </button>
                        {!management && <button className="action" disabled={!sk.global_enabled} onClick={() => trial(sk)}>
                          <ArrowUpRight size={15} />
                          试用
                        </button>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <SkillEditorDialog
        open={editor.open}
        onOpenChange={(v) => setEditor((e) => ({ ...e, open: v }))}
        skill={editor.skill}
        scope={editor.scope}
        initialTab={editor.initialTab}
        readOnly={editor.readOnly}
        onForked={(forked) => {
          setParams({})
          setTab('user')
          setEditor({ open: true, skill: forked, scope: 'user', initialTab: 'form', readOnly: false })
        }}
        onUseInStudio={(sk, ex) => trial(sk, ex)}
      />
      {confirmDialog}
    </>
  )
}
