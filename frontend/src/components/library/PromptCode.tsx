import { useMemo, useState } from 'react'
import { Braces, Check, FileText, PencilLine, RotateCcw, ScanText } from 'lucide-react'

// Format only the reader. Copy, edits and generation always use the original draft.
function codeView(text: string) {
  if (/^\s*(?:\{|\[)/.test(text)) {
    try { return { json: true, text: JSON.stringify(JSON.parse(text), null, 2) } } catch { /* Freeform prompt. */ }
  }
  return { json: false, text }
}

function jsonLine(line: string) {
  return line.split(/("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/g).map((token, i, parts) => {
    if (i % 2 === 0) return token
    const type = parts[i + 1]?.startsWith(':') ? 'key' : token.startsWith('"') ? 'string' : 'value'
    return <span key={i} data-token={type}>{token}</span>
  })
}

export function PromptCode({ text, original, change }: {
  text: string; original: string; change: (value: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const view = useMemo(() => codeView(text), [text])
  return <div className="ps-code">
    <div className="ps-code-tools">
      {view.json ? <Braces size={15} /> : <FileText size={15} />}
      <span>{view.json ? 'JSON' : 'TEXT'}</span>
      {text !== original && <button type="button" onClick={() => change(original)}><RotateCcw size={13} />恢复原文</button>}
      <button type="button" onClick={() => setEditing(!editing)}>
        {editing ? <><Check size={14} />完成</> : <><PencilLine size={14} />改写</>}
      </button>
    </div>
    {editing ? <textarea className="ps-draft" aria-label="提示词正文" autoFocus spellCheck={false} value={text}
      onChange={e => change(e.target.value)} placeholder="输入本次创作使用的提示词" />
      : <pre aria-label="提示词正文" tabIndex={0}><code>{view.text.split('\n').map((line, i) =>
        <span className="ps-code-line" key={i}>{view.json ? jsonLine(line) : line}</span>)}</code></pre>}
  </div>
}

// Only read text from the legacy PromptSeed markup. Never mount its HTML.
function parseAnalysis(source: string) {
  if (!source.trimStart().startsWith('<')) return { body: source, rows: [], highlights: [] }
  const template = document.createElement('template')
  template.innerHTML = source
  const root = template.content
  const rows = Array.from(root.querySelectorAll('.purpose'), row => ({
    label: row.querySelector('.label')?.textContent?.trim(),
    value: row.querySelector('.value')?.textContent?.trim(),
  })).filter(row => row.value)
  const highlights = Array.from(root.querySelectorAll('.highlight'), el => el.textContent?.trim()).filter(Boolean)
  const body = rows.length || highlights.length ? '' : root.textContent?.trim()
  return { body, rows, highlights }
}

export function PromptAnalysis({ source }: { source: string }) {
  const { rows, highlights, body } = useMemo(() => parseAnalysis(source), [source])
  if (!rows.length && !highlights.length && !body) return null
  return <section className="ps-analysis" aria-label="提示词解析">
    <h3><ScanText size={16} />提示词解析</h3>
    {rows.map(({ label, value }, i) => <div key={i} className="ps-purpose">
      {label && <span>{label}</span>}<p data-i18n-skip>{value}</p>
    </div>)}
    {body && <p data-i18n-skip>{body}</p>}
    {!!highlights.length && <div className="ps-highlights" data-i18n-skip>
      {highlights.map((word, i) => <span key={i}>{word}</span>)}
    </div>}
  </section>
}
