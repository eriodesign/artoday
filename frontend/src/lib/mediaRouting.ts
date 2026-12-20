import type { Tool } from '@/api/mediaTools'

const presets = new Map([
  ['remove_watermark', { mode: 'remove_object', id: 'watermark' }],
  ['batch_cutout', { mode: 'remove_bg', id: 'cutout' }],
  ['batch_upscale', { mode: 'upscale', id: 'upscale' }],
])

export const isMediaPreset = (app?: string) => !!app && presets.has(app)

// Mirror agent.mediaID for saved canvases. The server rechecks BM policy at execution.
export function imageRoute(args: Record<string, any>): string | undefined {
  if (args.media_tool) return args.media_tool
  const preset = presets.get(args.market_app)
  if (!preset || preset.mode !== args.mode || args.custom_instruction || args.mask || args.subject || args.reference_images?.length) return
  const model = String(args.model || '').trim().toLowerCase()
  if (model && model !== 'auto' && model !== 'default' && !model.endsWith('/default')) return
  for (const [key, value] of Object.entries(args.market_fields ?? {})) {
    if (typeof value === 'string' && !value.trim()) continue
    if (value === 'auto' && ['markType','position','focusArea','cutoutType'].includes(key)) continue
    if (value === 'natural' && ['edge','strength'].includes(key)) continue
    return
  }
  return preset.id
}

export function mediaPrice(tools: Tool[], id: string, args: Record<string, any>) {
  const tool = tools.find(t => t.id === id && t.available)
  if (!tool) return
  const selected = String(args.resolution || '').toLowerCase()
  const res = tool.resolution && selected && selected !== 'auto' ? selected : tool.resolution
  const garments = id === 'try_on' ? args.reference_images?.length : 0
  return tool.unit_prices?.find(p => p.resolution === res && p.garments === garments)?.usd
}
