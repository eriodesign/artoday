import { useState } from 'react'
import { UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TalentPickerDialog } from '@/components/talents/TalentPicker'
import type { TalentView } from '@/api/talents'
import { studioActions } from '@/lib/studioActions'
import { useBoardStore } from '@/stores/board'
import { useT } from '@/stores/locale'

/**
 * Add several library views to the video editor as one person using a shared talent ID. Return them as
 * character or presenter references. Fall back to original photos for real people without generated
 * views.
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
