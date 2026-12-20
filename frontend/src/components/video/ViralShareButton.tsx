import { useEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, Globe, Link2, Loader2, Share2, Unlink } from 'lucide-react'
import { manageViralShare, type ViralShare } from '@/api/flows'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/lib/toast'
import { intlLocaleFor } from '@/i18n'
import { useLocale, useT } from '@/stores/locale'

export function ViralShareButton({ id }: { id: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return <>
    <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}><Share2 size={14} />{t('分享成片')}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      {open && <ShareDialog id={id} />}
    </Dialog>
  </>
}

function ShareDialog({ id }: { id: string }) {
  const t = useT()
  const locale = useLocale()
  const [share, setShare] = useState<ViralShare | null>(null)
  const [busy, setBusy] = useState(true)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const url = share ? location.origin + '/share/video#' + share.token : ''
  const [expires, setExpires] = useState<Date | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    void request('GET', abort.signal)
    return () => abort.abort()
  }, [id])
  async function request(method: 'GET' | 'POST' | 'DELETE', signal?: AbortSignal) {
    setBusy(true)
    setError(false)
    try {
      const grant = await manageViralShare(id, method, signal)
      if (signal?.aborted) return
      if (method === 'POST' && !grant?.token) throw new Error()
      setShare(method === 'DELETE' ? null : grant)
      setExpires(grant?.ttl ? new Date(Date.now() + grant.ttl * 1000) : null)
      setConfirm(false)
      if (method === 'DELETE') toast.success(t('已停止分享'))
    } catch {
      if (!signal?.aborted) setError(true)
    } finally {
      if (!signal?.aborted) setBusy(false)
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      toast.success(t('已复制链接'))
    } catch {
      field.current?.select()
      toast.error(t('请手动复制链接'))
    }
  }
  return <DialogContent className="max-w-md">
    <DialogHeader>
      <DialogTitle className="flex items-center gap-2 pr-7"><Globe size={18} />{t('分享成片')}</DialogTitle>
      <DialogDescription>{t('持链接的任何人无需登录即可对照播放原片和成片，包括声音。链接有效期为 7 天，可随时撤销。')}</DialogDescription>
    </DialogHeader>
    {error ? <p role="alert" className="text-sm text-hot">{t('分享链接暂不可用，请重试')}</p>
      : share && !confirm ? <div className="min-w-0 space-y-2">
        <input aria-label={t('分享链接')} data-i18n-skip readOnly ref={field} value={url} onFocus={e => e.target.select()}
          className="w-full rounded-lg border border-line bg-panel px-3 py-2.5 font-mono text-xs" />
        {expires && <p className="text-xs text-mute">{t('有效期至')}{' '}
          <time dateTime={expires.toISOString()}>{expires.toLocaleString(intlLocaleFor(locale), { dateStyle: 'medium', timeStyle: 'short' })}</time>
        </p>}
      </div> : confirm && <p className="text-sm">{t('停止分享后，原链接将失效。已保存的副本无法收回。')}</p>}
    <DialogFooter className="flex-wrap gap-2 max-sm:flex-col-reverse">
      {busy ? <Loader2 aria-label={t('加载中')} className="animate-spin" size={18} />
        : error ? <Button onClick={() => void request('GET')}>{t('重试')}</Button>
        : confirm ? <>
          <Button variant="outline" onClick={() => setConfirm(false)}>{t('取消')}</Button>
          <Button onClick={() => void request('DELETE')}><Unlink size={14} />{t('确认停止分享')}</Button>
        </> : share ? <>
          <button className="mr-auto text-xs text-mute hover:text-hot" onClick={() => setConfirm(true)}>{t('停止分享')}</button>
          <a href={url} rel="noopener noreferrer" target="_blank" className="flex items-center gap-1 px-2 text-sm"><ExternalLink size={14} />{t('预览')}</a>
          <Button onClick={copy}><Copy size={14} />{t('复制链接')}</Button>
        </> : <Button onClick={() => void request('POST')}><Link2 size={14} />{t('创建公开链接')}</Button>}
    </DialogFooter>
  </DialogContent>
}
