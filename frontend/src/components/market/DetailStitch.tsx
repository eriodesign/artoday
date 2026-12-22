import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Columns3, Combine, Download, Loader2, Maximize2, RotateCcw } from 'lucide-react'
import { createFlowRun, waitForRun, type FlowValue } from '@/api/flows'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cleanError } from '@/lib/brand'
import { imageSrc } from '@/lib/imageUrl'
import { detailLayout } from '@/lib/detailBoard'
import { exportDetailBoard } from '@/lib/detailExport'
import { downloadBlob, downloadMedia, extFromUrl } from '@/lib/media'
import { stitchRequest, type DetailPanel } from '@/lib/marketStitch'
import { useT } from '@/stores/locale'

export function DetailStitch({ panels, original, boardEnabled }: {
  panels: DetailPanel[]; original?: FlowValue; boardEnabled?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState(panels)
  const [skip, setSkip] = useState<number[]>([])
  const [fit, setFit] = useState(true)
  const [ratios, setRatios] = useState<Record<number, number>>({})
  const [width, setWidth] = useState(1080)
  const [board, setBoard] = useState(false)
  const [columnWidth, setColumnWidth] = useState(750)
  const [bridge, setBridge] = useState(false)
  const [completed, setCompleted] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const [result, setResult] = useState<{ key: string; image: FlowValue }>()
  const process = useRef<AbortController | null>(null)
  useEffect(() => () => process.current?.abort(), [])

  const selected = rows.filter(p => !skip.includes(p.number))
  const key = width + '/' + selected.map(p => p.number).join(',')
  const initial = '1080/' + panels.map(p => p.number).join(',')
  const ready = result?.key === key ? result.image : key === initial ? original : undefined
  const layout = detailLayout(selected, board ? columnWidth : width, ratios, board, bridge)
  const canExport = board ? selected.length >= 3 && layout.measured : selected.length >= 2
  const switchMode = (next: boolean) => {
    setOpen(true)
    setFit(true)
    setBoard(next)
    report('')
  }
  const onOpenChange = (next: boolean) => {
    if (!next) {
      process.current?.abort()
      setBusy(false)
    }
    setOpen(next)
  }
  const move = (i: number, delta: number) => {
    const next = [...rows]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setRows(next)
  }
  const save = async (separate = false) => {
    if (busy || !canExport) return
    const controller = new AbortController()
    process.current = controller
    setBusy(true)
    setCompleted(0)
    report('')
    try {
      if (board) {
        const data = await exportDetailBoard(layout, separate, controller.signal, setCompleted)
        controller.signal.throwIfAborted()
        downloadBlob(data, 'Artoday-' + columnWidth + (separate ? '-columns.zip' : '-board.jpg'))
        return
      }
      let image = ready
      if (!image?.url) {
        const task = await createFlowRun(stitchRequest(selected, width))
        const run = await waitForRun(task.id, controller.signal)
        image = run.items[0]?.final?.[0]
        if (!image?.url) throw new Error('长图拼接输入有误')
        if (!controller.signal.aborted) setResult({ key, image })
      }
      controller.signal.throwIfAborted()
      await downloadMedia(image.url, 'Artoday-' + (image.width || width) + '-' + selected.map(p => p.number).join('-') + '.' + extFromUrl(image.url, 'jpg'))
    } catch (e) {
      if (!controller.signal.aborted) report(e instanceof Error && cleanError(e.message) || '操作未完成，请重试')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <>
    <button type="button" className="mk-secondary" onClick={() => switchMode(false)}>
      <Combine size={15} />手动拼接
    </button>
    {boardEnabled && <button type="button" className="mk-secondary" onClick={() => switchMode(true)}>
      <Columns3 size={15} />{t('三列展板')}
    </button>}
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(92dvh,880px)] max-w-[1040px] flex-col gap-3 overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pr-7">
          <DialogTitle className={boardEnabled ? 'sr-only' : ''}>{t(board ? '三列展板' : '手动拼接')}</DialogTitle>
          {boardEnabled && <div className="flex w-fit rounded-xl bg-panel p-1" role="group" aria-label={t('手动拼接')}>
            {[false, true].map(mode => <button type="button" key={String(mode)} disabled={busy} aria-pressed={board === mode}
              className="rounded-lg px-3 py-2 text-sm font-medium text-mute aria-pressed:bg-sheet aria-pressed:text-editor-text aria-pressed:shadow-sm"
              onClick={() => switchMode(mode)}>{t(mode ? '三列展板' : '上架长图')}</button>)}
          </div>}
          <DialogDescription>{t(board ? '按阅读顺序分为三列，每屏完整保留。可导出展板或三张独立长图，不消耗积分。' :
            '选中至少两张，按从上到下的顺序拼接。保留原图，不消耗积分。')}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-[310px] flex-1 flex-col-reverse gap-2 sm:grid sm:min-h-[210px] sm:grid-cols-[230px_minmax(0,1fr)] sm:gap-5">
          <div className="flex min-h-0 flex-col gap-1 max-sm:shrink-0 sm:gap-2">
            <div className="flex h-8 items-center justify-between gap-1 text-xs text-mute">
              <span className="tabular-nums">{selected.length} / {panels.length}</span>
              <button type="button" className="flex items-center gap-1 hover:text-editor-text" disabled={busy}
                onClick={() => { setRows(panels); setSkip([]); setWidth(1080); setBridge(false); setColumnWidth(750); report('') }}>
                <RotateCcw size={13} />重置
              </button>
            </div>
            <fieldset className="flex min-w-0 gap-2 overflow-auto overscroll-contain sm:flex-col sm:pr-1" disabled={busy}>
              {rows.map(({ number, image }, i) => (
                <div key={number} className="flex shrink-0 flex-wrap items-center gap-1 rounded-lg border border-line bg-panel p-1.5 text-xs max-sm:w-24 sm:gap-2 sm:p-2">
                  <label className="flex min-w-fit flex-1 cursor-pointer items-center gap-2">
                    <input type="checkbox" className="size-4 accent-mark" checked={!skip.includes(number)}
                      aria-label={t('第 ' + number + ' 张')}
                      onChange={e => setSkip(e.target.checked ? skip.filter(k => k !== number) : [...skip, number])} />
                    <img src={imageSrc(image.url!, 128)} alt="" className="h-10 w-8 rounded bg-sheet object-contain sm:h-16 sm:w-14" />
                    <span className="tabular-nums">{String(number).padStart(2, '0')}</span>
                  </label>
                  <div className="ml-auto flex max-sm:w-full max-sm:justify-around">
                    {[-1, 1].map(step => <button type="button" key={step} aria-label={t(step < 0 ? '上移' : '下移') + ' ' + number}
                      className="grid size-8 place-items-center rounded-md hover:bg-sheet disabled:opacity-30 max-sm:-rotate-90"
                      disabled={!rows[i + step]} onClick={() => move(i, step)}>
                      {step < 0 ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
                    </button>)}
                  </div>
                </div>
              ))}
            </fieldset>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <button type="button" className="flex min-h-8 items-center justify-center gap-1.5 self-end text-xs" aria-pressed={fit}
              onClick={() => setFit(!fit)}><Maximize2 size={14} />{fit ? '放大查看' : '完整显示'}</button>
            <div className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-xl border border-line bg-panel p-2 [container-type:size]">
              {selected.length >= (board ? 3 : 1) ? <div className="mx-auto grid items-start bg-white shadow-sm"
                style={{
                  width: fit ? 'min(100%, ' + 100 * layout.width / layout.height + 'cqh)' : board ? 'max(100%, 990px)' : undefined,
                  gridTemplateColumns: 'repeat(' + layout.columns.length + ', minmax(0, 1fr))',
                  columnGap: layout.gap / layout.width * 100 + '%',
                  aspectRatio: layout.width + '/' + layout.height,
                }}>
                {layout.columns.map(({ tiles }, i) => <div key={i}>
                  {tiles.map(({ number, image, height }) => <img key={number} src={imageSrc(image.url!, fit ? 480 : 1280)}
                    style={{ aspectRatio: layout.columnWidth + '/' + height }} className="block w-full"
                    onLoad={({ currentTarget: img }) => {
                      if (!img.naturalWidth || !img.naturalHeight) return
                      const ratio = img.naturalHeight / img.naturalWidth
                      setRatios(prev => prev[number] === ratio ? prev : { ...prev, [number]: ratio })
                    }} alt={t('第 ' + number + ' 张')} />)}
                </div>)}
              </div> : <div className="grid h-full place-items-center text-center text-xs text-mute">
                {t(board ? '至少选择三张图片' : '至少选择两张图片')}
              </div>}
            </div>
          </div>
        </div>
        {board && <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" className="size-4 shrink-0 accent-mark" disabled={busy}
            checked={bridge} onChange={e => setBridge(e.target.checked)} />
          {t('允许相邻列重复一屏以对齐高度，不影响上架长图')}
          {bridge && <span className="ml-auto shrink-0 tabular-nums text-mute">{t('重叠')} × {layout.overlap}</span>}
        </label>}
        {error && <p role="alert" className="text-xs text-hot">{t(error)}</p>}
        <DialogFooter className="flex-wrap items-center justify-between">
          <label className="flex items-center gap-2 text-xs">{t(board ? '单列宽度' : '目标宽度')}
            <select className="h-9 rounded-lg border border-line bg-panel px-2" disabled={busy}
              value={board ? columnWidth : width} onChange={e => { (board ? setColumnWidth : setWidth)(Number(e.target.value)); report('') }}>
              {[750, 1080, 1440].map(n => <option key={n} value={n}>{n} px</option>)}
            </select>
          </label>
          {board && canExport ? <span className="text-xs text-mute">{layout.width} × {layout.height} px</span>
            : !board && ready?.width && ready.height ? <span className="text-xs text-mute">{ready.width} × {ready.height} px</span> : null}
          <div className="flex flex-wrap gap-2 max-sm:w-full">
            {board && <Button variant="outline" className="max-sm:flex-1" disabled={busy || !canExport} onClick={() => save(true)}>
              {t('分列下载 ZIP')}
            </Button>}
            <Button className="max-sm:flex-1" disabled={busy || !canExport} onClick={() => save()}>
              {busy ? <Loader2 className="animate-spin" /> : <Download />}
              {busy ? t('处理中') + (board ? ' ' + completed + ' / ' + (selected.length + layout.overlap) : '')
                : t(board ? '下载展板 JPG' : ready?.url ? '下载长图' : '拼接并下载')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
