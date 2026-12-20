import { RatioPicker } from '@/components/ui/RatioPicker'
import { timeZones, formatRecordTime } from '@/lib/recordTime'
import { ModelIcon } from '@/components/studio/ModelIcon'
import { saveDefaults } from '@/lib/creationDefaults'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check } from 'lucide-react'
import { toast } from '@/lib/toast'
import { findModel, modelDisplay } from '@/lib/models'
import { imageCaps } from '@/lib/modelCaps'
import { useEngineStore } from '@/stores/engine'
import { useThemeStore, type ThemeMode } from '@/stores/theme'
import { useLocaleStore } from '@/stores/locale'
import { LOCALES, type Locale } from '@/i18n'
import { useCanvasPrefs, type CanvasPrefs } from '@/stores/canvasPrefs'
import { useWorkspacePrefs, homeDraftKey } from '@/stores/workspacePrefs'
import { useAuthStore } from '@/stores/auth'
import { useStudioStore } from '@/stores/studio'
import { useTasksStore } from '@/stores/tasks'

const notes: Record<string, string> = {
  profile: '管理公开显示的头像、昵称与联系方式。',
  general: '设置显示主题、启动页面与交互方式。',
  canvas: '为新画布设置视图和操作习惯。',
  models: '按账号保存。仅应用于新建节点和新任务。',
  platform: '统一设置平台默认值，个人选择优先。',
  defaults: '应用于新任务，单次创作可单独调整。',
  notifications: '选择需要接收的提醒。',
  security: '管理登录凭据与已登录设备。',
  team: '分配成员权限，管理工作空间访问。',
  usage: '查看当前方案、剩余额度与使用情况。',
  ledger: '核对每次生成的积分变动。',
  invoices: '查看历史订单、支付状态与开票记录。',
  workspace: '名称和简介仅保存在当前浏览器，按账号区分。',
  brand: '设置常用的标识、色彩与字体。',
}

export function SettingsHeading({
  section,
  title,
  reset,
  save,
  busy,
  invalid,
}: {
  section: string
  title: string
  reset?: () => void
  save?: () => void
  busy?: boolean
  invalid?: boolean
}) {
  return (
    <div className="between">
      <div>
        <h2>{title}</h2>
        <small>{notes[section]}</small>
      </div>
      {save && (
        <div className="row">
          <button type="button" className="action" disabled={busy} onClick={reset}>
            还原
          </button>
          <button type="button" className="action primary" onClick={save} disabled={busy || invalid}>
            <Check size={16} />
            {busy ? '正在保存' : '保存更改'}
          </button>
        </div>
      )}
    </div>
  )
}

export function Setting({ label, sub, children }: { label: string; sub?: string; children: ReactNode }) {
  return (
    <div className="setting between">
      <div>
        <strong>{label}</strong>
        {sub && <small>{sub}</small>}
      </div>
      {children}
    </div>
  )
}

function Toggle({
  label,
  sub,
  on,
  update,
}: {
  label: string
  sub: string
  on: boolean
  update?: (value: boolean) => void
}) {
  return (
    <Setting label={label} sub={sub}>
      <input
        className="switch"
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={on}
        disabled={!update}
        onChange={(e) => update?.(e.target.checked)}
      />
    </Setting>
  )
}

function Choice({
  label,
  sub,
  value,
  options,
  change,
}: {
  label: string
  sub: string
  value: string
  options: string[][]
  change?: (v: string) => void
}) {
  return (
    <Setting label={label} sub={sub}>
      <div className={label === '默认模型' ? 'row model-choice' : undefined}>
        {label === '默认模型' && <ModelIcon code={value} />}
        <div className="field">
          <select aria-label={label} value={value} disabled={!change} onChange={(e) => change?.(e.target.value)}>
            {!options.some(([key]) => key === value) && <option value={value}>{value}</option>}
            {options.map(([key, title]) => (
              <option key={key} value={key}>
                {title ?? key}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Setting>
  )
}

export function Preferences({ section, title }: { section: string; title: string }) {
  const savedCanvas = useCanvasPrefs()
  const saved = useWorkspacePrefs()
  const savedMode = useThemeStore((s) => s.mode)
  const savedLocale = useLocaleStore((s) => s.locale)
  const savedStudio = useStudioStore((s) => s.prefs)
  const savedConfirm = useStudioStore((s) => s.controlMode === 'confirm')
  const savedNotify = useTasksStore((s) => s.notify)
  const models = useEngineStore((s) => s.models)
  const [canvas, setCanvas] = useState(savedCanvas)
  const [mode, setMode] = useState(savedMode)
  useEffect(() => setMode(savedMode), [savedMode])
  const [lang, setLang] = useState<Locale>(savedLocale)
  useEffect(() => setLang(savedLocale), [savedLocale])
  const [general, setGeneral] = useState(saved.general)
  const [notices, setNotices] = useState(saved.notices)
  const [desktop, setDesktop] = useState(savedNotify)
  const enterprise = useAuthStore(s => s.user?.account_type === 'enterprise')
  const account = useAuthStore((s) => s.user?.creation_defaults)
  const [model, setModel] = useState(account?.personal.models.image ?? '')
  const [prefs, setPrefs] = useState(savedStudio)
  const [confirm, setConfirm] = useState(savedConfirm)
  const [busy, setBusy] = useState(false)
  const restore = () => {
    setCanvas(savedCanvas)
    setMode(savedMode)
    setLang(savedLocale)
    setGeneral(saved.general)
    setNotices(saved.notices)
    setDesktop(savedNotify)
    setPrefs(savedStudio)
    setModel(account?.personal.models.image ?? '')
    setConfirm(savedConfirm)
  }
  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (section === 'canvas') useCanvasPrefs.setState(canvas)
      if (section === 'general') {
        useThemeStore.getState().setMode(mode)
        await useLocaleStore.getState().setLocale(lang)
        useWorkspacePrefs.setState({ general })
        const user = useAuthStore.getState().user
        if (!general.keepDraft && user) sessionStorage.removeItem(homeDraftKey(user.id))
      }
      if (section === 'defaults') {
        if (model !== (account?.personal.models.image ?? '')) {
          if (!account) throw new Error('无法读取账号配置，请刷新页面')
          const next = { ...account.personal.models }
          if (model) next.image = model
          else delete next.image
          await saveDefaults('personal', { ...account.personal, models: next })
        }
        const { aspectRatio, resolution, count, duration, videoResolution } = prefs
        useStudioStore.getState().setPrefs({ aspectRatio, resolution, count, duration, videoResolution })
        useStudioStore.getState().setControlMode(confirm ? 'confirm' : 'auto')
      }
      if (section === 'notifications') {
        if (desktop !== savedNotify && !(await useTasksStore.getState().setNotify(desktop))) {
          setDesktop(savedNotify)
          return
        }
        useWorkspacePrefs.setState({ notices })
      }
      toast.success('已保存' + title)
    } catch (e) {
      toast.error(section === 'defaults' && e instanceof Error ? e.message : '无法保存设置，请检查浏览器存储权限')
    } finally {
      setBusy(false)
    }
  }
  const capsFor = (code: string) =>
    imageCaps(
      findModel(models, code || account?.platform.models.image) ??
        models.find((m) => m.modality === 'image' && m.isDefault),
    )
  const caps = capsFor(model)
  return (
    <>
      <SettingsHeading section={section} title={title} save={save} reset={restore} busy={busy} />
      <div className="settingsbody">
        {section === 'canvas' && (
          <>
            <div className="sheet">
              <h2>视图</h2>
              <Choice
                label="画布背景"
                sub="点阵有助于识别对齐与间距"
                value={canvas.background}
                options={[
                  ['dots', '浅色点阵'],
                  ['plain', '纯色'],
                  ['grid', '网格'],
                ]}
                change={(v) => setCanvas({ ...canvas, background: v as CanvasPrefs['background'] })}
              />
              <Choice
                label="打开项目时"
                sub="恢复或自动调整画面大小"
                value={canvas.opening}
                options={[
                  ['fit', '适配全部'],
                  ['resume', '上次视图'],
                  ['actual', '100%'],
                ]}
                change={(v) => setCanvas({ ...canvas, opening: v as CanvasPrefs['opening'] })}
              />
              <Toggle
                label="显示作品名称"
                sub="在图片上方显示名称与尺寸"
                on={canvas.showLabels}
                update={(showLabels) => setCanvas({ ...canvas, showLabels })}
              />
              <Toggle
                label="打开设计助手"
                sub="进入画布时展开右侧面板"
                on={canvas.assistant}
                update={(assistant) => setCanvas({ ...canvas, assistant })}
              />
              <Toggle
                label="助手实时光标"
                sub="显示 MCP 助手移动、连线与拖拽动效"
                on={canvas.mcpCursor}
                update={(mcpCursor) => setCanvas({ ...canvas, mcpCursor })}
              />
            </div>
            <div className="sheet">
              <h2>导航与吸附</h2>
              <Choice
                label="鼠标滚轮"
                sub={/Mac/.test(navigator.platform) ? '按住 ⌘ 临时切换为缩放' : '按住 Ctrl 临时切换为缩放'}
                value={canvas.zoomOnScroll ? 'zoom' : 'pan'}
                options={[
                  ['pan', '平移'],
                  ['zoom', '缩放'],
                ]}
                change={(v) => setCanvas({ ...canvas, zoomOnScroll: v === 'zoom' })}
              />
              <Toggle
                label="以光标为中心缩放"
                sub="缩放时保持当前指向的位置"
                on={canvas.zoomAtCursor}
                update={(zoomAtCursor) => setCanvas({ ...canvas, zoomAtCursor })}
              />
              <Toggle
                label="智能吸附"
                sub="拖动时对齐附近作品的边缘与中心"
                on={canvas.snap}
                update={(snap) => setCanvas({ ...canvas, snap })}
              />
            </div>
          </>
        )}
        {section === 'general' && (
          <>
            <div className="sheet">
              <h2>语言与显示</h2>
              <Setting label="界面语言" sub="选择界面显示语言（中 / 英 / 韩 / 日 / 西 / 法 / 德）">
                <div className="field" data-i18n-skip>
                  <select
                    aria-label="界面语言"
                    value={lang}
                    onChange={(e) => {
                      const next = e.target.value as Locale
                      setLang(next)
                      void useLocaleStore.getState().setLocale(next)
                    }}
                  >
                    {LOCALES.map((item) => (
                      <option key={item.code} value={item.code}>
                        {item.native}
                      </option>
                    ))}
                  </select>
                </div>
              </Setting>
              <Choice
                label="显示主题"
                sub="页面与编辑器外观"
                value={mode}
                options={[
                  ['light', '浅色'],
                  ['dark', '深色'],
                  ['system', '跟随系统'],
                ]}
                change={(v) => setMode(v as ThemeMode)}
              />
              <Choice
                label="时区"
                sub={'当前时间 ' + formatRecordTime(new Date().toISOString(), general.timeZone) + ' · 任务与账单按此时区显示'}
                value={general.timeZone}
                options={timeZones}
                change={(timeZone) => setGeneral({ ...general, timeZone })}
              />
              <Choice
                label="启动时打开"
                sub="进入工作空间后的默认页面"
                value={general.startPage}
                options={[
                  ['home', '创作首页'],
                  ['last', '上次画布'],
                  ['projects', '我的项目'],
                ]}
                change={(startPage) => setGeneral({ ...general, startPage })}
              />
              <Toggle
                label="减少动态效果"
                sub="关闭非必要过渡与动效"
                on={general.reducedMotion}
                update={(reducedMotion) => setGeneral({ ...general, reducedMotion })}
              />
            </div>
            <div className="sheet">
              <h2>操作习惯</h2>
              <Toggle
                label="保存创作草稿"
                sub="离开首页时保留输入的文字"
                on={general.keepDraft}
                update={(keepDraft) => setGeneral({ ...general, keepDraft })}
              />
              <Setting label="快捷键" sub="查看画布与编辑操作">
                <Link className="action" to="/help?shortcuts=1">
                  查看快捷键
                </Link>
              </Setting>
            </div>
          </>
        )}
        {section === 'defaults' && (
          <>
            <div className="sheet">
              <h2>图像</h2>
              <Choice
                label="默认模型"
                sub="优先用于图像创作"
                value={model}
                options={[
                  ['', '跟随平台'],
                  ...models.filter((m) => m.modality === 'image').map((m) => [m.code, modelDisplay(m)]),
                ]}
                change={(code) => {
                  setModel(code)
                  const next = capsFor(code)
                  setPrefs({
                    ...prefs,

                    aspectRatio: next.aspects.includes(prefs.aspectRatio) ? prefs.aspectRatio : next.aspects.includes('3:4') ? '3:4' : next.aspects[0],
                    resolution: next.resolutions.includes(prefs.resolution) ? prefs.resolution : next.resolutions[0],
                  })
                }}
              />
              <Setting label="画面比例" sub="设置默认画幅">
                <RatioPicker label="画面比例" value={prefs.aspectRatio} className="min-w-32"
                  options={caps.aspects.map(x => ({
                    value: x, label: x + (x === '1:1' ? ' 正方形' : x === '4:5' ? ' 竖版' : x === '16:9' ? ' 横版' : ''),
                  }))}
                  onChange={aspectRatio => setPrefs({ ...prefs, aspectRatio })} />
              </Setting>
              <Choice
                label="清晰度"
                sub="影响生成时间与用量"
                value={prefs.resolution}
                options={caps.resolutions.map((x) => [x])}
                change={(v) => setPrefs({ ...prefs, resolution: v as typeof prefs.resolution })}
              />
              <Choice
                label="输出数量"
                sub="单次生成图片数量"
                value={String(prefs.count)}
                options={[4, 3, 2, 1].map((x) => [String(x), x + ' 张'])}
                change={(v) => setPrefs({ ...prefs, count: Number(v) })}
              />
            </div>
            <div className="sheet">
              <h2>视频与执行</h2>
              <Choice
                label="视频时长"
                sub="单个镜头的默认长度"
                value={String(prefs.duration)}
                options={[
                  ['5', '5 秒'],
                  ['10', '10 秒'],
                ]}
                change={(v) => setPrefs({ ...prefs, duration: Number(v) })}
              />
              <Toggle label="生成前确认" sub="展示执行计划与预计积分" on={confirm} update={setConfirm} />
              <Choice
                label="视频分辨率"
                sub="新建视频任务的默认规格"
                value={prefs.videoResolution}
                options={[['720p'], ['1080p']]}
                change={(v) => setPrefs({ ...prefs, videoResolution: v as typeof prefs.videoResolution })}
              />
              <Toggle label="保留历史版本" sub="调整作品时始终保留上一版" on />
            </div>
          </>
        )}
        {section === 'notifications' && (
          <>
            <div className="sheet">
              <h2>任务通知</h2>
              <Toggle
                label="生成完成"
                sub="图片、视频和应用执行完毕"
                on={notices.success}
                update={(success) => setNotices({ ...notices, success })}
              />
              <Toggle
                label="生成失败"
                sub="附上原因与重新执行入口"
                on={notices.failure}
                update={(failure) => setNotices({ ...notices, failure })}
              />
              <Toggle
                label="等待确认"
                sub="有待执行的生成方案时提醒"
                on={notices.confirmation}
                update={(confirmation) => setNotices({ ...notices, confirmation })}
              />
              <Toggle
                label="浏览器通知"
                sub="切到其他标签页时也收到任务提醒"
                on={desktop}
                update={typeof Notification === 'undefined' ? undefined : setDesktop}
              />
            </div>
            <div className="sheet">
              <h2>账户提醒</h2>
              {enterprise && <Setting label="协作消息" sub="在团队成员中接受或拒绝站内邀请"><Link className="action" to="/settings/team">查看邀请</Link></Setting>}
              <Toggle
                label="低余额提醒"
                sub="剩余积分低于 100 时提醒"
                on={notices.lowBalance}
                update={(lowBalance) => setNotices({ ...notices, lowBalance })}
              />
              <Choice label="邮件摘要" sub="定时摘要暂未开放" value="关闭" options={[['关闭']]} />
            </div>
          </>
        )}
      </div>
    </>
  )
}
