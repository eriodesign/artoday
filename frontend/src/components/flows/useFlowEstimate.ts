import { useEffect, useMemo, useRef, useState } from 'react'
import { estimateFlowRun, type FlowEstimate, type FlowValue } from '@/api/flows'
import type { ServerGraph } from '@/lib/flowGraph'
import { cleanError } from '@/lib/brand'

interface Quote {
  key: string
  estimate?: FlowEstimate
  error?: string
}

const PRICING_ARG_KEYS = [
  'talent_id', 'model', 'text_model', 'qa_model', 'mode', 'resolution', 'aspect_ratio',
  'count', 'duration', 'shots', 'screens', 'candidates', 'format',
  'with_images', 'plan_only', 'lock', 'keep', 'keep_spec', 'lock_mask_url',
  'generate_audio', 'market_app', 'market_fields', 'market_placement',
] as const

function pricingKey(appId: string, graph: ServerGraph | null, bindings: Record<string, FlowValue[]>, meta?: Record<string, unknown>) {
  if (!graph) return ''
  return JSON.stringify({
    appId,
    fanout: graph.fanout,
    phase: meta?.phase,
    stage: meta?.stage,
    setQa: meta?.set_qa,
    bindings: Object.keys(bindings).sort().map((k) => [k, bindings[k]?.length ?? 0]),
    nodes: graph.nodes.map((n) => ({
      ref: n.ref,
      tool: n.tool,
      inputs: n.inputs.map((i) => [i.arg, i.from, i.multi ? 1 : 0]),
      args: PRICING_ARG_KEYS.map((k) => (n.args && k in n.args ? [k, n.args[k]] : null)).filter(Boolean),
    })),
  })
}

// Only re-quote when billable shape changes (models, counts, resolution, modes, image counts),
// so typing prompts or titles never flashes or disables the submit button.
export function useFlowEstimate(
  appId: string,
  graph: ServerGraph | null,
  bindings: Record<string, FlowValue[]>,
  ready: boolean,
  meta?: Record<string, unknown>,
) {
  const [quote, setQuote] = useState<Quote>()
  const [attempt, setAttempt] = useState(0)
  const scope = new URLSearchParams(window.location.search)
  const target = ['work', 'instance', 'target', 'parent', 'proposal'].map(key => scope.get(key)).join('/')
  const key = useMemo(() => (ready && graph ? target + pricingKey(appId, graph, bindings, meta) : ''), [appId, graph, bindings, ready, meta, target])
  const latest = useRef({ appId, graph, bindings, meta })
  latest.current = { appId, graph, bindings, meta }

  useEffect(() => {
    if (!key) {
      setQuote(undefined)
      return
    }
    const request = new AbortController()
    let timeout: number | undefined
    const timer = window.setTimeout(() => {
      const { appId: curApp, graph: curGraph, bindings: curBindings, meta: curMeta } = latest.current
      if (!curGraph) return
      timeout = window.setTimeout(() => {
        request.abort()
        setQuote({ key, error: '估价超时，请重试' })
      }, 20_000)
      estimateFlowRun({ app_id: curApp, title: '', graph: curGraph, bindings: curBindings, meta: curMeta }, request.signal)
        .then((r) => {
          if (request.signal.aborted) return
          const estimate = r?.estimate
          if (!estimate || ![estimate.items, estimate.total_usd, estimate.max_cost_usd, estimate.minutes].every(Number.isFinite)) {
            setQuote({ key, error: '估价失败' })
            return
          }
          setQuote({ key, estimate })
        })
        .catch((e) => {
          if (!request.signal.aborted) setQuote({ key, error: cleanError(e?.message) || '估价失败' })
        })
        .finally(() => window.clearTimeout(timeout))
    }, 350)
    return () => {
      request.abort()
      window.clearTimeout(timer)
      window.clearTimeout(timeout)
    }
  }, [key, attempt])

  const current = key && quote?.key === key ? quote : undefined
  const retry = () => {
    setQuote(undefined)
    setAttempt((n) => n + 1)
  }
  return { estimate: current?.estimate, estErr: current?.error, retry }
}
