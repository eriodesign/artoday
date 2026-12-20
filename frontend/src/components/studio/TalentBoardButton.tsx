import { useState } from 'react'
import { UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TalentPickerDialog } from '@/components/talents/TalentPicker'
import type { TalentView } from '@/api/talents'
import { studioActions } from '@/lib/studioActions'
import { useBoardStore } from '@/stores/board'
import { useT } from '@/stores/locale'

/**
 * 视频编辑器里的「模特库」：把模特的几张视图放到画布上（带模特 id，后端按同一个人处理），
 * 再交给调用方当角色 / 出镜人参考。真人模特没有生成视图时用原始照片。
 */
export function TalentBoardButton({ views, disabled, onAdded, size }: {
  views: TalentView[]
  disabled?: boolean
  onAdded: (ids: string[]) => void
  size?: 'sm'
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" variant="outline" size={size} disabled={disabled} onClick={() => setOpen(true)}><UserRound />{t('模特库')}</Button>
      <TalentPickerDialog open={open} onOpenChange={setOpen} desc={t('选中的模特会放到画布上，作为同一个人的参考。')} onPick={(talent) => {
        const labels = studioActions.addTalentToBoard(talent, [...views, 'source_photo'])
        const { elements } = useBoardStore.getState()
        const ids = labels.flatMap((label) => elements.find((e) => e.label === label)?.id ?? [])
        if (ids.length) onAdded(ids)
      }} />
    </>
  )
}
