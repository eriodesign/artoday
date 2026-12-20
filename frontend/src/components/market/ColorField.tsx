import { useId, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { HexColorPicker } from 'react-colorful'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { isHexColor, swatches } from '@/lib/productColors'
import './colorField.css'

const backgrounds = [
  ['纯白', '#FFFFFF'], ['浅灰', '#E5E7EB'], ['炭黑', '#292B2F'], ['奶油', '#F5EBDC'],
  ['柔粉', '#F6D7DC'], ['浅杏', '#F3E0C8'], ['天空蓝', '#CDE6FA'], ['薄荷', '#D1EBDC'],
]

export function ColorField({ label, value, change, background = false }: {
  label: string
  value: string
  change: (color: string) => void
  background?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const [preview, setPreview] = useState(value)
  const hint = useId()
  const valid = isHexColor(draft)
  const select = (color: string) => {
    setOpen(false)
    if (color.toUpperCase() !== value.toUpperCase()) change(color.toUpperCase())
  }
  return <div className="market-color nodrag" role="group" aria-label={label}>
    <Popover open={open} onOpenChange={(next) => {
      if (next) {
        setDraft(value.toUpperCase())
        setPreview(isHexColor(value) ? value : '#FFFFFF')
      }
      setOpen(next)
    }}>
      <PopoverTrigger asChild>
        <button type="button" className="market-color-trigger" aria-label={label + ' ' + value + '，自定义颜色'}>
          <span style={{ backgroundColor: value }} />{value.toUpperCase() || '选择颜色'}<ChevronDown size={15} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} collisionPadding={12} aria-label="自定义颜色"
        className="market-color-editor nodrag grid max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-24px)] gap-3 overflow-auto p-4 text-xs"
        onKeyDown={(e) => e.stopPropagation()}>
        <strong>{label}</strong>
        <HexColorPicker color={preview} onChange={(hex) => { setPreview(hex); setDraft(hex.toUpperCase()) }} />
        <label className="flex items-center gap-2">
          <span style={{ backgroundColor: preview }} />HEX
          <input className="min-w-0 flex-1 rounded-md border border-line bg-sheet px-2 py-2 font-mono" spellCheck={false}
            value={draft} aria-invalid={!valid} aria-describedby={valid ? undefined : hint}
            onChange={(e) => {
              const text = e.target.value.trim()
              const hex = text.startsWith('#') || !text ? text : '#' + text
              setDraft(hex)
              if (isHexColor(hex)) setPreview(hex)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault()
              if (valid) select(draft)
            }} />
        </label>
        {!valid && <small id={hint} className="text-red-600">请输入六位色值，例如 #AABBCC</small>}
        <div className="flex justify-end gap-2">
          <button type="button" className="rounded-md border border-line px-3 py-2" onClick={() => setOpen(false)}>取消</button>
          <button type="button" className="rounded-md bg-lime px-4 py-2 font-bold text-lime-ink disabled:opacity-50" disabled={!valid} onClick={() => select(draft)}>应用颜色</button>
        </div>
      </PopoverContent>
    </Popover>
    <div className="market-color-options">
      {(background ? backgrounds : swatches).map(([name, color]) => {
        const hex = color.replace('#', '')
        const r = parseInt(hex.slice(0, 2), 16) || 0
        const g = parseInt(hex.slice(2, 4), 16) || 0
        const b = parseInt(hex.slice(4, 6), 16) || 0
        const light = (r * 299 + g * 587 + b * 114) / 1000 > 180
        return <button key={color} type="button" title={name + ' ' + color} aria-label={name}
          aria-pressed={value.toUpperCase() === color} style={{ backgroundColor: color, color: light ? '#1f2318' : '#ffffff' }}
          onClick={() => select(color)}>
          {value.toUpperCase() === color && <Check size={14} strokeWidth={3} />}
        </button>
      })}
    </div>
  </div>
}
