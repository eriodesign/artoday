import { create } from 'zustand'

export type ThemeMode = 'light' | 'dark' | 'system'
type Resolved = 'light' | 'dark'

const STORAGE_KEY = 'creator.theme'

function systemPref(): Resolved {
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function resolve(mode: ThemeMode): Resolved {
  return mode === 'system' ? systemPref() : mode
}

function apply(resolved: Resolved) {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', resolved)
  document.documentElement.style.colorScheme = resolved
}

interface ThemeState {
  mode: ThemeMode
  resolved: Resolved
  setMode: (mode: ThemeMode) => void
  toggle: () => void
}

// Match the pre-paint script in index.html. A saved preference always wins.
const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
const initialMode: ThemeMode = saved === 'dark' || saved === 'system' ? saved : 'light'

const initialResolved = resolve(initialMode)
apply(initialResolved)

export const useThemeStore = create<ThemeState>((set, get) => {
  if (typeof window !== 'undefined') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', () => {
      if (get().mode === 'system') {
        const r = systemPref()
        apply(r)
        set({ resolved: r })
      }
    })
  }
  return {
    mode: initialMode,
    resolved: initialResolved,
    setMode(mode) {
      localStorage.setItem(STORAGE_KEY, mode)
      const r = resolve(mode)
      apply(r)
      set({ mode, resolved: r })
    },
    toggle() {
      const next: ThemeMode = get().resolved === 'dark' ? 'light' : 'dark'
      get().setMode(next)
    },
  }
})
