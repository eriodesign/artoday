import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useBoardStore } from '@/stores/board'
import { studioActions } from '@/lib/studioActions'
import { downloadRecipeJson, parseRecipeJson } from '@/lib/recipeJson'
import { recipeFromOps } from '@/lib/recipes'
import { toast } from '@/lib/toast'
import type { OpElement } from '@/types/board'

/** 存为我的应用要保存的节点：选中了节点就存选中的，否则存整个流程 */
export function saveTargets(scope?: Set<string>): { target: OpElement[]; picked: boolean; total: number } {
  const st = useBoardStore.getState()
  const ops = st.elements.filter((e): e is OpElement => e.kind === 'op' && (!scope || scope.has(e.id)))
  const picked = ops.filter((o) => st.selectedIds.includes(o.id))
  return { target: picked.length ? picked : ops, picked: picked.length > 0, total: ops.length }
}

/** 存为我的应用（弹窗）：素材变成插槽，套用时按顺序接上 */
export function SaveAppDialog({ open, onOpenChange, targets }: { targets?: Set<string>; open: boolean; onOpenChange: (v: boolean) => void }) {
  const [name, setName] = useState('')
  const { target, picked, total } = saveTargets(targets)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle>存为我的应用</DialogTitle>
          <DialogDescription>{picked ? `保存选中的 ${target.length} 个节点` : `保存整个流程（${total} 个节点）`}；素材变成插槽，套用时按顺序接上。</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim() || !target.length) return
            void studioActions.saveRecipe(target.map((o) => o.id), name.trim()).then((ok) => {
              if (ok !== false) { onOpenChange(false); setName('') }
            })
          }}
        >
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="应用名，例如：白底主图" />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
            <Button type="submit" disabled={!name.trim() || !target.length}>保存</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** 流程 JSON 导出（CLAUDE.md §35 T4） */
export function exportFlowJson(targets?: Set<string>) {
  const { target } = saveTargets(targets)
  if (!target.length) { toast.error('画布上还没有节点'); return }
  const r = recipeFromOps(target, (id) => useBoardStore.getState().get(id), useBoardStore.getState().projectName || '画布流程')
  if (r) downloadRecipeJson(r)
}

/** 流程 JSON 导入：选中的素材按顺序接到插槽上 */
export function useFlowJsonImport() {
  const ref = useRef<HTMLInputElement>(null)
  const input = (
    <input
      ref={ref}
      type="file"
      accept=".json,application/json"
      hidden
      onChange={async (e) => {
        const f = e.target.files?.[0]
        e.target.value = ''
        if (!f) return
        const r = parseRecipeJson(await f.text())
        if (!r) { toast.error('不是有效的流程文件'); return }
        const st = useBoardStore.getState()
        const inputIds = st.selectedIds.filter((id) => st.get(id)?.kind !== 'op')
        const ids = studioActions.applyRecipe(r, { inputIds })
        toast.success(`已导入「${r.name}」（${ids.length} 个节点）`)
      }}
    />
  )
  return [() => ref.current?.click(), input] as const
}
