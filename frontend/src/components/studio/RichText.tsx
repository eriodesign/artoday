import { Fragment, type ReactNode } from 'react'
import { useBoardStore } from '@/stores/board'

/** Support inline bold, code and clickable image references that locate canvas assets. */
function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|@(?:图|视频|文本)\d+)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    const k = `${keyBase}_${i++}`
    if (tok.startsWith('**')) out.push(<strong key={k} className="font-semibold">{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={k} className="rounded-xs border border-line bg-panel px-1 py-px font-mono text-[0.9em]">{tok.slice(1, -1)}</code>)
    else {
      const label = tok.slice(1)
      out.push(
        <button
          key={k}
          type="button"
          className="rounded-xs bg-lime/30 px-1 font-[620] text-mark hover:bg-lime/45"
          onClick={() => {
            const el = useBoardStore.getState().elements.find((e) => e.label === label)
            if (el) {
              useBoardStore.getState().setSelection([el.id])
              useBoardStore.getState().focus([el.id])
            }
          }}
        >
          {tok}
        </button>,
      )
    }
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/**
 * Render headings, lists, paragraphs and inline formatting for agent replies without extra dependencies.
 */
export function RichText({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let list: { ordered: boolean; items: string[] } | null = null

  const flush = () => {
    if (!list) return
    const Tag = list.ordered ? 'ol' : 'ul'
    blocks.push(
      <Tag key={`l${blocks.length}`} className={list.ordered ? 'ml-4 list-decimal space-y-0.5' : 'ml-4 list-disc space-y-0.5'}>
        {list.items.map((it, i) => <li key={i}>{inline(it, `li${blocks.length}_${i}`)}</li>)}
      </Tag>,
    )
    list = null
  }

  lines.forEach((raw, idx) => {
    const line = raw.trimEnd()
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line)
    const ol = /^\s*\d+[.)、]\s+(.*)$/.exec(line)
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (ul || ol) {
      const ordered = !!ol
      if (list && list.ordered !== ordered) flush()
      if (!list) list = { ordered, items: [] }
      list.items.push((ul ?? ol)![1])
      return
    }
    flush()
    if (h) {
      blocks.push(<div key={`h${idx}`} className="mt-1 font-semibold">{inline(h[2], `h${idx}`)}</div>)
    } else if (line.trim() === '') {
      blocks.push(<div key={`s${idx}`} className="h-1.5" />)
    } else {
      blocks.push(<p key={`p${idx}`}>{inline(line, `p${idx}`)}</p>)
    }
  })
  flush()

  return <div className={className}>{blocks.map((b, i) => <Fragment key={i}>{b}</Fragment>)}</div>
}
