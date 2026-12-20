import { Loader2 } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { useT } from '@/stores/locale'

/** The same indicator spans the route bundle and the canvas data request. */
export function RouteLoading({ label }: { label?: string }) {
  const { pathname } = useLocation()
  const t = useT()
  const canvas = /^\/projects\/[^/]+/.test(pathname)
  const message = label ?? (canvas || pathname === '/new' ? '正在打开画布…'
    : pathname.startsWith('/apps/') ? '正在打开应用…' : '正在打开页面…')

  return (
    <div className={`route-loading flex items-center justify-center gap-3 bg-canvas text-sm text-editor-text${canvas ? ' ad-dots' : ''}`} aria-busy="true">
      <Loader2 aria-hidden size={20} className="animate-spin text-mark" />
      <span role="status">{t(message)}</span>
    </div>
  )
}

export function RouteLoadError() {
  const t = useT()
  return (
    <div className="route-loading flex flex-col items-center justify-center gap-4 bg-canvas text-sm text-editor-text">
      <p role="alert">{t('加载失败')}</p>
      <button type="button" className="rounded-lg bg-lime px-4 py-2 font-medium text-lime-ink" onClick={() => window.location.reload()}>
        {t('重新加载')}
      </button>
    </div>
  )
}
