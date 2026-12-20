import { DraftInput } from '@/components/ui/DraftField'
import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * 页面搜索（设计稿列表工具条右侧的「搜索」按钮）：平时是一颗按钮，点开变成输入框；
 * 清空并失焦后收回按钮。`/` 键也能打开。
 */
export function SearchButton({ value, onChange, placeholder = '搜索', className }: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
}) {
  const [open, setOpen] = useState(!!value)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) ref.current?.focus() }, [open])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.key === '/' && !open && !(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) {
        e.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn('inline-flex h-[35px] items-center gap-2 rounded-md border border-line bg-sheet px-[13px] text-xs font-[650] text-editor-text transition-colors hover:border-mark/60', className)}
      >
        <Search className="size-[15px]" aria-hidden />搜索
      </button>
    )
  }
  return <SearchInput inputRef={ref} value={value} onChange={onChange} placeholder={placeholder} onBlur={(e) => { if (!e.currentTarget.value) setOpen(false) }} onEscape={() => { onChange(''); setOpen(false) }} className={cn('h-[35px] w-[min(280px,70vw)] bg-sheet', className)} />
}

/** 搜索输入（设计稿 .picker-search）：面板色底、放大镜图标、无边框输入 */
export function SearchInput({ value, onChange, placeholder, className, inputRef, onBlur, onEscape, autoFocus }: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
  inputRef?: React.Ref<HTMLInputElement>
  onBlur?: React.FocusEventHandler<HTMLInputElement>
  onEscape?: () => void
  autoFocus?: boolean
}) {
  return (
    <label className={cn('flex min-w-0 flex-1 items-center gap-[7px] rounded-md border border-field-line bg-field px-[9px] py-1.5 text-mute focus-within:border-mark', className)}>
      <Search className="size-[15px] shrink-0" aria-hidden />
      <DraftInput delay={260}
        ref={inputRef}
        value={value}
        autoFocus={autoFocus}
        onCommit={onChange}
        onBlur={onBlur}
        onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === 'Escape') onEscape?.() }}
        placeholder={placeholder}
        className="w-full min-w-0 border-0 bg-transparent text-[13px] text-editor-text placeholder:text-faint"
      />
      {value && (
        <button type="button" aria-label="清空" onMouseDown={(e) => e.preventDefault()} onClick={() => onChange('')} className="grid size-5 place-items-center rounded-xs hover:bg-panel">
          <X className="size-3" />
        </button>
      )}
    </label>
  )
}
