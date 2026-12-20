import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2, PanelsTopLeft } from 'lucide-react'
import { toast } from '@/lib/toast'
import { useEngineStore } from '@/stores/engine'
import { cleanError } from '@/lib/brand'

export function CanvasLaunch({ id, title, compact }: { id: string; title: string; compact?: boolean }) {
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  const open = async () => {
    if (busy) return
    setBusy(true)
    try {
      const { marketDraft, saveMarketBoard } = await import('@/lib/marketBoard')
      const { marketInitial } = await import('@/lib/marketInitial')
      await useEngineStore.getState().load()
      navigate(await saveMarketBoard(title, marketDraft(id, undefined, {}, marketInitial(id))))
    } catch (e: any) {
      toast.error(cleanError(e?.message) || '打开画布失败')
      setBusy(false)
    }
  }
  return <button type="button" className={compact ? 'market-canvas' : 'mi-button'}
    aria-label={compact ? '在画布中打开' + title : '在画布中打开'} title="在画布中打开" disabled={busy} onClick={open}>
    {busy ? <Loader2 size={16} className="animate-spin" /> : <PanelsTopLeft size={16} />}
    {compact ? '画布' : busy ? '正在创建画布…' : '在画布中打开'}
  </button>
}
