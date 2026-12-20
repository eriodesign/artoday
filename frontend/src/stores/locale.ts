import { create } from 'zustand'
import { useCallback } from 'react'
import {
  getCachedDict,
  intlLocaleFor,
  isLocale,
  loadLocaleDict,
  translateText,
  type Locale,
} from '@/i18n'

const STORAGE_KEY = 'artoday.locale'

function readInitialLocale(fallback: Locale = 'zh'): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (isLocale(saved)) return saved
  } catch {
    // Ignore restricted storage environments (Node tests, private frames).
  }
  return fallback
}

function syncHtmlLang(locale: Locale) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = intlLocaleFor(locale)
    document.documentElement.dataset.locale = locale
  }
}

interface LocaleState {
  locale: Locale
  dict: Record<string, string>
  loading: boolean
  ready: boolean
  setLocale: (next: Locale) => Promise<void>
  init: (fallback?: Locale) => Promise<void>
}

const initialLocale = readInitialLocale()
syncHtmlLang(initialLocale)

export const useLocaleStore = create<LocaleState>((set, get) => ({
  locale: initialLocale,
  dict: getCachedDict(initialLocale),
  loading: false,
  ready: initialLocale === 'zh',

  init: async (fallback) => {
    // A visitor's browser language is a default, never a saved preference.
    const current = fallback ? readInitialLocale(fallback) : get().locale
    syncHtmlLang(current)
    if (current === 'zh') {
      set({ locale: current, dict: {}, loading: false, ready: true })
      return
    }
    set({ locale: current, loading: true, ready: get().ready && current === get().locale })
    try {
      const dict = await loadLocaleDict(current)
      if (get().locale === current) {
        set({ dict, loading: false, ready: true })
      }
    } catch {
      if (get().locale === current) {
        set({ loading: false, ready: true })
      }
    }
  },

  setLocale: async (next: Locale) => {
    if (!isLocale(next)) return
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Ignore storage failures.
    }
    syncHtmlLang(next)
    if (next === 'zh') {
      set({ locale: 'zh', dict: {}, loading: false, ready: true })
      return
    }
    const cached = getCachedDict(next)
    if (Object.keys(cached).length > 0) {
      set({ locale: next, dict: cached, loading: false, ready: true })
      return
    }
    set({ locale: next, loading: true })
    try {
      const dict = await loadLocaleDict(next)
      if (get().locale === next) {
        set({ dict, loading: false, ready: true })
      }
    } catch {
      if (get().locale === next) {
        set({ loading: false, ready: true })
      }
    }
  },
}))

export function currentLocale(): Locale {
  return useLocaleStore.getState().locale
}

export function t(zhText: string): string {
  const { locale, dict } = useLocaleStore.getState()
  return translateText(zhText, locale, dict)
}

export function useLocale(): Locale {
  return useLocaleStore((s) => s.locale)
}

export function useT() {
  const locale = useLocaleStore((s) => s.locale)
  const dict = useLocaleStore((s) => s.dict)
  return useCallback((zhText: string) => translateText(zhText, locale, dict), [locale, dict])
}
