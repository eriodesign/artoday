import { forwardRef, useEffect, useRef, useState, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react'

type Draft = { value: string; onCommit: (text: string) => void; delay?: number }

// Keep IME pre-edit text local. Search and graph editors can additionally batch
// committed keystrokes. Blur flushes immediately before the next button click.
function useDraft({ value, onCommit, delay = 0 }: Draft) {
  const [draft, setDraft] = useState<string | null>(null)
  const composing = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const latest = useRef(onCommit)
  latest.current = onCommit
  const cancel = () => window.clearTimeout(timer.current)
  useEffect(() => cancel, [])
  useEffect(() => {
    if (!composing.current) {
      cancel()
      setDraft(null)
    }
  }, [value])

  function flush(text: string) {
    cancel()
    setDraft(null)
    if (text !== value) latest.current(text)
  }
  function edit(text: string) {
    cancel()
    if (!composing.current && !delay) return flush(text)
    setDraft(text)
    if (!composing.current) timer.current = window.setTimeout(() => flush(text), delay)
  }
  return {
    value: draft ?? value,
    onCompositionStart() {
      cancel()
      composing.current = true
    },
    onCompositionEnd(e: { currentTarget: { value: string } }) {
      composing.current = false
      edit(e.currentTarget.value)
    },
    onKeyDownCapture(e: React.KeyboardEvent) {
      // Let the browser handle candidate selection before app shortcuts.
      if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) e.stopPropagation()
    },
    onChange(e: { currentTarget: { value: string } }) {
      edit(e.currentTarget.value)
    },
    onBlur(e: { currentTarget: { value: string } }) {
      composing.current = false
      if (draft !== null) flush(e.currentTarget.value)
    },
  }
}

type Props<T> = Draft & Omit<T, 'value' | 'onChange' | 'onCompositionStart' | 'onCompositionEnd'>
export const DraftInput = forwardRef<HTMLInputElement, Props<InputHTMLAttributes<HTMLInputElement>>>(
  function DraftInput({ value, onCommit, delay, onBlur, ...rest }, ref) {
    const field = useDraft({ value, onCommit, delay })
    return <input ref={ref} {...rest} {...field} onBlur={(e) => { field.onBlur(e); onBlur?.(e) }} />
  },
)
export const DraftTextarea = forwardRef<HTMLTextAreaElement, Props<TextareaHTMLAttributes<HTMLTextAreaElement>>>(
  function DraftTextarea({ value, onCommit, delay, onBlur, ...rest }, ref) {
    const field = useDraft({ value, onCommit, delay })
    return <textarea ref={ref} {...rest} {...field} onBlur={(e) => { field.onBlur(e); onBlur?.(e) }} />
  },
)
