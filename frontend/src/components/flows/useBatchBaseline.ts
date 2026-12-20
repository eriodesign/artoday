import { useEffect, useState } from 'react'
import { useAuthStore } from '@/stores/auth'
import { hashRow, matchBaseline } from '@/lib/tableBatch'
import { toast } from '@/lib/toast'

interface Baseline {
  at: number
  hashes: string[]
}

function read(key: string): Baseline | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(value?.hashes) && Number.isFinite(value.at)) return value
  } catch {
    /* Storage may be disabled. */
  }
  return null
}

export function useBatchBaseline(appId: string, signatures: string[]) {
  const user = useAuthStore((s) => s.user?.id)
  const key = 'creator.batch.v1.' + user + '.' + appId
  const [baseline, setBaseline] = useState(() => read(key))
  const [state, setState] = useState<{ input: string; hashes: string[] }>()
  const [failed, setFailed] = useState(false)
  const input = JSON.stringify(signatures)
  useEffect(() => {
    setBaseline(read(key))
  }, [key])
  useEffect(() => {
    let cancelled = false
    setFailed(false)
    const timer = setTimeout(async () => {
      try {
        const hashes = await Promise.all((JSON.parse(input) as string[]).map(hashRow))
        if (!cancelled) setState({ input, hashes })
      } catch {
        if (!cancelled) setFailed(true)
      }
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [input])
  const current = state?.input === input ? state.hashes : []
  const matches = baseline && current.length ? matchBaseline(baseline.hashes, current) : []
  function save(clear = false) {
    if (!user || (!clear && !current.length)) return
    const next = clear ? null : { at: Date.now(), hashes: current }
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next))
      else localStorage.removeItem(key)
      setBaseline(next)
    } catch {
      toast.error('无法保存比较基准，请检查浏览器存储权限')
    }
  }
  return { matches, save, baseline, ready: !!user && current.length > 0, failed }
}

// Read files sequentially to limit memory use. Compare content when the same filename is selected again.
export function useFileDigests(files: File[]) {
  const [result, setResult] = useState<{ files: File[]; digests?: Map<File, string> }>()
  useEffect(() => {
    if (!files.length) return
    let cancelled = false
    async function compute() {
      const digests = new Map<File, string>()
      for (const file of files) {
        if (cancelled) return
        digests.set(file, await hashRow(await file.arrayBuffer()))
      }
      if (!cancelled) setResult({ files, digests })
    }
    void compute().catch(() => {
      if (!cancelled) setResult({ files })
    })
    return () => {
      cancelled = true
    }
  }, [files])
  const current = result?.files === files ? result : undefined
  return { digests: current?.digests, pending: !!files.length && !current, failed: !!current && !current.digests }
}
