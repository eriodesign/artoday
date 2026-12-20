import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import http from '@/lib/http'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import type { TemplateVersion } from '@/api/templates'
import { useAuthStore } from '@/stores/auth'

type Access = { id: string; name: string; email: string; version: number }

export function SharedApps({
  template,
  versions = [],
  query = '',
  onCount,
}: {
  template?: string
  versions?: TemplateVersion[]
  query?: string
  onCount?: (n: number) => void
}) {
  const user = useAuthStore((s) => s.user)
  const url = template ? '/templates/' + template + '/access' : '/shared-apps'
  const list = useQuery({ queryKey: [url, user?.id], queryFn: () => http.get<any, Access[]>(url), retry: false, enabled: !!user?.enterprise_id })
  const [email, setEmail] = useState('')
  const [version, setVersion] = useState('')
  const published = versions.filter((v) => v.published)
  const [busy, setBusy] = useState(false)
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const visible = template || !terms.length
    ? list.data ?? []
    : (list.data ?? []).filter((a) => terms.every((t) => a.name.toLowerCase().includes(t)))
  useEffect(() => {
    if (!template && onCount) onCount(visible.length)
  }, [template, onCount, visible.length])
  async function change(id?: string) {
    setBusy(true)
    try {
      if (id) await http.delete(url + '/' + id)
      else await http.post('/templates/' + template + '/versions/' + version + '/access', { email: email.trim() })
      setEmail('')
      setVersion('')
      toast.success(id ? '已撤销访问' : '已添加到对方的「我的应用」')
      await list.refetch()
    } catch (e: any) { toast.error(e?.response?.data?.message || e.message || '操作失败') }
    finally { setBusy(false) }
  }
  if (!user?.enterprise_id) return null
  if (!template && !visible.length && !list.isError) return null
  return <section className="grid gap-2 rounded-lg border border-line p-3 text-sm">
    <b>{template ? '共享已发布版本' : '分享给我的应用'}</b>
    {template && <>
      <p className="text-xs text-mute">成员可以读取此版本的完整流程、提示词和表单，用自己的账户运行。撤销后已保存的副本和历史结果仍保留。</p>
      <select aria-label="共享版本" disabled={busy || !published.length} className="rounded border border-line bg-sheet p-2" value={version} onChange={(e) => setVersion(e.target.value)}>
        <option value="">{published.length ? '选择已发布的版本' : '请先发布应用'}</option>
        {published.map((v) => <option key={v.version} value={v.version}>v{v.version} · {v.name}</option>)}
      </select>
      <input aria-label="接收人注册邮箱" disabled={busy} className="min-w-0 rounded border border-line bg-sheet p-2" type="email" placeholder="同一企业的工作邮箱" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Button variant="outline" disabled={busy || !published.some((v) => String(v.version) === version) || !email.trim()} onClick={() => void change()}>授权此版本</Button>
    </>}
    {list.isError && <button type="button" onClick={() => void list.refetch()}>共享列表读取失败，点击重试</button>}
    {visible.map((a) => template
      ? <div key={a.id} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{a.email} · v{a.version}</span><button type="button" disabled={busy} onClick={() => void change(a.id)}>撤销</button></div>
      : <Link key={a.id} to={'/apps/t/shared_' + a.id}>{a.name} · v{a.version}　填写表单 →</Link>)}
  </section>
}
