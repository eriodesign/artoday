import { useState } from 'react'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { estimateOp } from '@/lib/cost'
import { formatCost, modelDisplay } from '@/lib/models'
import type { RunOverrides } from '@/lib/runModels'
import { useRunCheck } from '@/stores/runCheck'
import { useBoardStore } from '@/stores/board'

export function RunCheck() {
  const check = useRunCheck((s) => s.check)
  return check ? <CheckForm check={check} /> : null
}

function CheckForm({ check }: { check: NonNullable<ReturnType<typeof useRunCheck.getState>['check']> }) {
  const { issues, ops, finish } = check
  const [choices, setChoices] = useState<string[]>([])
  const patches: RunOverrides = new Map()
  const ready = issues.every((issue, i) => issue.options.some((m) => m.code === choices[i]))
  issues.forEach(({ id, field }, i) => {
    patches.set(id, { ...patches.get(id), [field]: choices[i] })
  })
  const total = ready ? ops.reduce((cost, op) => cost + estimateOp({
    ...op, args: { ...op.args, ...patches.get(op.id) },
  }, useBoardStore.getState().get).usd, 0) : 0
  return <Dialog open onOpenChange={(open) => { if (!open) finish() }}>
    <DialogContent className="max-h-[88vh] max-w-[min(94vw,500px)] overflow-y-auto">
      <DialogTitle>运行前需要更换模型</DialogTitle>
      <DialogDescription>以下设置在当前模型目录中不可用或与输入不匹配。仅替换这次运行的模型，画布设置和已有结果保持不变。</DialogDescription>
      {issues.map((issue, i) => <label key={i} className="grid min-w-0 gap-1.5 text-sm">
        <b className="break-words">{issue.title} · {issue.label}</b>
        <span className="break-all text-xs text-mute">当前模型不可用</span>
        <select className="w-full min-w-0 rounded-md border border-line bg-sheet p-2" value={choices[i] ?? ''}
          onChange={(e) => { const next = [...choices]; next[i] = e.target.value; setChoices(next) }}>
          <option value="">{issue.options.length ? '选择本次使用的模型' : '暂无兼容模型，请检查模型设置'}</option>
          {issue.options.map((m) => <option key={m.code} value={m.code}>{modelDisplay(m)}</option>)}
        </select>
      </label>)}
      <p role="status" className="text-xs text-mute">{ready ? '预计 ' + formatCost(total) + ' · ' + ops.length + ' 步。原设置不可用，无法可靠计算差额。' : '尚未发送生成请求。'}</p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => finish()}>取消</Button>
        <Button disabled={!ready} onClick={() => finish(patches)}>确认并运行</Button>
      </div>
    </DialogContent>
  </Dialog>
}
