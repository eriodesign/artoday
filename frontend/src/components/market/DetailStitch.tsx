import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Combine, Download, Loader2, Maximize2, RotateCcw } from 'lucide-react'
import { createFlowRun, waitForRun, type FlowValue } from '@/api/flows'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cleanError } from '@/lib/brand'
import { imageSrc } from '@/lib/imageUrl'
import { downloadMedia, extFromUrl } from '@/lib/media'
import { stitchRequest, type DetailPanel } from '@/lib/marketStitch'
import { useT } from '@/stores/locale'

export function DetailStitch({ panels, original }: { panels: DetailPanel[]; original?: FlowValue }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState(panels)
  const [skip, setSkip] = useState<number[]>([])
  const [fit, setFit] = useState(true)
  const [ratios, setRatios] = useState<Record<number, number>>({})
  const [width, setWidth] = useState(1080)
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const [result, setResult] = useState<{ key: string; image: FlowValue }>()
  const process = useRef<AbortController | null>(null)
  useEffect(() => () => process.current?.abort(), [])

  const selected = rows.filter(p => !skip.includes(p.number))
  const key = width + '/' + selected.map(p => p.number).join(',')
  const initial = '1080/' + panels.map(p => p.number).join(',')
  const ready = result?.key === key ? result.image : key === initial ? original : undefined
  // Some remote results arrive without dimensions. Measure the delivered
  // pictures instead of guessing the combined height from the form ratio.
  const height = selected.reduce((sum, { number, image }) =>
    sum + (ratios[number] ?? (image.height && image.width ? image.height / image.width : 1)), 0)
  const move = (i: number, delta: number) => {
    const next = [...rows]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setRows(next)
  }
  const save = async () => {
    if (busy || selected.length < 2) return
    const controller = new AbortController()
    process.current = controller
    setBusy(true)
    report('')
    try {
      let image = ready
      if (!image?.url) {
        const task = await createFlowRun(stitchRequest(selected, width))
        const run = await waitForRun(task.id, controller.signal)
        image = run.items[0]?.final?.[0]
        if (!image?.url) throw new Error('长图拼接输入有误')
        setResult({ key, image })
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
    <button type="button" className="mk-secondary" onClick={() => setOpen(true)}>
      <Combine size={15} />手动拼接
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex h-[min(86dvh,780px)] max-w-[880px] flex-col gap-3 p-4 sm:p-6">
        <DialogHeader className="pr-6">
          <DialogTitle>手动拼接</DialogTitle>
          <DialogDescription>选中至少两张，按从上到下的顺序拼接。保留原图，不消耗积分。</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 sm:grid-cols-[260px_1fr] sm:gap-5">
          <div className="flex min-h-0 flex-col gap-2">
            <div className="flex h-8 items-center justify-between gap-1 text-xs text-mute">
              <span className="tabular-nums">{selected.length} / {panels.length}</span>
              <button type="button" className="flex items-center gap-1 hover:text-editor-text" disabled={busy}
                onClick={() => { setRows(panels); setSkip([]); setWidth(1080); report('') }}>
                <RotateCcw size={13} />重置
              </button>
            </div>
            <fieldset className="min-w-0 space-y-2 overflow-y-auto overscroll-contain pr-1" disabled={busy}>
              {rows.map(({ number, image }, i) => (
                <div key={number} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel p-1.5 text-xs sm:p-2">
                  <label className="flex min-w-fit flex-1 cursor-pointer items-center gap-2">
                    <input type="checkbox" className="size-4 accent-mark" checked={!skip.includes(number)}
                      aria-label={t('第 ' + number + ' 张')}
                      onChange={e => setSkip(e.target.checked ? skip.filter(k => k !== number) : [...skip, number])} />
                    <img src={imageSrc(image.url!, 128)} alt="" className="h-12 w-10 rounded bg-sheet object-contain sm:h-16 sm:w-14" />
                    <span className="tabular-nums">{String(number).padStart(2, '0')}</span>
                  </label>
                  <div className="ml-auto flex max-sm:w-full max-sm:justify-around">
                    {[-1, 1].map(step => <button type="button" key={step} aria-label={t(step < 0 ? '上移' : '下移') + ' ' + number}
                      className="grid size-8 place-items-center rounded-md hover:bg-sheet disabled:opacity-30"
                      disabled={!rows[i + step]} onClick={() => move(i, step)}>
                      {step < 0 ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
                    </button>)}
                  </div>
                </div>
              ))}
            </fieldset>
          </div>
          <div className="flex min-h-0 flex-col gap-2">
            <button type="button" className="flex min-h-8 items-center justify-center gap-1.5 self-end text-xs" aria-pressed={fit}
              onClick={() => setFit(!fit)}><Maximize2 size={14} />{fit ? '放大查看' : '完整显示'}</button>
            <div className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-xl border border-line bg-panel p-2 [container-type:size]">
              {selected.length ? <div className="mx-auto overflow-hidden bg-white shadow-sm"
                style={fit ? { width: 'min(100%, ' + 100 / height + 'cqh)' } : undefined}>
                {selected.map(({ number, image }) => <img key={number} src={imageSrc(image.url!, fit ? 480 : 1280)}
                  className="block h-auto w-full" onLoad={({ currentTarget: img }) => {
                    if (!img.naturalWidth || !img.naturalHeight) return
                    const ratio = img.naturalHeight / img.naturalWidth
                    setRatios(prev => prev[number] === ratio ? prev : { ...prev, [number]: ratio })
                  }} alt={t('第 ' + number + ' 张')} />)}
              </div> : <div className="grid h-full place-items-center text-center text-xs text-mute">至少选择两张图片</div>}
            </div>
          </div>
        </div>
        {error && <p role="alert" className="text-xs text-hot">{error}</p>}
        <DialogFooter className="flex-wrap items-center justify-between">
          <label className="flex items-center gap-2 text-xs">目标宽度
            <select className="h-9 rounded-lg border border-line bg-panel px-2" disabled={busy} value={width} onChange={e => setWidth(Number(e.target.value))}>
              {[750, 1080, 1440].map(n => <option key={n} value={n}>{n} px</option>)}
            </select>
          </label>
          {ready?.width && ready.height ? <span className="text-xs text-mute">{ready.width} × {ready.height} px</span> : null}
          <Button className="max-sm:w-full" disabled={busy || selected.length < 2} onClick={save}>
            {busy ? <Loader2 className="animate-spin" /> : <Download />}{busy ? '处理中' : ready?.url ? '下载长图' : '拼接并下载'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
