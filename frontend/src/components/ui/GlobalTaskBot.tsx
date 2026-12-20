import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Blocks, ListChecks, PanelsTopLeft, Search, X } from 'lucide-react'
import { ArtodayBot } from '@/components/ui/ArtodayBot'
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export default function GlobalTaskBot({ activeTasks }: { activeTasks: number }) {
  const [open, setOpen] = useState(false)
  const triggerCommandPalette = () => {
    setOpen(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true }))
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="pointer-events-none fixed bottom-4 right-4 z-40 flex items-center gap-3 sm:bottom-5 sm:right-5" data-dw-skip data-bot-placement="floating">
        {!open && (
          <Link
            to="/tasks"
            className="pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-full border! border-line! bg-sheet/95! px-2.5! text-[11px]! font-medium! text-editor-text! shadow-sm backdrop-blur transition-colors hover:border-mark"
          >
            <span className="size-1.5 rounded-full bg-lime ring-1 ring-mark" />
            {activeTasks > 0 ? `${activeTasks} 个任务进行中` : '处理中…'}
          </Link>
        )}
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Artoday Bot（运行中）"
            className="group/task-bot pointer-events-auto relative grid origin-bottom-right place-items-center rounded-full max-sm:scale-80"
          >
            <span aria-hidden className="pointer-events-none absolute -bottom-0.5 h-2 w-10 rounded-[50%] bg-black/20 blur-[4px]" />
            <span aria-hidden className="pointer-events-none flex motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover/task-bot:-translate-y-1">
              <ArtodayBot size={68} state="working" interactive={false} jumpEvery={0} />
            </span>
            <span aria-hidden className="pointer-events-none absolute right-1 top-1 size-3 rounded-full border-2 border-sheet bg-lime" />
          </button>
        </PopoverTrigger>
      </div>
      <PopoverContent
        aria-label="Artoday 助手"
        side="top"
        sideOffset={12}
        align="end"
        collisionPadding={16}
        data-dw-skip
        className="max-h-(--radix-popover-content-available-height) w-[320px] max-w-[calc(100vw-32px)] overflow-y-auto overscroll-contain rounded-[20px] p-4"
      >
        <div className="flex items-center justify-between gap-2 pb-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <ArtodayBot size={50} aria-hidden interactive={false} jumpEvery={0} state="working" />
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold leading-tight">Artoday Bot</div>
              <div className="mt-1 flex items-center gap-1.5 text-xs text-mute">
                <span className="size-1.5 shrink-0 rounded-full bg-lime ring-1 ring-mark" />
                <span className="truncate">
                  {activeTasks > 0 ? `正在处理 ${activeTasks} 个任务` : '正在执行任务…'}
                </span>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <LanguageSwitcher variant="compact" />
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭"
              className="grid size-7 place-items-center rounded-lg text-mute hover:bg-panel hover:text-editor-text"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>
        <div className="[display:grid] grid-cols-2 gap-2">
          <Link
            to="/new"
            onClick={() => setOpen(false)}
            className="inline-flex items-center gap-2 rounded-[10px] bg-panel/70! px-3! py-2.5! text-xs! font-medium! text-editor-text! transition-colors hover:bg-panel!"
          >
            <PanelsTopLeft className="size-4 text-mark" />
            无限画布
          </Link>
          <Link
            to="/apps"
            onClick={() => setOpen(false)}
            className="inline-flex items-center gap-2 rounded-[10px] bg-panel/70! px-3! py-2.5! text-xs! font-medium! text-editor-text! transition-colors hover:bg-panel!"
          >
            <Blocks className="size-4 text-mark" />
            应用中心
          </Link>
          <Link
            to="/tasks"
            onClick={() => setOpen(false)}
            className="inline-flex items-center gap-2 rounded-[10px] bg-panel/70! px-3! py-2.5! text-xs! font-medium! text-editor-text! transition-colors hover:bg-panel!"
          >
            <ListChecks className="size-4 text-mark" />
            任务中心{activeTasks > 0 ? ` (${activeTasks})` : ''}
          </Link>
          <button
            type="button"
            onClick={triggerCommandPalette}
            className="inline-flex items-center gap-2 rounded-[10px] bg-panel/70! px-3! py-2.5! text-left text-xs! font-medium! text-editor-text! transition-colors hover:bg-panel!"
          >
            <Search className="size-4 text-mark" />
            快速搜索
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
