import type { ReactNode } from 'react'
import {
  ArrowRight, Check, ChevronRight, CornerDownRight, Download, Frame, Hand, Image, Link2,
  MailPlus, MessageCircle, MousePointer2, Network, Play, Scan, Search, Share2, Sparkles, Type, UserPlus,
} from 'lucide-react'
import { useT } from '@/stores/locale'
import { HELP_REFERENCE_EXAMPLE } from '@/lib/recipeExamplesData'
import type { ExtraLesson } from './helpLessons'
import { helpImages } from './helpImages'

function Card({ index, name, children, mark = true }: {
  index: number; name: string; children: ReactNode; mark?: boolean
}) {
  return <div className={'help-sample guide-card ' + name} data-index={index}>
    {mark && <i>{index}</i>}{children}
  </div>
}

function Wires({ d }: { d: string }) {
  return <svg className="guide-wires" viewBox="0 0 540 410" strokeWidth="2" fill="none" stroke="currentColor" strokeLinejoin="round"><path d={d} /></svg>
}

const source = helpImages.product
const studio = helpImages.studio
const campaign = helpImages.campaign

export function HelpDiagram({ lesson }: { lesson: ExtraLesson['id'] }) {
  const t = useT()
  switch (lesson) {
    case 'viral-video':
    case 'viral-director': {
      const direct = lesson === 'viral-video'
      return <>
        <Wires d="M208 112 H245 V298 H208 M245 205 H334" />
        <Card index={1} name="guide-clip guide-reference">
          <b><Play />{t(direct ? '参考视频' : '分镜跟拍')}</b>
          <img src={direct && HELP_REFERENCE_EXAMPLE ? HELP_REFERENCE_EXAMPLE : studio} alt="" />
        </Card>
        <Card index={2} name="guide-clip guide-change">
          <b><Check />{t(direct ? '商品 / 穿搭' : '商品细节图')}</b>
          <img src={direct ? source : helpImages.detail} alt="" />
        </Card>
        <Card index={3} name="guide-clip guide-render">
          <img src={direct ? studio : campaign} alt="" />
          <strong><Sparkles />{t(direct ? '一键原片复刻' : '一键复刻')}</strong>
        </Card>
      </>
    }
    case 'viral-share': return <>
      <Card index={1} name="guide-clip guide-ready">
        <b><Check />{t('生成进度')}</b><strong>100%</strong>
      </Card>
      <Card index={2} name="guide-clip guide-pair">
        <div><b>{t('参考原片')}</b><b>{t('成片')}</b></div>
        <div><img src={studio} alt="" /><img src={campaign} alt="" /></div>
        <div><Play /><span /></div>
      </Card>
      <Card index={3} name="guide-clip guide-share">
        <b><Download />{t('下载成片 MP4')}</b>
        <strong><Share2 />{t('分享成片')}</strong>
      </Card>
    </>
    case 'navigate': return <>
      <Card index={1} name="guide-tools">
        <MousePointer2 /><Hand /><Frame /><Type /><Image />
      </Card>
      <Card index={2} name="guide-zoom">
        <img src={studio} alt="" /><b><Scan />Shift + 2</b>
      </Card>
      <Card index={3} name="guide-search">
        <b><Search />{t('夹克主图')}<kbd>/</kbd></b>
        <div><img src={campaign} alt="" />{t('夹克主图')}<CornerDownRight /></div>
      </Card>
    </>
    case 'connect': return <>
      <Wires d="M145 138 C145 215 202 195 202 250 M300 288 C402 288 279 128 395 128" />
      <Card index={1} name="guide-input">
        <b><Image />{t('参考图')}</b><img src={source} alt="" />
      </Card>
      <Card index={2} name="guide-op">
        <b><Sparkles />{t('属性')}</b><span>{t('灰色影棚')}</span>
        <strong><Play />{t('运行')}</strong>
      </Card>
      <Card index={3} name="guide-outputs">
        <b>{t('生成结果')}</b>
        <div><img src={studio} alt="" /><img src={campaign} alt="" /><Check /></div>
      </Card>
    </>
    case 'export': return <>
      <Card index={1} name="guide-copy">
        <img src={campaign} alt="" /><b>Alt / Option</b><MousePointer2 fill="currentColor" />
      </Card>
      <Card index={2} name="guide-poster">
        <img src={campaign} alt="" />
        <b>FIELD<br />STUDY</b><span>01 / 03</span><Frame />
      </Card>
      <Card index={3} name="guide-download">
        <Download /><b>PNG</b><b>PSD</b>
      </Card>
    </>
    case 'snapshot': return <>
      <Card index={1} name="guide-link">
        <Link2 /><b>{t('团队工作')}</b><ChevronRight /><span>{t('夹克主图')}</span>
      </Card>
      <Card index={2} name="guide-annotate">
        <img src={campaign} alt="" />
        <b><MessageCircle />{t('领口再亮一点，保留面料纹理。')}</b>
      </Card>
      <Card index={3} name="guide-snapshot">
        <b><Frame />{t('记录画布快照')}</b>
        <div><img src={source} alt="" /><ArrowRight /><img src={campaign} alt="" /></div>
        <strong>V2 <Check /></strong>
      </Card>
    </>
    case 'join':
    case 'manage': {
      const manage = lesson === 'manage'
      return <>
        <Wires d="M157 96 V213 H373 V315" />
        <Card index={1} name="guide-inviter guide-person">
          <em>{manage ? 'M' : 'S'}</em><b>{t(manage ? '企业经理' : '主管')}</b><span>{t(manage ? '切换企业' : '选择团队')}</span>
        </Card>
        <Card index={2} name="guide-grant">
          {manage ? <UserPlus /> : <Link2 />}<b>{t(manage ? '开通账号' : '复制链接')}</b><Check />
        </Card>
        <Card index={3} name="guide-invitee guide-person">
          <em>{manage ? '✓' : 'A'}</em><b>{t(manage ? '全部工作' : '员工')}</b><span>{t(manage ? '查看与批注' : '确认加入')}</span>
        </Card>
      </>
    }
    case 'invite': return <>
      <Wires d="M157 96 V213 H373 V315" />
      <Card index={1} name="guide-inviter guide-person">
        <em>{t('张三').slice(0, 1)}</em><b>{t('张三')}</b><span>{t('编辑者')}</span>
      </Card>
      <Card index={2} name="guide-grant">
        <MailPlus /><b>{t('允许邀请成员')}</b><Check />
      </Card>
      <Card index={3} name="guide-invitee guide-person">
        <em>{t('李四').slice(0, 1)}</em><b>{t('李四')}</b><span>{t('已加入')}</span>
      </Card>
    </>
    case 'reporting': return <>
      <Wires d="M231 88 V123 H115 V172 M231 123 H351 V172 M351 221 V267 H263 V320 M351 267 H439 V320" />
      {(['你', '张三', '李四', '王五', '赵六'] as const).map((name, i) =>
        <Card key={name} name={'guide-person guide-report guide-person-' + i} index={i ? i < 3 ? 2 : 3 : 1} mark={i !== 2 && i !== 4}>
          <em>{i === 0 ? <Network /> : t(name).slice(0, 1)}</em><b>{t(name)}</b>
        </Card>)}
    </>
    case 'assign': return <>
      <Card index={1} name="guide-scope">
        <Network /><b>{t('我的全部下属')}</b><strong>4</strong>
      </Card>
      <Card index={2} name="guide-assignment">
        <b>{t('夹克主图')}</b>
        <div><span>{t('负责人')}</span><b>{t('王五')}</b></div>
        <div><span>{t('审核人')}</span><b>{t('李四')}</b></div>
      </Card>
      <Card index={3} name="guide-progress">
        <img src={studio} alt="" />
        <div><b>{t('王五')} · {t('生成中')}</b><span>2 / 4</span><div /></div>
      </Card>
    </>
    case 'review': return <>
      <Card index={1} name="guide-pin">
        <img src={studio} alt="" /><MessageCircle />
      </Card>
      <Card index={2} name="guide-approval">
        <b>{t('逐图审核')}</b>
        <div><span>#01</span><strong><Check />{t('已通过')}</strong></div>
        <div><span>#02</span><span>{t('需修改')}</span></div>
      </Card>
      <Card index={3} name="guide-redo">
        <b>{t('从通知回到原图')}</b>
        <div><MessageCircle /><ArrowRight /><img src={studio} alt="" /></div>
      </Card>
    </>
  }
}
