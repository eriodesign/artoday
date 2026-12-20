import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { BadgeCheck, BookOpen, KeyRound, LogOut, Moon, Sun, Zap } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CreditsPanel } from '@/components/CreditsButton'
import { useAuthStore } from '@/stores/auth'
import { useThemeStore } from '@/stores/theme'
import { ENGINE_NAME } from '@/lib/brand'
import { cn } from '@/lib/utils'

/**
 * Shared 65 px header for the workspace, guest home page and canvas. A three-column grid places the
 * brand, navigation or title and actions above a divider.
 */
export function Banner({ left, center, right, className }: { left: ReactNode; center?: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <header
      className={cn(
        'relative z-40 grid h-[65px] shrink-0 grid-cols-[auto_1fr_auto] items-center gap-3 border-b border-line bg-canvas px-4 sm:gap-5 sm:px-[34px] md:grid-cols-[1fr_auto_1fr]',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-[9px]">{left}</div>
      <div className="flex min-w-0 items-center justify-center">{center}</div>
      <div className="flex items-center justify-end gap-[9px]">{right}</div>
    </header>
  )
}

/** Theme switch with a sun icon. */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = useThemeStore((s) => s.resolved)
  const toggle = useThemeStore((s) => s.toggle)
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
      title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
      className={cn('grid size-8 shrink-0 place-items-center rounded-md text-editor-text transition-colors hover:bg-panel', className)}
    >
      {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
    </button>
  )
}

function initials(name?: string | null, email?: string | null) {
  const src = (name || email || 'U').trim()
  const latin = src.match(/[A-Za-z]+/g)
  if (latin && latin.length >= 2) return (latin[0][0] + latin[1][0]).toUpperCase()
  if (latin && latin[0]) return latin[0].slice(0, 2).toUpperCase()
  return src.slice(0, 1)
}

/** The account menu groups credit details, service status and account actions in the header. */
export function AccountMenu({ onEngineSettings, onBrandPresets }: { onEngineSettings: () => void; onBrandPresets: () => void }) {
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const [open, setOpen] = useState(false)
  const go = (fn: () => void) => () => { setOpen(false); fn() }
  const item = 'flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13px] hover:bg-panel [&_svg]:size-[15px] [&_svg]:text-mute'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`账户 ${user?.name || user?.email || ''}`}
          className="inline-flex h-[25px] min-w-[29px] items-center justify-center rounded-sm border border-line px-[7px] text-[11px] font-[620] leading-[17px] text-mute transition-colors hover:border-mark hover:text-editor-text"
        >
          {initials(user?.name, user?.email)}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={10} className="w-[min(340px,calc(100vw-24px))] overflow-hidden p-0">
        {user?.email && (
          <div className="border-b border-line px-3.5 py-2.5">
            <div className="truncate text-[13px] font-[650]">{user.name || user.email}</div>
            {user.name && <div className="truncate text-xs text-mute">{user.email}</div>}
          </div>
        )}
        <CreditsPanel open={open} onEngineSettings={onEngineSettings} onClose={() => setOpen(false)} />
        <div className="border-t border-line py-1">
          <button type="button" className={item} onClick={go(onEngineSettings)}><Zap />{ENGINE_NAME}设置</button>
          <button type="button" className={item} onClick={go(onBrandPresets)}><BadgeCheck />品牌预设</button>
          <button type="button" className={item} onClick={go(() => navigate('/skills'))}>
            <BookOpen />Skill 技能库
            {user?.is_admin && <span className="ml-auto rounded-xs border border-line bg-panel px-1.5 py-0.5 text-[10px] text-mark">系统维护</span>}
          </button>
          <button type="button" className={item} onClick={go(() => navigate('/settings/api'))}><KeyRound />开放 API</button>
          <button type="button" className={cn(item, 'text-hot [&_svg]:text-hot')} onClick={go(() => void logout().then(() => navigate('/')))}><LogOut />退出登录</button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
