import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getFlowRun, type FlowRun } from '@/api/flows'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { publicStatusText } from '@/lib/brand'
import { imageSrc } from '@/lib/imageUrl'
import { detailPasses, detailRound, frameValue, marketStepText } from '@/lib/marketSession'
import { useT } from '@/stores/locale'
import { useAuthStore } from '@/stores/auth'
import { workspaceRequest } from '@/stores/workspacePrefs'

export function DetailProgress({ run, fallback }: { run?: FlowRun; fallback: string }) {
  const t = useT()
  const round = run && detailRound(run)
  if (!round) return <>{t(publicStatusText(fallback))}</>
  const ref = detailPasses[round.index - 1].ref
  const item = run?.items[0]
  const progress = item?.active_steps?.find(step => step.ref === ref) ?? item?.progress
  return <span data-i18n-skip>{round.index} / {detailPasses.length} · {t(round.name)}
    {progress?.ref === ref && progress.text && ' · ' + t(publicStatusText(progress.text))}
  </span>
}

// Render model output as plain text. Only the structural labels are styled.
function PassText({ run, text, final }: { run: FlowRun; text: string; final: boolean }) {
  const blocks = final ? text.split(/\n(?=【第\s*\d+\s*屏)/) : text.split(/\n\s*\n/)
  return <>{blocks.map((block, i) => {
    const match = final && /^【第\s*(\d+)\s*屏/.exec(block)
    const image = match && frameValue(run, 'screen' + match[1])?.url
    return <div className="flex items-start gap-4 border-t border-line py-4 first:border-0 first:pt-0" key={i}>
      <div className="min-w-0 flex-1">
        {block.trim().split('\n').map((line, j) => {
          const title = final && /^【第.+】$/.test(line.trim())
          const parts = line.split(final ? /^(文案层[：:]|字体层[：:]|场景层[：:]|内容层[：:])/ : /(\*\*[^*]+\*\*)/g)
          return <div key={j} className={title ? 'mb-2 text-base font-bold' : undefined}>
            {parts.map((part, k) => k % 2 ? <strong key={k}>{final ? part : part.slice(2, -2)}</strong> : part)}
          </div>
        })}
      </div>
      {image && <img src={imageSrc(image, 480)} loading="lazy" alt="" className="w-1/4 max-w-40 rounded-lg" />}
    </div>
  })}</>
}

type ConfirmedScreen = { copy: string; visual: string }

export function DetailStrategy({ run }: { run?: FlowRun }) {
  if (run?.meta?.workflow !== 'product_detail') return null
  const parent = run.meta.confirmedFrom || run.meta.reviewId
  const approved = run.meta.input?.confirmed
  if (typeof parent === 'string' && /^[a-zA-Z0-9_-]+$/.test(parent) && parent !== run.id &&
    Array.isArray(approved) && approved.length && approved.every(s => typeof s?.copy === 'string' && typeof s?.visual === 'string')) {
    return <StrategyDialog key={run.id} run={run} parent={parent} approved={approved} />
  }
  if (!marketStepText(run, 'research') && !marketStepText(run, 'direction')) return null
  return <StrategyDialog key={run.id} run={run} />
}

function StrategyDialog({ run, parent, approved }: { run: FlowRun; parent?: string; approved?: ConfirmedScreen[] }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState(approved ? 2 : 0)
  const user = useAuthStore(s => s.user?.id)
  const workspace = workspaceRequest()?.headers['X-Workspace-ID']
  // A confirmed render is a separate run. Only load the original decisions
  // on demand, and always show the edited screens from this render.
  const review = useQuery({
    queryKey: ['market-detail-review', user, workspace, parent],
    enabled: open && !!parent, retry: false, staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const value = await getFlowRun(parent!, signal)
      if (value.id !== parent || value.app_id !== run.app_id || value.meta?.stage !== 'review') throw new Error('加载失败')
      return value
    },
  })
  const passes = detailPasses.map(({ ref, name }) => ({
    ref, name: ref === 'plan' && approved ? '已确认分镜' : name,
    text: marketStepText(parent && review.data || run, ref),
  }))
  const available = (i: number) => !!passes[i].text || (i === 2 && !!approved)
  const index = available(selected) ? selected : passes.findIndex((_, i) => available(i))
  return <>
    <button type="button" className="mk-secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {t('设计依据与分镜')}
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex max-h-[86dvh] max-w-3xl flex-col gap-4 p-5">
        <DialogHeader className="pr-6">
          <DialogTitle>{t('设计依据与分镜')}</DialogTitle>
          <DialogDescription>{t('根据商品图和填写内容生成。受众和设计偏好是推测，请核对商品信息。')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('三轮视觉策划')}>
          {passes.map(({ ref, name }, i) => <button type="button" key={ref} aria-pressed={index === i}
            className="rounded-lg border border-line px-3 py-2 text-xs font-medium aria-pressed:border-mark aria-pressed:bg-panel aria-pressed:font-bold disabled:opacity-40"
            disabled={!available(i)} onClick={() => setSelected(i)}>
            <span className="mr-2 text-mute">0{i + 1}</span>{t(name)}
          </button>)}
        </div>
        {parent && review.isLoading && <span className="text-xs text-mute" role="status">{t('正在加载…')}</span>}
        {parent && review.isError && <button type="button" className="text-left text-xs text-mute" onClick={() => void review.refetch()}>
          {t('原策划记录暂时无法读取，仍可查看已确认的分镜。')} <u>{t('重试')}</u>
        </button>}
        <section key={passes[index].ref} aria-label={t(passes[index].name)} tabIndex={0}
          className="min-h-0 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words border-t border-line pt-4 text-sm leading-7" data-i18n-skip>
          {approved && index === 2 ? approved.map((screen, i) => {
            const image = frameValue(run, 'screen' + (i + 1))?.url
            return <div key={i} className="flex items-start gap-4 border-t border-line py-4 first:border-0 first:pt-0">
              <div className="min-w-0 flex-1">
                <strong>{String(i + 1).padStart(2, '0')} · {screen.copy}</strong>
                <p>{screen.visual}</p>
              </div>
              {image && <img src={imageSrc(image, 480)} loading="lazy" alt="" className="w-1/4 max-w-40 rounded-lg" />}
            </div>
          }) : <PassText run={run} text={publicStatusText(passes[index].text)} final={passes[index].ref === 'plan'} />}
        </section>
      </DialogContent>
    </Dialog>
  </>
}
