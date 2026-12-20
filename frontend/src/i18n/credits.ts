import type { Locale } from './index'

export function creditUnitFor(locale: Locale, amount?: number): string {
  switch (locale) {
    case 'zh': return '积分'
    case 'en': return amount === 1 ? 'credit' : 'credits'
    case 'ko': return '크레딧'
    case 'ja': return 'クレジット'
    case 'es': return amount === 1 ? 'crédito' : 'créditos'
    case 'fr': return amount === 1 ? 'crédit' : 'crédits'
    case 'de': return amount === 1 ? 'Credit' : 'Credits'
  }
}
