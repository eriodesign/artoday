import { withWorking } from './working'
import { publicStatusText } from './brand'
import axios, { type AxiosError } from 'axios'
import { toast } from '@/lib/toast'
import { intlLocaleFor } from '@/i18n'
import { currentLocale, t } from '@/stores/locale'

declare module 'axios' {
  interface AxiosRequestConfig {
    working?: boolean
    inlineErrors?: boolean
  }
}

const transport = axios.getAdapter(axios.defaults.adapter)
const http = axios.create({
  adapter: (config) => {
    // Background polling and canvas autosaves must not illuminate the viewport.
    const silent = config.working === false
    const foreground = config.responseType === 'blob' ||
      (!silent && !['get', 'head', 'options'].includes(config.method || 'get') && !config.url?.endsWith('/canvas/save'))
    return foreground ? withWorking(() => transport(config)) : transport(config)
  },
  baseURL: import.meta.env.VITE_API_BASE || '/api',
  timeout: 30_000,
})

http.interceptors.request.use((config) => {
  config.headers = config.headers ?? {}
  ;(config.headers as any)['Accept-Language'] = intlLocaleFor(currentLocale())
  const token = localStorage.getItem('creator.token')
  if (token) {
    ;(config.headers as any).Authorization = `Bearer ${token}`
  }
  return config
})

/**
 * Unwrap our standard envelope { code, message, data }. Anything non-zero is
 * thrown as Error so callers can `try/catch` per-call. 5xx and network errors
 * get a global toast — the user is never left wondering why a click did
 * nothing, but per-field 4xx errors propagate untouched so forms can surface
 * them inline.
 */
const friendlyErrorCodes: Record<string, string> = {
  rate_limited_minute: '请求过于频繁，请稍后再试',
  rate_limited_hour: '本小时请求次数已达上限，请稍后再试',
  db_error: '服务繁忙，请稍后重试',
  invalid_json: '请求数据格式有误',
  not_found: '未找到目标内容或无权访问',
  project_not_found: '项目不存在或无权访问',
  template_not_found: '模板不存在或无权访问',
  flow_runs_unavailable: '任务服务暂不可用，请稍后再试',
  grant_failed: '共享授权失败，请稍后重试',
  revoke_failed: '撤销授权失败，请稍后重试',
  query_failed: '加载数据失败，请稍后重试',
  account_disabled: '账号已被停用，请联系管理员',
}

function normalizeHttpMessage(raw: string) {
  return t(friendlyErrorCodes[raw] ?? publicStatusText(raw))
}

http.interceptors.response.use(
  (resp) => {
    const body = resp.data
    if (body && typeof body === 'object' && 'code' in body) {
      if (body.code === 0) return body.data
      const err = new Error(normalizeHttpMessage(body.message || 'request_failed')) as Error & { code?: number }
      err.code = body.code
      throw err
    }
    return body
  },
  (err: AxiosError<{ message?: string; data?: { message?: string } }>) => {
    if (axios.isCancel(err)) return Promise.reject(err)
    const status = err?.response?.status ?? 0
    // Errors such as insufficient credits (402) put a code in message and readable Chinese text in data.message.
    const rawMessage = err?.response?.data?.data?.message || err?.response?.data?.message || err?.message || '请求失败'
    const message = normalizeHttpMessage(rawMessage)

    const config = err.config
    let guarded = false
    if (config?.url?.endsWith('/canvas/save') && typeof config.data === 'string') {
      try { guarded = !!JSON.parse(config.data)?.base_revision } catch { /* never replay an unknown body */ }
    }
    const polling = config?.method === 'get' && config.url === '/flow-runs'
    if (config && (guarded || polling) && (status === 0 || [502, 503, 504].includes(status))) {
      const attempt = config as typeof config & { replayed?: boolean }
      if (!attempt.replayed) {
        attempt.replayed = true
        return http.request(attempt)
      }
      if (polling) return Promise.reject(new Error('未能刷新任务，请检查网络'))
    }
    if (status === 401 || (status === 403 && rawMessage === 'account_disabled')) {
      // token rejected — drop it and bounce to /login.
      localStorage.removeItem('creator.token')
      // A stale session on a public comparison link can fall back to guest mode.
      const publicReview = location.pathname === '/help/models' && config?.url === '/auth/me'
      if (!publicReview && !location.pathname.startsWith('/login') && !location.pathname.startsWith('/register')) {
        const next = encodeURIComponent(location.pathname + location.search)
        location.replace(`/login?next=${next}`)
      }
    } else if (!config?.inlineErrors && (status === 0 || status >= 500) && !(config?.method === 'get' && config.url?.includes('/node-jobs/'))) {
      toast.error(guarded ? '保存未确认，已保留当前编辑，请检查网络后重试' : `请求失败：${message}`)
    }
    return Promise.reject(Object.assign(new Error(message), { status, data: err.response?.data?.data }))
  },
)

export default http
