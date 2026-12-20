// Keep staging, voice direction and the exact words in separate prompt fields.
export type Performance = { delivery?: string; offscreen?: boolean }

export function parseLine(text: string) {
  text = text.trim()
  const prefix = text.match(/^([^:：\n]+)[:：]\s*/u)
  // A clock time or a URL can also contain a colon.
  if (!prefix || /^[^:：]*\d[:：]\d|^[^:：]*:\/\//u.test(text)) {
    return { name: '', line: text }
  }
  return { name: prefix[1].trim(), line: text.slice(prefix[0].length).trim() }
}

type Speech = Performance & {
  name: string
  line: string
  voice?: string
  language?: string
}

export function directSpeech({ name, line, voice, delivery, offscreen, language = 'the original language' }: Speech) {
  if (!line) return { frame: '', audio: 'Ambient sound only. No speech.' }
  const speaker = name || 'the sole speaker'
  const frame = offscreen ? '' : 'Keep ' + speaker + ' clearly in view, face front or three-quarter, with the mouth unobstructed.'
  const audio = [
    offscreen
      ? 'Off-camera dialogue. Do not show the speaker. Everyone in frame listens silently with lips closed.'
      : 'Synchronized on-camera dialogue with native audio. ' + frame +
        ' Naturally articulate every syllable, lips and jaw in sync with the voice. All listeners stay quiet with lips closed.',
    'Only ' + speaker + ' speaks in ' + language + '.',
    voice?.trim() && 'Voice of ' + speaker + ': ' + voice.trim(),
    delivery?.trim() && 'Acting direction (do not say aloud): ' + delivery.trim(),
    'Start after a short breath, finish the whole line before the cut. Clean dialogue, faint ambience. No music, captions, ad-libs, translation or other speech.',
    'Speak exactly once: “' + line + '”',
  ].filter(Boolean).join('\n')
  return { frame, audio }
}
