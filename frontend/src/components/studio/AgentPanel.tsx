import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Clapperboard, Images, MessageSquarePlus, Palette, PanelRight, Replace, Wand2 } from 'lucide-react'
import { Segmented } from '@/components/ui/segmented'
import { Chip } from '@/components/ui/chip'
import { ArtodayBot } from '@/components/ui/ArtodayBot'
import { useStudioStore, type StudioMode } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { AGENT_NAME, ENGINE_NAME } from '@/lib/brand'
import { cn } from '@/lib/utils'
import type { OpElement } from '@/types/board'
import { ChatMessage } from './ChatMessage'
import { Composer } from './Composer'
import { PropertiesPanel } from './PropertiesPanel'
import { FlowInspector } from './shell/FlowInspector'

const STARTERS: Array<{ icon: any; title: string; desc: string; mode: StudioMode; prompt: string }> = [
  {
    icon: Images,
    title: '电商主图组',
    desc: '同一商品四种构图',
    mode: 'agent',
    prompt: '以 @图1 的商品为主角，做 4 张 1:1 电商主图：封面主图、户外场景、卖点主图（左侧留白排卖点）、细节特写，保持商品外观一致。',
  },
  {
    icon: Palette,
    title: '品牌视觉套装',
    desc: 'Logo 概念 + 配色 + 海报',
    mode: 'agent',
    prompt: '为一个叫「山野」的精品冷萃咖啡品牌设计一套视觉：2 个 logo 概念方向、1 张品牌主视觉海报（3:4）、1 张产品包装效果图，风格自然、克制、有手作感。',
  },
  {
    icon: Clapperboard,
    title: '分镜短片',
    desc: '先出关键帧再生成视频',
    mode: 'agent',
    prompt: '做一支 3 个镜头的 15 秒新品手表广告：先为每个镜头生成一张 16:9 关键帧，再把每张关键帧生成 5 秒视频，镜头之间风格统一。',
  },
  {
    icon: Replace,
    title: '换发型 / 换装',
    desc: '@ 两张图，分析后迁移',
    mode: 'agent',
    prompt: '把 @图2 的发型换成 @图1 的发型，脸、衣服和背景保持不变',
  },
  {
    icon: Wand2,
    title: '照片精修',
    desc: '上传后一句话改图',
    mode: 'image',
    prompt: '把背景换成干净的浅灰色摄影棚，补充柔和的轮廓光，保留人物与服装细节不变',
  },
]

function EmptyState() {
  const setMode = useStudioStore((s) => s.setMode)
  const setDraft = useStudioStore((s) => s.setDraft)
  const focusComposer = useStudioUi((s) => s.focusComposer)
  const status = useEngineStore((s) => s.status)

  return (
    <div className="flex min-h-full flex-col justify-end gap-3 pb-1 pt-4">
      <div>
        <div className="mb-2.5 flex items-center overflow-visible">
          <ArtodayBot size={52} state="default" />
        </div>
        <div className="text-base font-bold tracking-[-0.045em]">今天想设计点什么？</div>
        <p className="mt-1 text-xs leading-[1.6] text-mute">
          {AGENT_NAME} 会拆解需求、挑选合适的模型，作品直接排在画布上。选中任意结果，可以在「属性」里看它怎么来的、改参数、只重跑那一步。
        </p>
        {status && !status.has_api_key && (
          <button type="button" onClick={() => useStudioUi.getState().setEngineDialogOpen(true)} className="mt-2 text-left">
            <Chip tone="fail" className="whitespace-normal">{ENGINE_NAME}暂不可用 · 查看状态</Chip>
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-[7px]">
        {STARTERS.map((s) => (
          <button
            key={s.title}
            type="button"
            onClick={() => { setMode(s.mode); setDraft(s.prompt); focusComposer() }}
            className="assistant-starter group rounded-xl border border-line bg-sheet p-2.5 text-left transition-colors hover:border-mark"
          >
            <span className="mb-1.5 grid size-7 place-items-center rounded-lg bg-lime/25 text-mark group-hover:bg-lime/50"><s.icon className="size-4" /></span>
            <div className="text-xs font-[650]">{s.title}</div>
            <div className="mt-0.5 text-[11px] text-mute">{s.desc}</div>
          </button>
        ))}
      </div>
    </div>
  )
}

function PanelIcon({ label, onClick, children, disabled }: { label: string; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label} className="grid size-8 place-items-center rounded-md text-editor-text transition-colors hover:bg-panel disabled:opacity-35 [&_svg]:size-[15px]">
      {children}
    </button>
  )
}

/**
 * The 350 px Artoday Agent panel shows chat and properties. Selecting a workflow node switches to its
 * settings and run log.
 */
export function AgentPanel({ className }: { className?: string }) {
  // Follow only the selected node. The chat must not re-render on every board change.
  const selectedOp = useBoardStore((s) => {
    const el = s.selectedIds.length === 1 ? s.get(s.selectedIds[0]) : undefined
    return el?.kind === 'op' ? (el as OpElement) : null
  })
  const [chatFor, setChatFor] = useState<string | null>(null)
  const inspecting = !!selectedOp && chatFor !== selectedOp.id

  return (
    <aside
      className={cn('studio-assistant flex h-full w-[350px] max-w-full shrink-0 flex-col gap-3 overflow-hidden border-l border-line bg-sheet p-[14px]', className)}
      data-name={inspecting ? '节点属性' : 'Agent 聊天'}
    >
      {inspecting && <FlowInspector key={selectedOp.id} op={selectedOp} onChat={() => setChatFor(selectedOp.id)} />}
      {/* Selecting a node only hides the chat. Remounting the whole history and the
          composer cost ~30 ms per click and lost the reader's scroll position. */}
      <div hidden={inspecting} className="flex min-h-0 flex-1 flex-col gap-3">
        <AgentBody active={!inspecting} />
      </div>
    </aside>
  )
}

function AgentBody({ active }: { active: boolean }) {
  const messages = useStudioStore((s) => s.messages)
  const streaming = useStudioStore((s) => s.streaming)
  const runningTools = useStudioStore((s) => s.runningTools)
  const clear = useStudioStore((s) => s.clear)
  const setPanelOpen = useStudioUi((s) => s.setPanelOpen)
  const tab = useStudioUi((s) => s.panelTab)
  const setTab = useStudioUi((s) => s.setPanelTab)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const offsetRef = useRef(0)
  const busy = streaming || runningTools > 0

  useEffect(() => {
    const el = scrollRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [messages, tab])
  // Back from a node's inspector: follow the latest message, or return to where the reader was.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (active && el) el.scrollTop = stickRef.current ? el.scrollHeight : offsetRef.current
  }, [active])

  const liveTurns = useStudioStore(s => s.liveTurns)

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 overflow-visible">
        <div className="flex min-w-0 items-center gap-[9px] overflow-visible">
          <ArtodayBot size={30} state={busy ? 'working' : 'default'} />
          <strong className="truncate text-base font-bold tracking-[-0.045em]">设计助手</strong>
        </div>
        <div className="flex shrink-0 items-center">
          {tab === 'chat' && messages.length > 0 && (
            <PanelIcon label="开始新对话（画布内容保留）" onClick={clear} disabled={busy}><MessageSquarePlus /></PanelIcon>
          )}
          <PanelIcon label="收起面板" onClick={() => setPanelOpen(false)}><PanelRight /></PanelIcon>
        </div>
      </div>
      <Segmented<'chat' | 'inspect'>
        aria-label="右侧面板"
        className="self-start"
        value={tab}
        onChange={setTab}
        options={[{ value: 'chat', label: busy && tab !== 'chat' ? '对话 · 运行中' : '对话' }, { value: 'inspect', label: '属性' }]}
      />

      {tab === 'inspect' ? (
        <div className="-mx-[14px] -mb-[14px] min-h-0 flex-1"><PropertiesPanel /></div>
      ) : (
        <>
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget
              // Hiding the panel resets the offset. Keep the reader's last real position.
              if (!el.clientHeight) return
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
              offsetRef.current = el.scrollTop
            }}
            className="-mx-[14px] min-h-0 flex-1 overflow-y-auto px-[14px] [scrollbar-width:thin]"
          >
            {messages.length === 0 ? (
              <EmptyState />
            ) : (
              <div className="grid min-w-0 grid-cols-1 content-start gap-3 pb-1 [overflow-wrap:anywhere]">
                {messages.map((m) => (
                  <ChatMessage key={m.id} msg={m} live={liveTurns.includes(m.id) || m.parts.some(p => p.type === 'tool' && p.status === 'running')} />
                ))}
              </div>
            )}
          </div>
          <Composer />
        </>
      )}
    </>
  )
}

/** When collapsed, float at the lower right of the canvas. A lime dot indicates active work. */
export function AgentRail() {
  const busy = useStudioStore((s) => s.streaming || s.runningTools > 0)
  return (
    <aside className="absolute bottom-3 right-4 z-30">
      <button
        type="button"
        onClick={() => useStudioUi.getState().setPanelOpen(true)}
        aria-label={`展开 ${AGENT_NAME}`}
        title={`展开 ${AGENT_NAME}`}
        className="relative grid size-11 place-items-center rounded-full border border-line bg-sheet shadow-md transition-transform hover:-translate-y-0.5 hover:shadow-lg"
      >
        <ArtodayBot size={34} state={busy ? 'working' : 'default'} />
        {busy && <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-sheet bg-lime" />}
      </button>
    </aside>
  )
}
