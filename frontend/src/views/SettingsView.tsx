import { BotAppearance } from './BotAppearance'
import { AccountMail } from '@/components/auth/AccountMail'
import { roleTitles } from '@/api/auth'
import { TeamSettings } from './TeamSettings'
import { ModelSettings } from './ModelSettings'
import { useWorkspaceDirectory, useWorkspace, saveWorkspace, createWorkspace, switchWorkspace } from '@/stores/workspacePrefs'
import { Preferences, Setting, SettingsHeading } from './Preferences'
import { BrandForm, ProfileForm } from './AccountForms'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Bell,
  Blocks,
  Bot,
  CodeXml,
  FileText,
  Layers,
  Palette,
  PanelsTopLeft,
  Receipt,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { CreditLedger } from './CreditLedger'
import { TrailTitle, Cover, initials } from '@/components/market/Trail'
import { useAuthStore } from '@/stores/auth'
import { EngineSettingsDialog } from '@/components/studio/EngineSettingsDialog'
import { BrandPresetsDialog } from '@/components/BrandPresetsDialog'
import { formatCredits } from '@/components/CreditsButton'
import { useBillingStore } from '@/stores/billing'
import TopupView from './TopupView'
import { toast } from '@/lib/toast'
import { Missing } from './TrailPages'

const sections: [string, string, LucideIcon][] = [
  ['profile', '个人资料', UserRound],
  ['general', '通用偏好', SlidersHorizontal],
  ['appearance', '助手形象', Bot],
  ['canvas', '画布设置', PanelsTopLeft],
  ['defaults', '生成默认值', Sparkles],
  ['models', '模型与节点', Blocks],
  ['notifications', '通知设置', Bell],
  ['security', '账号与安全', ShieldCheck],
  ['workspace', '工作空间', Layers],
  ['team', '团队成员', Users],
  ['brand', '品牌资产', Palette],
  ['usage', '套餐与用量', Zap],
  ['ledger', '积分明细', Receipt],
  ['invoices', '账单与发票', FileText],
]

const workspaceStart = sections.findIndex(([key]) => key === 'workspace')

function Usage() {
  const credits = useBillingStore((s) => s.summary)
  const percent =
    credits?.plan?.monthly_credits && credits.used_this_month != null
      ? Math.round((credits.used_this_month / credits.plan.monthly_credits) * 100)
      : null
  return (
    <>
      <div className="hero">
        <div className="col">
          <h2>{credits?.plan?.name || '个人工作空间'}</h2>
          <p>本月已用 {formatCredits(credits?.used_this_month)} 积分</p>
          <Link className="action" to="/settings/topup">
            补充积分
          </Link>
        </div>
        <Cover pic={3} />
      </div>
      <div className="three">
        {[
          ['剩余积分', credits?.available],
          ['本月已用', credits?.used_this_month],
          ['预留中', credits?.reserved],
        ].map(([label, count]) => (
          <div key={label} className="sheet">
            <small>{label}</small>
            <div className="stat">{formatCredits(count as number)}</div>
          </div>
        ))}
      </div>
      <div className="sheet">
        <div className="col">
          <div className="between">
            <h2>积分用量</h2>
            <Link to="/settings/ledger">查看明细 →</Link>
          </div>
          {percent != null && (
            <div className="progress">
              <i style={{ width: Math.min(100, Math.max(0, percent)) + '%' }} />
            </div>
          )}
          <div className="between">
            <small>
              {formatCredits(credits?.used_this_month)}
              {percent != null ? ' / ' + formatCredits(credits?.plan?.monthly_credits) : ''} 积分
            </small>
            <small>
              {percent == null ? '近 30 天 ' + formatCredits(credits?.used_last_30d) + ' 积分' : percent + '%'}
            </small>
          </div>
          <div className="rule" />
          <div className="between">
            <h2>素材存储</h2>
            <Link to="/assets">管理素材 →</Link>
          </div>
          <small>查看素材库中的参考图与生成作品。</small>
        </div>
      </div>
    </>
  )
}

export default function SettingsView() {
  const { section = 'profile' } = useParams()
  const title = sections.find(([key]) => key === section)?.[1]
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const [params, setParams] = useSearchParams()
  const enterprise = user?.account_type === 'enterprise'
  const creating = !!user?.enterprise_id && section === 'workspace' && params.get('create') === '1'
  const [newSpace, setNewSpace] = useState({ name: '', description: '' })
  const [savingSpace, setSavingSpace] = useState(false)
  const [spaceError, setSpaceError] = useState('')
  const [brand, setBrand] = useState(false)
  const workspace = useWorkspace()
  const { list: directory } = useWorkspaceDirectory()
  const legacy = directory.filter(s => s.id && !s.enterprise_id)
  const [details, setDetails] = useState(workspace)
  useEffect(() => setDetails(workspace), [section, workspace])
  const shared = user?.enterprise_role !== 'manager' && (workspace.role === 'viewer' || workspace.role === 'editor')
  const [engine, setEngine] = useState(false)
  if (section === 'topup') return <TopupView />
  if (!title || section === 'team' && !enterprise) return <Missing />
  const name = user?.name || user?.email || '个人账户'
  const logout = async () => {
    await useAuthStore.getState().logout()
    navigate('/', { replace: true })
  }
  const engineButton = (
    <button className="action" onClick={() => setEngine(true)}>
      引擎设置
    </button>
  )
  const logOutButton = (
    <button className="action" onClick={logout}>
      退出登录
    </button>
  )
  const menu = sections.filter(([key]) => enterprise || key !== 'team').map(([key, label, Icon]) => (
    <Link key={key} to={'/settings/' + key} className={section === key ? 'active' : ''}>
      <Icon size={16} />
      {label}
    </Link>
  ))
  return (
    <div className="cape">
      <div className="page">
        <TrailTitle title="设置" sub={workspace.name + '　/　' + title}>
          {user?.admin_studio && <Link className="action" to="/bm">管理后台</Link>}
        </TrailTitle>
        <div className="prefs">
          <div className="prefnav">
            <small>个人</small>
            {menu.slice(0, workspaceStart)}
            <div className="rule" />
            <small>工作空间</small>
            {menu.slice(workspaceStart)}
            <div className="rule" />
            <Link to="/settings/api">
              <CodeXml size={16} />
              开发者中心
            </Link>
          </div>
          <div className="col" key={section}>
            {section === 'models' ? (
              <ModelSettings admin={false} openEngine={() => setEngine(true)} />
            ) : ['general', 'canvas', 'defaults', 'notifications'].includes(section) ? (
              <Preferences title={title} section={section} />
            ) : (
              !['profile', 'brand', 'workspace', 'appearance'].includes(section) && (
                <SettingsHeading title={title} section={section} />
              )
            )}
            {section === 'appearance' && (
              <>
                <h2>{title}</h2>
                <BotAppearance />
              </>
            )}
            {section === 'profile' && user && (
              <>
                <div className="sheet">
                  <Setting label={enterprise ? user.enterprise_name || '企业账号' : '个人账号'}
                    sub={enterprise && user.enterprise_id ? '企业经理可查看下属的企业工作、任务和资源库，不能查看其他经理的个人空间。' : undefined}>
                    <span className="tag">{enterprise && user.enterprise_role ? '企业账号 · ' + roleTitles[user.enterprise_role] : '个人账号'}</span>
                  </Setting>
                </div>
                <ProfileForm user={user} />
                <div className="sheet">
                  <h2>登录状态</h2>
                  <Setting label="当前设备" sub={/Mac/.test(navigator.platform) ? 'Mac · 本机' : '本机'}>
                    {logOutButton}
                  </Setting>
                </div>
              </>
            )}

            {section === 'security' && (
              <div className="settingsbody">
                <div className="sheet">
                  <h2>登录与验证</h2>
                  <Setting label="绑定邮箱" sub={user?.email}>
                    <AccountMail purpose="change" label="更换邮箱" className="action" />
                  </Setting>
                  <Setting label="登录密码" sub="向绑定邮箱发送验证码，重设后重新登录">
                    <AccountMail purpose="reset" label="重设密码" initialEmail={user?.email} className="action" />
                  </Setting>
                  <Setting label="双重验证" sub="在新设备登录时验证身份 · 暂未开放">
                    <button className="action" disabled>
                      设置验证
                    </button>
                  </Setting>
                </div>
                <div className="sheet">
                  <h2>登录设备</h2>
                  <Setting label="当前设备" sub="本机">
                    {logOutButton}
                  </Setting>
                </div>
                <div className="sheet">
                  <h2>账户管理</h2>
                  <Setting label="服务凭据" sub="管理引擎和模型配置">
                    {engineButton}
                  </Setting>
                </div>
              </div>
            )}
            {section === 'workspace' && (
              <SettingsHeading
                title={title}
                section={section}
                reset={() => setDetails(workspace)}
                invalid={shared || !details.name.trim() || !user}
                save={() => {
                  if (!user) return
                  void saveWorkspace(user.id, { ...details, name: details.name.trim() })
                    .then(() => toast.success('已保存工作空间资料'))
                    .catch(() => toast.error('工作空间资料保存失败'))
                }}
              />
            )}
            {section === 'workspace' && (
              <div className="settingsbody">
                {!!user?.enterprise_id && !!legacy.length && !creating && <div className="sheet col">
                  <h2>原有独立空间</h2>
                  <p>这些空间未加入企业，保留原来的访问权限。</p>
                  {legacy.map(s => <button className="action" key={s.id} onClick={() => switchWorkspace(navigate, user.id, s)} data-i18n-skip>{s.name}</button>)}
                </div>}
                {creating && (
                  <form className="sheet col" aria-label="新建工作空间" onSubmit={async (event) => {
                    event.preventDefault()
                    if (!user || !newSpace.name.trim() || savingSpace) return
                    setSavingSpace(true)
                    setSpaceError('')
                    try {
                      const created = await createWorkspace(newSpace)
                      switchWorkspace(navigate, user.id, created, '工作空间已创建')
                    } catch (error) {
                      setSpaceError(error instanceof Error ? error.message : '创建工作空间失败')
                      setSavingSpace(false)
                    }
                  }}>
                    <h2>新建工作空间</h2>
                    <label className="field">新空间名称
                      <input autoFocus required maxLength={40} value={newSpace.name}
                        onChange={(event) => setNewSpace({ ...newSpace, name: event.target.value })} />
                    </label>
                    <label className="field">新空间简介
                      <textarea maxLength={300} value={newSpace.description}
                        onChange={(event) => setNewSpace({ ...newSpace, description: event.target.value })} />
                    </label>
                    {spaceError && <p role="alert">{spaceError}</p>}
                    <div className="row">
                      <button type="button" className="action" disabled={savingSpace} onClick={() => {
                        setParams({})
                        setNewSpace({ name: '', description: '' })
                        setSpaceError('')
                      }}>取消</button>
                      <button type="submit" className="action primary" disabled={!newSpace.name.trim() || savingSpace || !user}>
                        {savingSpace ? '创建中…' : '创建空间'}
                      </button>
                    </div>
                  </form>
                )}
                <div className="sheet">
                  <div className="col">
                    <div className="row gap">
                      <div className="bigface">{initials(name)}</div>
                      <div className="info">
                        <b>{details.name}</b>
                        <small>{shared ? workspace.role === 'viewer' ? '查看者' : '编辑者' : '所有者'} · {name}</small>
                      </div>
                    </div>
                    <label className="field">
                      空间名称
                      <input
                        disabled={shared} value={details.name}
                        maxLength={40}
                        onChange={(e) => setDetails({ ...details, name: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      空间简介
                      <textarea
                        disabled={shared} value={details.description}
                        maxLength={300}
                        onChange={(e) => setDetails({ ...details, description: e.target.value })}
                      />
                    </label>
                  </div>
                </div>
                <div className="sheet">
                  {enterprise && <>
                  <h2>共享与协作</h2>
                  <Setting label="新项目默认权限" sub="设置团队成员的可见范围">
                    <span className="tag">{workspace.id ? '团队成员' : '仅自己'}</span>
                  </Setting>
                  {user?.enterprise_id && <Setting label="新建工作空间" sub="创建可邀请成员的项目空间">
                    <Link className="action" to="/settings/workspace?create=1">新建空间</Link>
                  </Setting>}
                  <Setting label="团队成员" sub={workspace.id ? '管理邀请与角色' : '仅本人'}>
                    <Link className="action" to="/settings/team">
                      管理成员
                    </Link>
                  </Setting>
                  </>}
                  <Setting label="品牌资产"  sub="管理标识与主题色">
                    <Link className="action" to="/settings/brand">
                      管理品牌
                    </Link>
                  </Setting>
                </div>
              </div>
            )}
            {section === 'team' && <TeamSettings key={workspace.id} />}
            {section === 'brand' && <BrandForm manage={() => setBrand(true)} />}
            {section === 'usage' && <Usage />}

            {section === 'ledger' && <CreditLedger />}
            {section === 'invoices' && (
              <>
                <div className="sheet">
                  <h2>开票信息</h2>
                  <Setting label={workspace.name} sub={user?.email}>
                    <button disabled className="action">
                      编辑信息
                    </button>
                  </Setting>
                </div>
                <div className="table">
                  <table>
                    <thead>
                      <tr>
                        <th>账单周期</th>
                        <th>项目</th>
                        <th>支付状态</th>
                        <th>发票</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center' }}>
                          尚未连接发票服务
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <Link to="/settings/ledger" className="action">
                  查看积分明细
                </Link>
              </>
            )}
          </div>
        </div>
        <BrandPresetsDialog open={brand} onOpenChange={setBrand} />
        <EngineSettingsDialog open={engine} onOpenChange={setEngine} />
      </div>
    </div>
  )
}
