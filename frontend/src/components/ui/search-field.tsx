import { DraftInput } from '@/components/ui/DraftField'
import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Expand the page search button on click or slash. Collapse an empty field when it loses focus. */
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

/** Borderless search field on a panel background with a search icon. */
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
