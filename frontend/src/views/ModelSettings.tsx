import { RatioPicker } from '@/components/ui/RatioPicker'
import { ChevronDown } from 'lucide-react'
import { ModelPicker, OfficialStar } from '@/components/studio/ModelPicker'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuthStore } from '@/stores/auth'
import { useEngineStore } from '@/stores/engine'
import { ModelIcon } from '@/components/studio/ModelIcon'
import { OP_SPECS, type ParamSpec } from '@/lib/opNodes'
import { useStudioStore } from '@/stores/studio'
import { costLabel, estimateTool } from '@/lib/cost'
import { findModel, modelDisplay, modelPriceLabel, type ModelOption } from '@/lib/models'
import {
  allowedOptions,
  effectiveRoleModel,
  emptyDefaults,
  resolveNode,
  roleModalities,
  roles,
  saveDefaults,
  supports,
  type Role,
  type Value,
} from '@/lib/creationDefaults'
import {
  isDefaultDirectEditModel,
  matchViralModelKey,
  pickDefaultViralModeModel,
  viralModeAllowedModels,
  viralModeDefaultPool,
  viralModeEligibleModels,
  type ViralModesConfig,
  type ViralWorkMode,
} from '@/lib/viralModes'
import { toast } from '@/lib/toast'
import { Setting, SettingsHeading } from './Preferences'

const configurable = (p: ParamSpec) => !['text', 'prompt', 'talent'].includes(p.type)
const tools = OP_SPECS.filter((s) => s.params.some(configurable))
const choices = (p: ParamSpec) =>
  p.type === 'toggle'
    ? [
        { value: true, label: '开启' },
        { value: false, label: '关闭' },
      ]
    : p.type === 'select' || p.type === 'segment'
      ? p.options
      : []

function ModelChoice({
  role,
  label,
  value,
  iconCode,
  inherited,
  change,
  sub,
}: {
  role: Role
  label: string
  value?: string
  iconCode?: string
  inherited: string
  change: (code: string) => void
  sub: string
}) {
  const models = useEngineStore((s) => s.models)
  const selected = findModel(models.filter((m) => supports(m, role)), value)
  const title = value ? selected ? modelDisplay(selected) : '模型暂不可用' : inherited
  return (
    <Setting label={label} sub={sub}>
      <div className="row model-choice">
        <ModelPicker
          modalities={roleModalities(role)}
          filter={(model) => supports(model, role)}
          value={value ? [selected?.code ?? value] : []}
          onChange={(codes) => change(codes[0] ?? '')}
          align="end"
          autoLabel={inherited}
          autoHint={iconCode && !value ? modelDisplay(findModel(models, iconCode), iconCode) : '使用上级默认配置'}
          trigger={
            <button type="button" className="model-trigger" aria-label={label + ' · ' + title} title={title}>
              <ModelIcon code={selected?.id || value || iconCode} brand={selected?.brand} size={17} />
              <span>{title}</span>
              {selected?.official && <OfficialStar />}
              <ChevronDown size={14} />
            </button>
          }
        />
      </div>
    </Setting>
  )
}

export function ModelSettings({ admin, openEngine }: { admin: boolean; openEngine: () => void }) {
  const settings = useAuthStore((s) => s.user?.creation_defaults)
  const models = useEngineStore((s) => s.models)
  const defaults = useEngineStore((s) => s.defaults)
  const loading = useEngineStore((s) => s.loading)
  const prefs = useStudioStore((s) => s.prefs)
  const scope = admin ? 'platform' : 'personal'
  const saved = settings?.[scope]
  const [draft, setDraft] = useState(saved ?? emptyDefaults())
  const [tool, setTool] = useState(tools[0].tool)
  const [busy, setBusy] = useState(false)
  if (!settings || !saved) return <div className="sheet">无法读取账号配置，请刷新页面或检查服务版本。</div>
  const spec = tools.find((s) => s.tool === tool)!
  const node = draft.nodes[tool] ?? {}
  const platform = admin ? draft : settings.platform
  const active = { platform, personal: admin ? emptyDefaults() : draft }
  const resolved = resolveNode(spec, active, models)
  const args = { ...spec.defaults, ...resolved }
  const effective = (role: Role, code?: string) =>
    effectiveRoleModel(role, models, defaults, admin ? undefined : draft, platform, code)
  for (const p of spec.params) {
    if (p.type !== 'model') continue
    const selected = effective(p.modality, args[p.key])
    if (selected) args[p.key] = selected.code
  }
  const model = findModel(models, args.model)
  const visionTools = ['rank_candidates', 'qa_check', 'talent_pack']
  const vision = effective('vision')
  const implicit = visionTools.includes(tool) ? vision : undefined
  const total = estimateTool(tool, {
    text_model: effective('text')?.code,
    vision_model: vision?.code,
    ...args,
  })
  const missing = spec.params.some((p) => p.type === 'model' && (!p.when || p.when(args)) && !args[p.key])
  const price = !total.calls ? '0 积分'
    : missing || !models.length || (visionTools.includes(tool) && !vision) ? '积分待估'
    : costLabel(total, '预计 ')
  const setParam = (key: string, value?: Value) => {
    const updated = { ...node }
    if (value === undefined) delete updated[key]
    else updated[key] = value
    const nodes = { ...draft.nodes }
    if (Object.keys(updated).length) nodes[tool] = updated
    else delete nodes[tool]
    setDraft({ ...draft, nodes })
  }
  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      const next = await saveDefaults(scope, draft)
      setDraft(next)
      toast.success(admin ? '平台默认值已保存' : '个人默认值已保存')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const order: Record<string, number> = { model: 0, aspect_ratio: 1, resolution: 2 }
  const fields = spec.params
    .filter((p) => configurable(p) && (!p.when || p.when(args)))
    .sort((a, b) => (order[a.key] ?? 3) - (order[b.key] ?? 3))
  return (
    <>
      <SettingsHeading
        title={admin ? '模型与节点默认值' : '模型与节点'}
        section={admin ? 'platform' : 'models'}
        save={save}
        reset={() => setDraft(saved)}
        busy={busy}
      />
      <fieldset disabled={busy} className="settingsbody" style={{ minWidth: 0 }}>
        <div className="sheet">
          <div className="between">
            <h2>默认模型</h2>
            {admin ? (
              <Link className="action" to="/bm/engine">
                上游引擎
              </Link>
            ) : (
              <button className="action" onClick={openEngine}>
                积分与引擎
              </button>
            )}
          </div>
          {!models.length && (
            <small>{loading ? '正在读取模型目录…' : '暂无可用模型，请检查引擎连接。仍可配置节点参数。'}</small>
          )}
          {(Object.keys(roles) as Role[]).map((role) => {
            const value = draft.models[role]
            const current = effective(role)
            const resolution = role === 'video' ? prefs.videoResolution : role === 'image' ? prefs.resolution : ''
            const sub = current
              ? ['当前', modelDisplay(current), resolution, modelPriceLabel(current, resolution, prefs.duration)].filter(Boolean).join(' · ')
              : loading ? '正在读取默认模型…' : '未配置可用默认模型 · 积分待估'
            return (
              <ModelChoice
                key={role}
                role={role}
                label={roles[role]}
                value={value}
                iconCode={current?.code}
                inherited={admin ? '引擎自动' : '跟随平台'}
                sub={sub}
                change={(code) => {
                  const next = { ...draft.models }
                  if (code) next[role] = code
                  else delete next[role]
                  setDraft({ ...draft, models: next })
                }}
              />
            )
          })}
        </div>
        {admin && (
          <ViralModeModelSettings
            models={models}
            config={draft.viral_modes}
            onChange={(viral_modes) => {
              const next = { ...draft }
              if (viral_modes && Object.keys(viral_modes).length) next.viral_modes = viral_modes
              else delete next.viral_modes
              setDraft(next)
            }}
          />
        )}
        <div className="sheet node-defaults">
          <div className="between">
            <h2>节点默认值</h2>
            <div className="field">
              <select aria-label="选择节点" value={tool} onChange={(e) => setTool(e.target.value)}>
                {tools.map((s) => (
                  <option key={s.tool} value={s.tool}>
                    {s.title}
                    {draft.nodes[s.tool] ? ' · 已设置' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <small>默认运行 · {implicit && modelDisplay(implicit) + ' · '}{price} · 按单份输入估算</small>
          {fields.map((p) => {
            const value = node[p.key]
            const current = p.type === 'model' ? effective(p.modality, args[p.key]) : undefined
            if (p.type === 'model')
              return (
                <ModelChoice
                  key={p.key}
                  role={p.modality}
                  label={p.label}
                  iconCode={current?.code}
                  value={String(value ?? '')}
                  inherited={'跟随' + roles[p.modality]}
                  sub={current ? '当前 · ' + modelDisplay(current) + ' · ' + modelPriceLabel(current, args.resolution, args.duration) : '暂无默认模型 · 积分待估'}
                  change={(v) => setParam(p.key, v || undefined)}
                />
              )
            const inherited = args[p.key]
            const options = choices(p)
            const allowed = allowedOptions(p, model)
            const display = options.find((o) => o.value === inherited)?.label ?? inherited
            const sub =
              '当前 · ' + (display ?? (p.type === 'toggle' ? '关闭' : '默认'))
            const range = p.type === 'number' ? p.min + ' – ' + p.max + (p.unit ?? '') : ''
            return (
              <Setting key={p.key} label={p.label} sub={range ? sub + '　' + range : sub}>
                <div className="field">
                  {p.display?.widget === 'ratio-grid' ? (
                    <RatioPicker label={p.label} value={String(value ?? '')} className="min-w-32"
                      display={{ ...p.display, primary: p.display.primary && ['', ...p.display.primary] }}
                      options={[{ value: '', label: '跟随默认值' }, ...options.map(o => ({
                        value: String(o.value), label: o.label,
                        disabled: !!allowed && o.value !== 'auto' && !allowed.includes(String(o.value)),
                      }))]}
                      onChange={v => setParam(p.key, v || undefined)} />
                  ) : p.type === 'number' ? (
                    <input
                      type="number"
                      aria-label={p.label}
                      min={p.min}
                      max={p.max}
                      step={p.step ?? 1}
                      placeholder="跟随默认值"
                      value={value === undefined ? '' : Number(value)}
                      onChange={(e) => setParam(p.key, e.target.value === '' ? undefined : e.target.valueAsNumber)}
                    />
                  ) : (
                    <select
                      aria-label={p.label}
                      value={value === undefined ? '' : JSON.stringify(value)}
                      onChange={(e) => setParam(p.key, e.target.value === '' ? undefined : JSON.parse(e.target.value))}
                    >
                      <option value="">跟随默认值</option>
                      {options.map((o) => {
                        const disabled = !!allowed && o.value !== 'auto' && !allowed.includes(String(o.value))
                        return (
                          <option key={String(o.value)} value={JSON.stringify(o.value)} disabled={disabled}>
                            {o.label}
                            {disabled ? ' · 不支持' : ''}
                          </option>
                        )
                      })}
                    </select>
                  )}
                </div>
              </Setting>
            )
          })}
        </div>
      </fieldset>
    </>
  )
}

function ViralModeModelSettings({
  models,
  config,
  onChange,
}: {
  models: ModelOption[]
  config?: ViralModesConfig
  onChange: (next?: ViralModesConfig) => void
}) {
  const [mode, setMode] = useState<ViralWorkMode>('direct_edit')
  const eligible = viralModeEligibleModels(mode, models)
  const builtinPool = viralModeDefaultPool(mode, models)
  const allowed = viralModeAllowedModels(mode, models, config)
  const modeCfg = config?.[mode]
  const activeDefault = pickDefaultViralModeModel(mode, allowed, config)
  const builtinDefault = pickDefaultViralModeModel(mode, allowed)
  const isCustomList = !!(modeCfg?.allowed_models && modeCfg.allowed_models.length > 0)

  const commitMode = (nextDefault?: string, nextAllowed?: string[]) => {
    const next: ViralModesConfig = { ...(config ?? {}) }
    const cleanAllowed = nextAllowed?.length ? Array.from(new Set(nextAllowed)) : undefined
    let cleanDefault = nextDefault?.trim() || undefined
    if (cleanDefault && cleanAllowed?.length && !cleanAllowed.includes(cleanDefault)) {
      cleanDefault = undefined
    }
    if (!cleanDefault && !cleanAllowed?.length) {
      delete next[mode]
    } else {
      next[mode] = {
        ...(cleanDefault ? { default_model: cleanDefault } : {}),
        ...(cleanAllowed?.length ? { allowed_models: cleanAllowed } : {}),
      }
    }
    onChange(Object.keys(next).length ? next : undefined)
  }

  const toggleAllowed = (target: ModelOption) => {
    const checked = allowed.some((m) => m.code === target.code)
    const nextModels = checked
      ? allowed.filter((m) => m.code !== target.code)
      : [...allowed, target]
    if (!nextModels.length) {
      toast.error('每个模式至少保留 1 个可用模型')
      return
    }
    const nextCodes = nextModels.map((m) => m.code)
    const defaultCode = modeCfg?.default_model && nextModels.some((m) => matchViralModelKey(m, modeCfg.default_model))
      ? nextModels.find((m) => matchViralModelKey(m, modeCfg.default_model))?.code
      : undefined
    commitMode(defaultCode, nextCodes)
  }

  const selectAll = () => {
    const nextCodes = eligible.map((m) => m.code)
    commitMode(modeCfg?.default_model, mode === 'remake' ? undefined : nextCodes)
  }

  const resetBuiltin = () => {
    commitMode(undefined, undefined)
  }

  const countLabel = (m: ViralWorkMode) => {
    const a = viralModeAllowedModels(m, models, config).length
    const e = viralModeEligibleModels(m, models).length
    return e ? `${a}/${e}` : '0'
  }

  return (
    <div className="sheet" data-testid="bm-viral-modes">
      <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2>爆款复刻模式模型配置</h2>
          <small style={{ display: 'block', marginTop: 2 }}>
            {mode === 'direct_edit'
              ? '原片复刻默认仅开放 Wan 3.0 / Magi-2 / HappyWan / Seedance 系列；可手动勾选开放列表并指定默认模型。'
              : '分镜跟拍为当前既有复刻模式，默认开放全部视频模型；可按需勾选开放列表并指定默认模型。'}
          </small>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {([
            ['direct_edit', '原片复刻'],
            ['remake', '分镜跟拍'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={'action' + (mode === id ? ' primary' : '')}
              aria-pressed={mode === id}
              onClick={() => setMode(id)}
            >
              {label} · {countLabel(id)}
            </button>
          ))}
        </div>
      </div>

      {!eligible.length ? (
        <small>暂无可用视频模型，请先检查引擎连接。</small>
      ) : (
        <>
          <Setting
            label={mode === 'direct_edit' ? '原片复刻默认模型' : '分镜跟拍默认模型'}
            sub={
              activeDefault
                ? '当前生效 · ' + modelDisplay(activeDefault) + (modeCfg?.default_model ? '（已手动指定）' : '（自动推荐）')
                : '暂无可用模型'
            }
          >
            <div className="field">
              <select
                aria-label={mode === 'direct_edit' ? '原片复刻默认模型' : '分镜跟拍默认模型'}
                value={modeCfg?.default_model && allowed.some((m) => matchViralModelKey(m, modeCfg.default_model))
                  ? allowed.find((m) => matchViralModelKey(m, modeCfg.default_model))?.code ?? ''
                  : ''}
                onChange={(e) => commitMode(e.target.value || undefined, isCustomList ? allowed.map((m) => m.code) : undefined)}
              >
                <option value="">
                  自动推荐{builtinDefault ? ' · ' + modelDisplay(builtinDefault) : ''}
                </option>
                {allowed.map((m) => (
                  <option key={m.code} value={m.code}>
                    {modelDisplay(m)} · {modelPriceLabel(m)}
                  </option>
                ))}
              </select>
            </div>
          </Setting>

          <div className="between" style={{ marginTop: 14, marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
            <small>
              可选模型列表（已勾选 {allowed.length} / {eligible.length}
              {!isCustomList && mode === 'direct_edit' ? ` · 内置推荐 ${builtinPool.length} 个` : ''}）
            </small>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="action" onClick={selectAll}>
                全选
              </button>
              <button type="button" className="action" onClick={resetBuiltin}>
                恢复推荐默认
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
              gap: 8,
            }}
          >
            {eligible.map((m) => {
              const checked = allowed.some((item) => item.code === m.code)
              const isDef = activeDefault?.code === m.code
              const recommended = mode === 'direct_edit' && isDefaultDirectEditModel(m)
              return (
                <div
                  key={m.code}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 9,
                    padding: '10px 11px',
                    borderRadius: 10,
                    border: '1px solid var(--line)',
                    background: checked ? 'var(--bg)' : 'transparent',
                    opacity: checked ? 1 : 0.62,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-label={`${mode === 'direct_edit' ? '原片复刻' : '分镜跟拍'} 开放 ${modelDisplay(m)}`}
                    style={{
                      marginTop: 2,
                      flexShrink: 0,
                      appearance: 'auto',
                      WebkitAppearance: 'checkbox',
                      width: 16,
                      height: 16,
                      accentColor: 'var(--olive, #84cc16)',
                      cursor: 'pointer',
                    }}
                    onChange={() => toggleAllowed(m)}
                  />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <ModelIcon code={m.id || m.code} brand={m.brand} size={15} />
                      <b style={{ fontSize: 13 }}>{modelDisplay(m)}</b>
                      {isDef && <span className="tag ok" style={{ fontSize: 10, padding: '1px 6px' }}>默认</span>}
                      {recommended && !isDef && <span className="tag" style={{ fontSize: 10, padding: '1px 6px' }}>推荐</span>}
                    </div>
                    <small style={{ display: 'block', marginTop: 3, lineHeight: 1.35 }}>
                      {m.brand} · {modelPriceLabel(m)}
                      {m.maxReferenceVideos > 0 ? (m.billReferenceVideo ? ' · 参考视频计费' : ' · 参考免加费') : ' · 首帧模式'}
                    </small>
                    {checked && !isDef && (
                      <button
                        type="button"
                        style={{
                          marginTop: 5,
                          padding: 0,
                          border: 0,
                          background: 'transparent',
                          fontSize: 11,
                          color: 'var(--accent, #2563eb)',
                          cursor: 'pointer',
                        }}
                        onClick={() => commitMode(m.code, isCustomList ? allowed.map((x) => x.code) : undefined)}
                      >
                        设为默认
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
