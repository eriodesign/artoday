import { intlLocaleFor } from '@/i18n'
import { currentLocale } from '@/stores/locale'

// Round the magnitude before applying the ledger sign. Keep this in sync
// with billing.WholeCredits, including the tolerance at integer boundaries.
export function wholeCredits(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0
  return Math.sign(value) * Math.max(1, Math.ceil(Math.abs(value) - 1e-9))
}

export function creditLabel(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : wholeCredits(value).toLocaleString(intlLocaleFor(currentLocale()))
}
