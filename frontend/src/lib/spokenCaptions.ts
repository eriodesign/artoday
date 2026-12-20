import type { SpeechCheckResult, SpeechCheckWord } from '@/api/videoAnalysis'
import type { Range } from './timeline'

// Local export from Whisper (segments[].words), faster-whisper or a
// previously downloaded word list. Never invent word timing from line cues.
export function parseSpokenWords(raw: string, duration: number): SpeechCheckWord[] | undefined {
  if (!Number.isFinite(duration) || duration <= 0 || raw.length > 1024 * 1024) return
  let value
  try { value = JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { return }
  const rows = Array.isArray(value) ? value : value?.words ??
    (Array.isArray(value?.segments) && value.segments.every((s: any) => Array.isArray(s?.words))
      ? value.segments.flatMap((s: any) => s.words) : undefined)
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) return
  const words: SpeechCheckWord[] = []
  // Whisper can emit a leading pronoun with the same onset and end as
  // the next word's onset. Preserve its text without fabricating a time.
  let prefix: { at: number; text: string } | undefined
  for (const row of rows) {
    const text = row?.word ?? row?.text
    const start = row?.start
    const end = row?.end
    if (typeof text !== 'string' || !text.trim() || text.length > 160 || /[\u0000-\u001f]/u.test(text) ||
      !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start < (words.at(-1)?.start ?? 0) ||
      end < start || start >= duration || end > duration + .06 || (prefix && prefix.at !== start)) return
    const content = prefix ? prefix.text + separator(prefix.text, text.trim()) + text.trim() : text.trim()
    if (content.length > 160) return
    if (end === start) {
      prefix = { at: start, text: content }
      continue
    }
    words.push({ text: content, start, end: Math.min(end, duration) })
    prefix = undefined
  }
  return prefix ? undefined : words
}

export function cuesSrt(cues: { at: number; to: number; text: string }[]) {
  const timestamp = (s: number) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23).replace('.', ',')
  return cues.map(({ at, to, text }, i) =>
    (i + 1) + '\n' + timestamp(at) + ' --> ' + timestamp(to) + '\n' + text + '\n').join('\n')
}

const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

export function separator(before: string, after: string) {
  if (!before || /^[.,!?;:%'’)]|^[，。！？、；：]/u.test(after) || /[(‘'’]$/u.test(before)) return ''
  if (/[，。！？、；：「『（]$/u.test(before) || /^[」』）]/u.test(after)) return ''
  return unspaced.test(before.slice(-1)) && unspaced.test(after.slice(0, 1)) ? '' : ' '
}

export function spokenText(words: SpeechCheckWord[]) {
  return words.map(({ text }, i) => separator(words[i - 1]?.text ?? '', text) + text).join('')
}

// A high recall figure can still conceal a missing price, a repeated line
// or a clipped closing word. Only show the success badge for a clean match.
export function speechMatchesScript(result: SpeechCheckResult) {
  const { match, words, lines, silent } = result
  return !silent && words.length > 0 && lines.length > 0 && lines.every(Boolean) && match.script > 0 &&
    match.matched === match.script && match.heard === match.script &&
    !match.missing.length && !match.extra.length && !match.said?.length && !match.repeated?.length
}

type Shot = { start: number; end: number }

// Only partition a single finished master. Moving the shared boundary on the
// frame grid changes neither the picture nor the sound. Keep raw takes and
// their model clocks untouched. Never shift a boundary outside a short pause
// search radius or past an adjacent shot.
export function spokenTimeline(shots: Shot[], fps: number, source: SpeechCheckWord[]) {
  const segments = shots.map(({ start, end }) => ({ start, end, words: [] as SpeechCheckWord[] }))
  const words = source.filter(w => typeof w?.text === 'string' && w.text.trim() &&
    Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start)
  const changes: { from: number; to: number }[] = []
  const unresolved: number[] = []
  const insideWord = (time: number) => words.some(w => w.start < time && time < w.end)
  for (let i = 1; i < segments.length; i++) {
    const left = segments[i - 1]
    const right = segments[i]
    const cut = right.start
    if (left.end !== cut || !insideWord(cut)) continue
    const radius = Math.min(.35, (cut - left.start) / 3, (right.end - cut) / 3)
    let moved = false
    for (let step = 1; step <= Math.floor(radius * fps) && !moved; step++) {
      for (const direction of [1, -1]) {
        const at = (Math.round(cut * fps) + step * direction) / fps
        if (at - left.start < .05 || right.end - at < .05 || insideWord(at)) continue
        changes.push({ from: cut, to: at })
        left.end = right.start = at
        moved = true
        break
      }
    }
    if (!moved) unresolved.push(cut)
  }
  // When no gap exists, display the phrase once on the side with the
  // greatest coverage. Keep its absolute times for later trims and retiming.
  for (const w of words) {
    let best = 0
    let owner: typeof segments[number] | undefined
    for (const s of segments) {
      const overlap = Math.min(s.end, w.end) - Math.max(s.start, w.start)
      if (overlap > best) {
        best = overlap
        owner = s
      }
    }
    owner?.words.push({ text: w.text.trim(), start: w.start, end: w.end })
  }
  return { segments, changes, unresolved }
}

export type SpokenCue = { start: number; end: number; text: string; words: SpeechCheckWord[] }

// A manual rewrite invalidates recognition timings. In that case use the
// editor's regular proportional layout, without overwriting the user's text.
export function spokenCues(span: Pick<Range, 'from' | 'length' | 'rate'>, text: string, source?: SpeechCheckWord[]): SpokenCue[] | undefined {
  if (!Array.isArray(source) || !source.length || source.some(w => typeof w?.text !== 'string') || spokenText(source) !== text) return
  const cues: SpokenCue[] = []
  for (const w of source) {
    if (!Number.isFinite(w.start) || !Number.isFinite(w.end)) continue
    const start = Math.max(0, (w.start - span.from) / span.rate)
    const end = Math.min(span.length, (w.end - span.from) / span.rate)
    if (end <= start) continue
    const word = { text: w.text, start, end }
    const last = cues.at(-1)
    // Overlapping observations can share the same onset, particularly after
    // trimming. Merging them keeps both phrases visible at that timestamp.
    const sameSentence = last && !/[.!?。！？]["”」』）)]?$/u.test(last.text) &&
      start - last.end < .45 && end - last.start <= 3.5 &&
      last.text.length + word.text.length < (unspaced.test(last.text) ? 20 : 44)
    if (last && (start === last.start || sameSentence)) {
      last.text += separator(last.text, w.text) + w.text
      last.words.push(word)
      last.end = Math.max(last.end, end)
    } else {
      if (last && last.end > start) last.end = start
      cues.push({ start, end, text: word.text, words: [word] })
    }
  }
  // Balance adjacent pages of the same sentence. Filling a page to its
  // last character often strands a single word for a fraction of a second.
  for (let i = cues.length - 1; i > 0; i--) {
    const left = cues[i - 1]
    const right = cues[i]
    if (right.start - left.end >= .45 || /[.!?。！？]["”」』）)]?$/u.test(left.text)) continue
    const words = [...left.words, ...right.words]
    const limit = unspaced.test(left.text) ? 20 : 44
    if (words.length > limit * 2) continue
    let best = Infinity
    let split = left.words.length
    for (let j = 1; j < words.length; j++) {
      const before = words[j - 1]
      const after = words[j]
      const a = before.end - left.start
      const b = right.end - after.start
      if (a > 3.5 || b > 3.5 || before.end > after.start || /^(?:[,!?，。！？、]|['’])/u.test(after.text)) continue
      const head = spokenText(words.slice(0, j))
      const tail = spokenText(words.slice(j))
      if (head.length > limit || tail.length > limit) continue
      const cost = Math.abs(a - b) + Math.abs(head.length - tail.length) / limit +
        (Math.min(a, b) < .55 ? 3 : 0) + (Math.min(j, words.length - j) === 1 ? 1 : 0) +
        (/\b(?:a|an|the|and|but|to|with|you|of|my|your|i)$/iu.test(head) ? 1.5 : 0) -
        (/[，、,]$/u.test(head) ? 1.6 : 0) - (after.start - before.end) * 3
      if (cost < best) { best = cost; split = j }
    }
    if (split === left.words.length) continue
    left.words = words.slice(0, split)
    right.words = words.slice(split)
    left.text = spokenText(left.words)
    right.text = spokenText(right.words)
    left.end = Math.max(...left.words.map(w => w.end))
    right.start = right.words[0].start
  }
  return cues.filter(c => c.end > c.start)
}
