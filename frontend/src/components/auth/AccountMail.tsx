import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/auth'
import http from '@/lib/http'
import { toast } from '@/lib/toast'
import { authConfig } from '@/api/auth'

type Props = { purpose: 'reset' | 'change'; initialEmail?: string; label: string; className?: string }

export function AccountMail({ purpose, initialEmail, label, className }: Props) {
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'send' | 'save' | null>(null)
  const [until, setUntil] = useState(0)
  const [now, setNow] = useState(Date.now)
  const [enabled, setEnabled] = useState<boolean>()
  const user = useAuthStore((s) => s.user)
  const change = purpose === 'change'
  const seconds = Math.max(0, Math.ceil((until - now) / 1000))
  useEffect(() => {
    if (!open) return
    authConfig().then((config) => setEnabled(!!config.account_mail)).catch(() => setEnabled(false))
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open])

  async function request(send: boolean) {
    if (busy || !enabled || (send && seconds)) return
    setError('')
    setBusy(send ? 'send' : 'save')
    try {
      if (send) {
        await http.post('/auth/mail-code', { email, purpose, password: change ? password : undefined })
        setNow(Date.now())
        setUntil(Date.now() + 60000)
        setCode('')
        setNotice(change ? '验证码已发送至新邮箱，10 分钟内有效。' : '如该邮箱已注册，请查收验证码，10 分钟内有效。')
      } else {
        await http.post(change ? '/auth/change-email' : '/auth/reset-password', { email, password, code, purpose })
        setPassword('')
        setCode('')
        setOpen(false)
        toast.success(change ? '邮箱已更换，请使用新邮箱登录' : '密码已重设，请重新登录')
        if (user) useAuthStore.getState().clearSession()
      }
    } catch (err) {
      setError((err as Error).message)
    } finally { setBusy(null) }
  }

  const input = 'h-10 w-full min-w-0 rounded-lg border border-field-line bg-field px-3 text-[13px] outline-none focus:border-mark'
  return <Dialog open={open} onOpenChange={(next) => {
    if (busy) return
    setEmail(change ? '' : initialEmail || '')
    setPassword('')
    setCode('')
    setNotice('')
    setError('')
    setNow(Date.now())
    setOpen(next)
  }}>
    <button type="button" className={className} onClick={() => {
      setEmail(change ? '' : initialEmail || '')
      setNow(Date.now())
      setOpen(true)
    }}>{label}</button>
    <DialogContent className="max-w-[420px] rounded-2xl p-6">
      <DialogTitle className="text-lg font-bold">{change ? '更换邮箱' : '重设密码'}</DialogTitle>
      <DialogDescription>{change ? '验证当前密码与新邮箱。' : '使用注册邮箱接收验证码。'}保存后所有设备需重新登录。</DialogDescription>
      <form className="grid gap-4 text-[13px]" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void request(false) }}>
        {change && <label className="grid gap-2">当前密码<input className={input} required type="password" autoComplete="current-password" value={password} disabled={!!busy} onChange={(e) => setPassword(e.target.value)} /></label>}
        <label className="grid gap-2">{change ? '新邮箱' : '注册邮箱'}
          <input type="email" className={input} autoComplete="email" placeholder="name@example.com" required value={email}
            disabled={!!busy || (!!user && !change)} onChange={(e) => { setEmail(e.target.value); setCode(''); setNotice('') }} />
        </label>
        <div className="flex items-end gap-2">
          <label className="grid min-w-0 flex-1 gap-2">邮箱验证码
            <input className={input} required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="6 位数字" disabled={!!busy} value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <button type="button" disabled={!enabled || !!busy || !!seconds || !email.trim() || (change && !password)}
            className="h-10 rounded-lg border border-field-line px-3 font-medium disabled:opacity-50" onClick={() => request(true)}>
            {busy === 'send' ? '发送中…' : seconds ? seconds + ' 秒后重发' : '发送验证码'}
          </button>
        </div>
        {notice && <small role="status" className="text-mute">{notice}</small>}
        {!change && <label className="grid gap-2">新密码<input className={input} required minLength={8} type="password" autoComplete="new-password" placeholder="至少 8 个字符" value={password} disabled={!!busy} onChange={(e) => setPassword(e.target.value)} /></label>}
        {(error || enabled === false) && <p role="alert" className="text-hot">{error || '邮件服务暂不可用，请联系管理员。'}</p>}
        <button type="submit" className="h-10 rounded-lg bg-[#D3F346] font-semibold text-black disabled:opacity-50" disabled={!enabled || !!busy || code.length !== 6}>
          {busy === 'save' ? '正在验证…' : change ? '验证并更换邮箱' : '保存新密码'}
        </button>
      </form>
    </DialogContent>
  </Dialog>
}
