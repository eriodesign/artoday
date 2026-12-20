import { useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { AssetPicker } from '@/components/library/AssetPicker'
import { placeLibraryImages } from '@/lib/boardUpload'
import { useBoardStore } from '@/stores/board'
import { connectInput, unmetNeeds } from '@/lib/opNodes'
import type { OpElement } from '@/types/board'
import { toast } from '@/lib/toast'

/** One shared image may feed the planner and every screen in an application. */
export function DraftUpload() {
  const [picking, setPicking] = useState(false)
  const elements = useBoardStore((s) => s.elements)
  const needs = elements.flatMap((el) => el.kind === 'op' && el.needs ? unmetNeeds(el) : [])
  const next = needs.find((n) => n.slot)
  if (!next) return null
  const count = needs.filter((n) => n.slot === next.slot).length

  return <div className="pointer-events-auto absolute left-4 top-16 z-40">
    <button className="node-image-input" onClick={() => setPicking(true)} title={'选择后自动连接到 ' + count + ' 个节点'}>
      <ImagePlus />选择{next.label}
    </button>
    <AssetPicker open={picking} onOpenChange={setPicking} max={1} label={next.label} onPick={(list) => {
      const before = useBoardStore.getState()
      const [id] = placeLibraryImages(list, {
        x: Math.min(...before.elements.map((e) => e.x)) - 380,
        y: Math.min(...before.elements.map((e) => e.y)) + 140,
      }).imageIds
      const board = useBoardStore.getState()
      if (!id || before.session !== board.session || board.get(id)?.kind !== 'image') return
      const patches: Record<string, Partial<OpElement>> = {}
      for (const op of board.elements) {
        if (op.kind !== 'op') continue
        const need = unmetNeeds(op).find((n) => n.slot === next.slot)
        if (need) patches[op.id] = connectInput(op, { port: need.port, elementId: id }, true, need.slot)
      }
      if (!Object.keys(patches).length) return
      board.updateMany(patches, { history: false })
      board.saveSoon()
      board.focus([id, ...Object.keys(patches)])
      toast.message(next.label + '已连接到 ' + Object.keys(patches).length + ' 个节点')
    }} />
  </div>
}
