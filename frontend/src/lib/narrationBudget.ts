// Will a spoken line fit its shot at a natural pace? Runs locally before any
// generation is paid for. Paces are characters per second of spoken text
// (letters, digits and CJK characters; punctuation and symbols are silent),
// derived from published read-speech rates: roughly 5 syllables/s for
// Mandarin, 7–8 morae/s for Japanese, 150–170 words/min for English.

/** Code points that are actually spoken: no whitespace, punctuation or symbols. */
export function spokenChars(line: string): string[] {
  return Array.from(String(line ?? '')).filter(ch => !/[\s\p{P}\p{S}]/u.test(ch))
}

const CJK = /[぀-ヿ㐀-鿿가-힯]/

/** True when CJK characters make up at least half of the spoken characters. */
export function wideText(text: string): boolean {
  const chars = spokenChars(text)
  return chars.length > 0 && chars.filter(ch => CJK.test(ch)).length * 2 >= chars.length
}

export interface Pace { charactersPerSecond: number; wide: boolean }

const WIDE_PACE = 4.4
const LATIN_PACE = 13
const PACE_BY_LANGUAGE: Record<string, number> = {
  zh: 4.4, yue: 4.8, ja: 6, ko: 5.4,
  en: 13, es: 14.5, fr: 13.5, de: 12.5, it: 14, pt: 14, nl: 13, ru: 12,
}
const WIDE_LANGUAGES = new Set(['zh', 'yue', 'ja', 'ko'])
// A shot may run a little fast before it sounds rushed; a whole read has less slack.
const SHOT_SLACK = 1.15
const READ_SLACK = 1.05

export function speechRate(language: string | undefined, text: string): Pace {
  const wide = wideText(text)
  const code = String(language ?? '').trim().toLowerCase().split(/[-_]/)[0]
  // Only trust the language when its script agrees with what was written.
  const pace = code && code !== 'auto' && WIDE_LANGUAGES.has(code) === wide ? PACE_BY_LANGUAGE[code] : undefined
  return { charactersPerSecond: pace ?? (wide ? WIDE_PACE : LATIN_PACE), wide }
}

export interface ShotLike { seconds: number; speech: string }
export interface SpeechFit { seconds: number; characters: number; capacity: number; rate: number; over: boolean; excess: number }

export function shotSpeechFits(shots: readonly ShotLike[], language?: string): (SpeechFit | undefined)[] {
  return shots.map(({ seconds, speech }) => {
    const characters = spokenChars(speech).length
    if (!characters || !(seconds > 0)) return undefined
    const rate = speechRate(language, speech).charactersPerSecond
    const capacity = Math.max(1, Math.round(rate * seconds))
    const over = characters > capacity * SHOT_SLACK
    return { seconds, characters, capacity, rate, over, excess: over ? characters - capacity : 0 }
  })
}

export interface NarrationFit { characters: number; capacity: number; rate: number; over: boolean; reduction: number }

/** The whole read against the whole runtime. `reduction` is the share to cut, rounded up to whole percent. */
export function narrationFit(shots: readonly ShotLike[], language?: string): NarrationFit {
  const spoken = shots.filter(s => typeof s.speech === 'string' && s.speech.trim() && s.seconds > 0)
  if (!spoken.length) return { characters: 0, capacity: 0, rate: LATIN_PACE, over: false, reduction: 0 }
  const text = spoken.map(s => s.speech.trim()).join(' ')
  const seconds = spoken.reduce((sum, s) => sum + s.seconds, 0)
  const characters = spokenChars(text).length
  const rate = speechRate(language, text).charactersPerSecond
  const capacity = Math.max(1, Math.round(rate * seconds))
  const over = characters > capacity * READ_SLACK
  const cut = over ? Math.ceil((1 - capacity / characters) * 100 - 1e-9) / 100 : 0
  return { characters, capacity, rate, over, reduction: Math.min(0.99, Math.max(over ? 0.01 : 0, cut)) }
}
