import { useState } from 'react'
import { ImagePlus, UserRound } from 'lucide-react'
import { AssetPicker } from '@/components/library/AssetPicker'
import { TalentPickerDialog } from '@/components/talents/TalentPicker'
import { placeLibraryImages } from '@/lib/boardUpload'
import { studioActions } from '@/lib/studioActions'
import { toast } from '@/lib/toast'
import { useBoardStore } from '@/stores/board'
import type { OpElement } from '@/types/board'

type Destination = { op: OpElement; port: string; at?: { x: number; y: number } }

export function NodeImagePicker({ op, port, at, close }: Destination & { close: () => void }) {
  return <AssetPicker open max={1} label="选择图片" onOpenChange={(open) => { if (!open) close() }}
    onPick={(list) => {
      const board = useBoardStore.getState()
      const current = board.get(op.id)
      if (current?.kind !== 'op' || current.locked || current.inputs !== op.inputs || current.status === 'running') {
        toast.message('节点状态已变化，请重新选择图片')
        return
      }
      const [id] = placeLibraryImages(list, at ?? { x: current.x - 380, y: current.y }).imageIds
      if (!id) return
      if (!studioActions.connect(op.id, id, port, false)) {
        toast.message('素材已放到画布，请手动连接')
        return
      }
      board.setSelection([op.id])
      board.focus([id, op.id], true)
    }} />
}

export function NodeImageInput({ op, port, label }: Destination & { label: string }) {
  const [target, setTarget] = useState<Destination | null>(null)
  return <>
    <button type="button" className="node-image-input" title={'从素材库选择或上传图片 · ' + label}
      onClick={(e) => { e.stopPropagation(); setTarget({ op, port }) }}>
      <ImagePlus />选择图片
    </button>
    {target && <NodeImagePicker {...target} close={() => setTarget(null)} />}
  </>
}

/**
 * Attach a library person's front view and two angles to a replacement or character port. The shared
 * talent ID lets the server group views and load the identity description.
 */
export function NodeTalentInput({ op, port }: Destination) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="node-image-input" title="从模特库选择模特（正面 + 角度视图）"
      onClick={(e) => { e.stopPropagation(); setOpen(true) }}>
      <UserRound />模特库
    </button>
    <TalentPickerDialog open={open} onOpenChange={setOpen} desc="放进来的是这位模特的正面和角度视图，按同一个人使用。" onPick={(talent) => {
      const board = useBoardStore.getState()
      const current = board.get(op.id)
      if (current?.kind !== 'op' || current.locked || current.status === 'running') {
        toast.message('节点状态已变化，请重新选择模特')
        return
      }
      const labels = studioActions.addTalentToBoard(talent, ['front', '3q_left', 'full_body'], { x: current.x - 560, y: current.y })
      const ids = labels.flatMap((label) => useBoardStore.getState().elements.find((e) => e.label === label)?.id ?? [])
      if (!ids.length) return
      if (!ids.every((id) => studioActions.connect(op.id, id, port, false))) toast.message('模特视图已放到画布，请手动连接')
      board.setSelection([op.id])
      board.focus([...ids, op.id], true)
    }} />
  </>
}
