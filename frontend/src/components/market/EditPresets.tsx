import { useState } from 'react'
import { Check, ChevronRight, Expand, PencilLine } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { Fields, MarketFormSpec } from '@/lib/marketKit'
import './editPresets.css'

type Props = {
  spec: MarketFormSpec
  apply?: (patch: Fields) => void
  selectedKey?: string
  previewOnly?: boolean
}

function art(id: string, kind: string, small = true) {
  return '/market/presets/' + id + '-' + kind + (small ? '-sm' : '') + '.webp'
}

export function EditPresets({ spec, apply, selectedKey, previewOnly }: Props) {
  const [zoom, setZoom] = useState('')
  const [picture, setPicture] = useState('example')
  const items = spec.presetArt || {}
  const active = items[zoom]
  const select = (key: string) => {
    const { title, values } = items[key]
    const instruction = spec.editPresets?.[title]
    apply?.(instruction
      ? { editPreset: key, prompt: instruction, action: 'custom', singlePromptMode: 'unified', singleBatchUseRefs: false, ...values }
      : values ?? {})
    setZoom('')
  }
  const expand = (id: string, kind: string) => {
    setPicture(kind)
    setZoom(id)
  }
  return <>
    <div className="mk-presets">
      {selectedKey && <button className="mk-preset mk-preset-custom" type="button" aria-pressed={selectedKey === 'custom'}
        onClick={() => apply?.({ editPreset: 'custom', singleBatchUseRefs: false })}>
        <PencilLine size={16} />自定义编辑{selectedKey === 'custom' ? <Check size={15} /> : <ChevronRight size={15} />}
      </button>}
      {Object.entries(items).map(([key, { title }]) => {
        const selected = key === selectedKey
        if (previewOnly) return ['cover', 'example'].map((kind, index) =>
          <button className="mk-preset" key={kind} type="button" onClick={() => expand(key, kind)}>
            <img src={art(key, kind)} alt="" />{title} · 示例 {index + 1}
          </button>)
        return <div key={key} className="mk-preset-card">
          <button className="mk-preset" type="button" aria-pressed={selected} onClick={() => select(key)}>
            <img src={art(key, 'cover')} alt="" />
            <span>{title}{selected && <Check size={14} />}</span>
          </button>
          <button className="mk-preset-zoom" type="button" aria-label={'查看' + title + '示例'} onClick={() => expand(key, 'example')}>
            <Expand size={14} />
          </button>
        </div>
      })}
    </div>
    <Dialog open={!!active} onOpenChange={open => { if (!open) setZoom('') }}>
      {active && <DialogContent className="max-w-[min(92vw,980px)]">
        <DialogTitle>{active.title}</DialogTitle>
        <DialogDescription>{zoom === 'outfit' ? '左侧为服装参考。请另传试穿人物照片，右侧为上身效果示意。' : '左侧为原图，右侧为 AI 编辑效果示意。'}</DialogDescription>
        <img className="max-h-[62dvh] w-full rounded-lg object-contain" src={art(zoom, picture, false)} alt={active.title + '对照图'} />
        <div className="mi-strip">
          {['cover', 'example'].map((kind, i) => <button type="button" key={kind} aria-pressed={picture === kind} onClick={() => setPicture(kind)}>
            <img src={art(zoom, kind)} alt={'示例 ' + (i + 1)} />
          </button>)}
          {apply && <button className="mk-primary ml-auto" type="button" onClick={() => select(zoom)}>使用此预设</button>}
        </div>
      </DialogContent>}
    </Dialog>
  </>
}
