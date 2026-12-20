import { Check, ChevronDown, Globe } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LOCALES, LOCALE_MAP, type Locale } from '@/i18n'
import { useLocaleStore } from '@/stores/locale'
import { cn } from '@/lib/utils'

interface LanguageSwitcherProps {
  variant?: 'header' | 'studio' | 'guest' | 'compact'
  className?: string
  label?: string
}

export function LanguageSwitcher({ variant = 'header', className, label }: LanguageSwitcherProps) {
  const locale = useLocaleStore((s) => s.locale)
  const setLocale = useLocaleStore((s) => s.setLocale)
  const current = LOCALE_MAP[locale]
  const accessibleLabel = label ?? `Language: ${current.native}`

  if (variant === 'compact') {
    return (
      <span className={cn('relative inline-flex h-8 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-mute hover:bg-panel hover:text-editor-text focus-within:bg-mark/10', className)} data-i18n-skip>
        <Globe size={12} aria-hidden />
        <span aria-hidden>{current.short}</span>
        <ChevronDown size={12} aria-hidden />
        <select
          aria-label={accessibleLabel}
          title={current.native}
          value={locale}
          onChange={(event) => void setLocale(event.target.value as Locale)}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        >
          {LOCALES.map((item) => <option key={item.code} lang={item.bcp47} value={item.code}>{item.native}</option>)}
        </select>
      </span>
    )
  }

  const triggerClass =
    variant === 'studio'
      ? 'inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-mute transition-colors hover:bg-panel hover:text-editor-text'
      : variant === 'guest'
        ? 'inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-sheet px-2.5 text-xs font-medium text-editor-text transition-colors hover:border-mark'
        : 'run-history'

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        type="button"
        data-i18n-skip
        aria-label={accessibleLabel}
        title={current.native}
        className={cn(triggerClass, className)}
      >
        <Globe size={15} />
        <span>{current.short}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[144px] p-1" data-i18n-skip>
        {LOCALES.map((item) => {
          const active = item.code === locale
          return (
            <DropdownMenuItem
              key={item.code}
              onSelect={() => void setLocale(item.code as Locale)}
              className={cn('flex items-center justify-between gap-2 text-xs', active && 'font-semibold text-editor-text')}
            >
              <span>{item.native}</span>
              {active && <Check className="size-3.5 text-mark" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
