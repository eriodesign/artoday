import { useEffect, useState } from 'react'
import { proofPage } from '@/lib/frameProof'

export function PublicReview() {
  const [page, setPage] = useState('')
  const [message, setMessage] = useState('正在读取只读评审…')
  useEffect(() => {
    let request: AbortController
    async function load() {
      request?.abort()
      request = new AbortController()
      const { signal } = request
      setPage('')
      setMessage('正在读取只读评审…')
      try {
        const token = location.hash.slice(1)
        if (!/^[a-f0-9]{64}$/.test(token)) throw new Error()
        const res = await fetch((import.meta.env.VITE_API_BASE || '/api') + '/review', {
          signal, method: 'POST', credentials: 'omit', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
        })
        if (!res.ok) throw new Error()
        const { data: { snapshot, png } } = await res.json()
        if (!signal.aborted) setPage(proofPage(snapshot.title, snapshot.index, snapshot, 'data:image/png;base64,' + png))
      } catch {
        if (!signal.aborted) setMessage('无法打开评审。请检查网络，或确认链接是否已过期或撤销。')
      }
    }
    void load()
    window.addEventListener('hashchange', load)
    return () => { request.abort(); window.removeEventListener('hashchange', load) }
  }, [])
  return page ? <iframe className="fixed inset-0 h-full w-full border-0" title="只读评审" sandbox="" srcDoc={page} />
    : <main className="grid min-h-screen place-items-center p-6" role="status">{message}</main>
}
