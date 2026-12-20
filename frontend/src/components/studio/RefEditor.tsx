import { imageSrc } from '@/lib/imageUrl'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react'
import { sameItems, useBoardStore, useBoardValue } from '@/stores/board'
import { REF_TOKEN_RE, useStudioStore, type RefRole } from '@/stores/studio'
import type { BoardElement } from '@/types/board'

/**
 * Represent numbered image mentions as non-editable thumbnail chips that delete as a unit. Serialize to
 * plain text for storage, restoration and submission.
 */

export interface RefEditorHandle {
  focus: () => void
  /** Insert a reference at the caret or replace the active mention query. */
  insertLabels: (labels: string[]) => void
  /** Move the caret to screen coordinates for drag and drop. */
  setCaretFromPoint: (x: number, y: number) => void
}

export interface MentionState {
  query: string
}

interface Props {
  value: string
  onChange: (v: string) => void
  onSubmit: () => void
  onMention: (m: MentionState | null) => void
  /** Delegate arrow keys and Enter to the parent while the mention menu is open. True means handled. */
  onMentionKey: (e: React.KeyboardEvent) => boolean
  onPasteFiles: (files: File[]) => void
  onChipClick: (label: string, anchor: HTMLElement) => void
  placeholder: string
}

const ROLE_SHORT: Record<Exclude<RefRole, ''>, string> = {
  first_frame: '首帧',
  last_frame: '尾帧',
  mark: '标注',
  style: '风格',
  character: '人物',
  product: '商品',
  scene: '场景',
}

function thumbOf(el: BoardElement | undefined): string | undefined {
  if (!el) return undefined
  if (el.kind === 'image') return el.url
  if (el.kind === 'video') return el.posterUrl
  return undefined
}

function makeChip(label: string): HTMLElement {
  const els = useBoardStore.getState().elements
  const el = els.find((e) => e.label === label)
  const role = el ? useStudioStore.getState().roles[el.id] : ''
  const chip = document.createElement('span')
  chip.contentEditable = 'false'
  chip.dataset.ref = label
  chip.className = 'ref-chip'
  const thumb = thumbOf(el)
  const preview = thumb && imageSrc(thumb, 128)
  if (preview) {
    const img = document.createElement('img')
    img.src = preview
    img.alt = ''
    img.draggable = false
    chip.appendChild(img)
  } else {
    const dot = document.createElement('span')
    dot.className = 'ref-chip-icon'
    dot.textContent = el?.kind === 'video' ? '▶' : 'T'
    chip.appendChild(dot)
  }
  const text = document.createElement('span')
  text.textContent = label + (role ? `·${ROLE_SHORT[role as Exclude<RefRole, ''>]}` : '')
  chip.appendChild(text)
  if (!el) chip.classList.add('ref-chip-missing')
  chip.dataset.key = chipKey(label)
  return chip
}

function chipKey(label: string): string {
  const el = useBoardStore.getState().elements.find((e) => e.label === label)
  const role = el ? useStudioStore.getState().roles[el.id] ?? '' : ''
  return `${label}|${thumbOf(el) ?? ''}|${role}|${el ? 1 : 0}`
}

function serialize(root: Node): string {
  let out = ''
  root.childNodes.forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) {
      out += (n.textContent ?? '').replace(/​/g, '')
    } else if (n instanceof HTMLElement) {
      if (n.dataset.ref) out += `@${n.dataset.ref}`
      else if (n.tagName === 'BR') out += '\n'
      else {
        const inner = serialize(n)
        out += (n.tagName === 'DIV' || n.tagName === 'P') && out && !out.endsWith('\n') ? `\n${inner}` : inner
      }
    }
  })
  return out
}

function render(root: HTMLElement, value: string) {
  root.innerHTML = ''
  const labels = new Set(useBoardStore.getState().elements.map((e) => e.label).filter(Boolean) as string[])
  let last = 0
  for (const m of value.matchAll(REF_TOKEN_RE)) {
    const idx = m.index ?? 0
    if (!labels.has(m[1])) continue
    if (idx > last) root.appendChild(document.createTextNode(value.slice(last, idx)))
    root.appendChild(makeChip(m[1]))
    last = idx + m[0].length
  }
  if (last < value.length) root.appendChild(document.createTextNode(value.slice(last)))
}

function placeCaretAtEnd(root: HTMLElement) {
  const sel = window.getSelection()
  if (!sel) return
  const r = document.createRange()
  r.selectNodeContents(root)
  r.collapse(false)
  sel.removeAllRanges()
  sel.addRange(r)
}

export const RefEditor = forwardRef<RefEditorHandle, Props>(function RefEditor(
  { value, onChange, onSubmit, onMention, onMentionKey, onPasteFiles, onChipClick, placeholder },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null)
  const lastValue = useRef<string | null>(null)
  const savedRange = useRef<Range | null>(null)
  const composing = useRef(false)
  const roles = useStudioStore((s) => s.roles)
  // Only numbered assets need chips. Ignore progress changes on unrelated nodes.
  const elements = useBoardValue((s) => s.elements.filter((e) => e.label), sameItems)

  // Rebuild the DOM only for external changes such as reused settings, inserted references or clearing after send. Preserve the caret while typing.
  useEffect(() => {
    const root = rootRef.current
    if (!root || composing.current || value === lastValue.current) return
    render(root, value)
    lastValue.current = value
    root.dataset.empty = value.trim() ? 'false' : 'true'
    if (document.activeElement === root) placeCaretAtEnd(root)
  }, [value])

  // Refresh chips when a role or thumbnail changes.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    root.querySelectorAll<HTMLElement>('[data-ref]').forEach((chip) => {
      if (chip.dataset.key !== chipKey(chip.dataset.ref!)) chip.replaceWith(makeChip(chip.dataset.ref!))
    })
  }, [roles, elements])

  const emit = useCallback(() => {
    const root = rootRef.current
    if (!root) return
    const v = serialize(root)
    if (lastValue.current === v) return
    lastValue.current = v
    root.dataset.empty = v.trim() ? 'false' : 'true'
    onChange(v)
  }, [onChange])

  const detectMention = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount || !rootRef.current) return onMention(null)
    const r = sel.getRangeAt(0)
    if (!rootRef.current.contains(r.startContainer)) return
    savedRange.current = r.cloneRange()
    const node = r.startContainer
    if (node.nodeType !== Node.TEXT_NODE) return onMention(null)
    const before = (node.textContent ?? '').slice(0, r.startOffset)
    const m = /@([^\s@]{0,12})$/.exec(before)
    onMention(m ? { query: m[1] } : null)
  }, [onMention])

  const insertLabels = useCallback((labels: string[]) => {
    const root = rootRef.current
    if (!root || labels.length === 0) return
    root.focus()
    const sel = window.getSelection()!
    let range = savedRange.current && root.contains(savedRange.current.startContainer) ? savedRange.current : null
    if (!range) {
      range = document.createRange()
      range.selectNodeContents(root)
      range.collapse(false)
    }
    // Remove the active mention query.
    const node = range.startContainer
    if (node.nodeType === Node.TEXT_NODE) {
      const before = (node.textContent ?? '').slice(0, range.startOffset)
      const m = /@([^\s@]{0,12})$/.exec(before)
      if (m) range.setStart(node, range.startOffset - m[0].length)
    }
    range.deleteContents()
    const frag = document.createDocumentFragment()
    let lastNode: Node | null = null
    labels.forEach((l) => {
      frag.appendChild(makeChip(l))
      lastNode = document.createTextNode(' ')
      frag.appendChild(lastNode)
    })
    range.insertNode(frag)
    if (lastNode) {
      const after = document.createRange()
      after.setStartAfter(lastNode)
      after.collapse(true)
      sel.removeAllRanges()
      sel.addRange(after)
      savedRange.current = after.cloneRange()
    }
    onMention(null)
    emit()
  }, [emit, onMention])

  useImperativeHandle(ref, () => ({
    focus: () => {
      const root = rootRef.current
      if (!root) return
      root.focus()
      placeCaretAtEnd(root)
    },
    insertLabels,
    setCaretFromPoint: (x, y) => {
      const r = (document as any).caretRangeFromPoint?.(x, y) as Range | undefined
      if (r && rootRef.current?.contains(r.startContainer)) savedRange.current = r
    },
  }), [insertLabels])

  return (
    <div
      ref={rootRef}
      role="textbox"
      aria-multiline="true"
      contentEditable
      suppressContentEditableWarning
      data-placeholder={placeholder}
      data-empty="true"
      className="ref-editor max-h-[200px] min-h-[48px] overflow-y-auto whitespace-pre-wrap wrap-break-word px-0.5 pt-1 text-xs leading-[1.9] text-editor-text"
      onInput={() => {
        if (composing.current) return
        emit()
        detectMention()
      }}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={() => {
        composing.current = false
        emit()
        detectMention()
      }}
      onKeyUp={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) detectMention()
      }}
      onMouseUp={detectMention}
      onBlur={() => {
        const sel = window.getSelection()
        if (sel && sel.rangeCount && rootRef.current?.contains(sel.getRangeAt(0).startContainer)) {
          savedRange.current = sel.getRangeAt(0).cloneRange()
        }
      }}
      onKeyDown={(e) => {
        if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (onMentionKey(e)) return
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          onSubmit()
          return
        }
        if (e.key === 'Enter' && e.shiftKey) {
          e.preventDefault()
          document.execCommand('insertLineBreak')
          emit()
        }
      }}
      onPaste={(e) => {
        e.preventDefault()
        const files = Array.from(e.clipboardData.files ?? [])
        if (files.length) {
          onPasteFiles(files)
          return
        }
        const text = e.clipboardData.getData('text/plain')
        if (text) document.execCommand('insertText', false, text)
      }}
      onClick={(e) => {
        const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-ref]')
        if (chip?.dataset.ref) onChipClick(chip.dataset.ref, chip)
      }}
    />
  )
})
