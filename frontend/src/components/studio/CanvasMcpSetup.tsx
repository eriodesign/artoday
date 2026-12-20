import { useState } from 'react'
import { Bot, Check, Layers, PanelsTopLeft, ShieldCheck } from 'lucide-react'
import { brandFor } from '@/lib/brandMarks'
import { useT } from '@/stores/locale'

const clients = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'claude-desktop', label: 'Claude Desktop' },
  { id: 'mcp', label: '其他客户端' },
]

export function AssistantLogo({ mark }: { mark?: string }) {
  const [failed, setFailed] = useState<string>()
  return <span className="mcp-logo" aria-hidden>
    {mark && mark !== failed
      ? <img alt="" src={'/model-brands/' + mark + '.svg'} onError={() => setFailed(mark)} />
      : <Bot />}
  </span>
}

type SetupProps = {
  canChooseScope: boolean
  inSpace: boolean
  scopeName?: string
  onScope: (space: boolean) => void
  disabled: boolean
  agents: { client: string; name: string }[]
  onConnect: (client: string, name: string) => void
}

export function CanvasMcpSetup({ canChooseScope, inSpace, scopeName, onScope, disabled, agents, onConnect }: SetupProps) {
  const t = useT()
  const [client, setClient] = useState(clients[0])
  const [name, setName] = useState('')
  const base = client.id === 'mcp' ? t('其他客户端') : client.label
  const existing = agents.filter(a => a.client.toLowerCase() === client.id)
  const chosenName = name.trim() || base
  const duplicate = existing.some(a => a.name.normalize('NFKC').toLowerCase() === chosenName.normalize('NFKC').toLowerCase())
  const needsName = existing.length > 0
  const [attempted, setAttempted] = useState(false)
  const invalid = duplicate || (needsName && !name.trim())

  return <form id="mcp-connect" className="grid min-w-0 gap-5" onSubmit={e => {
    e.preventDefault()
    if (disabled) return
    if (invalid) {
      setAttempted(true)
      e.currentTarget.querySelector<HTMLInputElement>('input[type=text]')?.focus()
      return
    }
    onConnect(client.id, chosenName)
  }}>
    <div className="grid min-w-0 gap-2">
      {canChooseScope && <fieldset disabled={disabled} className="mcp-scope">
        <legend>{t('授权范围')}</legend>
        {[false, true].map(space => {
          const Icon = space ? Layers : PanelsTopLeft
          return <label key={String(space)}>
            <input type="radio" name="mcp-scope" className="sr-only" checked={space === inSpace} onChange={() => onScope(space)} />
            <Icon size={16} aria-hidden />
            <span>{t(space ? '整个工作空间' : '仅当前画布')}</span>
            <Check size={15} aria-hidden />
          </label>
        })}
      </fieldset>}
      <div className="mcp-target">
        {!canChooseScope && (inSpace ? <Layers size={15} /> : <PanelsTopLeft size={15} />)}
        {!canChooseScope && <strong>{t(inSpace ? '整个工作空间' : '仅当前画布')}</strong>}
        {scopeName && <span className="truncate" translate="no" title={scopeName}>{scopeName}</span>}
        <span>{t(inSpace ? '最长 1 年，重启后可重连' : '刷新或离开画布后失效')}</span>
      </div>
    </div>
    <fieldset disabled={disabled} className="mcp-clients">
      <legend>{t('选择助手')}</legend>
      {clients.map(item => <label key={item.id}>
        <input type="radio" name="mcp-client" className="sr-only" value={item.id} checked={item === client}
          onChange={() => { setClient(item); setAttempted(false) }} />
        <AssistantLogo mark={brandFor(item.id)?.mark} />
        <span translate="no">{item.id === 'mcp' ? t(item.label) : item.label}</span>
        <Check size={14} strokeWidth={2.4} aria-hidden />
      </label>)}
    </fieldset>
    <label className="grid gap-2 font-semibold">
      <span>{t('助手名称')} {!needsName && <span className="font-normal text-mute">{t('（选填）')}</span>}</span>
      <input type="text" id="mcp-assistant-name" disabled={disabled} maxLength={64} autoComplete="off"
        value={name} onChange={e => setName(e.target.value)} placeholder={needsName ? t('助手名称 · 分工') : base}
        aria-required={needsName} aria-invalid={attempted && invalid} aria-describedby={needsName ? 'mcp-existing' : undefined}
        className="min-w-0 rounded-lg border border-line bg-sheet px-3 font-normal outline-none focus:border-mark" />
    </label>
    {needsName && <p id="mcp-existing" role={attempted && invalid ? 'alert' : undefined}
      className={attempted && invalid ? 'text-xs text-hot' : 'text-xs text-mute'}>
      {t('此助手已授权。新增独立授权请填写不同的名称。')}
    </p>}
    <p className="flex items-start gap-2 text-xs leading-5 text-mute">
      <ShieldCheck className="mt-0.5 shrink-0" size={16} />
      {t('仅发给可信助手。助手可编辑画布、访问素材并运行付费任务。')}
    </p>
  </form>
}
