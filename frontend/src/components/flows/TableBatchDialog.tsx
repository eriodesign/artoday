import { useBatchBaseline, useFileDigests } from './useBatchBaseline'
import { useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, FileSpreadsheet, ImagePlus, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import http from '@/lib/http'
import { createFlowRun, estimateFlowRun, type CreateFlowRun, type FlowValue } from '@/api/flows'
import type { ServerGraph } from '@/lib/flowGraph'
import type { Recipe } from '@/lib/recipes'
import type { TemplateShape } from '@/lib/templateApp'
import {
  autoMap,
  batchBindings,
  batchSignature,
  imageNames,
  mergeBatchFiles,
  validateBatchFields,
  rowSlots,
  batchTargets,
  buildRows,
  chunk,
  matchFile,
  parseTable,
  templateCsv,
} from '@/lib/tableBatch'
import { uploadFile } from '@/lib/media'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

const MAX_ROWS = 120 // Allow two active runs and ten queued runs per user with twelve rows per run.
const PER_RUN = 12

/** Use one spreadsheet row per product. Queue a server run in the task center for every twelve rows. */
export function TableBatchDialog({
  open,
  onOpenChange,
  recipe,
  shape,
  appId,
  baseValues,
  compile,
  perItemUsd,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  recipe: Recipe
  shape: TemplateShape
  appId: string
  /** Inherit the form value for any blank item field. */
  baseValues: Record<string, FlowValue[]>
  compile: (batchSlots: string[]) => ServerGraph | null
  perItemUsd?: number
}) {
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const [hasHeader, setHasHeader] = useState(true)
  const [mapping, setMapping] = useState<Record<string, number>>({})
  const [files, setFiles] = useState<File[]>([])
  const fingerprints = useFileDigests(files)
  const [busy, setBusy] = useState('')
  const csvRef = useRef<HTMLInputElement>(null)
  const imgRef = useRef<HTMLInputElement>(null)

  const targets = useMemo(() => batchTargets(shape), [shape])
  const table = useMemo(() => (text.trim() ? parseTable(text) : []), [text])
  const headers = hasHeader ? (table[0] ?? []) : (table[0] ?? []).map((_, i) => `第 ${i + 1} 列`)
  const setTable = (t: string) => {
    setExcluded([])
    setText(t)
    const parsed = parseTable(t)
    if (hasHeader && JSON.stringify(parsed[0]) !== JSON.stringify(table[0])) setMapping(autoMap(parsed[0] ?? [], targets))
  }
  const { rows, batchSlots, graph } = useMemo(() => {
    const list = buildRows(table, hasHeader, mapping, targets)
    for (const r of list) {
      for (const v of Object.values(r.images).flatMap(imageNames)) {
        if (/^https?:\/\//i.test(v) || v.startsWith('/storage/')) continue
        if (!matchFile(files, v)) r.errors.push(`找不到图片文件「${v}」（把图片拖进下面）`)
      }
    }
    const batchSlots = rowSlots(
      shape,
      mapping,
      list,
      Object.keys(baseValues).filter((k) => baseValues[k]?.length),
    )
    const graph = open && list.length ? compile(batchSlots) : null
    if (graph) validateBatchFields(list, shape, graph)
    return { rows: list, batchSlots, graph }
  }, [table, hasHeader, mapping, targets, files, shape, baseValues, compile, open])
  const [excluded, setExcluded] = useState<number[]>([])
  const [changesOnly, setChangesOnly] = useState(false)
  const [quote, setQuote] = useState<{
    requests: CreateFlowRun[]
    cost: number
    credits: number
    cap: number
    prices: Map<number, number>
    selected: number[]
  } | null>(null)
  const signatures = useMemo(() => {
    if (!graph || fingerprints.pending || fingerprints.failed) return []
    return rows.map((r) => batchSignature(r, graph, baseValues, files, fingerprints.digests))
  }, [rows, graph, baseValues, files, fingerprints.pending, fingerprints.failed, fingerprints.digests])
  const comparison = useBatchBaseline(appId, signatures)
  const { matches } = comparison
  const slotsMapped =
    batchSlots.length > 0 &&
    shape.slots.every((s) => s.kind !== 'image' || s.mode !== 'batch' || s.optional || batchSlots.includes(s.key))
  const skipped = changesOnly ? rows.filter((r) => matches[r.index] !== false).map((r) => r.index) : excluded
  const okRows = rows.filter((r) => !r.errors.length && !skipped.includes(r.index))
  const selectRows = (omit: number[]) => {
    setChangesOnly(false)
    setExcluded(omit)
  }
  const previewTargets = targets.filter((t) => mapping[t.id] >= 0 || (t.kind === 'slot' && baseValues[t.slot]?.length))
  const runs = Math.ceil(Math.min(okRows.length, MAX_ROWS) / PER_RUN)
  const missingShared = shape.slots.filter((s) => !batchSlots.includes(s.key) && !s.optional && !baseValues[s.key]?.length)

  const start = async () => {
    if ((!quote && !okRows.length) || busy) return
    const use = okRows.slice(0, MAX_ROWS)
    let submitted = 0
    try {
      if (quote) {
        if (quote.selected.some((id, i) => use[i]?.index !== id) || quote.selected.length !== use.length) {
          throw new Error('选中行已变化，请重新核价')
        }
        selectRows(skipped)
        for (const request of quote.requests) {
          setBusy('正在提交第 ' + (submitted + 1) + ' 批')
          await createFlowRun(request)
          submitted++
          setExcluded((prev) => [...prev, ...request.meta!.batch.rows.map((n: number) => n - 1)])
        }
        toast.success('已提交 ' + quote.selected.length + ' 行，在任务里看进度')
        setQuote(null)
        onOpenChange(false)
        navigate('/tasks')
        return
      }
      if (!graph) throw new Error('无法编译流程，请检查应用设置')
      setBusy('核对素材')
      // 1. Upload local files once per filename.
      const byName = new Map<string, FlowValue>()
      const sources = [...new Set(use.flatMap((r) => Object.values(r.images).flatMap(imageNames)))]
      const names = sources.filter((v) => !/^https?:\/\//i.test(v) && !v.startsWith('/storage/'))
      let done = 0
      for (const part of chunk(names, 3)) {
        setBusy(`上传图片 ${done}/${names.length}`)
        await Promise.all(
          part.map(async (n) => {
            const f = matchFile(files, n)!
            const up = await uploadFile(f, null, f.name)
            byName.set(n, {
              kind: 'image',
              url: up.url,
              width: up.width ?? undefined,
              height: up.height ?? undefined,
              label: f.name,
            })
          }),
        )
        done += part.length
      }
      // 2. Import linked assets in input order.
      const urls = sources.filter((v) => /^https?:\/\//i.test(v))
      const bad = new Set<string>()
      for (const part of chunk(urls, 60)) {
        setBusy(`下载链接里的图 ${byName.size - names.length}/${urls.length}`)
        const res = await http.post<
          any,
          Array<{ url: string; ok: boolean; asset?: { url: string; width: number; height: number }; error?: string }>
        >('/import/urls', { urls: part }, { timeout: 180_000 })
        res.forEach((x, i) => {
          if (x.ok && x.asset)
            byName.set(part[i], {
              kind: 'image',
              url: x.asset.url,
              width: x.asset.width,
              height: x.asset.height,
              label: part[i].split('/').pop(),
            })
          else bad.add(part[i])
        })
      }
      if (bad.size) throw new Error('下载失败，请检查链接：' + [...bad].join('、'))
      const batchId = Date.now().toString(36)
      const requests: CreateFlowRun[] = []
      let cost = 0
      let cap = 0
      let credits = 0
      const prices = new Map<number, number>()
      const parts = chunk(use, PER_RUN)
      for (const [pi, part] of parts.entries()) {
        setBusy('核价 ' + (pi + 1) + '/' + runs)
        const request: CreateFlowRun = {
          app_id: appId,
          title: `${recipe.name} · 表格批量${parts.length > 1 ? ` ${pi + 1}/${parts.length}` : ''} · ${part.length} 行`,
          ...batchBindings(graph, part, baseValues, byName),
          item_overrides: part.map((r) => r.overrides),
          meta: {
            recipe_id: recipe.id,
            recipe_name: recipe.name,
            batch: { id: batchId, part: pi + 1, parts: parts.length, rows: part.map((r) => r.index + 1) },
          },
        }
        const { estimate } = await estimateFlowRun(request)
        if (estimate.items !== part.length) throw new Error('核价数量与所选行数不符，请检查服务端是否支持多图分组')
        estimate.item_usd?.forEach((amount, i) => {
          if (part[i]) prices.set(part[i].index, amount)
        })
        cost += estimate.total_usd
        credits += estimate.credits ?? 0
        cap += estimate.max_cost_usd
        requests.push({ ...request, max_cost_usd: estimate.max_cost_usd })
      }
      setQuote({ requests, cost, credits, cap, prices, selected: use.map((row) => row.index) })
    } catch (err: any) {
      setQuote(null)
      if (submitted) toast.error('前 ' + submitted + ' 批已提交，已取消勾选这些行')
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '提交失败')
    } finally {
      setBusy('')
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!busy) {
          setQuote(null)
          onOpenChange(o)
        }
      }}
    >
      <DialogContent className="max-h-[94dvh] max-w-[min(1040px,96vw)] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 max-sm:p-3">
        <DialogHeader className="min-w-0 pr-7 [overflow-wrap:anywhere]">
          <DialogTitle className="max-sm:text-base">
            {quote ? '核对所选商品' : '表格批量'} · {recipe.name}
          </DialogTitle>
          <DialogDescription>
            {quote
              ? `本次只提交以下 ${quote.selected.length} 行，分为 ${quote.requests.length} 批。其他 ${rows.length - quote.selected.length} 行不参与生成。`
              : '从 Excel 粘贴或上传 CSV，每行一个商品。参考图留空沿用表单，多图用 | 分隔。核价会导入所选素材，确认后才生成。'}
          </DialogDescription>
        </DialogHeader>
        <fieldset
          disabled={!!busy || !!quote}
          className="grid min-w-0 min-h-0 max-h-[65dvh] auto-rows-max gap-4 overflow-y-auto pr-1 text-[13px]"
        >
          {!quote && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => templateCsv(recipe, targets)}>
                  <Download />
                  下载表格模板
                </Button>
                <Button size="sm" variant="outline" onClick={() => csvRef.current?.click()}>
                  <FileSpreadsheet />
                  上传 CSV
                </Button>
                <input
                  ref={csvRef}
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) setTable(await f.text())
                  }}
                />
                <Switch
                  checked={hasHeader}
                  onChange={(next) => {
                    setHasHeader(next)
                    setMapping(next ? autoMap(table[0] ?? [], targets) : {})
                    setExcluded([])
                  }}
                  label="第一行是表头"
                  className="ml-auto"
                />
              </div>
              <textarea
                aria-label="粘贴表格数据"
                rows={table.length ? 3 : 6}
                value={text}
                onChange={(e) => setTable(e.target.value)}
                data-batch-paste
                placeholder={
                  '在 Excel 里选中表格（含表头）复制，粘贴到这里。例如：\n商品图\t画面文字\t平台\nGLP007.jpg\t新品 · 波西米亚编发\t淘宝 / 天猫\nhttps://…/GLP008.jpg\t自然发际线\t京东'
                }
                className="min-h-20 w-full resize-y rounded-md border border-field-line bg-field px-3 py-2 mono text-xs leading-[1.6] outline-none focus:border-mark"
              />
            </>
          )}
          {table.length > 0 && (
            <>
              {!quote && (
                <>
                  <section className="min-w-0">
                    <div className="pb-2 font-[650]">
                      对应关系 <span className="font-normal text-mute">· 没对上的不填就用表单里的设置</span>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {targets.map((t) => (
                        <label key={t.id} className="flex min-w-0 items-center gap-2">
                          <span className="w-28 shrink-0 truncate text-mute" title={t.label}>
                            {t.label}
                            {t.kind === 'slot' && t.mode === 'batch' && !t.optional ? ' *' : ''}
                          </span>
                          <select
                            aria-label={t.label}
                            value={mapping[t.id] ?? -1}
                            onChange={(e) => setMapping((m) => ({ ...m, [t.id]: Number(e.target.value) }))}
                            className="h-8 min-w-0 flex-1 rounded-md border border-field-line bg-field px-2 outline-none focus:border-mark"
                          >
                            <option value={-1}>
                              不用（{t.kind === 'slot' && t.mode === 'batch' && !t.optional ? '必须选一列' : '用表单设置'}）
                            </option>
                            {headers.map((h, i) => (
                              <option key={i} value={i}>
                                {h || `第 ${i + 1} 列`}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  </section>

                  <section
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault()
                      if (busy || quote) return
                      const added = Array.from(e.dataTransfer.files).filter((x) => x.type.startsWith('image/'))
                      setFiles((f) => mergeBatchFiles(f, added))
                    }}
                    className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-field-line bg-field px-4 py-3"
                  >
                    <ImagePlus className="size-4 text-mute" />
                    <span className="min-w-0 flex-1 text-mute">
                      文件名对应的图片拖到这里，同名文件以最新选择为准。链接无需上传。
                      {files.length ? <span className="text-editor-text">已放入 {files.length} 张</span> : null}
                    </span>
                    <Button size="xs" variant="outline" onClick={() => imgRef.current?.click()}>
                      选择图片
                    </Button>
                    <input
                      ref={imgRef}
                      type="file"
                      accept="image/*"
                      multiple
                      hidden
                      onChange={(e) => {
                        const l = Array.from(e.target.files ?? [])
                        e.target.value = ''
                        setFiles((f) => mergeBatchFiles(f, l))
                      }}
                    />
                  </section>

                  <section className="min-w-0">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={
                          !comparison.ready || !slotsMapped || !!missingShared.length || rows.some((r) => r.errors.length > 0)
                        }
                        onClick={() => comparison.save()}
                      >
                        {comparison.baseline ? '更新比较基准' : '记为比较基准'}
                      </Button>
                      {comparison.baseline && (
                        <button
                          className="text-xs text-mute underline"
                          onClick={() => {
                            selectRows(skipped)
                            comparison.save(true)
                          }}
                        >
                          清除基准
                        </button>
                      )}
                      <Button
                        size="xs"
                        variant={changesOnly ? 'default' : 'outline'}
                        aria-pressed={changesOnly}
                        disabled={!matches.length}
                        onClick={() => setChangesOnly(true)}
                      >
                        只选有变化的行
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        title="仅保留已选行中的第一行，不会直接提交"
                        disabled={okRows.length < 2}
                        onClick={() => selectRows(rows.filter((r) => r !== okRows[0]).map((r) => r.index))}
                      >
                        只选首行看样
                      </Button>
                      <Button size="xs" variant="outline" onClick={() => selectRows([])}>
                        全选有效行
                      </Button>
                      <Button size="xs" variant="outline" onClick={() => selectRows(rows.map((r) => r.index))}>
                        清空选择
                      </Button>
                    </div>
                    <p className="mb-2 text-xs text-mute">
                      基准按账号和应用保存在本浏览器，仅保存输入摘要。图片链接不变但内容更新时请手动勾选。
                    </p>
                    {fingerprints.pending && <p role="status">正在比对本地图片内容…</p>}
                    {(comparison.failed || fingerprints.failed) && <p role="alert">此浏览器无法计算摘要，仍可手动选择。</p>}
                    <p role="status" className="pb-2 text-xs">
                      {comparison.baseline && matches.length > 0
                        ? '对比 ' +
                          new Date(comparison.baseline.at).toLocaleString() +
                          ' · 新增或修改 ' +
                          matches.filter((same) => !same).length +
                          ' 行 · 未变 ' +
                          matches.filter(Boolean).length +
                          ' 行'
                        : ''}
                    </p>
                    {changesOnly && !fingerprints.failed && !comparison.failed && (
                      <p className="mb-2 text-xs text-mark">
                        {matches.length
                          ? '只选变化行已开启，修改表格后自动重算。手动勾选将退出此模式。'
                          : '正在重新对比，暂不选择任何行。'}
                      </p>
                    )}
                    <div className="pb-2 font-[650]">
                      预览{' '}
                      <span className="font-normal text-mute">
                        · {rows.length} 行，{okRows.length} 行已选{rows.length > MAX_ROWS ? `（一次最多 ${MAX_ROWS} 行）` : ''}
                      </span>
                    </div>
                  </section>
                </>
              )}
              <section className="min-w-0">
                <div className="overflow-x-auto rounded-md border border-line">
                  <table className="w-full text-left text-[12px] max-sm:block" data-batch-preview>
                    <thead className="bg-panel text-[11px] text-mute max-sm:hidden">
                      <tr className="whitespace-nowrap">
                        <th className="px-2 py-2">行</th>
                        <th className="px-2 py-2">{quote ? '预计积分' : '状态'}</th>
                        {previewTargets.map((t) => (
                          <th key={t.id} className="px-2 py-2">
                            {t.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line max-sm:block">
                      {rows
                        .filter((r) => !quote || quote.selected.includes(r.index))
                        .map((r) => (
                          <tr
                            key={r.index}
                            className={cn(
                              'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:py-1',
                              r.errors.length && 'text-hot',
                              !quote && skipped.includes(r.index) && 'text-mute',
                            )}
                          >
                            <td className="min-w-14 whitespace-nowrap px-2 py-2">
                              {!quote && (
                                <input
                                  type="checkbox"
                                  aria-label={'选择第 ' + (r.index + 1) + ' 行'}
                                  disabled={!!r.errors.length}
                                  checked={!r.errors.length && !skipped.includes(r.index)}
                                  onChange={(e) =>
                                    selectRows(e.target.checked ? skipped.filter((n) => n !== r.index) : [...skipped, r.index])
                                  }
                                />
                              )}{' '}
                              {String(r.index + 1).padStart(2, '0')}
                            </td>
                            <td className="min-w-24 px-2 py-2 [overflow-wrap:anywhere]">
                              {quote && <span className="sm:hidden">预计积分　</span>}
                              {quote
                                ? formatCost(quote.prices.get(r.index), false)
                                : r.errors[0] ||
                                  (matches.length
                                    ? matches[r.index]
                                      ? '未变'
                                      : '有变化'
                                    : skipped.includes(r.index)
                                      ? '已跳过'
                                      : '已选')}
                            </td>
                            {previewTargets.map((t) => {
                              const raw = table[r.index + Number(hasHeader)]?.[mapping[t.id]] || ''
                              const inherited = !raw && t.kind === 'slot' && !!baseValues[t.slot]?.length
                              const count =
                                t.kind === 'slot' ? (inherited ? baseValues[t.slot].length : imageNames(raw).length) : 0
                              return (
                                <td
                                  key={t.id}
                                  className="px-2 py-2 [overflow-wrap:anywhere] sm:min-w-28 sm:max-w-[240px] max-sm:col-span-2 max-sm:grid max-sm:grid-cols-[36%_minmax(0,1fr)] max-sm:gap-2 max-sm:py-1"
                                >
                                  <span className="text-mute sm:hidden">{t.label}</span>
                                  <span>
                                    {inherited ? (
                                      <span className="text-mark">沿用表单 · {count} 张</span>
                                    ) : (
                                      <>
                                        {count > 1 && <b>{count} 张 · </b>}
                                        {raw || (t.kind === 'slot' ? '未提供' : '沿用表单')}
                                      </>
                                    )}
                                  </span>
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </fieldset>
        <div className="grid min-w-0 gap-2">
          {quote && (
            <p role="status" className="text-sm">
              预计 {quote.credits > 0 ? quote.credits + ' 积分' : formatCost(quote.cost)}，运行上限合计 {formatCost(quote.cap)}
              。已按所选行核价，实际费用以结算为准。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3 text-[13px]">
            <span className="text-mute">
              {!slotsMapped && table.length
                ? '请给必填商品图选列，至少映射一列图片'
                : missingShared.length
                  ? `先在表单里上传「${missingShared.map((s) => s.label).join('、')}」（整批共用）`
                  : quote
                    ? '每批最多 12 行'
                    : okRows.length > MAX_ROWS
                      ? `本次只核价前 ${MAX_ROWS} 行，其余 ${okRows.length - MAX_ROWS} 行保留`
                      : okRows.length
                        ? `${Math.min(okRows.length, MAX_ROWS)} 行 → ${runs} 个运行${!quote && perItemUsd ? ` · 预计 ${formatCost(perItemUsd * Math.min(okRows.length, MAX_ROWS))}` : ''}`
                        : rows.length
                          ? '请勾选有效行'
                          : '粘贴表格开始'}
            </span>
            <span className="ml-auto flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={!!busy} onClick={() => (quote ? setQuote(null) : onOpenChange(false))}>
                {quote ? '返回修改' : '取消'}
              </Button>
              <Button
                disabled={!!busy || (!quote && !okRows.length) || !slotsMapped || missingShared.length > 0}
                onClick={() => void start()}
              >
                {busy ? (
                  <>
                    <Loader2 className="animate-spin" />
                    {busy}
                  </>
                ) : (
                  `${quote ? '确认提交' : '导入并核价'} ${quote?.selected.length || Math.min(okRows.length, MAX_ROWS) || ''} 行`
                )}
              </Button>
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
