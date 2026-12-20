import { ArchiveRestore } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useConfirm } from '@/components/ui/confirm'
import { readDrafts, removeDraft, type BoardDraft } from '@/lib/boardDrafts'
import { toast } from '@/lib/toast'
import { snapshot, useBoardStore } from '@/stores/board'

export function BoardRecovery() {
  const scope = useBoardStore((s) => s.draftScope)
  const conflict = useBoardStore((s) => s.conflict)
  const unavailable = useBoardStore((s) => s.draftFailed)
  const [drafts, setDrafts] = useState<BoardDraft[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [ask, confirmation] = useConfirm()
  const navigate = useNavigate()

  useEffect(() => {
    setDrafts([])
    if (!scope) return
    const current = snapshot(useBoardStore.getState())
    let active = true
    void readDrafts(scope).then((rows) => {
      if (!active || !rows.length) return
      // Viewport changes alone are not lost edits. Keep distinct backups
      // available on demand, even if an older tab wrote one more recently.
      const content = (doc: BoardDraft['doc']) => JSON.stringify([doc.elements, doc.chat ?? []])
      const unique = new Set([content(current)])
      setDrafts(rows.filter(row => {
        const key = content(row.doc)
        if (unique.has(key)) return false
        unique.add(key)
        return true
      }))
    }).catch(() => {
      if (active) useBoardStore.setState({ draftFailed: true })
    })
    return () => { active = false }
  }, [scope])

  useEffect(() => {
    if (conflict) setOpen(true)
  }, [conflict])

  async function recover(draft?: BoardDraft) {
    const board = useBoardStore.getState()
    setBusy(true)
    try {
      const id = await board.saveCopy(draft)
      const current = useBoardStore.getState()
      if (current.session !== board.session) return
      setDrafts((list) => list.filter((row) => row !== draft))
      if (!current.dirty && !current.saving) navigate(`/projects/${id}${location.pathname.endsWith('/workflow') ? '/workflow' : ''}`)
      else toast.success('副本已保存，可在项目列表中打开')
    } catch {
      toast.error('副本保存失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  async function discard(draft: BoardDraft) {
    if (!await ask({ title: '删除这份本地草稿？', description: '删除后无法恢复。云端画布不受影响。', confirm: '删除草稿', danger: true })) return
    try {
      await removeDraft(draft)
      setDrafts((list) => list.filter((row) => row !== draft))
    } catch {
      toast.error('草稿删除失败')
    }
  }

  if (!conflict && !drafts.length && !unavailable) return null
  const label = conflict ? '保存冲突 · 另存为副本' : drafts.length ? `本地草稿 · ${drafts.length}` : '本地备份不可用'
  return (
    <>
      <button type="button" title={label} aria-label={label} onClick={() => setOpen(true)}
        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-mute hover:bg-panel hover:text-editor-text">
        <ArchiveRestore size={15} className={conflict || unavailable ? 'text-hot' : ''} />
        <span className="hidden xl:inline">{label}</span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[430px]">
          <DialogTitle>{conflict ? '云端画布已有新版本' : drafts.length ? '发现本地草稿' : '本地备份不可用'}</DialogTitle>
          <DialogDescription>
            {conflict ? '已暂停自动保存。将当前编辑另存为新项目，保留云端原件。' : drafts.length ? '这些草稿可能来自其他标签页。恢复会创建新项目，保留云端原件。' : '浏览器无法访问本地存储，请确认云端保存成功后再离开。'}
          </DialogDescription>
          {unavailable && (conflict || drafts.length > 0) && <p className="text-xs text-hot">本地备份不可用，请在离开前保存副本。</p>}
          {conflict && <Button disabled={busy} onClick={() => void recover()}>将当前编辑另存为副本</Button>}
          <div className="max-h-[45vh] overflow-y-auto">
            {drafts.map((draft) => (
              <div key={draft.id} className="flex items-center gap-2 border-t border-line py-3">
                <div className="flex-1 text-xs">
                  {new Date(draft.doc.updatedAt).toLocaleString()}
                  <div className="mt-1 text-mute">{draft.doc.elements.length} 个元素</div>
                </div>
                <Button size="sm" disabled={busy} variant="ghost" onClick={() => void discard(draft)}>删除</Button>
                <Button size="sm" disabled={busy} variant="outline" onClick={() => void recover(draft)}>恢复为副本</Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      {confirmation}
    </>
  )
}
