import { useAuthStore } from '@/stores/auth'
import { TrailTitle } from '@/components/market/Trail'
import { formatCost } from '@/lib/models'
import { recordTime } from '@/stores/workspacePrefs'
import { useTasksStore } from '@/stores/tasks'
import { Workflow, KeyRound, Terminal, History } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Check, Copy, Eye, EyeOff, LayoutGrid, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useConfirm } from '@/components/ui/confirm'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  CoverPanel,
  DocNote,
  FauxCode,
  FormCollapse,
  HistoryList,
  HistoryRow,
  PanelHead,
} from '@/components/ui/cover'
import {
  createApiKey,
  deleteAppSpec,
  getWebhookSecret,
  listApiApps,
  listApiKeys,
  revokeApiKey,
  rotateWebhookSecret,
  type ApiKey,
} from '@/api/openapi'
import { HOME_APPS, findApp } from '@/lib/appCatalog'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { allRecipes, useRecipeStore } from '@/stores/recipes'

const copy = (text: string, what = '已复制') =>
  navigator.clipboard
    ?.writeText(text)
    .then(() => toast.success(what))
    .catch(() => toast.error('复制失败，请手动选中复制'))

/** Code block with a copy button. */
export function CodeBlock({ children }: { children: string }) {
  return (
    <div className="group relative">
      <FauxCode className="text-[11px]">{children}</FauxCode>
      <button
        type="button"
        aria-label="复制"
        onClick={() => void copy(children)}
        className="absolute right-2 top-2 hidden size-7 items-center justify-center rounded-sm border border-line bg-sheet hover:border-mark group-hover:flex [@media(hover:none)]:flex"
      >
        <Copy className="size-3.5" />
      </button>
    </div>
  )
}

/**
 * The public API page lists one-time keys scoped to /api/v1 and enabled apps on the left, with webhook
 * signing and request examples on the right.
 */
export default function ApiSettingsView() {
  const navigate = useNavigate()
  const isAdmin = useAuthStore(s=>s.user?.is_admin)
  const [keys, setKeys] = useState<ApiKey[]>([])
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [fresh, setFresh] = useState<ApiKey | null>(null)
  const [secret, setSecret] = useState('')
  const [reveal, setReveal] = useState(false)
  const [apps, setApps] = useState<Awaited<ReturnType<typeof listApiApps>>>([])
  const [sampleId, setSampleId] = useState('')
  const [saving, setSaving] = useState(false)
  const [keyStatus, setKeyStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [ask, confirmDialog] = useConfirm()
  const mine = useRecipeStore((s) => s.mine)
  const base = window.location.origin

  const load = () => {
    listApiKeys()
      .then((items) => { setKeys(items); setKeyStatus('ready') })
      .catch(() => setKeyStatus('error'))
    getWebhookSecret()
      .then((r) => setSecret(r.secret))
      .catch(() => {})
    listApiApps()
      .then(setApps)
      .catch(() => {})
  }
  useEffect(load, [])
  useEffect(() => {
    if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
  }, [])

  // Suggest a few frequently used apps that can enable API access from their overview.
  const suggestions = useMemo(() => {
    const on = new Set(apps.map((a) => a.app_id))
    return HOME_APPS.filter((id) => !on.has(id))
      .map((id) => findApp(allRecipes(mine), id))
      .filter((a) => a && a.kind === 'recipe' && a.run)
      .slice(0, 3)
  }, [apps, mine])

  const create = async () => {
    if (saving) return
    setSaving(true)
    try {
      const k = await createApiKey(name.trim() || '未命名')
      setFresh(k)
      setName('')
      setCreating(false)
      load()
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '创建失败')
    } finally {
      setSaving(false)
    }
  }
  const runs = useTasksStore((s) => s.runs)
  const recent = runs.filter((r) => r.meta?.source === 'api').slice(0, 8)
  const active = keys.filter((k) => !k.revoked)
  const sample = apps.find((a) => a.app_id === sampleId) ?? apps[0]
  const sampleApp = sample?.app_id ?? 'product_main'
  const inputs = sample ? Object.fromEntries((sample.inputs ?? []).map((slot) => [
    slot.key, slot.kind === 'text' ? '<输入文本>' : ['<素材 ID>'],
  ])) : { product: ['<素材 ID>'] }
  const request = `POST /api/v1/apps/${encodeURIComponent(sampleApp)}/runs
Authorization: Bearer <API_KEY>
Content-Type: application/json

${JSON.stringify({ inputs, settings: {} }, null, 2)}`

  return (
    <>
      <div className="cape">
        <div className="page">
          <TrailTitle title="开放 API" sub="管理工作空间的开发凭据与调用记录。">
            {isAdmin && <Link to="/admin/nodes" className="action">
              <Workflow size={16} />
              节点定义
            </Link>}
          </TrailTitle>
          <div className="api-layout">
            <div className="api-stack">
              <section className="api-box" data-api-keys>
                <div className="api-top">
                  <div>
                    <h2><KeyRound size={18} />API 密钥</h2>
                    <small>完整密钥只在创建时显示一次，请妥善保存。</small>
                  </div>
                  <button className="action primary" disabled={!!fresh?.key || saving} onClick={() => setCreating(true)}>
                    <Plus size={16} />创建密钥
                  </button>
                </div>
                  <div className="native empty:hidden">
                    {fresh?.key && (
                      <div className="mb-2.5" data-fresh-key>
                        <DocNote className="mt-0 border-hot">
                          <div className="font-[650] text-editor-text">
                            新密钥「{fresh.name}」只显示这一次，现在就复制保存
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <code className="mono min-w-0 flex-1 truncate rounded-sm border border-field-line bg-field px-2 py-1.5 text-xs text-editor-text">
                              {fresh.key}
                            </code>
                            <Button size="sm" variant="outline" onClick={() => void copy(fresh.key!, '密钥已复制')}>
                              <Copy />
                              复制
                            </Button>
                            <Button size="sm" variant="flat" onClick={() => setFresh(null)}>
                              <Check />
                              我已保存
                            </Button>
                          </div>
                        </DocNote>
                      </div>
                    )}
                  </div>
                  <div className="table">
                    <table>
                      <thead>
                        <tr>
                          <th>名称</th>
                          <th>最近使用</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {active.map((k) => (
                          <tr key={k.id}>
                            <td><b>{k.name}</b><code>{k.prefix}••••••</code></td>
                            <td>{k.last_used_at ? recordTime(k.last_used_at).slice(5) : '尚未使用'}</td>
                            <td>
                              <button
                                className="task-open"
                                onClick={async () => {
                                  if (
                                    !(await ask({
                                      title: '停用密钥「' + k.name + '」？',
                                      description: '使用该密钥的请求将立即失效，此操作不可恢复。',
                                      confirm: '停用',
                                      danger: true,
                                    }))
                                  )
                                    return
                                  await revokeApiKey(k.id)
                                    .then(load)
                                    .catch(() => toast.error('停用失败'))
                                }}
                              >
                                停用
                              </button>
                            </td>
                          </tr>
                        ))}
                        {!active.length && (
                          <tr>
                            <td colSpan={3} style={{ textAlign: 'center' }}>
                              {keyStatus === 'loading' ? '正在加载密钥…' : keyStatus === 'error'
                                ? <button onClick={load}>读取失败，点击重试</button>
                                : '尚未创建密钥，请仅在服务端使用。'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
              </section>
              <div className="native">
                  <CoverPanel data-name="应用接入">
                    <PanelHead
                      title="应用接入"
                      right={
                        <Link to="/apps" className="text-xs font-[650] text-mute hover:text-editor-text">
                          全部应用 →
                        </Link>
                      }
                    />
                    <div className="px-[14px] py-2.5" data-api-apps>
                      <HistoryList>
                        {apps.map((a) => (
                          <HistoryRow
                            key={a.app_id}
                            icon={<LayoutGrid />}
                            label={a.title}
                            meta={
                              <span
                                title={`inputs: ${(a.inputs ?? []).map((s: any) => `${s.key}${s.required ? '' : '?'}`).join(', ')}${a.settings?.length ? ` · settings: ${a.settings.map((f: any) => f.name).join(', ')}` : ''}`}
                              >
                                已启用 · <span className="mono">{a.app_id}</span>
                              </span>
                            }
                            end={
                              <span className="flex gap-2.5">
                                <Link
                                  to={`/apps/${encodeURIComponent(a.app_id)}`}
                                  className="font-[650] hover:text-mark"
                                >
                                  管理
                                </Link>
                                <button
                                  type="button"
                                  className="font-[650] text-mute hover:text-hot"
                                  onClick={async () => {
                                    if (
                                      !(await ask({
                                        title: `停用「${a.title}」的 API？`,
                                        description: '已经在跑的运行不受影响；再调用会返回 404。',
                                        confirm: '停用',
                                      }))
                                    )
                                      return
                                    await deleteAppSpec(`tpl:${a.app_id}`)
                                      .catch(() => deleteAppSpec(a.app_id))
                                      .then(load)
                                      .catch(() => toast.error('停用失败'))
                                  }}
                                >
                                  停用
                                </button>
                              </span>
                            }
                          />
                        ))}
                        {suggestions.map((a) => (
                          <HistoryRow
                            key={a!.id}
                            icon={<LayoutGrid />}
                            label={a!.title}
                            meta="未启用"
                            end={
                              <button
                                type="button"
                                className="font-[650] hover:text-mark"
                                onClick={() => navigate(`/apps/${encodeURIComponent(a!.id)}`)}
                              >
                                启用
                              </button>
                            }
                          />
                        ))}
                      </HistoryList>
                      {apps.length === 0 && (
                        <p className="mt-1.5 text-xs text-mute">
                          在任意应用的介绍页点「启用 API」，这里会列出它的输入和参数。
                        </p>
                      )}
                    </div>
                  </CoverPanel>
              </div>
              <section className="api-box api-history">
                <div className="api-top"><h2><History size={18} />最近调用</h2><Link to="/tasks">任务中心 →</Link></div>
                {!recent.length ? (
                  <div className="api-empty"><History size={22} />暂无调用记录，首次通过 API 运行应用后会显示在这里。</div>
                ) : (
                  <div className="table">
                    <table>
                      <thead>
                        <tr>
                          <th>时间</th>
                          <th>应用</th>
                          <th>状态</th>
                          <th>输出</th>
                          <th>用量</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recent.map((r) => (
                          <tr key={r.id}>
                            <td>{recordTime(r.created_at).slice(5)}</td>
                            <td>
                              <Link to={'/apps/runs/' + r.id}>{r.title}</Link>
                            </td>
                            <td>
                              <span className={'tag ' + (r.status === 'done' ? 'ok' : r.status === 'failed' ? 'warn' : 'on')}>
                                {
                                  {
                                    awaiting_confirmation: '待确认文案', done: '已完成',
                                    running: '生成中',
                                    failed: '失败',
                                    cancelled: '已取消',
                                    budget: '额度不足',
                                    interrupted: '已中断',
                                    queued: '排队中',
                                  }[r.status]
                                }
                              </span>
                            </td>
                            <td>
                              {r.done_count} / {r.total}
                            </td>
                            <td>{formatCost(r.cost_usd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
            <div className="api-stack">
              <section className="api-box">
                <div className="api-top"><h2><Terminal size={18} />调用示例</h2></div>
                <div className="api-pad">
                  {sample ? <label className="field">应用
                    <select value={sample.app_id} onChange={(e) => setSampleId(e.target.value)}>
                      {apps.map((app) => <option key={app.app_id} value={app.app_id}>{app.title}</option>)}
                    </select>
                  </label> : <small>以下为示例。启用应用 API 后，可查看对应的请求格式。</small>}
                  <div className="api-example">
                    <div className="between">
                      <b>POST</b>
                      <button onClick={() => void copy(request, '请求示例已复制')}><Copy size={14} />复制请求</button>
                    </div>
                    <pre>{request.slice(5)}</pre>
                  </div>
                  <div className="native min-w-0">
                      <p className="mt-1.5 text-xs text-mute">
                        用运行 ID 查询状态和输出；每个密钥每小时最多建 120 个运行，积分不够时返回 402。
                      </p>
                      <FormCollapse summary="完整示例：建运行 / 查进度 / 验证回调" className="mt-2.5">
                        <div className="grid gap-2.5 text-xs leading-[1.7] text-mute">
                          <p>
                            1. 建运行：图片可以是公网链接（会先下载进你的素材库）、素材 id，或者你账号里的 /storage/
                            地址。批量的上传框传数组，每张一项，最多 12 项。返回 <code className="mono">run_id</code>{' '}
                            和查询地址。
                          </p>
                          <CodeBlock>{`curl -X POST ${base}/api/v1/apps/${encodeURIComponent(sampleApp)}/runs \\
  -H "Authorization: Bearer ck_你的密钥" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify({ inputs, settings: {}, webhook: 'https://你的系统/creator-callback' })}'`}</CodeBlock>
                          <p>
                            2. 查进度（或者等回调）：<code className="mono">status</code> 为 done / failed / cancelled /
                            budget 时结束，<code className="mono">outputs</code> 是成品的完整链接。
                          </p>
                          <CodeBlock>{`curl ${base}/api/v1/runs/<run_id> -H "Authorization: Bearer ck_你的密钥"`}</CodeBlock>
                          <p>3. 验证回调（Node.js）：失败会在 2 秒、10 秒后各重试一次。</p>
                          <CodeBlock>{`const crypto = require('crypto')
const sig = 'sha256=' + crypto.createHmac('sha256', process.env.CREATOR_WEBHOOK_SECRET).update(rawBody).digest('hex')
if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(req.headers['x-creator-signature']))) return res.status(401).end()`}</CodeBlock>
                          <p>限制：每人同时跑 2 个、最多排队 10 个；和网页里跑一样走服务端队列、积分和费用上限。</p>
                        </div>
                      </FormCollapse>
                  </div>
                </div>
              </section>
              <div className="native">
                  <CoverPanel data-name="回调签名">
                    <PanelHead title="回调签名" />
                    <div className="px-[14px] py-3">
                      <b className="text-[13px] font-bold">X-Creator-Signature</b>
                      <p className="mt-1.5 text-xs text-mute">
                        使用签名校验回调来自本工作区：请求体原文用签名密钥做 HMAC-SHA256，和请求头比对。
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        <code
                          className="mono min-w-0 flex-1 truncate rounded-md border border-field-line bg-field px-2 py-2 text-xs"
                          data-webhook-secret
                        >
                          {secret ? (reveal ? secret : `${secret.slice(0, 8)}${'•'.repeat(24)}`) : '…'}
                        </code>
                        <Button
                          size="icon"
                          variant="icon"
                          aria-label={reveal ? '隐藏' : '显示'}
                          onClick={() => setReveal((v) => !v)}
                        >
                          {reveal ? <EyeOff /> : <Eye />}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!secret}
                          onClick={() => void copy(secret, '签名密钥已复制')}
                        >
                          <Copy />
                          复制
                        </Button>
                        <Button
                          size="sm"
                          variant="flat"
                          onClick={async () => {
                            if (
                              !(await ask({
                                title: '重新生成签名密钥？',
                                description: '旧密钥马上失效，你们的回调验证要同步换成新的。',
                                confirm: '重新生成',
                              }))
                            )
                              return
                            rotateWebhookSecret()
                              .then((r) => {
                                setSecret(r.secret)
                                setReveal(false)
                                toast.success('已重新生成')
                              })
                              .catch(() => toast.error('失败'))
                          }}
                        >
                          <RefreshCw />
                          重新生成
                        </Button>
                      </div>
                    </div>
                  </CoverPanel>

              </div>
            </div>
          </div>
        </div>
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-w-[440px]">
          <DialogTitle>创建密钥</DialogTitle>
          <DialogDescription>写一下这个密钥给谁用，方便以后停用。密钥只在创建时显示一次。</DialogDescription>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void create()
            }}
          >
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：ERP 上架"
              maxLength={80}
              className="min-w-0 flex-1"
            />
            <Button type="submit" disabled={saving}>
              <Plus />
              创建
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  )
}
