import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { cn } from '@/lib/utils'
import './ScrubField.css'

type Props = {
  label: string
  'aria-label'?: string
  value: number
  min: number
  max: number
  step?: number
  suffix?: string
  compact?: boolean
  /** Click or drag sets the value at the pointer (players that already show the time). */
  seek?: boolean
  disabled?: boolean
  className?: string
  onChange: (value: number) => void
  /** Called once per interaction, right before the first actual change (undo snapshots). */
  onBeforeChange?: () => void
}

/**
 * A labelled number you change by dragging sideways (Alt or Shift for fine steps),
 * with the arrow keys, or by clicking it and typing.
 */
export function ScrubField({
  label, 'aria-label': ariaLabel, value, min, max, step = 1, suffix = '', compact, seek, disabled, className, onChange, onBeforeChange,
}: Props) {
  const [draft, setDraft] = useState<string | null>(null)
  const gesture = useRef<{ id: number; x: number; from: number; width: number; left: number; moved: boolean } | null>(null)
  const changed = useRef(false)
  const places = (String(step).split('.')[1] ?? '').length
  const span = max - min || 1

  const fit = (v: number) => {
    const snapped = Math.round((v - min) / step) * step + min
    return Number(Math.min(max, Math.max(min, snapped)).toFixed(places))
  }
  const commit = (v: number) => {
    const next = fit(v)
    if (next === value) return
    if (!changed.current) {
      changed.current = true
      onBeforeChange?.()
    }
    onChange(next)
  }
  const atPointer = (clientX: number) => {
    const g = gesture.current
    if (g) commit(min + ((clientX - g.left) / g.width) * span)
  }

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return
    const box = e.currentTarget.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    changed.current = false
    gesture.current = { id: e.pointerId, x: e.clientX, from: value, width: Math.max(1, box.width), left: box.left, moved: false }
    if (seek) atPointer(e.clientX)
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    const dx = e.clientX - g.x
    if (Math.abs(dx) > 3) g.moved = true
    if (!g.moved) return
    if (seek) atPointer(e.clientX)
    else commit(g.from + (dx / g.width) * span * (e.shiftKey || e.altKey ? .1 : 1))
  }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    gesture.current = null
    if (!g.moved && !seek && e.type === 'pointerup') setDraft(String(value))
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const big = e.shiftKey ? 10 : 1
    const moves: Record<string, number> = {
      ArrowRight: step * big, ArrowUp: step * big, ArrowLeft: -step * big, ArrowDown: -step * big,
      PageUp: step * 10, PageDown: -step * 10,
    }
    if (e.key in moves) {
      changed.current = false
      commit(value + moves[e.key])
    } else if (e.key === 'Home' || e.key === 'End') {
      changed.current = false
      commit(e.key === 'Home' ? min : max)
    } else if (e.key === 'Enter' || e.key === 'F2') {
      setDraft(String(value))
    } else {
      return
    }
    e.preventDefault()
  }
  const finish = (apply: boolean) => {
    if (apply && draft !== null) {
      const parsed = Number.parseFloat(draft.replace(',', '.'))
      changed.current = false
      if (Number.isFinite(parsed)) commit(parsed)
    }
    setDraft(null)
  }

  const shown = value.toFixed(places) + suffix
  const fill = `${((Math.min(max, Math.max(min, value)) - min) / span) * 100}%`
  return (
    <div className={cn('num-scrub', compact && 'is-compact', disabled && 'is-disabled', className)}
      style={{ '--fill': fill } as CSSProperties} data-editing={draft !== null}>
      {draft === null ? (
        <div className="num-scrub-hit" role="slider" tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel ?? label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
          aria-valuetext={shown} aria-disabled={disabled || undefined}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
          <span className="num-scrub-label">{label}</span>
          <span className="num-scrub-value">{shown}</span>
        </div>
      ) : (
        <label className="num-scrub-hit">
          <span className="num-scrub-label">{label}</span>
          <input className="num-scrub-input" inputMode="decimal" autoFocus value={draft} aria-label={ariaLabel ?? label}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => finish(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') finish(true)
              else if (e.key === 'Escape') finish(false)
            }} />
          {suffix && <span className="num-scrub-value">{suffix}</span>}
        </label>
      )}
    </div>
  )
}
