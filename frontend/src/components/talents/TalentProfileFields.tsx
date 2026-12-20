import { useRef, type Ref } from 'react'
import type { Talent } from '@/api/talents'
import { ChevronDown } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useT } from '@/stores/locale'
import './createTalent.css'

const AGES = ['18–25 岁', '25–35 岁', '35–45 岁', '45 岁以上']
const SKINS = { 很浅: '#f3d9c8', 浅: '#e6bea0', 中等: '#c99a72', 小麦: '#a8774d', 深: '#7a4e2e', 很深: '#4a2c1a' }

export type TalentProfile = {
  name: string
  attributes: Record<string, string>
  notes: string
  base_hair: string
}

export function newTalentProfile(): TalentProfile {
  return { name: '', attributes: { age: AGES[1] }, notes: '', base_hair: '' }
}

// Keep the stored age readable by the same generation prompts as the presets.
function AgeField({ age, onChange, busy }: {
  age?: string
  onChange: (value: string) => void
  busy: boolean
}) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const exact = age != null && /^(\d{1,3})\s*[岁歲]?$/.exec(String(age))
  const custom = age === '' || !!exact
  const options = age && !custom && !AGES.includes(age) ? [age, ...AGES] : AGES
  const select = (next: string) => {
    if (next === 'custom') {
      if (!custom) onChange('')
    } else onChange(next)
  }
  const typeAge = (text: string) => {
    const digits = text.normalize('NFKC').trim().replace(/\s*[岁歲]$/, '')
    if (/^\d{0,3}$/.test(digits)) onChange(digits ? Number(digits) + ' 岁' : '')
  }
  return (
    <div>
      <label className="talent-label" htmlFor={custom ? 'talent-age-input' : 'talent-age'}>年龄</label>
      <div className="talent-age" data-custom={custom}>
        {custom && <>
          <Input ref={input} id="talent-age-input" inputMode="numeric" autoComplete="off" required
            value={exact ? exact[1] : ''} onChange={e => typeAge(e.target.value)} disabled={busy}
            placeholder={t('如 10')} />
          <span>{t('岁')}</span>
        </>}
        <Select value={custom ? 'custom' : age || ''} onValueChange={select} disabled={busy}>
          <SelectTrigger id="talent-age" aria-label={t('选择年龄范围')} title={t('选择年龄范围')}>
            {!custom && <SelectValue placeholder={t('选择年龄范围')} />}
          </SelectTrigger>
          <SelectContent align="end" onCloseAutoFocus={event => {
            if (!input.current) return
            event.preventDefault()
            input.current.focus()
          }}>
            {options.map(option => <SelectItem key={option} value={option}>{t(option)}</SelectItem>)}
            <SelectItem value="custom">{t('自定义年龄')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

function Choices({ label, options, value, onChange, colors }: {
  label: string
  options: string[]
  value?: string
  onChange: (v: string) => void
  colors?: Record<string, string>
}) {
  return (
    <div role="group" aria-label={label}>
      <span className="talent-label">{label}</span>
      <div className="talent-options" data-colors={!!colors}>
        {options.map(option => (
          <button key={option} type="button" aria-pressed={(value || '') === option}
            onClick={() => onChange(value === option ? '' : option)}>
            {colors && <i style={{ backgroundColor: colors[option] }} />}{option || '任意'}
          </button>
        ))}
      </div>
    </div>
  )
}

export function TalentProfileFields({ value, onChange, nameRef, busy, source }: {
  value: TalentProfile
  onChange: (next: TalentProfile) => void
  nameRef?: Ref<HTMLInputElement>
  busy: boolean
  source: Talent['source']
}) {
  const t = useT()
  const { name, attributes, notes, base_hair } = value
  const real = source === 'real'
  const change = (key: string) => (next: string) => {
    const updated = { ...attributes }
    if (next) updated[key] = next
    else delete updated[key]
    onChange({ ...value, attributes: updated })
  }
  const description = (
    <label>
      <span className="talent-label">{real ? '备注' : '人物描述'}</span>
      <Textarea value={notes} onChange={e => onChange({ ...value, notes: e.target.value })} rows={3}
        placeholder={real ? '可选' : '例如：鹅蛋脸，眉骨清晰，鼻梁上有少许雀斑'} />
    </label>
  )
  const hair = (
    <label>
      <span className="talent-label">建档时的自身发型</span>
      <Input value={base_hair} maxLength={191} onChange={e => onChange({ ...value, base_hair: e.target.value })}
        placeholder={t('默认长发扎低发髻，短发向后梳')} />
    </label>
  )
  return <>
    <div className="talent-pair">
      <label>
        <span className="talent-label">模特名称</span>
        <Input ref={nameRef} aria-label={t('模特名称')} aria-required maxLength={100} placeholder="输入名称"
          value={name} onChange={e => onChange({ ...value, name: e.target.value })} />
      </label>
      <AgeField age={attributes.age} busy={busy}
        onChange={age => onChange({ ...value, attributes: { ...attributes, age } })} />
    </div>
    {real ? (
      <details className="talent-extra">
        <summary><ChevronDown size={16} />备注与发型（可选）</summary>
        <div>{description}{hair}</div>
      </details>
    ) : <>
      <div className="talent-pair">
        <Choices label="性别" options={['', '女', '男']} value={attributes.gender} onChange={change('gender')} />
        <label>
          <span className="talent-label">族裔 / 地区</span>
          <Input value={attributes.heritage ?? ''} onChange={e => change('heritage')(e.target.value)} placeholder="可选" />
        </label>
      </div>
      <Choices label="肤色" options={Object.keys(SKINS)} colors={SKINS} value={attributes.skin_tone} onChange={change('skin_tone')} />
      <Choices label="身材" options={['纤细', '匀称', '健美', '丰满', '大码']} value={attributes.body_type} onChange={change('body_type')} />
      {description}
      {hair}
    </>}
  </>
}
