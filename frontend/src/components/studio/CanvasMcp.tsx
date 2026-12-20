import '@/styles/canvasMcp.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { assistantIdentity, brandFor } from '@/lib/brandMarks'
import { canvasInstallPrompt, canvasTokenInstallPrompt, mcpEnvironment } from '@/lib/canvasPairing'
import { Check, CheckCircle2, ChevronDown, Copy, Ellipsis, ExternalLink, Layers, LoaderCircle, PanelsTopLeft, PlugZap, Plus, RotateCw, Trash2, Unplug } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useAuthStore } from '@/stores/auth'
import { useT } from '@/stores/locale'
import {
  useCanvasConnection, issueCanvasGrant, disconnectCanvas, revokeCanvasGrant, refreshMcpState,
  createAgentToken, revokeAgentToken, rotateAgentToken, type Assistant,
} from '@/stores/canvasConnection'
import { useWorkspaceDirectory, loadWorkspaces, recordTime } from '@/stores/workspacePrefs'
import { AssistantLogo, CanvasMcpSetup } from './CanvasMcpSetup'

type Board = { session: number; name: string; conflict: boolean }
type Instruction = {
  client: string
  name: string
  text: string
  agent?: Assistant
  code: string
}

function isCurrent(instruction: Instruction) {
  const { code, agents, expires } = useCanvasConnection.getState()
  const { agent } = instruction
  return code === instruction.code && Date.now() < expires &&
    (!agent || agents.some(a => a.id === agent.id && a.tokenPrefix === agent.tokenPrefix))
}

// A client can have several independent authorizations. Group them only for
// display, keeping each token's role, activity and management actions intact.
function groupAssistants(agents: Assistant[], running: Record<string, number>) {
  const groups = new Map<string, Assistant[]>()
  for (const agent of agents) {
    const client = agent.client.toLowerCase()
    const key = client === 'mcp' ? assistantIdentity(agent).mark ?? agent.name : client
    const members = groups.get(key) ?? []
    members.push(agent)
    groups.set(key, members)
  }
  const rank = (a: Assistant) => a.attached ? running[a.id] ? 2 : 1 : 0
  return Array.from(groups, ([key, members]) => ({
    key, members: members.sort((a, b) => rank(b) - rank(a) || b.lastSeen - a.lastSeen),
  }))
}

export function CanvasMcp({ board }: { board?: Board }) {
  const t = useT()
  const { state, grant, agents, shared, running, busy } = useCanvasConnection()
  const userId = useAuthStore(s => s.user?.id)
  const { selected } = useWorkspaceDirectory()
  const env = useMemo(() => mcpEnvironment(), [])
  const [open, setOpen] = useState(false)
  const attached = groupAssistants(agents.filter(a => a.attached), running).map(g => g.members[0])
  const marks = [...new Set(attached.map(a => assistantIdentity(a).mark))].slice(0, 3)
  const pending = shared && state !== 'on' ? '已授权' : state !== 'on' && agents.length ? '重连中' : '等待接入'

  useEffect(() => {
    const session = board?.session
    return () => {
      const { grant } = useCanvasConnection.getState()
      if (grant?.scope === 'canvas' && grant.session === session) disconnectCanvas()
    }
  }, [board?.session, board?.conflict])

  return <>
    <Button className="studio-mcp" data-connection={state} data-busy={busy} aria-busy={busy} variant="outline"
      title={t('管理 MCP 连接') + ' · ' + env.host} onClick={() => setOpen(true)}>
      {state === 'on' && marks.length > 0
        ? <span className="mcp-stack">{marks.map(mark => <AssistantLogo key={mark ?? 'unknown'} mark={mark} />)}</span>
        : <PlugZap size={15} />}
      MCP{env.env === 'dev' ? '·' + t('开发') : ''}{attached.length ? <span className="mcp-total">{attached.length}</span> : grant ? ' · ' + t(pending) : ''}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="mcp-dialog max-h-[92dvh] max-w-[560px] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0">
        <ConnectionPanel key={JSON.stringify([userId, selected, board?.session])} board={board} close={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  </>
}

function ConnectionPanel({ board, close }: { board?: Board; close: () => void }) {
  const t = useT()
  const navigate = useNavigate()
  const env = useMemo(() => mcpEnvironment(), [])
  const { grant, agents, running, error, shared, state } = useCanvasConnection()
  const { selected, loaded, list } = useWorkspaceDirectory()
  const userId = useAuthStore(s => s.user?.id)
  const workspace = selected ? list.find(space => space.id === selected) : list[0]
  const panel = useRef<HTMLDivElement>(null)
  const [wholeSpace, setWholeSpace] = useState(!board)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [expanded, setExpanded] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [working, setWorking] = useState(false)
  const [failure, setFailure] = useState('')
  const [instruction, setInstruction] = useState<Instruction>()
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const inSpace = grant ? grant.scope === 'workspace' : wholeSpace
  const scopeName = inSpace ? workspace?.name ?? grant?.name : board?.name
  const blocked = inSpace
    ? !workspace ? loadFailed || loaded ? '无法确认工作空间，请刷新后重试。' : '正在读取工作空间…'
      : workspace.role === 'viewer' ? '你在这个工作空间只有查看权限。' : ''
    : board?.conflict ? '当前画布已在其他位置更新，请先解决保存冲突。' : ''
  const receipt = instruction && isCurrent(instruction) ? instruction : undefined
  const managing = !!grant && agents.length > 0 && !adding && !receipt
  const disabled = loading || working
  const warning = failure || blocked || error

  useEffect(() => {
    if (userId && selected && !loaded) void loadWorkspaces(userId).catch(() => setLoadFailed(true))
  }, [userId, selected, loaded])
  useEffect(() => {
    void refreshMcpState(true).finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    if (instruction && !receipt) setInstruction(undefined)
  }, [instruction, receipt])

  function changeView(add: boolean) {
    setInstruction(undefined)
    setCopied(false)
    setManual(false)
    setFailure('')
    setAdding(add)
  }

  async function perform(action: () => Promise<void>) {
    if (disabled) return
    setWorking(true)
    setFailure('')
    try {
      await action()
    } catch (err) {
      setFailure(err instanceof Error ? err.message : '连接失败，请重试。')
    } finally {
      setWorking(false)
    }
  }

  async function copy(next: Instruction) {
    if (!panel.current?.isConnected) return
    if (!isCurrent(next)) throw new Error('授权已过期，请重新连接。')
    setInstruction(next)
    setManual(false)
    try {
      await navigator.clipboard.writeText(next.text)
      setCopied(true)
    } catch {
      // Keep the same instruction for retries. A denied clipboard must not issue another grant.
      setCopied(false)
    }
  }

  function connect(client: string, name: string, previous?: Assistant) {
    if (blocked) return
    if (previous && !window.confirm(previous.name + '\n' + t('旧指令将立即失效，仅此助手需要重新连接。继续吗？'))) return
    void perform(async () => {
      if (inSpace && workspace) {
        const result = previous
          ? await rotateAgentToken(previous.id)
          : await createAgentToken(client, name, workspace.name, navigate)
        const { code, agents } = useCanvasConnection.getState()
        const agent = agents.find(a => a.id === result.agent.id)
        if (!agent) throw new Error('连接范围已变更，请重试。')
        const text = canvasTokenInstallPrompt(result.origin, result.agentToken, agent.client, agent.name)
        await copy({ client: agent.client, name: agent.name, text, code, agent })
      } else if (!inSpace && board) {
        if (!useCanvasConnection.getState().grant) {
          issueCanvasGrant({ scope: 'canvas', name: board.name, session: board.session, workspaceId: selected }, navigate)
        }
        const live = useCanvasConnection.getState()
        if (live.grant?.scope !== 'canvas' || live.grant.session !== board.session || live.grant.workspaceId !== selected) {
          throw new Error(live.error || '连接范围已变更，请重试。')
        }
        const text = canvasInstallPrompt(env.origin, live.code, { client, name })
        await copy({ client, name, text, code: live.code })
      }
    })
  }

  function agentStatus({ id, attached: online }: Assistant) {
    const active = online && !!running[id]
    return <span className="mcp-state" data-attached={online} data-running={active}>
      {active && <span className="mcp-equalizer" aria-hidden><i /><i /><i /></span>}
      {t(shared && state !== 'on' ? '已授权' : active ? '使用中' : online ? '已接入' : '离线')}
    </span>
  }

  function remove(agent?: Assistant) {
    const message = agent ? agent.name + '\n' + t('仅断开此助手，其他助手不受影响。确定撤销吗？')
      : t(inSpace ? '此工作空间在当前环境下的所有助手都将断开，旧指令将失效。确定撤销吗？' : '将断开当前画布的所有助手，旧指令将失效。确定结束吗？')
    if (!window.confirm(message)) return
    void perform(async () => {
      if (agent) await revokeAgentToken(agent.id)
      else {
        await revokeCanvasGrant()
        setWholeSpace(!board)
      }
      changeView(false)
    })
  }

  return <>
    <div className="flex items-center gap-3 px-6 pt-5 pr-12 pb-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-lime/35 text-mark">
        <PlugZap size={20} />
      </span>
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <DialogTitle className="text-lg">{t(managing ? '管理 AI 助手' : '连接 AI 助手')}</DialogTitle>
          <span className="mcp-env" data-env={env.env} title={env.host}>{t(env.label)}</span>
        </div>
        <DialogDescription className={managing || receipt ? 'sr-only' : 'leading-5'}>
          {t(managing ? '管理已授权的助手' : '复制指令，粘贴到助手对话中即可连接。')}
        </DialogDescription>
      </div>
    </div>
    <div ref={panel} className="mcp-body grid min-w-0 gap-4 overflow-y-auto overscroll-contain border-y border-line px-6 py-5 text-[13px] leading-5">
      {receipt ? <div className="grid min-w-0 gap-4">
        <div className="mcp-receipt" role="status">
          <AssistantLogo mark={brandFor(receipt.client)?.mark} />
          <div className="min-w-0">
            <strong translate="no" className="block truncate text-sm">{receipt.name}</strong>
            <p className="text-xs text-mute">{t(inSpace ? '整个工作空间' : '仅当前画布')} · <span translate="no">{scopeName}</span></p>
          </div>
          {copied && <span className="ml-auto flex shrink-0 items-center gap-1 font-semibold text-mark"><CheckCircle2 size={15} />{t('已复制')}</span>}
        </div>
        <div className="grid gap-1">
          <strong className="text-sm">{t(copied ? '把指令粘贴到助手对话中并发送' : '无法自动复制，请重试或手动复制。')}</strong>
          <p className="text-mute">{t('请保持此页面打开。关闭弹窗不会断开连接。')}</p>
        </div>
        {!copied && <div className="grid gap-2">
          <Button variant="outline" onClick={() => setManual(!manual)}>{t(manual ? '隐藏指令' : '显示指令以手动复制')}</Button>
          {manual && <textarea readOnly autoFocus onFocus={e => e.target.select()} value={receipt.text} translate="no"
            aria-label={t('手动复制')} className="h-28 rounded-lg border border-line p-2 text-xs" />}
        </div>}
      </div> : managing ? <>
        <div className="flex min-w-0 items-center gap-2 font-semibold">
          {inSpace ? <Layers size={16} /> : <PanelsTopLeft size={16} />}
          <span className="shrink-0">{t(inSpace ? '整个工作空间' : '仅当前画布')}</span>
          <span className="truncate font-normal text-mute" translate="no">{scopeName}</span>
        </div>
        <ul className="mcp-assistants">
          {groupAssistants(agents, running).map(({ key, members }) => {
            const multiple = members.length > 1
            const show = expanded.includes(key)
            const primary = members[0]
            const { mark, title } = assistantIdentity(primary)
            return <li key={key}>
              {multiple && <button type="button" className="mcp-group" aria-expanded={show}
                onClick={() => setExpanded(keys => show ? keys.filter(k => k !== key) : [...keys, key])}>
                <AssistantLogo mark={mark} />
                <strong className="min-w-0 flex-1 truncate text-left text-sm" translate="no">{title}</strong>
                <span className="text-xs text-mute">{t('授权记录')} · {members.length}</span>
                {agentStatus(primary)}
                <ChevronDown size={15} className={show ? 'rotate-180' : ''} />
              </button>}
              {(!multiple || show) && members.map(agent => {
                const { id, name, tokenPrefix, expiresAt, lastSeen } = agent
                const { detail } = assistantIdentity(agent)
                return <div key={id} className="mcp-member">
                  {!multiple && <AssistantLogo mark={mark} />}
                  <div className="min-w-0 flex-1" translate="no" title={name}>
                    <strong className="block truncate text-sm font-semibold">{multiple ? name : title}</strong>
                    {multiple ? <p className="truncate text-xs text-mute">{recordTime(new Date(lastSeen).toISOString())}</p>
                      : detail && <p className="truncate text-xs text-mute">{detail}</p>}
                  </div>
                  {agentStatus(agent)}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="icon" size="icon" disabled={disabled} aria-label={t('管理助手') + ' · ' + name}><Ellipsis /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="mcp-options">
                      <div className="grid gap-1 px-2 py-1.5 text-xs text-mute">
                        <strong className="break-words text-editor-text" translate="no">{name}</strong>
                        <span>{t('最近活动')} {recordTime(new Date(lastSeen).toISOString())}</span>
                        {expiresAt && <span>{t('有效至')} {recordTime(expiresAt)}</span>}
                        {!tokenPrefix && <span>{t('此连接只能统一结束。')}</span>}
                      </div>
                      {inSpace && tokenPrefix && <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem disabled={!!blocked} onSelect={() => connect(agent.client, name, agent)}><RotateCw />{t('重新授权并复制指令')}</DropdownMenuItem>
                        <DropdownMenuItem className="text-hot" onSelect={() => remove(agent)}><Trash2 />{t('撤销授权')}</DropdownMenuItem>
                      </>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              })}
            </li>
          })}
        </ul>
        <p className="text-xs text-mute">{t(inSpace ? '已授权的助手可自动重连，无需重复添加。' : '刷新或离开画布后失效')}</p>
      </> : <CanvasMcpSetup canChooseScope={!!board && !grant} inSpace={inSpace} scopeName={scopeName}
        disabled={disabled} agents={agents} onScope={space => { setWholeSpace(space); setFailure('') }}
        onConnect={connect} />}
      {warning && <p role="alert" className="text-xs text-hot">{t(warning)}</p>}
    </div>
    <DialogFooter className="mcp-footer items-center px-6 py-4">
      {receipt ? <>
        <Button variant="ghost" className="mr-auto" disabled={disabled} onClick={() => changeView(true)}><Plus />{t('添加助手')}</Button>
        <Button variant={copied ? 'outline' : 'default'} disabled={disabled} onClick={() => void perform(() => copy(receipt))}>
          <Copy />{t(copied ? '再次复制' : '重试复制')}
        </Button>
        <Button variant={copied ? 'default' : 'outline'} disabled={disabled} onClick={close}>{t('完成')}</Button>
      </> : <>
        {!grant ? <Button asChild variant="outline" className="mcp-help">
          <a href="/mcp.txt" target="_blank" rel="noreferrer" aria-label={t('查看安装说明')}><ExternalLink /><span>{t('安装说明')}</span></a>
        </Button> : adding && agents.length > 0 ? <Button variant="outline" onClick={() => changeView(false)} disabled={disabled}>{t('返回')}</Button>
          : <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="mcp-more" disabled={disabled} aria-label={t('更多选项')}><Ellipsis /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="mcp-options">
              <DropdownMenuItem asChild><a href="/mcp.txt" target="_blank" rel="noreferrer"><ExternalLink />{t('查看安装说明')}</a></DropdownMenuItem>
              <DropdownMenuItem className="text-hot" onSelect={() => remove()}>
                <Unplug />{t(inSpace ? '撤销全部授权' : '结束画布连接')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>}
        {managing
          ? <Button className="flex-1" disabled={disabled || !!blocked} onClick={() => changeView(true)}><Plus />{t('添加助手')}</Button>
          : <Button form="mcp-connect" type="submit" className="flex-1" disabled={disabled || !!blocked}>
            {disabled ? <LoaderCircle className="animate-spin" /> : <Copy />}{t('复制连接指令')}
          </Button>}
      </>}
    </DialogFooter>
  </>
}
