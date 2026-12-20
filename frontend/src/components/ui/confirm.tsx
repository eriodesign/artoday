import { CircleHelp, Info, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

type Question = { title: string; description?: ReactNode; confirm: string; danger?: boolean; alert?: boolean }

/**
 * Await ask({...}) before irreversible actions. Describe the effect in the title, use action verbs and
 * place Cancel first.
 */
export function useConfirm(): [(q: Question) => Promise<boolean>, ReactNode] {
  const [q, setQ] = useState<Question | null>(null)
  const resolve = useRef<(v: boolean) => void>(() => {})
  const ask = (next: Question) => new Promise<boolean>((res) => { resolve.current(false); resolve.current = res; setQ(next) })
  const close = (v: boolean) => { resolve.current(v); setQ(null) }
  useEffect(() => () => resolve.current(false), [])
  const Icon = q?.danger ? TriangleAlert : q?.alert ? Info : CircleHelp
  const dialog = (
    <Dialog open={!!q} onOpenChange={(o) => { if (!o) close(false) }}>
      <DialogContent className="max-w-[400px]">
        <DialogHeader>
          <span className={'mb-2 grid size-10 place-items-center rounded-xl ' + (q?.danger ? 'bg-red-50 text-red-600' : 'bg-[#eff8c2] text-[#4a5811]')}>
            <Icon size={20} aria-hidden />
          </span>
          <DialogTitle className="pr-8 text-[17px] leading-snug tracking-[-0.03em]">{q?.title}</DialogTitle>
          {q?.description && <DialogDescription className="whitespace-pre-wrap break-words leading-[1.6]">{q.description}</DialogDescription>}
        </DialogHeader>
        <DialogFooter>
          {!q?.alert && <Button variant="outline" onClick={() => close(false)}>取消</Button>}
          <Button variant={q?.danger ? 'destructive' : 'default'} onClick={() => close(true)}>{q?.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return [ask, dialog]
}
