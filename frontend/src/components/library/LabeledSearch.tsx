import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SearchInput } from '@/components/ui/search-field'

/**
 * 带说明文字的搜索按钮（设计稿 08「搜索应用」/ 09「搜索素材」）：平时是细线按钮，点开变输入框，清空并失焦后收回；`/` 键也能打开。
 */
export function LabeledSearch({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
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
  if (!open) return <Button variant="outline" onClick={() => setOpen(true)}><Search />{label}</Button>
  return (
    <SearchInput
      inputRef={ref}
      value={value}
      onChange={onChange}
      placeholder={placeholder ?? label}
      onBlur={(e) => { if (!e.currentTarget.value) setOpen(false) }}
      onEscape={() => { onChange(''); setOpen(false) }}
      className="h-[35px] w-[min(280px,70vw)] flex-none"
    />
  )
}
