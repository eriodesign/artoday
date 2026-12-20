import { pad, type AudioCue, type Episode, type inspectScene } from './episode'
import { dialogueText } from './episodeVoices'

type Status = ReturnType<typeof inspectScene>

const esc = (s: string) => s
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;')

const frac = (seconds: number) => `${Math.max(0, Math.round(seconds * 3000))}/3000s`
const dbFromLevel = (level: number) => level <= 0 ? '-96dB' : `${(20 * Math.log10(level / 100)).toFixed(2)}dB`

function ratioDims(ratio: string): [number, number] {
  switch (ratio) {
    case '16:9': return [1280, 720]
    case '1:1': return [720, 720]
    case '3:4': return [720, 960]
    default: return [720, 1280]
  }
}

/**
 * Export an FCPXML v1.10 project containing the episode picture spine, dialogue
 * markers and separate continuous audio lanes (BGM, Ambience, SFX) so editors
 * can finish color in DaVinci Resolve and mix stems in Fairlight / Premiere.
 */
export function episodeFcpxml(e: Episode, states: Status[]): string {
  const [width, height] = ratioDims(e.ratio)
  const title = (e.title || 'episode') + (e.episodeName ? ' - ' + e.episodeName : '')
  const rows = states.flatMap((s, si) => s.rows.map((r, ri) => ({ si, ri, row: r })))
  const totalSec = rows.reduce((n, item) => n + item.row.shot.seconds, 0)

  const assets: string[] = []
  const spine: string[] = []
  let assetIndex = 0
  const assetIds = new Map<string, string>()

  const registerAsset = (src: string, name: string, durationSec: number, hasVideo: boolean) => {
    const key = (hasVideo ? 'v:' : 'a:') + src
    const existing = assetIds.get(key)
    if (existing) return existing
    const id = 'r' + (++assetIndex + 1)
    assetIds.set(key, id)
    const attrs = hasVideo
      ? `format="r1" hasVideo="1" hasAudio="1"`
      : `hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"`
    assets.push(`    <asset id="${id}" name="${esc(name)}" start="0s" duration="${frac(Math.max(1, durationSec))}" ${attrs}><media-rep kind="original-media" src="${esc(src)}"/></asset>`)
    return id
  }

  let offset = 0
  for (const { si, ri, row } of rows) {
    const label = `SC${pad(si + 1)}-${pad(ri + 1)}`
    const url = (row.video?.url || `media/${label}.mp4`).split(/[?#]/)[0]
    const id = registerAsset(url, label, row.shot.seconds, true)
    const line = dialogueText(e, row.shot).trim()
    const marker = line ? `\n          <marker start="0s" duration="${frac(row.shot.seconds)}" value="${esc(line)}"/>` : ''
    spine.push(`        <asset-clip ref="${id}" offset="${frac(offset)}" name="${esc(label)}" start="0s" duration="${frac(row.shot.seconds)}">${marker}${marker ? '\n        ' : ''}</asset-clip>`)
    offset += row.shot.seconds
  }

  const mix = e.mix ?? e.sync?.mix
  const lanes: string[] = []
  const pushCue = (cue: AudioCue, lane: number, role: string) => {
    if (cue.level <= 0 || cue.start >= totalSec) return
    const end = cue.end > 0 ? Math.min(totalSec, cue.end) : totalSec
    const dur = end - cue.start
    if (dur <= 0.02) return
    const id = registerAsset(cue.url, cue.name || role, dur, false)
    const off = cue.sourceOffset ?? 0
    lanes.push(`          <asset-clip ref="${id}" lane="${lane}" offset="${frac(cue.start)}" name="${esc(cue.name || role)}" start="${frac(off)}" duration="${frac(dur)}" role="${role}"><adjust-volume amount="${dbFromLevel(cue.level)}"/></asset-clip>`)
  }

  if (mix) {
    if (mix.music && mix.music.level > 0) {
      pushCue({ id: 'music', url: mix.music.url, name: mix.music.name, start: 0, end: totalSec, level: mix.music.level }, -1, 'music')
    }
    if (mix.effects && mix.effects.level > 0) {
      pushCue({ id: 'effects', url: mix.effects.url, name: mix.effects.name, start: 0, end: totalSec, level: mix.effects.level }, -2, 'effects')
    }
    if ('musicCues' in mix && mix.musicCues) {
      mix.musicCues.forEach((c, idx) => pushCue(c, -(1 + (idx % 2)), 'music'))
    }
    if ('ambienceCues' in mix && mix.ambienceCues) {
      mix.ambienceCues.forEach(c => pushCue(c, -3, 'effects.ambience'))
    }
    if ('sfxCues' in mix && mix.sfxCues) {
      mix.sfxCues.forEach(c => pushCue(c, -4, 'effects.sfx'))
    }
  }

  // Attach continuous audio lanes to a full-episode gap container inside the spine
  // or attach to the first spine clip so Resolve / Premiere keep them pinned to program time.
  if (lanes.length && spine.length) {
    spine[0] = spine[0].replace('</asset-clip>', `\n${lanes.join('\n')}\n        </asset-clip>`)
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" name="FFVideoFormat${height}p30" frameDuration="100/3000s" width="${width}" height="${height}"/>
${assets.join('\n')}
  </resources>
  <library>
    <event name="${esc(e.title || 'Artoday Film')}">
      <project name="${esc(title)}">
        <sequence format="r1" duration="${frac(totalSec)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>
${spine.join('\n')}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`
}
