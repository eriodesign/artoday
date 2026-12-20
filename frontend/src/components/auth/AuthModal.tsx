import { useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Loader2, MessageSquare } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Brand } from '@/components/brand/Brand'
import { MODE_NAME, type GuestDraft } from '@/components/home/guestDraft'
import { useAuthStore } from '@/stores/auth'
import { RegistrationFields, registrationData, registrationError } from './Registration'
import { toast } from '@/lib/toast'

export type AuthMode = 'login' | 'register'

/**
 * Guests see this dialog on Start and can resume their draft after login. The header, /login and
 * /register reuse it without the draft card. The router handles authentication changes.
 */
export function AuthModal({ open, onOpenChange, mode, onModeChange, draft }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  mode: AuthMode
  onModeChange: (m: AuthMode) => void
  draft?: GuestDraft | null
}) {
  const login = useAuthStore((s) => s.login)
  const register = useAuthStore((s) => s.register)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const emailRef = useRef<HTMLInputElement>(null)

  const hasDraft = !!draft && (!!draft.text.trim() || draft.images.length > 0)
  const sending = hasDraft && !!draft?.autoSubmit
  const isLogin = mode === 'login'

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (submitting || (isLogin && (!email || !password))) return
    setSubmitting(true)
    try {
      if (isLogin) await login(email, password)
      else await register(registrationData(e.currentTarget))
    } catch (err: any) {
      const msg = err?.message as string | undefined
      if (isLogin) toast.error(msg === 'invalid_credentials' ? '邮箱或密码错误' : (msg || '登录失败'))
      else toast.error(registrationError(msg))
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!submitting) onOpenChange(v) }}>
      <DialogContent className="block max-h-[calc(100dvh-36px)] max-w-[438px] overflow-y-auto" onOpenAutoFocus={(e) => { e.preventDefault(); emailRef.current?.focus() }}>
        <Brand to={null} />
        <DialogTitle className="mb-1 mt-[15px] text-[26px] tracking-[-0.04em]">{isLogin ? '登录 Artoday' : '注册 Artoday 账号'}</DialogTitle>
        <DialogDescription className="mb-2.5">
          {hasDraft ? '完成后，Artoday 会接续这份草稿。' : isLogin ? '登录后可以保存项目、使用素材库和模特库。' : '注册后就能建模特、跑组图换模特，在画布上组装自己的流程。'}
        </DialogDescription>

        {hasDraft && draft && (
          <div className="my-2.5 mb-[13px] max-h-[150px] overflow-auto rounded-sm border border-l-[3px] border-line border-l-ready bg-panel px-2.5 py-2 text-xs" data-guest-draft>
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-[650] text-mute">
              <MessageSquare className="size-3.5" aria-hidden />{sending ? '待发送的需求' : '草稿'}
            </div>
            {draft.text.trim() && <p className="whitespace-pre-wrap break-words text-xs leading-normal text-editor-text">{draft.text.trim()}</p>}
            {draft.images.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {draft.images.map((im, i) => (
                  <span key={i} className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-line bg-sheet py-0.5 pl-0.5 pr-[7px] text-[11px] font-[620] text-mute">
                    <img src={im.dataUrl} alt="" className="size-[25px] shrink-0 rounded-[2px] object-cover" />
                    <span className="truncate">{im.name || `图${i + 1}`}</span>
                  </span>
                ))}
              </div>
            )}
            <div className="mt-[5px] text-[11px] text-mute">{MODE_NAME[draft.mode ?? 'agent'] ?? '智能体模式'}</div>
          </div>
        )}

        <Segmented<AuthMode> aria-label="登录或注册" value={mode} onChange={onModeChange}
          options={[{ value: 'login', label: '登录' }, { value: 'register', label: '注册' }]} />

        <form onSubmit={onSubmit} className="mt-1">
          {isLogin ? (
            <>
              <label className="my-2.5 grid gap-1 text-xs font-[620]">
                邮箱
                <Input ref={emailRef} type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" />
              </label>
              <label className="my-2.5 grid gap-1 text-xs font-[620]">
                密码
                <Input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} placeholder="输入密码" />
              </label>
            </>
          ) : <RegistrationFields disabled={submitting} />}
          <Button type="submit" size="lg" className="mt-1 w-full" disabled={submitting}>
            {submitting ? <Loader2 className="animate-spin" /> : <ArrowRight />}
            {submitting ? (isLogin ? '登录中…' : '注册中…') : `${isLogin ? '登录' : '注册'}${sending ? '并发送' : ''}`}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
