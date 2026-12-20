import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  ArrowRight, ArrowUpRight, AudioLines, Blocks, Check, ChevronRight, Film, Image as ImageIcon, Keyboard,
  Lightbulb, MessageCircle, PanelsTopLeft, Play, SlidersHorizontal, Sparkles, UsersRound,
} from 'lucide-react'
import { TrailTabs, TrailTitle } from '@/components/market/Trail'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/auth'
import { useTeam } from '@/api/work'
import { useT } from '@/stores/locale'
import { HelpDiagram } from './HelpDiagram'
import { lessonFor, lessons, type ExtraLesson } from './helpLessons'
import '@/styles/helpPage.css'
import '@/styles/help.css'
import '@/styles/helpDiagrams.css'
import { helpImages } from './helpImages'

const chapters = [
  {
    id: 'canvas', title: '无限画布', icon: PanelsTopLeft, heading: '从商品图生成上身照',
    steps: [
      ['放入商品图', '在「无限画布」创建空白画布，把夹克照片拖到画布上。'],
      ['连接生图节点', '双击空白处添加生图节点。从照片右侧的连接点拖到节点的参考图入口。'],
      ['输入要求并运行', '写下“模特穿上这件夹克，灰色背景”，运行节点。修改提示词后可再次运行。'],
    ],
    note: '下次从「我的项目」打开画布，继续调整原图和节点。',
    to: '/new', action: '创建画布', related: '/projects', link: '我的项目',
  },
  {
    id: 'apps', title: '应用创作', icon: Blocks, heading: '把棚拍照换成外景照',
    steps: [
      ['选应用和原图', '在「应用中心」打开「自定义编辑」，上传棚拍照，或从素材库选图。'],
      ['写清要改的地方', '在「处理要求」写下“换成岩壁前的户外大片，保留橙色夹克”，再选张数和分辨率。'],
      ['确认积分并生成', '核对预估积分，点击「开始生成」。生成完成后打开结果，下载满意的图片。'],
    ],
    note: '可以先离开表单，稍后在「任务中心」查看进度和结果。',
    to: '/apps/edit/custom', action: '打开自定义编辑', related: '/tasks', link: '任务中心',
  },
  {
    id: 'team', title: '团队协作', icon: UsersRound, heading: '一起修改并交付主图',
    steps: [
      ['选择工作空间', '点左上角的空间名称，先选企业。全员共享区对本企业所有成员开放。展开团队，再选择具体成员，可查看有权访问的工作与任务。经理之间不开放各自的个人工作空间。'],
      ['分工并跟进', '团队和成员共用一个默认业务项目。可在「业务项目」按站点建项目、按品类建子项目。在成员工作空间看「任务历史」，通过「素材库」查看上传内容和生成素材。'],
      ['批注、修改和送审', '经理在任务历史点开生成图，可直接点评、通过或要求修改。成员点通知回到原图。负责人提交后，审核人在「待审核 → 待我审核」逐项通过或退回。'],
    ],
    note: '空间成员能查看共享工作和关联任务。企业经理还能查看本企业成员在职期间的企业任务。逐图点评不需要建工作。选择「另存为工作」后，空间成员可看到交付副本。',
    to: '/workspace', action: '进入工作台', related: '/team/overview', link: '团队动态',
  },
] as const

const shortcuts = [
  ['全站搜索', '⌘ / Ctrl + K'], ['跳到画布元素', '⌘ / Ctrl + K 或 /'], ['搜索节点库', '⌘ / Ctrl + /'],
  ['选择工具', 'V'], ['平移工具', 'H / 空格'], ['显示或隐藏概览', 'M'], ['适应全部 / 选区', 'Shift + 1 / 2'],
  ['切换流程总览', 'Shift + 3'], ['拖拽复制', 'Option / Alt + 拖动'],
  ['复制 / 剪切 / 粘贴', '⌘ / Ctrl + C / X / V'], ['原位粘贴', '⌘ / Ctrl + Shift + V'],
  ['快速复制', '⌘ / Ctrl + D'], ['编组 / 取消编组', '⌘ / Ctrl + G / Shift + G'],
  ['适配全部作品', '⌘ / Ctrl + 0'], ['画板', 'F'], ['文字', 'T'], ['撤销', '⌘ / Ctrl + Z'], ['重做', '⌘ / Ctrl + Shift + Z'],
]

type Chapter = (typeof chapters)[number]['id']

function TutorialFigure({ chapter, step, lesson }: { chapter: Chapter; step: number; lesson?: ExtraLesson['id'] }) {
  const t = useT()
  return <div className="help-plate" data-step={step} aria-hidden>
    <div className="help-art">
      {lesson && <HelpDiagram lesson={lesson} />}
      {!lesson && chapter === 'canvas' && <>
        <svg className="help-wires" viewBox="0 0 540 410" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M216 137 C261 137 249 178 304 178 M232 304 C283 304 249 222 304 222" />
          {[ [216,137], [232,304], [304,178], [304,222] ].map(([x,y]) =>
            <circle key={y} cx={x} cy={y} r="5" fill="var(--color-sheet)" />)}
        </svg>
        <div className="help-sample help-original" data-index="1">
          <i>1</i>
          <b><ImageIcon />{t('商品图')}</b>
          <img src={helpImages.product} alt="" />
        </div>
        <div className="help-sample help-prompt" data-index="2">
          <i>2</i>
          <b><Sparkles />{t('提示词')}</b>
          <span>{t('模特穿上这件夹克，灰色背景')}</span>
        </div>
        <div className="help-sample help-output" data-index="3">
          <i>3</i>
          <b><ImageIcon />{t('生成结果')}<Play className="help-run" fill="currentColor" /></b>
          <img src={helpImages.studio} alt="" />
        </div>
      </>}
      {!lesson && chapter === 'apps' && <>
        <div className="help-sample help-form">
          <b><Blocks />{t('自定义编辑')}</b>
          <div className="help-input" data-index="1"><i>1</i>
            <img src={helpImages.studio} alt="" />
            <span>{t('原图')}<Check /></span>
          </div>
          <div className="help-settings" data-index="2"><i>2</i>
            <b><SlidersHorizontal />{t('处理要求')}</b>
            <span>{t('山间岩壁，户外大片，保留橙色夹克')}</span>
          </div>
          <strong><Sparkles />{t('开始生成')}</strong>
        </div>
        <ArrowRight className="help-arrow" />
        <div className="help-sample help-result" data-index="3"><i>3</i>
          <img src={helpImages.campaign} alt="" />
        </div>
      </>}
      {!lesson && chapter === 'team' && <>
        <div className="help-sample help-roster" data-index="1">
          <i>1</i>
          <b><UsersRound />{t('团队成员')}</b>
          <div><span>Y</span><span>K</span><span>J</span></div>
        </div>
        <div className="help-sample help-review" data-index="2">
          <i>2</i>
          <b>{t('夹克主图')}<span>{t('待审核')}</span></b>
          <img src={helpImages.campaign} alt="" />
          <div className="help-revisions"><span>V1</span><ChevronRight /><strong>V2</strong></div>
        </div>
        <div className="help-sample help-comment" data-index="3">
          <i>3</i>
          <b><MessageCircle />{t('批注')}</b>
          <span>{t('领口再亮一点，保留面料纹理。')}</span>
        </div>
        <span className="help-pin" />
      </>}
    </div>
  </div>
}

export default function HelpView() {
  const t = useT()
  const { team } = useTeam()
  const [params, setParams] = useSearchParams()
  const enterprise = useAuthStore(s => s.user?.account_type === 'enterprise')
  const visible = chapters.filter(c => enterprise || c.id !== 'team')
  const chapter = visible.find(c => c.id === params.get('topic')) || chapters[0]
  const lesson = !enterprise && params.get('lesson') === 'snapshot' ? undefined : lessonFor(chapter.id, params.get('lesson'))
  const guide = lesson ?? chapter
  const [selection, select] = useState<{ id: string; step: number }>({ id: guide.id, step: 1 })
  const step = selection.id === guide.id ? selection.step : 1
  const setup = !team && (chapter.id === 'team' || lesson?.id === 'snapshot')
  const topics = lessons[chapter.id].filter(item => enterprise || item.id !== 'snapshot')
  const related = lesson?.related ?? chapter.related
  const needsSpace = setup && !related.startsWith('/help')
  const shortcutsOpen = params.has('shortcuts')
  const showShortcuts = (open: boolean) => {
    const next = new URLSearchParams(params)
    if (open) next.set('shortcuts', '1')
    else next.delete('shortcuts')
    setParams(next, { replace: true })
  }
  return <div className="cape">
    <div role="main" className="page help-page">
      <TrailTitle title={t('文档')} sub={t('从一张夹克照片开始，了解常用创作方式。')}>
        <div className="row flex-wrap">
          <Link className="action" to="/help?topic=apps&lesson=viral-video"><Film size={17} />{t('视频复刻指南')}</Link>
          <Link className="action" to="/help/models"><AudioLines size={17} />{t('视频模型实测')}</Link>
          <button className="action" onClick={() => showShortcuts(true)}><Keyboard size={17} />{t('常用快捷键')}</button>
        </div>
      </TrailTitle>
      <div className="native help-body">
        <TrailTabs<Chapter> className="help-nav" label={t('文档')} value={chapter.id}
          items={visible.map(({ id, title, icon: Icon }) => [id, <><Icon size={16} />{t(title)}</>])}
          change={id => {
            select({ id, step: 1 })
            setParams({ topic: id }, { replace: true })
          }}
        />
        {!!topics.length && <nav className="help-lessons" aria-label={t(chapter.title)}>
          {[{ id: '', label: '快速上手' }, ...topics].map(({ id, label }, index) =>
            <Link key={id} aria-current={id === (lesson?.id ?? '') ? 'page' : undefined}
              to={'/help?topic=' + chapter.id + (id ? '&lesson=' + id : '')}
              onClick={() => select({ id: id || chapter.id, step: 1 })}>
              <span aria-hidden>{String(index + 1).padStart(2, '0')}</span>{t(label)}
            </Link>)}
        </nav>}
        <article className="help-guide" aria-labelledby="help-chapter">
          <h2 id="help-chapter">{t(guide.heading)}</h2>
          <TutorialFigure chapter={chapter.id} lesson={lesson?.id} step={step} />
          <ol>
            {guide.steps.map(([name, detail], i) => <li key={name}>
              <button type="button" aria-pressed={step === i + 1} onClick={() => select({ id: guide.id, step: i + 1 })}>
                <span>{i + 1}</span>
                <div><b>{t(name)}</b><p>{t(detail)}</p></div>
              </button>
            </li>)}
          </ol>
          <div className="help-actions">
            <Link className="help-start" to={setup ? '/settings/team' : lesson?.to ?? chapter.to}>
              {t(setup ? '管理邀请' : lesson?.action ?? chapter.action)}<ArrowRight size={16} />
            </Link>
            <Link className="help-link" to={needsSpace ? '/settings/workspace' : related}>
              {t(needsSpace ? '工作空间设置' : lesson?.link ?? chapter.link)}<ArrowUpRight size={15} />
            </Link>
          </div>
        </article>
        <aside className="help-note"><Lightbulb size={17} /><p>{t(guide.note)}</p></aside>
      </div>
      <Dialog open={shortcutsOpen} onOpenChange={showShortcuts}>
        <DialogContent className="max-h-[85dvh] max-w-xl overflow-auto" aria-describedby={undefined}>
          <DialogTitle>{t('常用快捷键')}</DialogTitle>
          <dl className="help-keys">{shortcuts.map(([title, keys]) =>
            <div key={title}><dt>{t(title)}</dt><dd><kbd>{t(keys)}</kbd></dd></div>)}</dl>
        </DialogContent>
      </Dialog>
    </div>
  </div>
}
