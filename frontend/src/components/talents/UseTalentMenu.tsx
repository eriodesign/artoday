import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import type { Talent } from '@/api/talents'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { talentApps, talentForm, type TalentApp } from '@/lib/talentApps'
import { useStudioUi } from '@/stores/studioUi'

/**
 * List compatible apps and prefill each with the person's identity pack or a single view for photo edits.
 * Batch replacement requires an approved front view.
 */
export function UseTalentMenu({ talent, hasFront }: { talent: Talent; hasFront: boolean }) {
  const navigate = useNavigate()
  const rows = useMemo(() => talentApps().map((app) => ({ app, form: talentForm(app, talent) })), [talent])
  const open = (app: TalentApp, form: ReturnType<typeof talentForm>) => {
    if (app.kind === 'set') return navigate(app.to + '?talent=' + talent.id)
    if (!form) return
    useStudioUi.getState().setPendingForm(form)
    navigate(app.to)
  }
  const item = ({ app, form }: (typeof rows)[number]) => {
    const off = app.kind === 'set' ? !hasFront : !form
    return (
      <DropdownMenuItem key={app.key} disabled={off} onClick={() => open(app, form)}>
        {app.title}
        {off ? <span className="ml-auto text-[11px] text-faint">{app.kind === 'photo' ? '没有可用视图' : '需要正面基准'}</span> : <ArrowUpRight className="ml-auto text-mute" />}
      </DropdownMenuItem>
    )
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" data-use-talent>用这位模特<ChevronDown /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[200px]">
        {rows.filter((r) => r.app.kind === 'set').map(item)}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-mute">放进「模特参考」</DropdownMenuLabel>
        {rows.filter((r) => r.app.kind === 'zone').map(item)}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-mute">作为人物照片</DropdownMenuLabel>
        {rows.filter((r) => r.app.kind === 'photo').map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
