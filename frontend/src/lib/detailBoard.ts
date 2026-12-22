import type { DetailPanel } from './marketStitch'

type Tile = DetailPanel & { height: number }
type Column = { tiles: Tile[]; height: number }
export type DetailLayout = {
  columns: Column[]
  columnWidth: number
  gap: number
  width: number
  height: number
  measured: boolean
  overlap: number
}

// Try all pairs of breaks (at most 14 screens). A break never cuts a photo
// or a line of text. In presentation mode a complete boundary screen may
// reappear once, only if this actually reduces the unevenness of the board.
function split(tiles: Tile[], bridge: boolean) {
  const ends = [0]
  for (const tile of tiles) ends.push(ends[ends.length - 1] + tile.height)
  const n = tiles.length
  let best = Infinity
  let columns: Column[] = []
  for (let i = 1; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let mask = 0; mask < (bridge ? 4 : 1); mask++) {
        const b = i - (mask & 1)
        const c = j - (mask >> 1)
        if (b === 0 || c <= b) continue
        const heights = [ends[i], ends[j] - ends[b], ends[n] - ends[c]]
        const spread = Math.max(...heights) - Math.min(...heights)
        // Prefer fewer repeated pixels on ties, then fuller left columns.
        const score = spread + (ends[i] - ends[b] + ends[j] - ends[c]) / (ends[n] + 1)
        if (score > best || score === best && columns.length && heights[0] < columns[0].height) continue
        best = score
        columns = [
          { tiles: tiles.slice(0, i), height: heights[0] },
          { tiles: tiles.slice(b, j), height: heights[1] },
          { tiles: tiles.slice(c), height: heights[2] },
        ]
      }
    }
  }
  return columns
}

// Preview and JPEG export use the same integer grid. Prefer original metadata
// to a rounded thumbnail ratio unless the two disagree about the actual shape.
export function detailLayout(
  panels: DetailPanel[], columnWidth: number, ratios: Record<number, number>,
  board: boolean, bridge = false,
): DetailLayout {
  let measured = panels.length > 0
  const tiles = panels.map(panel => {
    const { width, height } = panel.image
    const source = width && width > 0 && height && height > 0 ? height / width : 0
    const preview = ratios[panel.number]
    const ratio = Number.isFinite(preview) && preview > 0 &&
      (!Number.isFinite(source) || Math.abs(preview - source) > 0.005) ? preview : source
    const pixels = Math.round(columnWidth * ratio)
    const valid = Number.isSafeInteger(pixels) && pixels > 0
    measured &&= valid
    return { ...panel, height: valid ? pixels : columnWidth }
  })
  const columns = board && tiles.length >= 3
    ? split(tiles, bridge)
    : [{ tiles, height: tiles.reduce((total, tile) => total + tile.height, 0) }]
  const gap = columns.length === 1 ? 0 : Math.round(columnWidth * 96 / 750)
  return {
    columns, columnWidth, gap, measured,
    width: columns.length * columnWidth + (columns.length - 1) * gap,
    height: Math.max(...columns.map(col => col.height)),
    overlap: columns.reduce((n, col) => n + col.tiles.length, 0) - panels.length,
  }
}
