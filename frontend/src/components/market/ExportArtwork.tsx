import { useState } from 'react'
import { Download, Scaling } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { exportArtwork, printPixels } from '@/lib/printExport'
import type { FlowValue } from '@/api/flows'

export function ExportArtwork({ images }: { images: FlowValue[] }) {
  const [open, setOpen] = useState(false)
  const [index, select] = useState(0)
  const [mode, choose] = useState('970')
  const [size, change] = useState([210, 297])
  const [error, report] = useState('')
  const [busy, setBusy] = useState(false)
  const dpi = mode === 'print' ? 300 : 0
  const [w, h] = dpi ? size.map(mm => printPixels(mm, dpi)) : [Number(mode), 600]
  const field = 'h-10 w-full rounded-lg border border-line bg-sheet px-3 text-[13px]'
  return <>
    <button type="button" className="mk-secondary" onClick={() => { report(''); setOpen(true) }}>
      <Scaling size={15} />按尺寸导出
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle>按尺寸导出</DialogTitle>
          <DialogDescription>导出 A+ 横幅或印花 PNG，图像等比居中。</DialogDescription>
        </DialogHeader>
        {images.length > 1 && <label className="grid gap-2 text-xs font-semibold">导出图片
          <select className={field} value={index} onChange={e => select(+e.target.value)}>
            {images.map((_, i) => <option key={i} value={i}>第 {i + 1} 张</option>)}
          </select>
        </label>}
        <label className="grid gap-2 text-xs font-semibold">交付尺寸
          <select className={field} value={mode} onChange={e => choose(e.target.value)}>
            <option value="970">A+ 横幅 · 970 × 600</option><option value="1464">A+ 横幅 · 1464 × 600</option>
            <option value="print">印花 · 300 DPI</option>
          </select>
        </label>
        {!!dpi && <div className="grid grid-cols-2 gap-3">{size.map((v, i) => <label key={i} className="grid gap-2 text-xs font-semibold">{i ? '高' : '宽'} mm
          <input type="number" min="1" max="846" className={field} value={v || ''} onChange={e => change(size.map((x, j) => i === j ? +e.target.value : x))} />
        </label>)}</div>}
        <p className="text-xs text-mute">{dpi ? '透明补边，保留原背景。放大不会增加原图细节。' : '留白区域将填充为白色。'}</p>
        {error && <span role="alert" className="text-xs text-hot">{error}</span>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>取消</Button>
          <Button disabled={busy || !images[index]?.url || (!!dpi && size.some(mm => mm < 1 || mm > 846))} onClick={async () => {
            setBusy(true)
            report('')
            try { await exportArtwork(images[index].url!, w, h, dpi); setOpen(false) }
            catch (e) { report(e instanceof Error && e.name === 'Error' ? e.message : '无法读取原图，请确认图片访问权限') }
            finally { setBusy(false) }
          }}><Download />{busy ? '导出中…' : '下载 ' + w + ' × ' + h + ' PNG'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
