import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Loader2, Play, Workflow } from 'lucide-react'
import { toast } from '@/lib/toast'
import { AppShell } from '@/components/AppShell'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AppGrid, CoverHead, CoverPanel, CoverWrap, Crumb, ExampleImages, FieldLabel, FormBlock, PanelHead, SubmitBar,
} from '@/components/ui/cover'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { getProject } from '@/api/projects'
import { STATUS_LABELS, type AppExposedInput, type NodeRunDTO } from '@/types/workflow'
import { cn } from '@/lib/utils'

const POLL_MS = 1500

/** Output node results include image URLs and text. */
function outputOf(nr: NodeRunDTO | undefined) {
  const images: string[] = []
  const out = nr?.output_json
  if (out) {
    if (Array.isArray(out.images)) for (const x of out.images) if (x?.url) images.push(x.url)
    if (Array.isArray(out.image_urls)) for (const u of out.image_urls) if (typeof u === 'string') images.push(u)
    if (typeof out.url === 'string') images.push(out.url)
  }
  const text: string | null = typeof out?.text === 'string' ? out.text : null
  return { images, text }
}

/**
 * Published legacy workflows provide a form on the left and output nodes on the right. Guide unpublished
 * projects to enable app mode in the editor.
 */
export default function AppView() {
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const pid = projectId ?? ''

  const load = useWorkflowStore((s) => s.load)
  const save = useWorkflowStore((s) => s.save)
  const reset = useWorkflowStore((s) => s.reset)
  const loading = useWorkflowStore((s) => s.loading)
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const wfName = useWorkflowStore((s) => s.name)
  const isApp = useWorkflowStore((s) => s.isApp)
  const appConfig = useWorkflowStore((s) => s.appConfig)
  const nodes = useWorkflowStore((s) => s.nodes)
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig)

  const startRun = useWorkflowRunStore((s) => s.startRun)
  const refreshRun = useWorkflowRunStore((s) => s.refresh)
  const isRunning = useWorkflowRunStore((s) => s.isRunning())
  const nodeRunsMap = useWorkflowRunStore((s) => s.nodeRunsMap)
  const currentRunId = useWorkflowRunStore((s) => s.currentRunId)
  const runError = useWorkflowRunStore((s) => s.runError)

  const ensureCatalog = useNodeCatalogStore((s) => s.load)
  const byType = useNodeCatalogStore((s) => s.byType)

  // Key each form value by node and field so nodes can reuse field names.
  const [values, setValues] = useState<Record<string, any>>({})
  const [submitting, setSubmitting] = useState(false)
  const [projectName, setProjectName] = useState('')

  const seededRef = useRef<string>('')
  useEffect(() => {
    if (!pid) return
    let alive = true
    seededRef.current = ''
    useWorkflowRunStore.getState().reset()
    ensureCatalog()
    load(pid).catch((err) => { if (alive) toast.error(err?.message || '加载工作流失败') })
    getProject(pid).then((p) => { if (alive) setProjectName(p.name) }).catch(() => {})
    return () => {
      alive = false
      reset()
      useWorkflowRunStore.getState().reset()
    }
  }, [pid, load, reset, ensureCatalog])

  // Initialize exposed values from node configuration once. Later run updates must preserve user input.
  useEffect(() => {
    if (!appConfig?.exposed_inputs || !nodes.length) return
    const key = pid + ':' + appConfig.exposed_inputs.map((e) => `${e.node_key}.${e.field_key}`).join(',')
    if (seededRef.current === key) return
    seededRef.current = key
    const seed: Record<string, any> = {}
    for (const ein of appConfig.exposed_inputs) {
      const node = nodes.find((n) => n.node_key === ein.node_key)
      const v = node?.config_json?.[ein.field_key]
      if (v !== undefined) seed[`${ein.node_key}.${ein.field_key}`] = v
    }
    setValues(seed)
  }, [pid, appConfig, nodes])

  // Poll while running.
  useEffect(() => {
    if (currentRunId == null) return
    let cancelled = false
    let timer: number | null = null
    async function tick() {
      if (cancelled) return
      try { await refreshRun() } catch { /* Continue polling. */ }
      if (cancelled) return
      if (useWorkflowRunStore.getState().isTerminal()) return
      timer = window.setTimeout(tick, POLL_MS)
    }
    tick()
    return () => { cancelled = true; if (timer) window.clearTimeout(timer) }
  }, [currentRunId, refreshRun])

  const exposed: AppExposedInput[] = appConfig?.exposed_inputs ?? []
  const outputKeys: string[] = appConfig?.output_node_keys ?? []
  const nodeLabel = (key: string) => {
    const n = nodes.find((x) => x.node_key === key)
    return n?.config_json?.title || (n ? byType[n.type]?.label : '') || key
  }
  const outputs = useMemo(
    () => outputKeys.map((k) => ({ nodeKey: k, nr: nodeRunsMap[k] })),
    [outputKeys, nodeRunsMap],
  )
  const outputImages = outputs.flatMap(({ nodeKey, nr }) => outputOf(nr).images.map((src) => ({ src, caption: nodeLabel(nodeKey) })))
  const outputTexts = outputs.map(({ nodeKey, nr }) => ({ nodeKey, nr, text: outputOf(nr).text })).filter((x) => x.text)
  const title = appConfig?.title || projectName || wfName || '项目应用'
  const editLegacy = () => navigate(`/projects/${pid}/workflow/legacy`)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (workflowId == null) return
    setSubmitting(true)
    try {
      // Write form values to the corresponding node settings, save and run.
      for (const ein of exposed) {
        const key = `${ein.node_key}.${ein.field_key}`
        updateNodeConfig(ein.node_key, { [ein.field_key]: values[key] })
      }
      await save()
      await startRun(workflowId)
    } catch (err: any) {
      toast.error(err?.message || '提交失败')
    } finally {
      setSubmitting(false)
    }
  }

  const field = (ein: AppExposedInput) => {
    const key = `${ein.node_key}.${ein.field_key}`
    const v = values[key]
    const onChange = (nv: any) => setValues((p) => ({ ...p, [key]: nv }))
    const node = nodes.find((n) => n.node_key === ein.node_key)
    const spec = node ? byType[node.type]?.config?.find((f) => f.key === ein.field_key) : undefined
    const options = spec && 'options' in spec ? spec.options : undefined
    if (ein.kind === 'textarea') return <Textarea id={key} value={v ?? ''} onChange={(e) => onChange(e.target.value)} rows={3} />
    if (ein.kind === 'number') return <Input id={key} type="number" value={v ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
    if (ein.kind === 'select' && options?.length) {
      return (
        <Select value={v != null ? String(v) : undefined} onValueChange={onChange}>
          <SelectTrigger id={key}><SelectValue placeholder="请选择" /></SelectTrigger>
          <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
      )
    }
    return <Input id={key} value={v ?? ''} onChange={(e) => onChange(e.target.value)} />
  }

  return (
    <AppShell>
      <CoverWrap>
        <Crumb items={[{ label: '项目', to: '/projects' }, { label: '应用模式' }, { label: projectName || title }]} />
        <CoverHead
          title={title}
          desc={appConfig?.description || undefined}
          actions={<Button variant="outline" onClick={editLegacy}><Workflow />编辑工作流</Button>}
        />

        {loading ? (
          <div aria-busy="true" className="flex items-center justify-center py-16 text-[13px] text-mute">
            <Loader2 className="mr-2 size-4 animate-spin" />加载中…
          </div>
        ) : !isApp ? (
          <CoverPanel data-name="发布应用">
            <PanelHead title="发布应用" />
            <div className="p-4">
              <h3 className="text-[15px] font-bold tracking-[-0.02em]">这个项目还没有发布应用</h3>
              <p className="mb-3.5 mt-1 text-[13px] text-mute">在工作流编辑器开启应用模式，再选择对外提供的输入和输出。</p>
              <Button onClick={editLegacy}><Workflow />打开工作流编辑</Button>
            </div>
          </CoverPanel>
        ) : (
          <AppGrid>
            <CoverPanel data-name="应用表单">
              <PanelHead title="应用表单" />
              <form onSubmit={onSubmit}>
                <FormBlock title="输入参数">
                  {exposed.length === 0 ? (
                    <p className="text-[13px] text-mute">这个应用没有配置输入参数，直接运行即可。</p>
                  ) : (
                    <div className="grid grid-cols-1 gap-x-[9px] gap-y-2.5 sm:grid-cols-2">
                      {exposed.map((ein) => (
                        <FieldLabel key={`${ein.node_key}.${ein.field_key}`} label={ein.label} full={ein.kind === 'textarea'}>
                          {field(ein)}
                        </FieldLabel>
                      ))}
                    </div>
                  )}
                </FormBlock>
                <SubmitBar caption={runError ? <span className="text-hot">{runError}</span> : currentRunId != null ? `运行 #${currentRunId}` : undefined}>
                  <Button type="submit" disabled={submitting || isRunning}>
                    {submitting || isRunning ? <><Loader2 className="animate-spin" />运行中…</> : <><Play />运行</>}
                  </Button>
                </SubmitBar>
              </form>
            </CoverPanel>

            <CoverPanel data-name="输出节点">
              <PanelHead title="输出节点" right={<Chip>{outputKeys.length} 个输出</Chip>} />
              <div className="p-2.5">
                {outputKeys.length === 0 ? (
                  <p className="px-1 py-6 text-center text-[13px] text-mute">这个应用没有配置输出节点。</p>
                ) : outputImages.length === 0 && outputTexts.length === 0 ? (
                  <div className="grid gap-1.5">
                    {outputs.map(({ nodeKey, nr }) => (
                      <div key={nodeKey} className="flex items-center justify-between gap-2 rounded-md border border-line bg-recess px-2.5 py-2 text-xs">
                        <span className="min-w-0 truncate font-[650]">{nodeLabel(nodeKey)}</span>
                        <span className={cn('shrink-0', nr?.status === 'failed' ? 'text-hot' : 'text-mute')}>
                          {nr ? STATUS_LABELS[nr.status] : '运行后在这里看输出'}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="grid gap-2">
                    {outputImages.length > 0 && <ExampleImages cols={2} items={outputImages} />}
                    {outputTexts.map(({ nodeKey, text }) => (
                      <figure key={nodeKey} className="m-0 overflow-hidden rounded-md border border-line bg-recess">
                        <p className="whitespace-pre-wrap p-2.5 text-[13px]">{text}</p>
                        <figcaption className="px-1.5 pb-1 text-[11px] text-mute">{nodeLabel(nodeKey)}</figcaption>
                      </figure>
                    ))}
                  </div>
                )}
                {outputs.some(({ nr }) => nr?.error_text) && (
                  <div className="mt-2 grid gap-1">
                    {outputs.filter(({ nr }) => nr?.error_text).map(({ nodeKey, nr }) => (
                      <p key={nodeKey} className="text-xs text-hot">{nodeLabel(nodeKey)}：{nr?.error_text}</p>
                    ))}
                  </div>
                )}
              </div>
            </CoverPanel>
          </AppGrid>
        )}
      </CoverWrap>
    </AppShell>
  )
}
