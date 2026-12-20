import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, CopyPlus, Link2, Plus, Trash2, Unlink } from 'lucide-react'
import { useT } from '@/stores/locale'
import type { FlowValue } from '@/api/flows'
import type { Assets, Fields, MarketFormSpec } from '@/lib/marketKit'
import { imageSrc } from '@/lib/imageUrl'
import {
  lookCount, lookRoles, lookSource, lookStyles, lookZone, owns, poseZone, viewLabel, viewOptions,
  type Look, type LookRole, type Shot,
} from '@/lib/lookbook'
import { DirectionReference } from './WigEditor'
import { WigCrop } from './WigCrop'
import '@/styles/lookbook.css'

const labels = { primary: '商品', model: '模特', aux: '穿搭', place: '场景' }
const number = (i: number) => String(i + 1).padStart(2, '0')
const nextID = (list: { id: number }[]) => {
  let id = 1
  while (list.some(item => item.id === id)) id++
  return id
}
const thumb = (value?: FlowValue) => value?.url && <img src={imageSrc(value.url, 256, value.remote_url)} alt="" />
const packShots = (wig: boolean, style: string) => {
  const plans: Record<string, string[]> = {
    white: wig ? ['portrait', 'side', 'back', 'roots', 'ends'] : ['front', 'angle', 'side', 'back', 'detail'],
    studio: wig ? ['portrait', 'angle', 'roots'] : ['front', 'angle', 'detail'],
    street: wig ? ['angle', 'walk', 'side'] : ['front', 'walk', 'angle'],
    home: wig ? ['seated', 'portrait', 'ends'] : ['seated', 'angle', 'fit'],
    editorial: wig ? ['angle', 'portrait', 'roots', 'side'] : ['angle', 'front', 'seated', 'detail'],
  }
  return plans[style].map((view, i) => ({ id: i + 1, view }))
}

export function useShootPlan(spec: MarketFormSpec, f: Fields, assets: Assets, change: (looks: Look[]) => void,
  setAssets: Dispatch<SetStateAction<Assets>>, disabled: boolean, isolated: boolean) {
  const [selection, select] = useState({ group: 1, shot: 0 })
  const wig = spec.renderer === 'wig'
  const looks: Look[] = f.looks || []
  const current = looks.find(l => l.id === selection.group) ?? looks[0]
  const count = lookCount(f)
  const fixed = isolated
  const canAdd = !fixed && !looks[0]?.anchor && looks.length < 4 && count < 14
  const focus = (group: number, shot = 0, zone?: string) => {
    select({ group, shot })
    requestAnimationFrame(() => {
      const target = zone ? document.querySelector('.lb-editor [data-field="' + zone + '"]') : document.getElementById(shot ? 'look-shot-' + shot : 'look-plan')
      target?.scrollIntoView({ block: zone ? 'center' : 'nearest' })
    })
  }
  const patch = (values: Partial<Look>) => change(looks.map(l => l === current ? { ...current, ...values } : l))
  const add = (source?: Look, preset?: string) => {
    if (!canAdd || disabled || (source && count + source.shots.length > 14)) return
    const id = nextID(looks)
    const style = preset || ['street', 'home', 'editorial', 'studio'].find(s => !looks.some(l => l.style === s)) || 'street'
    const next: Look = source ? { ...structuredClone(source), id, name: '' }
      : { id, style, own: ['place'], shots: packShots(wig, style).slice(0, 14 - count) }
    if (source) {
      setAssets(prev => {
        const data = { ...prev }
        for (const role of source.own) data[lookZone(next, role)] = [...(prev[lookZone(source, role)] || [])]
        for (const s of source.shots) data[poseZone(next, s)] = [...(prev[poseZone(source, s)] || [])]
        return data
      })
    }
    change([...looks, next])
    focus(id)
  }
  const remove = () => {
    if (current.id === 1 || fixed || disabled) return
    setAssets(prev => {
      const data = { ...prev }
      for (const role of lookRoles) delete data[role + current.id]
      for (const s of current.shots) delete data[poseZone(current, s)]
      return data
    })
    change(looks.filter(l => l !== current))
    focus(1)
  }
  const editShot = (shot: Shot, values: Partial<Shot>) => patch({ shots: current.shots.map(s => s === shot ? { ...s, ...values } : s) })
  const addShot = (source?: Shot) => {
    if (fixed || count >= 14 || current.shots.length >= 6 || disabled) return
    const id = nextID(current.shots)
    const shots = [...current.shots]
    const shot = source ? { ...source, id } : { id, view: 'free' }
    const first = !viewOptions(wig, true).includes(shots[0].view)
    if (first) shots.unshift({ id, view: wig ? 'portrait' : 'front' })
    else shots.splice(source ? shots.indexOf(source) + 1 : shots.length, 0, shot)
    if (source && !first) setAssets(prev => ({ ...prev, [poseZone(current, shot)]: [...(prev[poseZone(current, source)] || [])] }))
    patch({ shots })
    focus(current.id, id)
  }
  const move = (index: number, delta: number) => {
    const shots = [...current.shots]
    const [s] = shots.splice(index, 1)
    if (delta) shots.splice(index + delta, 0, s)
    if (shots.length > 1 && !viewOptions(wig, true).includes(shots[0].view)) return
    if (!delta) {
      setAssets(prev => {
        const data = { ...prev }
        delete data[poseZone(current, s)]
        return data
      })
      focus(current.id)
    }
    patch({ shots })
  }
  const styleFor = (l: Look) => lookStyles[lookSource(looks, l, 'place').style]?.[0]
  return { spec, f, assets, disabled, fixed, current, looks, count, canAdd, selection, wig, focus, add, remove, patch, styleFor, editShot, addShot, move }
}

type Plan = ReturnType<typeof useShootPlan>
interface EditorProps {
  plan: Plan
  upload: (zone: string, label: string, max: number, required: boolean) => ReactNode
  changeReference: (zone: string, value?: FlowValue) => void
  uploadReference: (zone: string, file: File) => void
}

export function LookbookEditor({ plan, upload, changeReference, uploadReference }: EditorProps) {
  const t = useT()
  const { spec, assets, looks, count, current: l, selection, fixed, wig, disabled, canAdd, add, remove, focus, patch, styleFor, addShot, editShot, move } = plan
  const product = lookZone(l, 'primary')
  const model = lookZone(l, 'model')
  const texture = spec.fields.find(v => v.n === 'texture')
  const ref = (zone: string, role: 'wigSetting' | 'wigPose' | 'wigOutfit', label: string) =>
    <DirectionReference {...{ role, zone, label, disabled, changeReference, uploadReference }} image={assets[zone]?.[0]} />
  const changeRole = (key: LookRole) => patch({ own: l.own.includes(key) ? l.own.filter(k => k !== key) : [...l.own, key] })
  const firstViews = viewOptions(wig, true)
  const addable = !fixed && count < 14 && l.shots.length < 6
  const firstInvalid = !firstViews.includes(l.shots[0].view)
  const summary = (k: LookRole) => <span key={k} className="lb-ref">{thumb(assets[lookZone(l, k)]?.[0])}{t(labels[k])}</span>
  return <div className="lb-editor" data-field="looks">
    <div className="mk-row" id="look-plan">
      <strong>{t('拍摄计划')}</strong><small>{t(looks.length + ' 套')} · {count} / {t('14 张')}</small>
    </div>
    {!fixed && <div className="lb-tabs">
      {looks.map((group, i) => <button type="button" key={group.id} aria-pressed={l === group} onClick={() => focus(group.id)}>
        <span>{number(i)}</span><b data-i18n-skip>{group.name || t(styleFor(group))}</b> · {group.shots.length}
      </button>)}
      <button type="button" disabled={!canAdd} title={t('新增一套')} aria-label={t('新增一套')} onClick={() => add()}><Plus size={16} /></button>
    </div>}
    <div className="lb-title">
      <input aria-label={t('套图名称')} placeholder={t('套图名称（选填）')} maxLength={40} value={l.name || ''} onChange={e => patch({ name: e.target.value })} />
      {!fixed && <button type="button" className="lb-action" disabled={!canAdd || count + l.shots.length > 14} onClick={() => add(l)}><CopyPlus size={15}/>{t('复制本套')}</button>}
      {!fixed && l.id !== 1 && <button type="button" className="lb-action" title={t('删除本套')} aria-label={t('删除本套')} onClick={remove}><Trash2 size={15} /></button>}
    </div>
    {l.anchor && <div className="lb-refs">{thumb(assets.lookAnchor?.[0])}<b>{t('沿用首图')}</b>
      <button type="button" onClick={() => { patch({ anchor: undefined }); changeReference('lookAnchor') }}><Unlink size={14}/>{t('取消关联')}</button></div>}
    {l.id !== 1 && <>
      <div className="mk-row"><b>{t('沿用首套')}</b><small>{t('取消关联可单独设置')}</small></div>
      <div className="lb-links">{lookRoles.map(k => <button key={k} type="button" aria-pressed={!owns(l, k)} onClick={() => changeRole(k)}>
        {owns(l, k) ? <Unlink size={13}/> : <Link2 size={13}/>}{t(labels[k])}
      </button>)}</div>
      {l.own.length < 4 && <div className="lb-refs">{lookRoles.filter(k => !owns(l, k)).map(summary)}</div>}
    </>}
    {(owns(l, 'primary') || owns(l, 'model')) && <div className="lb-products">
      {owns(l, 'primary') && <>
        {upload(product, spec.assets[0].label!, spec.assets[0].max, true)}
        {wig && assets[product]?.[0]?.url && <WigCrop key={assets[product][0].url} source={assets[product][0]} change={v => changeReference(product, v)} />}
        {!wig && <p>{t('同款可补充背面和细节图。不同款式请分套上传。')}</p>}
        {texture && <div className="mk-row"><b>{t('发丝结构')}</b><select aria-label={t('发丝结构')} value={l.texture || 'auto'} onChange={e => patch({ texture: e.target.value })}>
          {texture.o!.map(v => <option key={v} value={v}>{t(texture.labels![v])}</option>)}</select></div>}
        <input aria-label={t('款式细节')} maxLength={500} placeholder={t(wig ? '如左侧分、发尾到锁骨、低密度、哑光黑' : '如落肩、双排扣、下摆到胯部')} value={l.product || ''} onChange={e => patch({ product: e.target.value })} />
      </>}
      {owns(l, 'model') && upload(model, '模特正面照', 1, true)}
    </div>}
    {owns(l, 'place') && <div className="lb-block">
      <div className="mk-row"><b>{t('场景与光线')}</b>
        <select aria-label={t('拍摄场景')} value={l.style} onChange={e => patch({ style: e.target.value })}>
          {Object.entries(lookStyles).map(([value, [label]]) => <option key={value} value={value}>{t(label)}</option>)}
        </select>
      </div>
      <div className="lb-direction">
        {ref(lookZone(l, 'place'), 'wigSetting', '场景参考图')}
        <textarea aria-label={t('场景与光线')} rows={3} maxLength={500} placeholder={t('可描述地点和光线，参考图优先')} value={l.setting || ''} onChange={e => patch({ setting: e.target.value })}/>
      </div>
    </div>}
    {owns(l, 'aux') && <div className="lb-block">
      <b>{t('穿搭与配饰')}</b>
      <div className="lb-direction">
        {ref(lookZone(l, 'aux'), 'wigOutfit', '服装参考图')}
        <textarea aria-label={t('穿搭与配饰')} rows={3} maxLength={500} placeholder={t(wig ? '自由描述单品、剪裁、材质和配饰' : '只补充搭配，如米白长裤、平底鞋')} value={l.styling || ''} onChange={e => patch({ styling: e.target.value })}/>
      </div>
    </div>}
    <div className="mk-row"><strong>{t('逐张调整')}</strong><small>{l.shots.length} / 6</small></div>
    {!fixed && <p>{t('首图需露脸，后续镜头直接参考本套首图。')}</p>}
    {l.shots.map((s, j) => {
      const expanded = s.id === selection.shot
      const zone = poseZone(l, s)
      const blockFirst = j === 0 && l.shots.length > 1 && !firstViews.includes(l.shots[1].view)
      return <div className="lb-shot" id={'look-shot-' + s.id} key={l.id + '-' + s.id} data-open={expanded}>
        <button type="button" className="lb-summary" aria-expanded={expanded} onClick={() => focus(l.id, expanded ? 0 : s.id)}>
          <small>{number(j)}</small>{thumb(assets[zone]?.[0])}<b>{t(viewLabel(s.view))}</b>
          {!j && !l.anchor && <span className="lb-badge">{t('首图')}</span>}
          <small>{s.ratio || plan.f.aspectRatio}</small><ChevronDown size={15}/>
        </button>
        {expanded && <div className="lb-body">
          <div className="lb-choice">
            <select value={s.view} aria-label={t('镜头构图')} onChange={e => editShot(s, { view: e.target.value })}>
              {viewOptions(wig, !j && l.shots.length > 1).map(key => <option key={key} value={key}>{t(viewLabel(key))}</option>)}
            </select>
            <select value={s.ratio || ''} aria-label={t('单张画幅')} onChange={e => editShot(s, { ratio: e.target.value })}>
              <option value="">{t('跟随全局')}</option>{spec.ratios.map(r => <option key={r}>{r}</option>)}
            </select>
          </div>
          <div className="lb-direction">
            {ref(zone, 'wigPose', '姿势参考图')}
            <textarea aria-label={t('动作与神态')} maxLength={500} rows={3} value={s.pose || ''} placeholder={t('描述动作、眼神、表情或拍摄要求')} onChange={e => editShot(s, { pose: e.target.value })} />
          </div>
          {!fixed && <div className="lb-tools">
            <button type="button" title={t('上移')} aria-label={t('上移')} disabled={!j || j === 1 && !firstViews.includes(s.view)} onClick={() => move(j, -1)}><ArrowUp size={16}/></button>
            <button type="button" title={t('下移')} aria-label={t('下移')} disabled={j === l.shots.length - 1 || blockFirst} onClick={() => move(j, 1)}><ArrowDown size={16}/></button>
            <button type="button" disabled={!addable || firstInvalid} onClick={() => addShot(s)}><CopyPlus size={15}/>{t('复制镜头')}</button>
            <button type="button" title={t('删除镜头')} aria-label={t('删除镜头')} disabled={l.shots.length === 1 || blockFirst && l.shots.length > 2} onClick={() => move(j, 0)}><Trash2 size={15}/></button>
          </div>}
        </div>}
      </div>
    })}
    {!fixed && <button type="button" className="mk-secondary" disabled={!addable} onClick={() => addShot()}><Plus size={15} />{t(firstInvalid ? '添加首图' : '添加镜头')}</button>}
  </div>
}

export function ShotList({ plan, edit }: { plan: Plan; edit: () => void }) {
  const t = useT()
  const { looks, assets, count, f, styleFor, fixed, add, canAdd, selection, current, focus, disabled } = plan
  return <section className="lb-list">
    <div className="mk-row"><h2>{t('拍摄清单')}</h2><span>{t(looks.length + ' 套')} · {t(count + ' 张')}　{f.aspectRatio} · {f.resolution}</span></div>
    <p>{t('选择镜头即可调整。每套的后续镜头直接参考本套首图。')}</p>
    {looks.map((l, i) => <article key={l.id} data-active={l === current}>
      <div className="lb-head">
        <button type="button" onClick={() => { edit(); focus(l.id) }}>
          <small>{number(i)}</small><strong data-i18n-skip>{l.name || t(styleFor(l))}</strong>{l.name && <small>{t(styleFor(l))}</small>}
        </button>
        {i === 0 ? <span className="lb-badge">{t('首套')}</span> : l.own.length < 4 && <span className="lb-badge"><Link2 size={13} />{t('沿用首套')} · {lookRoles.filter(k => !owns(l, k)).map(k => t(labels[k])).join(' / ')}</span>}
        {!fixed && <button type="button" className="lb-action" disabled={disabled || !canAdd || count + l.shots.length > 14} onClick={() => { edit(); add(l) }}><CopyPlus size={14} />{t('复制本套')}</button>}
      </div>
      <div className="lb-refs">{lookRoles.map(k => {
        const files = assets[lookZone(l, k)] || []
        const description = k === 'aux' ? lookSource(looks, l, 'aux').styling : k === 'place' ? lookSource(looks, l, 'place').setting || t(styleFor(l)) : ''
        if (k === 'aux' && !files.length && !description) return null
        return <button type="button" key={k} onClick={() => { edit(); focus(lookSource(looks, l, k).id, 0, lookZone(l, k)) }}>
          {files.length ? thumb(files[0]) : description ? <Check size={15}/> : <Plus size={15}/>}
          <span>{t(labels[k])}{files.length > 1 && ' × ' + files.length}{description && <small data-i18n-skip>{description}</small>}</span>
        </button>
      })}</div>
      <div className="lb-grid">{l.shots.map((s, j) => <button type="button" key={s.id} aria-pressed={current === l && s.id === selection.shot}
        onClick={() => { edit(); focus(l.id, s.id) }}>
        <span><small>{number(j)} {!j && !l.anchor && t('首图')}</small><b>{t(viewLabel(s.view))}</b><small>{s.ratio || f.aspectRatio}</small></span>
        {thumb(assets[poseZone(l, s)]?.[0])}
        {s.pose && <p data-i18n-skip>{s.pose}</p>}
      </button>)}</div>
    </article>)}
    {!fixed && canAdd && <div className="lb-packs">
      <b>{t('新增一套')}</b>
      {['studio', 'white', 'street', 'home', 'editorial'].map(key => {
        const shots = packShots(plan.wig, key)
        return <button type="button" key={key} disabled={disabled || count + shots.length > 14}
          title={shots.map(s => t(viewLabel(s.view))).join(' · ')} onClick={() => { edit(); add(undefined, key) }}>
          <Plus size={14} />{t(lookStyles[key][0])} · {shots.length}
        </button>
      })}
      {count >= 12 && <button type="button" disabled={disabled} onClick={() => { edit(); add() }}><Plus size={14}/>{t((14 - count) + ' 张')}</button>}
    </div>}
  </section>
}
