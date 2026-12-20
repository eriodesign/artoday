import { LocaleDomSync } from '@/i18n/LocaleDomSync'
import { swell } from '@/components/ui/GenerationSlats'
import { ScrubField } from '@/components/ui/ScrubField'
import { GenerationImage } from '@/components/ui/GenerationLoading'
import { WorkingRim } from '@/components/ui/WorkingRim'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { AccessPage } from '@/components/auth/AccessPage'
import { AppToaster } from '@/components/ui/AppToaster'
import { SuccessFeedbackLayer } from '@/components/ui/SuccessFeedbackLayer'
import { copyCurrentPage, feedbackOrigin } from '@/lib/successFeedback'
import { showPageSuccess, toast } from '@/lib/toast'
import http from '@/lib/http'
import { useAuthStore } from '@/stores/auth'
import HomeView from '@/views/HomeView'
import SettingsView from '@/views/SettingsView'
import '@/styles/cape.css'
import '@/styles/trail.css'
import '@fontsource-variable/geist'
import '@/styles/global.css'
import '@/styles/output.css'
import './success-wave.css'

// The page components and transition are shared with the app. Only the API is simulated.
let slow = false
http.defaults.adapter = async (config) => {
  if (config.url === '/projects') await new Promise((resolve) => setTimeout(resolve, slow ? 4000 : 100))
  const data = config.url?.includes('/billing/') ? { balance: 810, available: 810, reserved: 0 } : []
  return { config, status: 200, statusText: 'OK', headers: {}, data }
}
useAuthStore.setState({
  token: null,
  initialized: true,
  user: { id: 'preview', name: 'Artoday', email: 'preview@example.invalid', avatar_url: null, created_at: '' },
})

const examples = [
  { label: '登录成功', path: '/login' },
  { label: '注册成功', path: '/register' },
  { label: '保存成功', path: '/settings/workspace' },
]

const samples = ['/market/text_to_image-cover.webp', '/market/text_to_image-example.webp']

const presets = {
  A: swell,
  B: { ...swell, scale: 1.3, speed: .5, direction: 262, chop: .2, glint: .45, contrast: 1.1, perspective: .5, fog: .4, width: 7 },
}
const names = { A: '涌浪', B: '潮汐' }
const controls = [
  ['width', '条宽', 4, 18, 1, 'px'],
  ['gap', '间距', 1, 8, .5, 'px'],
  ['scale', '波浪大小', .3, 3, .05, '×'],
  ['speed', '流动速度', 0, 2, .05, '×'],
  ['direction', '方向', 0, 360, 1, '°'],
  ['chop', '波峰', 0, 1, .05, ''],
  ['glint', '高光', 0, 1.5, .05, ''],
  ['contrast', '对比度', .5, 2.5, .05, ''],
  ['perspective', '透视', 0, 1, .05, ''],
  ['fog', '雾化', 0, 1, .05, ''],
] as const

function GenerationPreview() {
  const [version, setVersion] = useState<'A' | 'B'>(() =>
    new URLSearchParams(window.location.search).get('version') === 'B' ? 'B' : 'A')
  const [settings, setSettings] = useState(presets)
  const slats = settings[version]
  const update = (next: typeof slats) => setSettings(prev => ({ ...prev, [version]: next }))
  const [ratio, setRatio] = useState('3:4')
  const [progress, setProgress] = useState(0)
  const [sample, setSample] = useState(0)
  const complete = progress === 100
  const src = complete ? samples[sample] : undefined
  const changeProgress = (value: number) => {
    if (complete && value < 100) {
      setSample(i => (i + 1) % samples.length)
    }
    setProgress(value)
  }
  const [w, h] = ratio.split(':').map(Number)
  async function copySettings() {
    const params = controls.map(([key, name,,,, unit]) => name + ' ' + slats[key] + unit)
    try {
      await navigator.clipboard.writeText(['Micro Slats ' + version + ' ' + names[version], ratio, ...params].join(' · '))
      toast.success('参数已复制')
    } catch {
      toast.error('无法复制，请截图保存参数')
    }
  }
  return <main className="wave-generation-preview">
    <section className="wave-stage">
      <div className="wave-sample" style={{ aspectRatio: w / h, width: `min(100%, 900px, calc(var(--stage-height, 63dvh) * ${w / h}))` }}>
        <GenerationImage slats={slats} src={src} alt="生成结果示例" progress={progress} />
      </div>
      <div className="wave-generation-options">
        {['3:4', '1:1', '16:9', '9:16'].map(value =>
          <button type="button" key={value} aria-pressed={value === ratio} onClick={() => setRatio(value)}>{value}</button>)}
        <ScrubField label="进度" min={0} max={100} value={progress} suffix="%" compact onChange={changeProgress} />
        <button className="wave-generate" type="button" onClick={() => changeProgress(complete ? 0 : 100)}>
          {complete ? '重新生成' : '完成生成'}
        </button>
      </div>
    </section>
    <aside className="wave-tune">
      <header><h2>生成动效</h2><button onClick={() => { update(presets[version]); if (complete) changeProgress(0) }}>重置本版</button></header>
      <div className="wave-versions">
        {(['A', 'B'] as const).map(v => <button key={v} aria-pressed={version === v}
          onClick={() => { setVersion(v); if (complete) changeProgress(0) }}>
          {v} · {names[v]}
        </button>)}
      </div>
      <div className="wave-fields">
        {controls.map(([key, title, min, max, step, unit]) =>
          <ScrubField key={key} label={title} min={min} max={max} step={step} value={slats[key]} suffix={unit}
            onChange={value => {
              update({ ...slats, [key]: value })
              if (complete) changeProgress(0)
            }} />)}
      </div>
      <p>左右拖动调节，按住 Alt 微调，单击输入数值。</p>
      <button className="wave-copy" onClick={copySettings}>复制参数</button>
    </aside>
  </main>
}

function Preview() {
  const [generating, setGenerating] = useState(new URLSearchParams(window.location.search).get('effect') === 'generation')
  const [working, setWorking] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const [pending, setPending] = useState<typeof examples[number] | null>(null)

  useEffect(() => {
    if (!pending || location.pathname !== pending.path) return
    const auth = pending.path === '/login' || pending.path === '/register'
    if (auth) useAuthStore.setState({ loading: true })
    const page = document.getElementById('route-page')!
    const button = page.querySelector('button[type="submit"], .settingsbody button.primary, button.action.primary')
    const timer = window.setTimeout(() => {
      setPending(null)
      if (pending.path === '/settings/workspace') {
        toast.success(pending.label)
      } else {
        showPageSuccess(pending.label, copyCurrentPage(), feedbackOrigin(button))
        navigate('/')
      }
    }, 450)
    return () => {
      window.clearTimeout(timer)
      if (auth) useAuthStore.setState({ loading: false })
    }
  }, [pending, location, navigate])

  return (
    <>
      {generating ? <GenerationPreview /> : <div className="h-full" ref={(node) => { if (node) node.inert = true }}>
        <div id="route-page" className="h-full" data-route-key={location.key}>
          <Routes>
            <Route path="/login" element={<AccessPage mode="login" />} />
            <Route path="/register" element={<AccessPage mode="register" />} />
            <Route path="/settings/:section" element={<AppShell><SettingsView /></AppShell>} />
            <Route path="/" element={<AppShell><HomeView /></AppShell>} />
          </Routes>
        </div>
      </div>}
      <div className="wave-preview-controls" role="group" aria-label="动效预览">
        <button type="button" aria-pressed={generating} onClick={() => {
          setPending(null)
          setGenerating(!generating)
        }}>{generating ? '返回页面' : '生成动效'}</button>
        <button type="button" aria-pressed={working} onClick={() => setWorking(!working)}>
          {working ? '停止 Working' : '预览 Working'}
        </button>
        {examples.map((item) => (
          <button key={item.path} type="button" onClick={() => {
            setGenerating(false)
            setWorking(false)
            toast.dismiss()
            navigate(item.path)
            setPending(item)
          }}>{item.label}</button>
        ))}
        <label><input type="checkbox" onChange={(event) => { slow = event.target.checked }} />慢网 4 秒</label>
      </div>
      <WorkingRim preview={working || !!pending} />
      <SuccessFeedbackLayer />
      <AppToaster />
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}>
    <LocaleDomSync />
    <MemoryRouter initialEntries={['/login']}><Preview /></MemoryRouter>
  </QueryClientProvider>,
)
