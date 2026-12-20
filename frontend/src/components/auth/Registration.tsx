import { useEffect, useRef, useState } from 'react'
import { Building2, UserRound } from 'lucide-react'
import { authConfig, sendRegistrationCode, type AuthConfig, type Registration } from '@/api/auth'
import './registration.css'

const messages: Record<string, string> = {
  email_taken: '该邮箱已被注册，请直接登录',
  invalid_email: '邮箱格式不正确',
  invite_required: '注册需要邀请码',
  invalid_invite_code: '邀请码不正确，请重新填写',
}

export function registrationError(message?: string) {
  return (message && messages[message]) || message || '注册失败'
}

export function registrationData(form: HTMLFormElement): Registration {
  const data = new FormData(form)
  const value = (key: string) => String(data.get(key) ?? '')
  return {
    email: value('email').trim(),
    code: value('code'),
    password: value('password'),
    name: value('name').trim() || undefined,
    invite_code: value('invite_code').trim() || undefined,
    account_type: value('account_type') === 'enterprise' ? 'enterprise' : 'personal',
    enterprise_name: value('enterprise_name').trim() || undefined,
    employee_invite: value('employee_invite') || undefined,
  }
}

export function RegistrationFields({ disabled }: { disabled: boolean }) {
  const params = new URLSearchParams(location.search)
  const invited = params.get('next') === '/join' && sessionStorage.getItem('artoday.pendingEnterpriseInvite')
  const [enterprise, setEnterprise] = useState(false)
  const [config, setConfig] = useState<AuthConfig | null>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [seconds, setSeconds] = useState(0)
  const email = useRef<HTMLInputElement>(null)
  const invite = useRef<HTMLInputElement>(null)
  const code = useRef<HTMLInputElement>(null)

  useEffect(() => {
    authConfig().then(setConfig).catch(() => setConfig(null))
  }, [])
  useEffect(() => {
    if (!seconds) return
    const timer = window.setTimeout(() => setSeconds(seconds - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [seconds])

  async function send() {
    if (busy || seconds || !email.current?.reportValidity() || (invite.current && !invite.current.reportValidity())) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await sendRegistrationCode(email.current.value.trim(), invite.current?.value.trim())
      setSeconds(60)
      if (code.current) {
        code.current.value = ''
        code.current.focus()
      }
      setNotice('请在 10 分钟内查收并填写验证码。已注册的邮箱请直接登录。')
    } catch (err) {
      setError(registrationError((err as Error).message))
    } finally { setBusy(false) }
  }

  return <fieldset className="signup-fields" disabled={disabled}>
    <legend className="sr-only">注册信息</legend>
    {invited ? <>
      <input type="hidden" name="employee_invite" value={invited} />
      <p>请用收到邀请的邮箱注册，下一步核对企业和主管。员工账号的积分由经理分配。</p>
    </> : <>
      <div className="signup-types" role="group" aria-label="账号类型">
        <label>
          <input type="radio" name="account_type" value="personal" checked={!enterprise} onChange={() => setEnterprise(false)} />
          <UserRound size={17} aria-hidden />个人版
        </label>
        <label>
          <input type="radio" name="account_type" value="enterprise" checked={enterprise} onChange={() => setEnterprise(true)} />
          <Building2 size={17} aria-hidden />企业版
        </label>
      </div>
      <p aria-live="polite">{enterprise
        ? '你将成为新企业的首位经理，可开通主管和员工账号、分配积分、查看团队工作。'
        : '独立创作，项目保存在个人空间。加入已有企业请使用主管发来的邀请链接。'}</p>
      {enterprise && <label>企业名称
        <input name="enterprise_name" required maxLength={80} pattern=".*\S.*" autoComplete="organization" placeholder="输入要创建的企业名称" />
      </label>}
    </>}
    <label>邮箱
      <input ref={email} name="email" type="email" required maxLength={190} autoComplete="email" placeholder="name@example.com"
        readOnly={busy} onChange={() => {
          setNotice('')
          setError('')
          if (code.current) code.current.value = ''
        }} />
    </label>
    {config?.invite_required && <label>注册邀请码
      <input ref={invite} name="invite_code" required defaultValue={params.get('invite') ?? ''} placeholder="向管理员获取邀请码" />
    </label>}
    <div className="signup-verify">
      <label>邮箱验证码
        <input ref={code} type="text" name="code" autoComplete="one-time-code" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="6 位数字" />
      </label>
      <button type="button" disabled={!config?.account_mail || busy || !!seconds} onClick={send}>
        {busy ? '发送中…' : seconds ? seconds + ' 秒后重发' : '获取验证码'}
      </button>
    </div>
    {config !== undefined && !config?.account_mail
      ? <p role="alert">注册验证暂不可用，请稍后再试。已有账号可直接登录。</p>
      : error ? <p role="alert">{error}</p> : notice && <p role="status">{notice}</p>}
    <label>密码
      <input name="password" type="password" required autoComplete="new-password" minLength={8} maxLength={72} placeholder="至少 8 个字符" />
    </label>
    <label>昵称（选填）
      <input name="name" maxLength={120} autoComplete="nickname" placeholder="不填写时使用邮箱前缀" />
    </label>
    {!invited && !!config?.signup_credits && <p className="signup-gift">首次验证注册赠送 <strong>{config.signup_credits} 积分</strong>，同一邮箱及其别名限领一次。</p>}
  </fieldset>
}
