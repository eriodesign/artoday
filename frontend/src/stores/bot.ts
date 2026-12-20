import { create } from 'zustand'
import type { BotAvatarType } from 'bot-avatars'

export type BotShading = 'fabric' | 'plastic'

export const BOT_CHOICES: ReadonlyArray<{ type: BotAvatarType; label: string }> = [
  { type: 'clover', label: '四叶草' },
  { type: 'flower', label: '小花' },
  { type: 'star', label: '星星' },
  { type: 'cat', label: '小猫' },
  { type: 'cloud', label: '云朵' },
  { type: 'ghost', label: '幽灵' },
  { type: 'mech', label: '机甲' },
  { type: 'droid', label: '机器人' },
]

const STORAGE_KEY = 'artoday.bot.v1'
const VALID_TYPES = new Set<string>(BOT_CHOICES.map((c) => c.type))

interface PersistedBot {
  type: BotAvatarType
  shading: BotShading
}

function readStored(): PersistedBot {
  const fallback: PersistedBot = { type: 'droid', shading: 'fabric' }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return {
      type: typeof parsed?.type === 'string' && VALID_TYPES.has(parsed.type) ? (parsed.type as BotAvatarType) : fallback.type,
      shading: parsed?.shading === 'plastic' ? 'plastic' : 'fabric',
    }
  } catch {
    return fallback
  }
}

function writeStored(next: PersistedBot) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}

interface BotState extends PersistedBot {
  setType: (type: BotAvatarType) => void
  setShading: (shading: BotShading) => void
}

const initial = readStored()

export const useBotStore = create<BotState>((set, get) => ({
  ...initial,
  setType: (type) => {
    set({ type })
    writeStored({ type, shading: get().shading })
  },
  setShading: (shading) => {
    set({ shading })
    writeStored({ type: get().type, shading })
  },
}))
