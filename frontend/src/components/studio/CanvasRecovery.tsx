import { Download, FileWarning, RefreshCw, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { CanvasFormatError } from '@/lib/boardDocument'
import { downloadBlob } from '@/lib/media'
import { toast } from '@/lib/toast'
import { useBoardStore } from '@/stores/board'
import { useT } from '@/stores/locale'
import { BoardVersions } from './TrailTools'

export function FormatRepair() {
  const t = useT()
  const pending = useBoardStore(s => !!s.formatRepair && !s.conflict)
  const saving = useBoardStore(s => s.saving)
  if (!pending) return null
  const repair = async () => {
    const board = useBoardStore.getState()
    if (!board.formatRepair || board.saving || board.conflict) return
    try {
      await board.save({ repairFormat: true })
      if (useBoardStore.getState().session === board.session) toast.success(t('画布格式已修复'))
    } catch {
      if (useBoardStore.getState().session === board.session) toast.error(t('保存失败，请重试'))
    }
  }
  return (
    <div className="flex shrink-0 items-center justify-center gap-2 border-b border-line bg-lime/15 px-3 py-2 text-xs text-editor-text sm:gap-3">
      <ShieldCheck className="size-4 shrink-0 text-mark" />
      <span role="status">{t('已兼容打开旧画布，保存后将更新格式。')}</span>
      <Button variant="outline" className="h-auto min-h-[35px] max-w-[48%] whitespace-normal py-1" disabled={saving} onClick={repair}>{t('修复并保存')}</Button>
    </div>
  )
}

export function CanvasLoadError({ error, retry }: { error: Error; retry: () => void }) {
  const t = useT()
  const format = error instanceof CanvasFormatError ? error : null
  const backup = () => {
    if (!format?.ownerCanvasId) return
    downloadBlob(new Blob([JSON.stringify(format.raw)], { type: 'application/json' }), 'canvas-' + format.ownerCanvasId + '.json')
  }
  return (
    <section className="mx-4 flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-line bg-sheet p-6 text-center shadow-sm">
      <span className="grid size-11 place-items-center rounded-xl bg-panel text-mark"><FileWarning size={22} /></span>
      <h1 className="text-lg font-semibold">{t('画布加载失败')}</h1>
      <p role="alert" className="max-w-full text-balance break-words text-sm leading-relaxed text-mute">{t(error.message || '加载项目失败')}</p>
      <div className="mt-2 flex w-full flex-wrap justify-center gap-2 [&>button]:h-auto [&>button]:min-h-[35px] [&>button]:max-w-full [&>button]:whitespace-normal [&>button]:py-1">
        {format?.ownerCanvasId && <>
          <BoardVersions recoveryId={format.ownerCanvasId} />
          <Button variant="outline" onClick={backup}><Download />{t('下载原始数据')}</Button>
        </>}
        <Button variant={format?.ownerCanvasId ? 'ghost' : 'default'} onClick={retry}><RefreshCw />{t('重新加载')}</Button>
      </div>
      <Link className="text-xs text-mute hover:text-mark" to="/">{t('返回首页')}</Link>
    </section>
  )
}
