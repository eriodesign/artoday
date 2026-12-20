import { imageSrc } from '@/lib/imageUrl'
import { useState, type ReactNode } from 'react'
import { ArrowLeftRight, GitCompare, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore } from '@/stores/studio'
import { estimateTool } from '@/lib/cost'
import { imageCaps } from '@/lib/modelCaps'
import { findModel, formatCost } from '@/lib/models'
import type { ImageElement } from '@/types/board'
import { RatioCards } from '@/components/ui/RatioPicker'
import { PropertyChoice } from '@/components/ui/PropertyChoice'
import { adjustmentRatioGrid } from '@/schemas/ratio'
import { ModelPicker } from './ModelPicker'

function close() {
  useStudioUi.setState({ adjustId: null, compareId: null })
}

function ImageSheet({
  title,
  image,
  stage,
  children,
}: {
  title: string
  image: ImageElement
  stage: ReactNode
  children: ReactNode
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="max-h-[94dvh] max-w-[1320px] gap-0 overflow-auto p-0">
        <div className="grid min-w-0 md:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-w-0 flex-col items-center justify-center gap-5 bg-canvas p-5">{stage}</div>
          <div className="min-w-0 p-6">
            <DialogTitle className="pr-7">{title}</DialogTitle>
            <DialogDescription className="my-4 truncate">{image.name || image.label}</DialogDescription>
            <div className="cape image-sheet-form">
              <div className="col">{children}</div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function AdjustImage({ image, original }: { image: ImageElement; original?: ImageElement }) {
  const models = useEngineStore((s) => s.models)
  const defaultModel = useStudioStore((s) => s.prefs.imageModels[0])
  const [selected, setSelected] = useState<string[]>([])
  const [text, setText] = useState('')
  const [ratio, setRatio] = useState('')
  const [resolution, setResolution] = useState('2K')
  const model = selected[0] || defaultModel || undefined
  const caps = imageCaps(findModel(models, model) ?? models.find((m) => m.modality === 'image' && m.isDefault))
  const resolutions = caps.resolutions.filter((r) => r !== '8K')
  const args = {
    image: image.id,
    mode: 'edit',
    model,
    instruction: text.trim(),
    aspect_ratio: caps.aspects.includes(ratio) ? ratio : undefined,
    resolution: resolutions.find((r) => r === resolution) ?? resolutions[0],
  }
  const submit = () => {
    if (!args.instruction || !useBoardStore.getState().get(image.id)) return
    close()
    void useStudioStore.getState().runTool('edit_image', args, {
      anchorId: image.id,
      summary: '修改 @' + image.label + '　' + args.instruction,
    })
  }

  return (
    <ImageSheet
      title="单图调整"
      image={image}
      stage={
        <>
          <img className="max-h-[56dvh] max-w-full rounded-lg object-contain" src={imageSrc(image.url, 800)} alt="参考图" />
          {original && (
            <Button type="button" variant="outline" className="h-8 gap-1.5 text-[12px]"
              onClick={() => useStudioUi.setState({ adjustId: null, compareId: image.id })}>
              <GitCompare aria-hidden />版本比较
            </Button>
          )}
        </>
      }
    >
      <label className="field">
        调整要求
        <textarea
          autoFocus
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="例如，保留鞋子的配色与轮廓，把背景换成浅色山石"
        />
      </label>
      <div className="field">
        图像模型
        <div className="native">
          <ModelPicker
            modalities={['image']}
            value={selected}
            onChange={setSelected}
            align="start"
            autoLabel="默认模型"
          />
        </div>
      </div>
      <div className="native prop-field">
        画面比例
        <RatioCards label="画面比例" display={adjustmentRatioGrid}
          value={args.aspect_ratio ?? ''} options={[{ value: '', label: '沿用原图' }, ...caps.aspects]} onChange={setRatio} />
      </div>
      <div className="native prop-field">
        分辨率
        <PropertyChoice label="分辨率" display={{ widget: 'segmented' }} value={args.resolution}
          options={resolutions.map(value => ({ value, label: value }))} change={setResolution} />
      </div>
      <small>新版本会添加到画布，原图保留。</small>
      <div className="between">
        预计消耗 <b>{formatCost(estimateTool('edit_image', args).usd)}</b>
      </div>
      <button className="action primary wide" disabled={!args.instruction} onClick={submit}>
        <Sparkles size={15} />
        生成新版本
      </button>
    </ImageSheet>
  )
}

export function CompareImages({
  image,
  original,
  slider,
}: {
  image: ImageElement
  original: ImageElement
  slider: ReactNode
}) {
  const [reverse, setReverse] = useState(false)
  const [split, setSplit] = useState(false)
  const choose = (id: string) => {
    const state = useBoardStore.getState()
    state.setSelection([id])
    state.focus([id])
    close()
  }
  const meta = image.meta
  return (
    <ImageSheet
      title="版本比较"
      image={image}
      stage={
        <>
          {split ? (
            <div className="w-full overflow-hidden">{slider}</div>
          ) : (
            <div className="grid w-full grid-cols-2 gap-3">
              {(reverse ? [image, original] : [original, image]).map((item) => (
                <figure key={item.id} className="flex min-w-0 flex-col gap-3 text-sm">
                  <figcaption>{item.id === original.id ? '版本 01 · 参考图' : '版本 02 · 新版本'}</figcaption>
                  <img
                    className="h-[min(46dvh,36vw)] w-full rounded-lg bg-sheet object-contain"
                    src={imageSrc(item.url, 800)}
                    alt={item.label}
                  />
                </figure>
              ))}
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-4 text-sm">
            <button onClick={() => useStudioUi.setState({ compareId: null, adjustId: image.id })}>继续调整</button>
            {!split && (
              <button className="flex items-center gap-1" onClick={() => setReverse(!reverse)}>
                <ArrowLeftRight size={15} />
                交换位置
              </button>
            )}
            <button onClick={() => setSplit(!split)}>{split ? '并排查看' : '滑动对比'}</button>
          </div>
        </>
      }
    >
      <b>版本 02</b>
      <p className="max-h-44 overflow-auto whitespace-pre-wrap break-words">
        {meta?.userPrompt || meta?.prompt || image.label}
      </p>
      {meta?.resolution && (
        <div className="between">
          分辨率 <b>{meta.resolution}</b>
        </div>
      )}
      {meta?.costUsd != null && (
        <div className="between">
          生成消耗 <b>{formatCost(meta.costUsd)}</b>
        </div>
      )}
      <button className="action wide" onClick={() => choose(original.id)}>
        沿用版本 01
      </button>
      <small>选中对应图片并返回画布，两个版本均保留。</small>
      <button className="action primary wide" onClick={() => choose(image.id)}>
        采用版本 02
      </button>
    </ImageSheet>
  )
}
