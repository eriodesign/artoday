import { DraftInput, DraftTextarea } from '@/components/ui/DraftField'
import { useSkillsStore } from '@/stores/skills'
import { useAuthStore } from '@/stores/auth'
import { SharedApps } from '@/components/flows/SharedApps'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Check, Clock3, Download, ImagePlus, Library, Loader2, Plus, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useConfirm } from '@/components/ui/confirm'
import {
  AppGrid, CoverHead, CoverPanel, CoverWrap, Crumb, DocNote, FieldLabel, FormBlock, FormCollapse, HistoryList, HistoryRow, PanelHead, PanelStack,
  SwitchFields, Thumb, UploadZone,
} from '@/components/ui/cover'
import { FieldSelect, FormParam, fieldCls, slotDesc, textareaCls } from '@/components/flows/FormBits'
import { listTemplateVersions, restoreTemplateVersion, type TemplateVersion } from '@/api/templates'
import { formCandidates, templateShape } from '@/lib/templateApp'
import { marketTemplate } from '@/lib/marketBoard'
import { isRecipe, type Recipe, type RecipeFormConfig } from '@/lib/recipes'
import { APP_CATEGORIES } from '@/lib/appCatalog'
import { RECIPE_EXAMPLES } from '@/lib/recipeExamples'
import { downloadRecipeJson } from '@/lib/recipeJson'
import { OP_BY_TOOL, type ParamSpec } from '@/lib/opNodes'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { cn } from '@/lib/utils'

const REQUIRED_OPTIONS = [{ value: 'required', label: '必填' }, { value: 'optional', label: '选填' }]

/**
 * Edit app metadata, upload slots, text fields and visible parameters without changing the workflow. Show
 * version history and a form preview on the right. Duplicate built-ins before editing.
 */
export default function AppEditorView() {
  const { appId = '' } = useParams()
  const navigate = useNavigate()
  const enterprise = useAuthStore(s => !!s.user?.enterprise_id)
  const mine = useRecipeStore((s) => s.mine)
  const loaded = useRecipeStore((s) => s.loaded)
  const source = useMemo(() => allRecipes(mine).find((r) => r.id === appId), [mine, appId])
  const [draft, setDraft] = useState<Recipe | null>(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [versions, setVersions] = useState<TemplateVersion[]>([])
  const [ask, confirmDialog] = useConfirm()
  const [dirty, setDirty] = useState(false)
  const skills = useSkillsStore((s) => s.items)
  useEffect(() => { void useSkillsStore.getState().load() }, [])

  useEffect(() => { if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load() }, [])
  useEffect(() => {
    if (source && (!draft || draft.id !== source.id)) { setDraft(structuredClone(source)); setDirty(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source])
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])
  const loadVersions = () => { if (source?.templateId) listTemplateVersions(source.templateId).then(setVersions).catch(() => {}) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(loadVersions, [source?.templateId])

  if (!source || !draft) {
    return (
      <CoverWrap>
        <Crumb items={[{ label: '我的应用', to: '/apps?tab=mine' }, { label: '应用编辑器' }]} />
        <CoverHead title={loaded ? '没有找到这个应用' : '正在加载…'} desc={<Link to="/apps" className="hover:underline">回到应用列表</Link>} />
      </CoverWrap>
    )
  }

  const editable = !!source.templateId
  const form: RecipeFormConfig = draft.form ?? {}
  const shape = templateShape(draft)
  const candidates = formCandidates(draft)
  const change = (fn: (r: Recipe) => void) => {
    setDraft((d) => {
      if (!d) return d
      const next = structuredClone(d)
      fn(next)
      return next
    })
    setDirty(true)
  }
  const setField = (k: string, patch: Partial<NonNullable<RecipeFormConfig['fields']>[string]>) =>
    change((r) => { r.form = { ...r.form, fields: { ...r.form?.fields, [k]: { ...r.form?.fields?.[k], ...patch } } } })
  const setSlot = (k: string, patch: Partial<NonNullable<RecipeFormConfig['slots']>[string]>) =>
    change((r) => { r.form = { ...r.form, slots: { ...r.form?.slots, [k]: { ...r.form?.slots?.[k], ...patch } } } })
  const setText = (k: string, patch: Partial<NonNullable<RecipeFormConfig['texts']>[string]>) =>
    change((r) => { r.form = { ...r.form, texts: { ...r.form?.texts, [k]: { ...r.form?.texts?.[k], ...patch } } } })
  const setDefault = (ref: string, key: string, v: any) => change((r) => { const n = r.nodes.find((x) => x.ref === ref); if (n) n.args = { ...n.args, [key]: v } })

  const save = async () => {
    setSaving(true)
    const v = await useRecipeStore.getState().update(draft, note.trim() || undefined)
    setSaving(false)
    if (v) {
      setDirty(false)
      setNote('')
      toast.success(`已保存为 v${v}`)
      loadVersions()
    }
  }
  const publish = async () => {
    if (!editable || saving || !draft.name.trim()) return
    const yes = await ask({
      title: '发布「' + draft.name + '」？',
      description: enterprise ? '发布后可按工作邮箱授权给本企业成员。' : '发布后可在我的应用中使用。',
      confirm: '确认发布',
    })
    if (!yes) return
    setSaving(true)
    const version = await useRecipeStore.getState().update({ ...draft, publication:'published' }, note.trim() || '发布到个人空间')
    setSaving(false)
    if (version) {
      setDirty(false)
      setDraft({ ...draft, publication: 'published' })
      setNote('')
      loadVersions()
      toast.success('已发布 v' + version + (enterprise ? '，可在共享设置中授权成员' : ''))
    }
  }
  const copy = async () => {
    const base = source.marketForm ? marketTemplate(source.id).recipe : source
    const r = await useRecipeStore.getState().copy(base)
    if (r) navigate(`/apps/${encodeURIComponent(r.id)}/edit`)
  }
  const restore = async (v: TemplateVersion) => {
    if (!source.templateId) return
    if (!(await ask({ title: `恢复到 v${v.version}？`, description: '当前内容会先记成一版，随时可以再恢复回来。', confirm: '恢复' }))) return
    try {
      const res = await restoreTemplateVersion(source.templateId, v.version)
      if (!isRecipe(res.workflow_json)) throw new Error('这一版的内容无法读取')
      const r = { ...(res.workflow_json as unknown as Recipe), id: source.id, templateId: source.templateId, name: res.name, builtin: false }
      useRecipeStore.getState().replace(r)
      setDraft(structuredClone(r))
      setDirty(false)
      toast.success(`已恢复到 v${v.version}（记为 v${res.version}）`)
      loadVersions()
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '恢复失败')
    }
  }

  // Group parameters by node.
  const byNode = draft.nodes.map((n) => ({ ref: n.ref, name: n.name || OP_BY_TOOL[n.tool]?.title || n.ref, list: candidates.filter((c) => c.ref === n.ref) })).filter((g) => g.list.length)
  const optionsOf = (spec: ParamSpec) => (spec.type === 'select' || spec.type === 'segment' ? (spec.options as Array<{ value: string | number; label: string }>) : null)
  const categories = Array.from(new Set(['基础创作', '商品视觉', '营销推广', ...APP_CATEGORIES.filter((c) => c !== '我的应用')]))

  return (
    <CoverWrap>
      <Crumb items={[{ label: '我的应用', to: '/apps?tab=mine' }, { label: '应用编辑器' }]} />
      <CoverHead
        title="应用编辑器"
        desc={draft.name + (draft.publication === 'draft' ? '　/　草稿' : '　/　个人应用') + (dirty ? '　·　有未保存修改' : '')}
        actions={(
          <>
            <Button variant="outline" onClick={() => downloadRecipeJson(draft)}><Download />导出 JSON</Button>
            {editable && draft.publication !== 'published' && <Button disabled={saving || !draft.name.trim()} onClick={() => void publish()}>发布应用</Button>}
            {editable
              ? <Button variant="outline" disabled={saving || !draft.name.trim()} onClick={() => void save()}>{saving ? <Loader2 className="animate-spin" /> : <Check />}保存更改</Button>
              : <Button onClick={() => void copy()}><Plus />复制一份改</Button>}
          </>
        )}
      />

      <AppGrid variant="narrow">
        <CoverPanel data-name="编辑表单">
          <PanelHead title={source.name} right={editable ? <Link to={`/apps/t/${encodeURIComponent(source.id)}`} className="text-xs font-[650] text-mute hover:text-editor-text">打开表单</Link> : undefined} />
          {!editable && <DocNote className="m-0 mx-[13px] mt-[13px]">这是内置应用，复制后可调整字段、默认参数和可选项。</DocNote>}
          <fieldset disabled={!editable} className={cn('m-0 min-w-0 border-0 p-0', !editable && 'opacity-60')}>
            <FormBlock title="基础信息" data-name="基础信息">
              <SwitchFields>
                <FieldLabel label="名称">
                  <DraftInput value={draft.name} onCommit={(nextText) => change((r) => { r.name = nextText })} className={cn(fieldCls, 'h-9')} />
                </FieldLabel>
                {draft.nodes.some((n) => OP_BY_TOOL[n.tool]?.acceptsSkill) && <FieldLabel label="固定 Skill 指令">
                  <select className={fieldCls} value="" onChange={(e) => {
                    const sk = skills.find((item) => item.id === e.target.value)
                    if (sk) change((r) => { r.skillSnapshot = { slug: sk.slug, version: sk.version, instructions: sk.instructions } })
                  }}>
                    <option value="">{draft.skillSnapshot ? '/' + draft.skillSnapshot.slug + ' · v' + draft.skillSnapshot.version : '选择 Skill'}</option>
                    {skills.filter((sk) => sk.enabled && sk.global_enabled && sk.instructions).map((sk) => <option key={sk.id} value={sk.id}>{sk.name} · v{sk.version}</option>)}
                  </select>
                  {draft.skillSnapshot && <details className="text-xs"><summary>查看指令（将随应用共享）</summary><p className="whitespace-pre-wrap break-words">{draft.skillSnapshot.instructions}</p>
                    <button type="button" onClick={() => change((r) => { delete r.skillSnapshot })}>解除绑定</button></details>}
                  <p className="text-xs text-mute">保存当前指令文本，运行表单时追加到生图、改图、视频和文本生成步骤。</p>
                  {draft.nodes.some(n => n.skill) && <div className="space-y-2 text-xs">
                    <p className="text-mute">已单独选择技能的节点优先使用自己的指令。</p>
                    {draft.nodes.map((n, i) => n.skill && <details key={n.ref}>
                      <summary className="cursor-pointer">{n.name || OP_BY_TOOL[n.tool]?.title || n.ref} · /{n.skill.slug} v{n.skill.version}</summary>
                      <p className="my-1 text-mute">查看指令（将随应用共享）</p>
                      <p data-i18n-skip="" className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{n.skill.instructions}</p>
                      <button type="button" onClick={() => change(r => { delete r.nodes[i].skill })}>解除绑定</button>
                    </details>)}
                  </div>}
                </FieldLabel>}
                <FieldLabel label="分类">
                  <FieldSelect aria-label="分类" value={draft.category ?? '流程工具'} onChange={(v) => change((r) => { r.category = v as Recipe['category'] })}
                    options={categories.map((c) => ({ value: c, label: c }))} />
                </FieldLabel>
                <FieldLabel full label="描述">
                  <DraftTextarea rows={2} value={draft.desc} onCommit={(nextText) => change((r) => { r.desc = nextText })} className={cn(textareaCls, 'min-h-[58px] font-normal')} />
                </FieldLabel>
              </SwitchFields>
            </FormBlock>

            <FormBlock title="素材字段" right={`${shape.slots.length} 个上传框`} data-name="素材字段" >
              {shape.slots.length === 0 && <p className="text-xs text-mute">这个应用不需要上传素材。</p>}
              {shape.slots.map((s) => (
                <SwitchFields key={s.key}>
                  <FieldLabel label="上传框名称">
                    <DraftInput value={form.slots?.[s.key]?.label ?? s.label} onCommit={(nextText) => setSlot(s.key, { label: nextText })} className={cn(fieldCls, 'h-9')} />
                  </FieldLabel>
                  <FieldLabel label="说明">
                    <DraftInput value={form.slots?.[s.key]?.hint ?? ''} onCommit={(nextText) => setSlot(s.key, { hint: nextText })}
                      placeholder={s.mode === 'batch' ? '例如：白底或浅色背景的正面图' : '选填'} className={cn(fieldCls, 'h-9 placeholder:font-normal placeholder:text-faint')} />
                  </FieldLabel>
                  <FieldLabel label="是否必填">
                    <FieldSelect aria-label="是否必填" value={s.optional ? 'optional' : 'required'} onChange={(v) => setSlot(s.key, { optional: v === 'optional' })} options={REQUIRED_OPTIONS} />
                  </FieldLabel>
                </SwitchFields>
              ))}
            </FormBlock>

            {shape.texts.length > 0 && (
              <FormBlock title="文本字段" right="模板里留给使用者填的文字" data-name="文本字段">
                {shape.texts.map((t) => (
                  <SwitchFields key={t.ref}>
                    <FieldLabel label="标签">
                      <DraftInput value={form.texts?.[t.ref]?.label ?? t.label} onCommit={(nextText) => setText(t.ref, { label: nextText })} className={cn(fieldCls, 'h-9')} />
                    </FieldLabel>
                    <FieldLabel label="说明">
                      <DraftInput value={form.texts?.[t.ref]?.hint ?? ''} onCommit={(nextText) => setText(t.ref, { hint: nextText })} placeholder="例如：写 3 个卖点，用顿号隔开"
                        className={cn(fieldCls, 'h-9 placeholder:font-normal placeholder:text-faint')} />
                    </FieldLabel>
                    <FieldLabel label="是否必填">
                      <FieldSelect aria-label="是否必填" value={form.texts?.[t.ref]?.required ? 'required' : 'optional'} onChange={(v) => setText(t.ref, { required: v === 'required' })} options={REQUIRED_OPTIONS} />
                    </FieldLabel>
                  </SwitchFields>
                ))}
              </FormBlock>
            )}

            <FormBlock title="节点参数" right="打开的参数出现在表单里；默认值是这个应用自己的设定" data-name="节点参数">
              {byNode.map((g) => {
                const shownCount = g.list.filter((c) => form.fields?.[`${c.ref}.${c.spec.key}`]?.show ?? c.byDefault).length
                return (
                  <FormCollapse key={g.ref} summary={<>{g.name}<span className="font-normal text-mute">{shownCount} / {g.list.length} 项在表单里</span></>}>
                    <div className="divide-y divide-line" data-editor-fields>
                      {g.list.map((c) => {
                        const k = `${c.ref}.${c.spec.key}`
                        const cfg = form.fields?.[k]
                        const shown = cfg?.show ?? c.byDefault
                        const node = draft.nodes.find((n) => n.ref === c.ref)!
                        const args = { ...OP_BY_TOOL[node.tool]?.defaults, ...node.args }
                        const opts = optionsOf(c.spec)
                        const textual = c.spec.type === 'text' || c.spec.type === 'prompt'
                        return (
                          <div key={k} data-field={k} className={cn('grid gap-2 py-2.5', !shown && 'text-mute')}>
                            <div className="flex flex-wrap items-center gap-3">
                              <Switch checked={shown} onChange={(v) => setField(k, { show: v })} label={<span className="text-xs font-[650]">{c.spec.label}</span>} />
                              {shown && textual && <Switch checked={!!cfg?.required} onChange={(v) => setField(k, { required: v })} label={<span className="text-xs">必填</span>} />}
                            </div>
                            {shown && (
                              <SwitchFields className="lg:grid-cols-2">
                                <FieldLabel label="表单里叫">
                                  <DraftInput value={cfg?.label ?? ''} onCommit={(nextText) => setField(k, { label: nextText })} placeholder={c.spec.label}
                                    className={cn(fieldCls, 'h-9 placeholder:font-normal placeholder:text-faint')} />
                                </FieldLabel>
                                {c.spec.type !== 'model' && c.spec.type !== 'talent' && (
                                  <FieldLabel label="默认值" grouped={!!c.spec.display || c.spec.type === 'segment' || c.spec.type === 'toggle'} full={c.spec.type === 'prompt' || c.spec.display?.widget === 'ratio-grid'}>
                                    <FormParam spec={c.spec} value={args[c.spec.key]} args={args} onChange={(v) => setDefault(c.ref, c.spec.key, v)} />
                                  </FieldLabel>
                                )}
                              </SwitchFields>
                            )}
                            {shown && opts && opts.length > 2 && (
                              <div className="grid gap-1.5">
                                <span className="text-xs font-[610]">可选范围</span>
                                <div className="flex flex-wrap gap-1.5">
                                  {opts.map((o) => {
                                    const allowed = cfg?.options
                                    const on = !allowed?.length || allowed.includes(String(o.value))
                                    return (
                                      <button key={String(o.value)} type="button" aria-pressed={on}
                                        onClick={() => {
                                          const cur = allowed?.length ? allowed : opts.map((x) => String(x.value))
                                          const next = on ? cur.filter((x) => x !== String(o.value)) : [...cur, String(o.value)]
                                          setField(k, { options: next.length === opts.length || !next.length ? undefined : next })
                                        }}
                                        className={cn('rounded-[3px] border px-1.5 py-1 text-[11px]', on ? 'border-mark bg-lime/30 text-mark' : 'border-line bg-field text-mute line-through')}>
                                        {o.label || '默认'}
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </FormCollapse>
                )
              })}
            </FormBlock>
          </fieldset>
        </CoverPanel>

        <PanelStack>
          <CoverPanel data-name="版本记录">
            <PanelHead title="版本记录" />
            <div className="grid gap-2 px-[14px] py-2.5">
              {editable && (
                <DraftInput value={note} onCommit={(nextText) => setNote(nextText)} placeholder="这次改了什么（记在版本里，选填）" maxLength={200}
                  className={cn(fieldCls, 'h-9 font-normal placeholder:text-faint')} />
              )}
              {versions.length === 0 ? (
                <p className="py-1.5 text-xs text-mute">{editable ? '保存后这里会记下每一版，随时可以恢复。' : '内置应用没有版本记录；复制后每次保存记一版。'}</p>
              ) : (
                <HistoryList>
                  {versions.map((v, i) => (
                    <HistoryRow key={v.version} icon={<Clock3 />} label={`v${v.version}`}
                      meta={<span title={v.note}>{i === 0 ? '当前版本' : v.note || (v.version === 1 ? '初始表单' : v.name)}</span>}
                      end={i === 0
                        ? <Link to={`/apps/t/${encodeURIComponent(source.id)}`} className="font-[650] hover:text-mark">查看</Link>
                        : <button type="button" className="font-[650] hover:text-mark" onClick={() => void restore(v)}>恢复</button>} />
                  ))}
                </HistoryList>
              )}
            </div>
          </CoverPanel>

          {editable && source.templateId && <SharedApps key={source.templateId} template={source.templateId} versions={versions} />}
          <FormPreview draft={draft} />
        </PanelStack>
      </AppGrid>
      {confirmDialog}
    </CoverWrap>
  )
}

/** Render a read-only preview of the current upload and text controls. */
function FormPreview({ draft }: { draft: Recipe }) {
  const shape = templateShape(draft)
  const ex = RECIPE_EXAMPLES[draft.id]?.inputs ?? []
  return (
    <CoverPanel data-name="表单预览">
      <PanelHead title="表单预览" />
      <div className="pointer-events-none select-none" aria-hidden>
        {shape.slots.map((s, i) => (
          <FormBlock key={s.key} title={s.label} right={s.optional ? '选填' : '必填'}>
            <UploadZone
              thumbs={ex[i] ? <Thumb src={ex[i]} size={53} /> : <ImagePlus className="size-[15px] text-mute" />}
              title={ex[i] ? '示例已填入' : `添加${s.label}`}
              desc={slotDesc(s)}
              actions={<><Button variant="outline" tabIndex={-1}><Upload />上传</Button>{s.kind === 'image' && <Button variant="outline" tabIndex={-1}><Library />素材库</Button>}</>}
            />
          </FormBlock>
        ))}
        {shape.texts.length > 0 && (
          <FormBlock title="要填的文字">
            {shape.texts.map((t) => (
              <FieldLabel key={t.ref} full label={t.label}>
                <textarea readOnly tabIndex={-1} rows={2} value={String(draft.nodes.find((n) => n.ref === t.ref)?.args?.template ?? '')} placeholder={t.hint || '输入这次要使用的文案'}
                  className={cn(textareaCls, 'min-h-[52px] font-normal')} />
              </FieldLabel>
            ))}
          </FormBlock>
        )}
        {shape.fields.length > 0 && (
          <FormBlock title="节点参数" right="使用模板默认值">
            <p className="text-xs text-mute">{shape.fields.map((f) => f.spec.label).filter((x, i, a) => a.indexOf(x) === i).slice(0, 8).join('、')}{shape.fields.length > 8 ? '…' : ''}</p>
          </FormBlock>
        )}
        {!shape.slots.length && !shape.texts.length && !shape.fields.length && <p className="px-[13px] py-3 text-xs text-mute">这个应用的表单没有要填的内容。</p>}
      </div>
    </CoverPanel>
  )
}
