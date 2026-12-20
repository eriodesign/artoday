import { withWorking } from '@/lib/working'
import { activeTeamId, useWorkspacePrefs } from './workspacePrefs'
import { create } from 'zustand'
import { listFlowRuns, type FlowRunStatus, type FlowRunSummary } from '@/api/flows'
import { toast } from '@/lib/toast'
import { APP_NAME } from '@/lib/brand'
import { t } from './locale'
import { useAuthStore } from './auth'

/**
 * 任务中心（CLAUDE.md §35 N3）：所有服务端运行的进度在一个地方看，跑完通知。
 * 有进行中的运行时每 4 秒刷新，没有时每 30 秒；页面藏在后台时照样刷新，完成时发浏览器通知、标签页标题加「✓」。
 */
export const taskPageSize = 40
const ACTIVE: FlowRunStatus[] = ['queued', 'running']
const NOTIFY_KEY = 'creator.tasks.notify'

interface TasksState {
  runs: FlowRunSummary[]
  loaded: boolean
  loadFailed: boolean
  /** 进行中（排队 + 运行）的个数，导航上的角标 */
  active: number
  /** 跑完了还没看的（结束后进过任务页 / 运行页就清掉） */
  unseen: string[]
  notify: boolean
  refresh: () => Promise<void>
  start: () => () => void
  markSeen: (id?: string) => void
  setNotify: (on: boolean) => Promise<boolean>
}

const read = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const write = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* 隐私模式 */ } }

let flight: { token: string | null; scope: string; promise: Promise<FlowRunSummary[]> } | undefined
let baseTitle = ''

// 不整页刷新地跳转（BrowserRouter 监听 popstate）
const go = (url: string) => { window.history.pushState({}, '', url); window.dispatchEvent(new PopStateEvent('popstate')) }

// The list contains the current user's runs. Shared details can explicitly
// deny ownership. Neither a work nor another person's run can be continued
// from the standalone editor. Never use restore here: it starts a new draft.
export function viralTaskReview(r: FlowRunSummary) {
  const state = r.viral_review_state
  if (r.app_id !== 'viral-video' || r.status !== 'done' || r.total !== 1 || r.failed_count ||
    (state !== 'first_take' && state !== 'attention')) return
  const owner = r.own_run !== false && (!r.user_id || r.user_id === useAuthStore.getState().user?.id)
  const path = owner && !r.work_id && /^[a-zA-Z0-9_-]+$/.test(r.id) ? '/apps/viral-video?run=' + r.id : undefined
  const message = state === 'first_take' ? '首段待确认' : '视频已生成，请核对'
  return {
    state, path, message,
    label: state === 'first_take' ? '首段待确认' : '待核对',
    detail: path && state === 'first_take' ? '请核对首段的服装和动作。继续后沿用此片段，只生成剩余部分。' : message,
    action: !path ? '查看详情' : state === 'first_take' ? '核对并确认' : '逐镜核对',
  }
}

const finishedText = (r: FlowRunSummary) => {
  if (r.status === 'awaiting_confirmation') return '文案待确认'
  if (r.status === 'done') return r.failed_count ? '完成 ' + r.done_count + '/' + r.total + '，' + r.failed_count + ' 项失败'
    : r.total > 1 ? '完成 ' + r.done_count + ' 项' : '已完成'
  if (r.status === 'failed') return '失败了'
  if (r.status === 'budget') return '达到费用上限，已暂停'
  if (r.status === 'interrupted') return '中断了，可以继续'
  return '已取消'
}

export const useTasksStore = create<TasksState>((set, get) => ({
  runs: [],
  loaded: false,
  loadFailed: false,
  active: 0,
  unseen: [],
  notify: read(NOTIFY_KEY) === '1',

  async refresh() {
    let runs: FlowRunSummary[]
    try {
      const token = read('creator.token')
      const scope = activeTeamId()
      if (!flight || flight.token !== token || flight.scope !== scope) {
        const promise = listFlowRuns({ limit: taskPageSize }).finally(() => {
          if (flight?.promise === promise) flight = undefined
        })
        flight = { token, promise, scope }
      }
      runs = await flight.promise
      if (read('creator.token') !== token || scope !== activeTeamId() || get().runs === runs) return
    } catch {
      set({ loadFailed: true })
      return
    }
    const prev = get().runs
    const wasActive = new Set(prev.filter((r) => ACTIVE.includes(r.status)).map((r) => r.id))
    // The remaining clips can finish between polls after a first-clip approval.
    const paused = new Set(prev.filter(r => viralTaskReview(r)?.state === 'first_take').map(r => r.id))
    const finished = get().loaded ? runs.filter(r => !ACTIVE.includes(r.status) && r.status !== 'cancelled' &&
      (wasActive.has(r.id) || (paused.has(r.id) && r.viral_review_state !== 'first_take'))) : []
    set({ runs, loaded: true, loadFailed: false, active: runs.filter((r) => ACTIVE.includes(r.status)).length })
    if (!finished.length) return
    set({ unseen: [...new Set([...get().unseen, ...finished.map((r) => r.id)])] })
    for (const r of finished) {
      const review = viralTaskReview(r)
      const msg = `「${r.title}」${t(review?.message ?? finishedText(r))}`
      const ok = !review && r.status === 'done' && !r.failed_count
      const notices = useWorkspacePrefs.getState().notices
      if (!(review ? notices.confirmation : ok ? notices.success : notices.failure)) continue
      const open = () => {
        if (review) get().markSeen(r.id)
        go(review?.path ?? `/apps/runs/${r.id}`)
      }
      toast[ok ? 'success' : 'message'](msg, { action: { label: t(review?.action ?? '查看'), onClick: open }, duration: 8000 })
      if (get().notify && typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
        try {
          const n = new Notification(`${APP_NAME} · ${t(ok ? '完成' : '需要处理')}`, { body: msg, tag: `run-${r.id}`, icon: r.preview?.[0] })
          n.onclick = () => { window.focus(); open() }
        } catch { /* 部分浏览器只允许在 service worker 里通知 */ }
      }
    }
    if (document.visibilityState !== 'visible') {
      // A reloaded module starts with an empty baseTitle while the tab still shows the old badge.
      if (!baseTitle) baseTitle = document.title.replace(/^(?:（[✓!] \d+）)+/, '')
      const pending = runs.some(r => get().unseen.includes(r.id) && viralTaskReview(r))
      document.title = `（${pending ? '!' : '✓'} ${get().unseen.length}）${baseTitle}`
    }
  },

  start() {
    let timer: number | undefined
    let generation = 0
    let subscribed = true
    let pausedWhileHidden = false
    const loop = async () => {
      const run = ++generation
      if (document.visibilityState === 'hidden' && !get().active) {
        pausedWhileHidden = true
        return
      }
      pausedWhileHidden = false
      await get().refresh()
      if (run !== generation) return
      if (document.visibilityState === 'hidden' && !get().active) {
        pausedWhileHidden = true
        return
      }
      timer = window.setTimeout(loop, get().active ? 4000 : 30000)
    }
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      const clean = baseTitle || document.title.replace(/^(?:（[✓!] \d+）)+/, '')
      if (clean !== document.title) document.title = clean
      baseTitle = ''
      if (pausedWhileHidden && subscribed) {
        pausedWhileHidden = false
        window.clearTimeout(timer)
        void loop()
      }
    }
    // 别的页面刚建了运行：马上刷新，不用等 30 秒
    const onCreated = () => {
      generation++
      window.clearTimeout(timer)
      // An older poll may still be returning the queue from before submission.
      const previous = flight?.promise
      void withWorking(async () => {
        if (previous) await previous.catch(() => undefined)
        if (subscribed) await loop()
      })
    }
    window.clearTimeout(timer)
    void loop()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('creator:run-created', onCreated)
    return () => {
      subscribed = false
      generation++
      set({ runs: [], loaded: false, loadFailed: false, active: 0, unseen: [] })
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('creator:run-created', onCreated)
    }
  },

  markSeen(id) {
    set({ unseen: id ? get().unseen.filter((x) => x !== id) : [] })
  },

  async setNotify(on) {
    if (on && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission)
      if (p !== 'granted') {
        toast.message('浏览器没有允许通知：可以在地址栏左侧的网站设置里打开')
        return false
      }
    }
    write(NOTIFY_KEY, on ? '1' : '0')
    set({ notify: on })
    return true
  },
}))
