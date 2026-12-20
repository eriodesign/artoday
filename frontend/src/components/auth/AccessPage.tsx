import { AccessHeadline } from './AccessHeadline'
import { AccountMail } from '@/components/auth/AccountMail'
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher'
import { WeChatContact } from '@/components/ui/WeChatContact'
import { ShaderCanvas } from '@/components/ui/ShaderCanvas'
import refraction from './refraction.frag?raw'
import { TrailLogo } from '@/components/market/Trail'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, Loader2 } from 'lucide-react'
import { hasPendingSubmit, loadDraft } from '@/components/home/guestDraft'
import { useAuthStore } from '@/stores/auth'
import { RegistrationFields, registrationData, registrationError } from './Registration'
import { showPageSuccess, toast } from '@/lib/toast'
import { feedbackOrigin } from '@/lib/successFeedback'

export type AccessMode = 'login' | 'register'

/** Redirect only to local paths after login. Reject protocol-relative URLs such as //evil.com. */
function safeNext(next: string | null) {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/'
}

export function AccessPage({ mode }: { mode: AccessMode }) {
  const token = useAuthStore((s) => s.token)
  const login = useAuthStore((s) => s.login)
  const register = useAuthStore((s) => s.register)
  const [params] = useSearchParams()
  const role = useAuthStore(s => s.user?.enterprise_role)
  const draft = loadDraft()
  const isLogin = mode === 'login'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const submitButton = useRef<HTMLButtonElement>(null)
  const errorToast = useRef<string | number | undefined>(undefined)
  const [phase, setPhase] = useState<'idle' | 'sending' | 'opening'>('idle')
  const authenticating = useAuthStore((s) => s.loading)
  const submitting = phase !== 'idle' || authenticating

  // The auth store publishes the token before its promise resolves. Keep the
  // form mounted until the busy button is part of the outgoing page snapshot.
  useLayoutEffect(() => {
    if (phase !== 'opening') return
    showPageSuccess(isLogin ? '登录成功' : '注册成功', undefined, feedbackOrigin(submitButton.current))
    setPhase('idle')
  }, [phase, isLogin])

  if (token && !submitting) {
    const next = params.get('next') || (!isLogin && role === 'manager' ? '/enterprise' : '/')
    return <Navigate to={hasPendingSubmit() ? '/' : safeNext(next)} replace />
  }

  const keep = params.toString() ? `?${params.toString()}` : ''

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (submitting || (isLogin && (!email || !password))) return
    if (errorToast.current != null) toast.dismiss(errorToast.current)
    setPhase('sending')
    try {
      if (isLogin) await login(email, password)
      else await register(registrationData(e.currentTarget))
      setPhase('opening')
    } catch (err: any) {
      const msg = err?.message as string | undefined
      const message = isLogin
        ? msg === 'account_disabled' ? '账号已停用，请联系管理员' : msg === 'invalid_credentials' ? '账号或密码错误' : msg || '登录失败'
        : registrationError(msg)
      errorToast.current = toast.error(message)
      setPhase('idle')
    }
  }

  return (
    <div className="cape">
      <div className="portal">
        <section>
          <div className="between">
            <TrailLogo />
            <div className="row" style={{ gap: 10 }}>
              <WeChatContact variant="guest" />
              <LanguageSwitcher variant="guest" />
              <Link className="muted" to="/">
                返回首页
                <ArrowRight size={14} />
              </Link>
            </div>
          </div>
          <form className={isLogin ? 'col login' : 'col login signup'} onSubmit={onSubmit}>
            <h1>{isLogin ? '欢迎回来' : '创建 Artoday 账号'}</h1>
            {draft?.autoSubmit && (
              <div className="panel col">
                <div className="row">
                  {draft.images[0] && (
                    <img src={draft.images[0].dataUrl} alt="待提交的素材" className="size-12 rounded-md object-cover" />
                  )}
                  <div className="info min-w-0">
                    <b>待提交的设计需求</b>
                    <small className="line-clamp-2 break-all">{draft.text || draft.images.length + ' 张素材'}</small>
                  </div>
                </div>
                <small>登录后继续，已添加的素材和描述会保留。</small>
              </div>
            )}
            <div className="tabs">
              <Link className={isLogin ? 'active' : ''} to={'/login' + keep}>
                登录
              </Link>
              <Link className={isLogin ? '' : 'active'} to={'/register' + keep}>
                注册
              </Link>
            </div>
            {isLogin ? (
              <>
                <label className="field">
                  邮箱或账号
                  <input type="text" autoComplete="username" required autoFocus value={email}
                    onChange={e => setEmail(e.target.value)} placeholder="请输入邮箱或账号" />
                </label>
                <label className="field">
                  密码
                  <input type="password" autoComplete="current-password" required value={password}
                    onChange={e => setPassword(e.target.value)} placeholder="输入密码" />
                </label>
              </>
            ) : <RegistrationFields disabled={submitting} />}
            {isLogin && (
              <AccountMail purpose="reset" initialEmail={email} label="忘记密码？" className="self-start text-[13px] text-mute hover:underline" />
            )}
            <button ref={submitButton} type="submit" className="action primary wide" disabled={submitting}
              aria-busy={submitting} aria-live="polite">
              {submitting && <Loader2 className="motion-safe:animate-spin" aria-hidden size={17} />}
              {phase === 'opening' ? '正在打开页面…' : submitting ? (isLogin ? '正在登录…' : '正在注册…')
                : (isLogin ? '登录' : '注册') + (hasPendingSubmit() ? '并继续创作' : '')}
            </button>
          </form>
          <small>Artoday　/　电商视觉创作工作室</small>
        </section>
        <div className="poster access-prism" aria-hidden>
          <ShaderCanvas source={refraction} limit={1600} />
          <AccessHeadline />
        </div>
      </div>
    </div>
  )
}
