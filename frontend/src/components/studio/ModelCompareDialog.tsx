import { GenerationImage } from '@/components/ui/GenerationLoading'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { Chip } from '@/components/ui/chip'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { useEngineStore } from '@/stores/engine'
import { OP_BY_TOOL, opTitle } from '@/lib/opNodes'
import { estimateTool } from '@/lib/cost'
import { findModel, formatCost, modelDisplay } from '@/lib/models'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import type { BoardElement, OpElement } from '@/types/board'

/**
 * Run the same node with identical inputs across two to four models. Compare results, cost and time.
 * Choosing a result updates the node and its downstream input while retaining all outputs.
 */
export function ModelCompareDialog() {
  const opId = useStudioUi((s) => s.modelCompareOp)
  const close = () => useStudioUi.getState().setModelCompareOp(null)
  const op = useBoardStore((s) => (opId ? (s.elements.find((e) => e.id === opId) as OpElement | undefined) : undefined))
  const elements = useBoardStore((s) => s.elements)
  const models = useEngineStore((s) => s.models)
  const spec = op ? OP_BY_TOOL[op.tool] : undefined
  const modality = spec?.params.find((p) => p.type === 'model')
  const options = useMemo(() => models.filter((m) => modality?.type === 'model' && m.modality === modality.modality), [models, modality])
  const [picked, setPicked] = useState<string[]>([])
  const [view, setView] = useState<'pick' | 'result'>('pick')

  useEffect(() => {
    if (!op) return
    setView(op.compare && (op.status === 'running' || op.compare.done) ? 'result' : 'pick')
    setPicked(op.compare?.models ?? [op.args.model, ...options.map((m) => m.code)].filter((x, i, a): x is string => !!x && a.indexOf(x) === i).slice(0, 2))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opId])
  if (!op || !spec) return null

  const cost = picked.reduce((sum, m) => sum + estimateTool(op.tool, { ...op.args, model: m }).usd, 0)
  const start = () => {
    if (picked.length < 2) return
    setView('result')
    void useStudioStore.getState().compareModels(op.id, picked)
  }
  const use = (model: string, elId?: string) => {
    useBoardStore.getState().updateElement(op.id, { args: { ...op.args, model }, ...(elId ? { pick: elId } : {}) } as Partial<BoardElement>)
    toast.success(`「${opTitle(op)}」改用 ${modelDisplay(findModel(models, model), model)}${elId ? '，下游用这张' : ''}`)
    close()
  }
  const running = op.status === 'running'

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[94vh] max-w-[min(1100px,96vw)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>多模型对比 · {opTitle(op)}</DialogTitle>
          <DialogDescription>同样的输入和参数，每个模型各跑一次。结果都放在节点旁边；挑中的点「用这个」，以后这个节点就用它。</DialogDescription>
        </DialogHeader>
        {view === 'pick' ? (
          <>
            <div className="grid max-h-[56vh] gap-1.5 overflow-y-auto sm:grid-cols-2" data-compare-models>
              {options.map((m) => {
                const on = picked.includes(m.code)
                return (
                  <button key={m.code} type="button" aria-pressed={on}
                    onClick={() => setPicked((p) => (on ? p.filter((x) => x !== m.code) : p.length >= 4 ? p : [...p, m.code]))}
                    className={cn('flex items-center gap-2.5 rounded-md border bg-canvas px-2.5 py-2 text-left text-[13px] transition-colors', on ? 'border-mark' : 'border-line hover:border-mark/60')}>
                    <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-xs border', on ? 'border-mark bg-lime text-lime-ink' : 'border-line bg-sheet')}>{on && <Check className="size-3" />}</span>
                    <span className="min-w-0 flex-1 truncate font-medium">{modelDisplay(m)}</span>
                    {m.code === op.args.model && <Chip>当前</Chip>}
                    <span className="mono text-mute">{formatCost(estimateTool(op.tool, { ...op.args, model: m.code }).usd)}</span>
                  </button>
                )
              })}
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3 text-xs">
              <span className="text-mute">选 2–4 个 · 已选 {picked.length} 个 · 预计共 {formatCost(cost)}</span>
              <span className="ml-auto flex gap-2">
                {op.compare?.done && <Button variant="ghost" onClick={() => setView('result')}>看上次结果</Button>}
                <Button variant="outline" onClick={close}>取消</Button>
                <Button disabled={picked.length < 2 || running} onClick={start}>开始对比 · {formatCost(cost)}</Button>
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(${Math.max(1, op.compare?.models.length ?? 1)}, minmax(0, 1fr))` }} data-compare-result>
              {(op.compare?.models ?? []).map((m) => {
                const ids = op.compare?.outputs[m]
                const el = ids?.map((id) => elements.find((e) => e.id === id)).find(Boolean) as (BoardElement & { url?: string; meta?: any }) | undefined
                const ms = op.compare?.ms[m]
                return (
                  <div key={m} className="flex min-w-0 flex-col gap-2">
                    <div className="truncate text-[13px] font-bold">{modelDisplay(findModel(models, m), m)}</div>
                    <div className="relative flex h-[min(52vh,520px)] items-center justify-center overflow-hidden rounded-md border border-line bg-panel">
                      {el?.kind === 'video' && el.url
                        ? <video src={el.url} controls muted className="max-h-full max-w-full" />
                        : ids && !el?.url ? <span className="px-3 text-center text-xs text-hot">这个模型没出结果</span>
                        : <GenerationImage src={imageSrc(el?.url, 800)} alt="" className="photo-edge max-h-full max-w-full object-contain" />}
                    </div>
                    <div className="mono flex items-center gap-2 text-mute">
                      <span>{el?.meta?.costUsd != null ? formatCost(el.meta.costUsd) : ids ? '—' : '…'}</span>
                      <span>{ms ? `${Math.round(ms / 1000)} 秒` : ''}</span>
                    </div>
                    <Button size="sm" variant={el ? 'default' : 'outline'} disabled={!el} onClick={() => use(m, el?.id)}>用这个</Button>
                  </div>
                )
              })}
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3 text-xs text-mute">
              <span>{running ? '正在跑…可以关掉这个窗口，结果会出现在节点旁边；从节点菜单「查看上次对比」回来' : '实际花费以结算为准'}</span>
              <span className="ml-auto flex gap-2">
                {!running && <Button variant="ghost" onClick={() => setView('pick')}>换一组再比</Button>}
                <Button variant="outline" onClick={close}>关闭</Button>
              </span>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
