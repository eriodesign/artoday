import { openVideoStudio } from '@/lib/videoGraph'
import { useT } from '@/stores/locale'
import { RatioCards, RatioPicker } from '@/components/ui/RatioPicker'
import { DisplayImage } from '@/components/ui/display-image'
import { imageSrc } from '@/lib/imageUrl'
import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { PromptLibrary } from '@/components/PromptLibrary'
import { SkillPicker } from '@/components/skills/SkillPicker'
import {
  ArrowUp, AtSign, BookOpen, Check, ChevronsUpDown, CornerDownLeft, Crosshair, Film, Folder, Image as ImageIcon, Plus,
  Settings2, Shield, ShieldCheck, Sparkles, Square, Trash2, Type, Upload, User, Volume2, VolumeX, X,
} from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { PickerCard, PickerDialog } from '@/components/ui/picker'
import { SearchInput } from '@/components/ui/search-field'
import { AssetPicker } from '@/components/library/AssetPicker'
import { sameItems, useBoardStore, useBoardValue } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { useStudioUi } from '@/stores/studioUi'
import {
  contextElementIds, draftRefIds, estimateCost, useStudioStore, type RefRole, type StudioMode,
} from '@/stores/studio'
import { addFilesToBoard, placeImported } from '@/lib/boardUpload'
import { fileMediaKind, normalizeMediaUrl } from '@/lib/media'
import { findModel, formatCost } from '@/lib/models'
import { VIDEO_ASPECTS, VIDEO_DURATIONS, fitOption, sharedImageCaps, videoCaps } from '@/lib/modelCaps'
import { VIDEO_CAMERAS, VIDEO_MOTIONS } from '@/lib/opNodes'
import { cn } from '@/lib/utils'
import type { BoardElement } from '@/types/board'
import { ModelPicker } from './ModelPicker'
import { RefEditor, type MentionState, type RefEditorHandle } from './RefEditor'
import { studioActions } from '@/lib/studioActions'
import { isUsableTalent, useTalentStore } from '@/stores/talents'
import { useSkillsStore } from '@/stores/skills'
import type { Talent } from '@/api/talents'

const MODES: Array<{ value: StudioMode; label: string; title: string }> = [
  { value: 'agent', label: '智能体', title: '自动规划、多步运行，适合整套设计' },
  { value: 'image', label: '图像', title: '直接生成 / 编辑图像，可多模型对比' },
  { value: 'video', label: '视频', title: '文生视频、图生视频、首尾帧' },
  { value: 'text', label: '文本', title: '文案、脚本、提示词' },
]

const PLACEHOLDER: Record<StudioMode, string> = {
  agent: '描述需求，输入 @ 引用素材，输入 / 调用 Skill',
  image: '描述画面；输入 @ 引用画布素材，输入 / 调用 Skill 规范',
  video: '描述镜头与运动；@ 引用图片可设为首帧 / 尾帧，/ 调用 Skill',
  text: '写文案、脚本或提示词，可 @ 图片参考或 / 调用 Skill',
}


const ROLE_LABEL: Record<Exclude<RefRole, ''>, string> = {
  first_frame: '首帧',
  last_frame: '尾帧',
  mark: '标注图',
  style: '风格参考（只借鉴风格）',
  character: '人物（保持长相一致）',
  product: '商品 / 物体（原样还原）',
  scene: '场景（用这个环境）',
}

const ELEMENT_MIME = 'application/x-creator-element'

function Seg<T extends string | number>({ options, value, onChange, render }: {
  options: T[]
  value: T
  onChange: (v: T) => void
  render?: (v: T) => ReactNode
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={String(o)}
          type="button"
          onClick={() => onChange(o)}
          className={cn(
            'min-w-[44px] rounded-sm border px-2 py-1 text-xs transition-colors',
            o === value ? 'border-mark bg-panel font-[650] text-mark' : 'border-line hover:border-mark/60',
          )}
        >
          {render ? render(o) : String(o)}
        </button>
      ))}
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-[620] text-editor-text">{label}</div>
      {children}
    </div>
  )
}

function ParamsPopover({ mode }: { mode: StudioMode }) {
  const prefs = useStudioStore((s) => s.prefs)
  const setPrefs = useStudioStore((s) => s.setPrefs)
  const controlMode = useStudioStore((s) => s.controlMode)
  const setControlMode = useStudioStore((s) => s.setControlMode)
  const models = useEngineStore((s) => s.models)
  // Derive ratios and resolutions from the selected model or the default in automatic mode.
  const icaps = sharedImageCaps(prefs.imageModels.length
    ? prefs.imageModels.map((c) => findModel(models, c))
    : [models.find((m) => m.modality === 'image' && m.isDefault)])
  const vcaps = videoCaps(findModel(models, prefs.videoModels[0]) ?? models.find((m) => m.modality === 'video' && m.isDefault))
  const capKey = `${icaps.aspects.join()}|${icaps.resolutions.join()}|${vcaps.resolutions.join()}`
  useEffect(() => {
    const patch: Partial<typeof prefs> = {}
    if (!icaps.aspects.includes(prefs.aspectRatio)) patch.aspectRatio = fitOption(prefs.aspectRatio, icaps.aspects)
    if (!icaps.resolutions.includes(prefs.resolution)) patch.resolution = fitOption(prefs.resolution, icaps.resolutions, 'last')
    if (!vcaps.resolutions.includes(prefs.videoResolution)) patch.videoResolution = fitOption(prefs.videoResolution, vcaps.resolutions, 'last') as typeof prefs.videoResolution
    if (Object.keys(patch).length) setPrefs(patch)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capKey])
  const cameraLabel = VIDEO_CAMERAS.find((c) => c.value === prefs.videoCamera)?.label

  let summary = ''
  if (mode === 'image') summary = `${prefs.aspectRatio} · ${prefs.resolution}${prefs.count > 1 ? ` · ×${prefs.count}` : ''}`
  else if (mode === 'video') summary = `${prefs.videoAspect} · ${prefs.duration}s · ${prefs.videoResolution}${prefs.videoCamera !== 'auto' && cameraLabel ? ` · ${cameraLabel}` : ''}`
  else if (mode === 'agent') summary = controlMode === 'confirm' ? '运行前确认参数' : '自动运行'
  else summary = '文本模型'

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" title={`生成参数 · ${summary}`} aria-label="生成参数" className={TOOL_ICON} data-testid="params-trigger">
          {mode === 'agent' && controlMode === 'confirm' ? <ShieldCheck className="text-mark" /> : <Settings2 />}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="max-h-[var(--radix-popover-content-available-height)] w-[328px] space-y-3.5 overflow-y-auto p-3.5">
        {mode === 'image' && (
          <Field label="图像模型（可多选对比）">
            <ModelPicker modalities={['image']} multiple value={prefs.imageModels} onChange={(c) => setPrefs({ imageModels: c })} autoHint="由引擎选择默认图像模型" className="w-full max-w-none justify-between border border-line" />
          </Field>
        )}
        {mode === 'video' && (
          <Field label="视频模型（最多 3 个对比）">
            <ModelPicker modalities={['video']} multiple maxSelect={3} value={prefs.videoModels} onChange={(c) => setPrefs({ videoModels: c })} autoHint="由引擎选择默认视频模型" className="w-full max-w-none justify-between border border-line" />
          </Field>
        )}
        {(mode === 'image' || mode === 'video') && (
          <button
            type="button"
            onClick={() => setPrefs({ enhancePrompt: !prefs.enhancePrompt })}
            className={cn('flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs', prefs.enhancePrompt ? 'border-mark bg-panel text-mark' : 'border-line text-mute hover:text-editor-text')}
          >
            <Sparkles className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">发送前扩写提示词<span className="block text-[11px] text-mute">用大模型把描述扩写成专业提示词</span></span>
            {prefs.enhancePrompt && <Check className="size-3.5" />}
          </button>
        )}
        {(mode === 'image' || mode === 'agent') && (
          <>
            <Field label={mode === 'agent' ? '默认图像比例' : `画面比例 · ${icaps.aspects.length} 种`}>
              <RatioCards label="画面比例" options={icaps.aspects} value={prefs.aspectRatio} onChange={(v) => setPrefs({ aspectRatio: v })} />
            </Field>
            {mode === 'image' && (
              <>
                <div className="grid grid-cols-[1fr_auto] gap-3">
                  <Field label="清晰度">
                    <Seg options={icaps.resolutions} value={prefs.resolution} onChange={(v) => setPrefs({ resolution: v })} />
                  </Field>
                  <Field label="每个模型张数">
                    <Seg options={[1, 2, 3, 4]} value={prefs.count} onChange={(v) => setPrefs({ count: v })} />
                  </Field>
                </div>
                <div className="text-[11px] leading-relaxed text-mute">
                  最多 {icaps.maxRefs} 张参考图{icaps.text ? ' · 画面文字可逐字渲染' : ''}。点输入框里的 @ 引用可设为人物 / 商品 / 场景 / 风格。
                </div>
              </>
            )}
          </>
        )}
        {mode === 'video' && (
          <>
            <Field label="画面比例（有首帧时跟随首帧）">
              <RatioCards label="画面比例" options={VIDEO_ASPECTS} value={prefs.videoAspect} onChange={(v) => setPrefs({ videoAspect: v })} />
            </Field>
            <Field label="运镜">
              <Seg options={VIDEO_CAMERAS.map((c) => c.value)} value={prefs.videoCamera} onChange={(v) => setPrefs({ videoCamera: v })} render={(v) => VIDEO_CAMERAS.find((c) => c.value === v)?.label ?? v} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="动作幅度">
                <Seg options={VIDEO_MOTIONS.map((c) => c.value)} value={prefs.videoMotion} onChange={(v) => setPrefs({ videoMotion: v })} render={(v) => VIDEO_MOTIONS.find((c) => c.value === v)?.label ?? v} />
              </Field>
              <Field label="时长">
                <select
                  value={prefs.duration}
                  onChange={(e) => setPrefs({ duration: Number(e.target.value) })}
                  className="h-[30px] w-full rounded-md border border-line bg-sheet px-2 text-xs"
                >
                  {VIDEO_DURATIONS.map((d) => <option key={d} value={d}>{d} 秒</option>)}
                </select>
              </Field>
            </div>
            <div className="grid grid-cols-[1fr_auto] items-end gap-3">
              <Field label="分辨率">
                <Seg options={vcaps.resolutions} value={prefs.videoResolution} onChange={(v) => setPrefs({ videoResolution: v as typeof prefs.videoResolution })} />
              </Field>
              <button
                type="button"
                onClick={() => setPrefs({ generateAudio: !prefs.generateAudio })}
                className={cn('flex h-[30px] items-center gap-1 rounded-md border px-2 text-xs', prefs.generateAudio ? 'border-mark bg-panel text-mark' : 'border-line text-mute')}
              >
                {prefs.generateAudio ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
                {prefs.generateAudio ? '有声' : '静音'}
              </button>
            </div>
            <div className="text-[11px] leading-relaxed text-mute">实际可用的时长与分辨率以模型为准，超出范围会自动就近取值。</div>
          </>
        )}
        {mode === 'agent' && (
          <>
            <Field label="智能体模型（负责规划与调用工具）">
              <ModelPicker
                modalities={['text']}
                filter={(m) => m.tools}
                value={prefs.agentModel ? [prefs.agentModel] : []}
                onChange={(c) => setPrefs({ agentModel: c[0] ?? '' })}
                autoHint="使用推荐的规划模型"
                className="w-full max-w-none justify-between border border-line"
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="图像模型">
                <ModelPicker modalities={['image']} value={prefs.imageModels.slice(0, 1)} onChange={(c) => setPrefs({ imageModels: c })} className="w-full max-w-none justify-between border border-line" />
              </Field>
              <Field label="视频模型">
                <ModelPicker modalities={['video']} value={prefs.videoModels.slice(0, 1)} onChange={(c) => setPrefs({ videoModels: c })} className="w-full max-w-none justify-between border border-line" />
              </Field>
            </div>
            <Field label="运行方式">
              <Seg
                options={['confirm', 'auto'] as Array<'auto' | 'confirm'>}
                value={controlMode}
                onChange={setControlMode}
                render={(v) => (v === 'auto' ? '自动运行' : '运行前确认参数和积分')}
              />
            </Field>
          </>
        )}
        {mode === 'text' && (
          <Field label="文本模型">
            <ModelPicker
              modalities={['text', 'vision']}
              value={prefs.textModel ? [prefs.textModel] : []}
              onChange={(c) => setPrefs({ textModel: c[0] ?? '' })}
              className="w-full max-w-none justify-between border border-line"
            />
          </Field>
        )}
      </PopoverContent>
    </Popover>
  )
}

type Referable = Extract<BoardElement, { kind: 'image' | 'video' | 'text' }>

function isReferable(el: BoardElement | undefined): el is Referable {
  return !!el && (el.kind === 'image' || el.kind === 'video' || el.kind === 'text') && !!el.label
}

/** Borderless 25 px composer button with a panel-colored hover state. */
const TOOL = 'inline-flex h-[25px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-0.5 text-xs font-[650] text-editor-text transition-colors hover:bg-panel hover:text-mark [&_svg]:size-[15px] [&_svg]:shrink-0'
const TOOL_ICON = 'grid size-[25px] shrink-0 place-items-center rounded-md text-mute transition-colors hover:bg-panel hover:text-editor-text [&_svg]:size-[15px]'

function Thumb({ el, size = 24 }: { el: Referable; size?: number }) {
  const src = el.kind === 'image' ? el.url : el.kind === 'video' ? el.posterUrl : undefined
  if (src) return <img src={imageSrc(src, 128)} alt="" className="shrink-0 rounded-[2px] object-cover" style={{ width: size, height: size }} />
  return (
    <span className="flex shrink-0 items-center justify-center rounded-[2px] bg-panel" style={{ width: size, height: size }}>
      {el.kind === 'video' ? <Film className="size-3" /> : <Type className="size-3" />}
    </span>
  )
}

function roleOptionsFor(el: Referable, mode: StudioMode): RefRole[] {
  if (el.kind !== 'image') return []
  return mode === 'video'
    ? ['', 'first_frame', 'last_frame']
    : ['', 'character', 'product', 'scene', 'style', 'mark', 'first_frame', 'last_frame']
}

/** Send selected assets as references even without inline mentions. Users can insert or remove them. */
function SelectionChip({ el, onInsert }: { el: Referable; onInsert: () => void }) {
  return (
    <span className="inline-flex max-w-full items-center gap-[5px] rounded-sm border border-dashed border-line py-0.5 pl-0.5 pr-1 text-[11px] font-[620] text-mute" title="画布上选中的素材会作为参考一起发送">
      <Thumb el={el} size={18} />
      <span className="truncate">@ {el.label}</span>
      <button type="button" onClick={onInsert} className="grid size-4 place-items-center rounded-xs hover:bg-panel hover:text-editor-text" title="插入到文字中" aria-label="插入到文字中">
        <CornerDownLeft className="size-3" />
      </button>
      <button
        type="button"
        onClick={() => {
          const st = useBoardStore.getState()
          st.setSelection(st.selectedIds.filter((x) => x !== el.id))
        }}
        className="grid size-4 place-items-center rounded-xs hover:bg-panel hover:text-editor-text"
        aria-label="取消选中"
      >
        <X className="size-3" />
      </button>
    </span>
  )
}

/** Click a reference chip to change its role, locate it or remove it. */
function ChipMenu({ el, anchor, onClose }: { el: Referable; anchor: DOMRect; onClose: () => void }) {
  const mode = useStudioStore((s) => s.mode)
  const role = useStudioStore((s) => s.roles[el.id] ?? '')
  const setRole = useStudioStore((s) => s.setRole)
  const unpin = useStudioStore((s) => s.unpin)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [onClose])
  const roles = roleOptionsFor(el, mode)
  const item = 'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-panel'
  return (
    <div
      ref={ref}
      className="fixed z-90 w-[208px] rounded-lg border border-line bg-sheet p-1 text-xs shadow-[0_12px_32px_-14px_rgb(16_20_12/0.28)]"
      style={{ left: Math.min(anchor.left, window.innerWidth - 216), bottom: window.innerHeight - anchor.top + 6 }}
    >
      <div className="flex items-center gap-2 px-2 py-1.5">
        <Thumb el={el} size={32} />
        <div className="min-w-0">
          <div className="font-[650]">@{el.label}</div>
          <div className="truncate text-[11px] text-mute">{el.kind === 'image' ? '图片' : el.kind === 'video' ? '视频' : '文本'}</div>
        </div>
      </div>
      {roles.length > 0 && (
        <>
          <div className="px-2 pb-1 pt-1.5 text-[11px] font-[650] text-mute">作为</div>
          {roles.map((r) => (
            <button key={r || 'ref'} type="button" onClick={() => { setRole(el.id, r); onClose() }} className={cn(item, 'justify-between')}>
              {r ? ROLE_LABEL[r as Exclude<RefRole, ''>] : '参考图'}
              {role === r && <Check className="size-3.5 text-mark" />}
            </button>
          ))}
          <div className="my-1 h-px bg-line" />
        </>
      )}
      <button type="button" onClick={() => { useBoardStore.getState().setSelection([el.id]); useBoardStore.getState().focus([el.id]); onClose() }} className={item}>
        <Crosshair className="size-3.5" /> 在画布中定位
      </button>
      <button type="button" onClick={() => { unpin(el.id); onClose() }} className={cn(item, 'text-hot hover:bg-hot/10')}>
        <Trash2 className="size-3.5" /> 移除引用
      </button>
    </div>
  )
}

/** Image controls cover ratio, resolution and count. Video controls add duration and camera motion. */
function ModeField({ label, value, options, onChange }: {
  label: string
  value: string | number
  options: Array<{ value: string | number; label: string }>
  onChange: (v: string) => void
}) {
  return (
    <label className="relative inline-flex items-center gap-1 rounded-sm border border-field-line bg-field py-0.5 pl-1.5 pr-1 text-[11px] text-mute">
      {label}
      <select value={String(value)} onChange={(e) => onChange(e.target.value)} className="max-w-[92px] cursor-pointer border-0 bg-transparent pr-3.5 font-[650] text-editor-text">
        {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
      </select>
      <ChevronsUpDown className="pointer-events-none absolute right-1 size-3 text-mute" aria-hidden />
    </label>
  )
}

function ModeFields({ mode }: { mode: StudioMode }) {
  const t = useT()
  const prefs = useStudioStore((s) => s.prefs)
  const setPrefs = useStudioStore((s) => s.setPrefs)
  const models = useEngineStore((s) => s.models)
  if (mode !== 'image' && mode !== 'video') return null
  if (mode === 'image') {
    const icaps = sharedImageCaps(prefs.imageModels.length
      ? prefs.imageModels.map((c) => findModel(models, c))
      : [models.find((m) => m.modality === 'image' && m.isDefault)])
    return (
      <div className="mt-[5px] flex flex-wrap gap-1.5">
        <RatioPicker showLabel label="比例" className="h-6 gap-1 rounded-sm border-field-line px-1.5 text-[11px]" value={prefs.aspectRatio} options={icaps.aspects} onChange={(v) => setPrefs({ aspectRatio: v })} />
        <ModeField label="清晰度" value={prefs.resolution} options={icaps.resolutions.map((r) => ({ value: r, label: r }))} onChange={(v) => setPrefs({ resolution: v as typeof prefs.resolution })} />
        <ModeField label="张数" value={prefs.count} options={[1, 2, 3, 4].map((n) => ({ value: n, label: `${n} 张` }))} onChange={(v) => setPrefs({ count: Number(v) })} />
      </div>
    )
  }
  const vcaps = videoCaps(findModel(models, prefs.videoModels[0]) ?? models.find((m) => m.modality === 'video' && m.isDefault))
  return (
    <div className="mt-[5px] flex flex-wrap gap-1.5">
      <RatioPicker showLabel label="比例" className="h-6 gap-1 rounded-sm border-field-line px-1.5 text-[11px]" value={prefs.videoAspect} options={VIDEO_ASPECTS} onChange={(v) => setPrefs({ videoAspect: v })} />
      <ModeField label="时长" value={prefs.duration} options={VIDEO_DURATIONS.map((d) => ({ value: d, label: `${d} 秒` }))} onChange={(v) => setPrefs({ duration: Number(v) })} />
      <ModeField label="分辨率" value={prefs.videoResolution} options={vcaps.resolutions.map((r) => ({ value: r, label: r }))} onChange={(v) => setPrefs({ videoResolution: v as typeof prefs.videoResolution })} />
      <button type="button" className="rounded-md border border-line bg-sheet px-2 py-1 text-xs" onClick={() => openVideoStudio()}>{t('视频创作')}</button>
      <ModeField label="运镜" value={prefs.videoCamera} options={VIDEO_CAMERAS} onChange={(v) => setPrefs({ videoCamera: v })} />
    </div>
  )
}

/**
 * The composer combines asset chips, inline mentions and parameters with asset tools, mode selection and
 * stop or send controls.
 */
// Takes no props: chat streaming re-renders the panel, not the input box and its editor.
export const Composer = memo(function Composer() {
  const mode = useStudioStore((s) => s.mode)
  const setMode = useStudioStore((s) => s.setMode)
  const draft = useStudioStore((s) => s.draft)
  const setDraft = useStudioStore((s) => s.setDraft)
  const prefs = useStudioStore((s) => s.prefs)
  const streaming = useStudioStore((s) => s.streaming)
  const runningTools = useStudioStore((s) => s.runningTools)
  const roles = useStudioStore((s) => s.roles)
  const hasMessages = useStudioStore((s) => s.messages.length > 0)
  const send = useStudioStore((s) => s.send)
  const stop = useStudioStore((s) => s.stop)
  const selectedIds = useBoardStore((s) => s.selectedIds)
  // References only ever point at labelled media and text. Node progress must not re-render the input.
  const elements = useBoardValue((s) => s.elements.filter(isReferable), sameItems)
  const models = useEngineStore((s) => s.models)
  const focusNonce = useStudioUi((s) => s.composerFocusNonce)
  const canvasHover = useStudioUi((s) => s.chatDropHover)
  const translate = useT()
  const allSkills = useSkillsStore((s) => s.items)
  const selectedSkillIds = useSkillsStore((s) => s.selectedIds)
  const selectSkill = useSkillsStore((s) => s.selectSkill)
  const deselectSkill = useSkillsStore((s) => s.deselectSkill)

  const editorRef = useRef<RefEditorHandle>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [mention, setMention] = useState<MentionState | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [slashIdx, setSlashIdx] = useState(0)
  const [chipMenu, setChipMenu] = useState<{ label: string; rect: DOMRect } | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [picking, setPicking] = useState<'assets' | 'talents' | null>(null)

  useEffect(() => {
    void useSkillsStore.getState().load(false, true)
  }, [])

  const enabledSkills = useMemo(
    () => allSkills.filter((sk) => sk.enabled && sk.global_enabled),
    [allSkills],
  )
  const selectedSkills = useMemo(
    () => selectedSkillIds.map((id) => enabledSkills.find((sk) => sk.id === id)).filter((x): x is NonNullable<typeof x> => !!x),
    [selectedSkillIds, enabledSkills],
  )

  const slashMatch = useMemo(() => {
    if (mention || slashDismissed) return null
    const m = /(?:^|\s)\/([\p{L}\p{M}\d_-]{0,40})$/u.exec(draft)
    return m ? { query: m[1], full: m[0] } : null
  }, [draft, mention, slashDismissed])

  const slashList = useMemo(() => {
    if (!slashMatch) return []
    const q = slashMatch.query.toLowerCase()
    return enabledSkills
      .filter((sk) => !q
        || sk.slug.toLowerCase().includes(q)
        || sk.name.toLowerCase().includes(q) || (sk.scope === 'system' && [sk.name, sk.description, ...sk.triggers].some(text => translate(text).toLowerCase().includes(q)))
        || sk.triggers.some((t) => t.toLowerCase().includes(q)))
      .slice(0, 8)
  }, [slashMatch, enabledSkills, translate])

  useEffect(() => { setSlashIdx(0) }, [slashMatch?.query])
  useEffect(() => { setSlashDismissed(false) }, [draft])

  const pickSlashSkill = (id: string) => {
    selectSkill(id)
    if (slashMatch) {
      const idx = draft.lastIndexOf(slashMatch.full)
      if (idx >= 0) {
        const prefix = draft.slice(0, idx)
        const leadSpace = /^\s/.test(slashMatch.full) ? ' ' : ''
        setDraft((prefix + leadSpace).replace(/^\s+/, ''))
      }
    }
    setSlashDismissed(true)
    requestAnimationFrame(() => editorRef.current?.focus())
  }

  const inlineIds = useMemo(() => draftRefIds(draft), [draft, elements])
  const ctxIds = useMemo(() => contextElementIds(draft), [draft, selectedIds, elements])
  const ctxEls = ctxIds.map((id) => elements.find((e) => e.id === id)).filter(isReferable)
  const selectionOnly = ctxEls.filter((e) => !inlineIds.includes(e.id))

  useEffect(() => {
    if (focusNonce) requestAnimationFrame(() => editorRef.current?.focus())
  }, [focusNonce])

  const mentionList = useMemo(() => {
    if (!mention) return []
    const q = mention.query.toLowerCase()
    return elements
      .filter(isReferable)
      .filter((e) => !inlineIds.includes(e.id))
      .filter((e) => !q
        || e.label!.toLowerCase().includes(q)
        || e.label!.replace(/\D/g, '') === q
        || (e.kind === 'text' ? e.text : e.meta?.prompt ?? e.name ?? '').toLowerCase().includes(q))
      .reverse()
      .slice(0, 30)
  }, [mention, elements, inlineIds])

  useEffect(() => { setMentionIdx(0) }, [mention?.query])

  const cost = estimateCost(mode, prefs, ctxEls.filter((e) => e.kind === 'image').length)
  const busy = streaming || runningTools > 0
  const canSend = !streaming && (draft.trim().length > 0 || (mode === 'video' && ctxEls.some((e) => e.kind === 'image')))
  const videoNeedsImage = mode === 'video' && prefs.videoModels.some((c) => models.find((m) => m.code === c)?.requiresImage)
    && !ctxEls.some((e) => e.kind === 'image')

  const insert = (labels: string[]) => {
    if (editorRef.current) editorRef.current.insertLabels(labels)
  }

  const attach = async (files: File[]) => {
    const ids = await addFilesToBoard(files.filter((f) => fileMediaKind(f)))
    const labels = ids.map((id) => useBoardStore.getState().get(id)?.label).filter(Boolean) as string[]
    if (labels.length) insert(labels)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    editorRef.current?.setCaretFromPoint(e.clientX, e.clientY)
    const elId = e.dataTransfer.getData(ELEMENT_MIME)
    if (elId) {
      const el = useBoardStore.getState().get(elId)
      if (isReferable(el)) insert([el.label!])
      return
    }
    const files = Array.from(e.dataTransfer.files ?? [])
    if (files.length) void attach(files)
  }

  const submit = () => {
    if (!canSend) return
    setMention(null)
    void send()
  }

  const chipEl = chipMenu ? elements.find((e) => e.label === chipMenu.label) : undefined

  return (
    <div className="shrink-0">
      <div
        data-composer-drop
        onDragOver={(e) => {
          const types = Array.from(e.dataTransfer.types)
          if (types.includes('Files') || types.includes(ELEMENT_MIME)) {
            e.preventDefault()
            setDragOver(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
        }}
        onDrop={onDrop}
        className={cn(
          'relative rounded-xl border bg-sheet p-2.5 transition-colors',
          dragOver || canvasHover ? 'border-mark' : streaming ? 'border-mark/70' : 'border-line focus-within:border-mark',
        )}
      >
        {(dragOver || canvasHover) && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-canvas/90 text-xs font-[650] text-mark">
            <Plus className="mr-1 size-3.5" /> 松手添加为引用
          </div>
        )}

        {mention && (
          <div className="absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-lg border border-line bg-sheet shadow-[0_12px_32px_-14px_rgb(16_20_12/0.28)]">
            <div className="flex items-center justify-between px-2.5 py-2 text-[11px] text-mute">
              <span>引用画布素材 · ↑↓ 选择，回车插入</span>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); fileRef.current?.click() }} className="flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-[650] hover:bg-panel hover:text-editor-text">
                <Upload className="size-3" /> 上传
              </button>
            </div>
            <TalentMentionRow onPick={(t) => { const labels = studioActions.addTalentToBoard(t); if (labels.length) insert(labels) }} />
            {mentionList.length === 0 ? (
              <div className="px-2.5 pb-3 text-xs text-mute">{elements.some(isReferable) ? '没有匹配的素材' : '画布上还没有素材，可以先上传或生成'}</div>
            ) : (
              <div className="grid max-h-64 grid-cols-4 gap-1.5 overflow-y-auto px-2 pb-2">
                {mentionList.map((el, i) => (
                  <button
                    key={el.id}
                    type="button"
                    onMouseDown={(e) => { e.preventDefault(); insert([el.label!]) }}
                    onMouseEnter={() => setMentionIdx(i)}
                    className={cn('group relative overflow-hidden rounded-md border bg-canvas text-left', i === mentionIdx ? 'border-mark outline-1 outline-mark' : 'border-line')}
                  >
                    {el.kind === 'text' ? (
                      <div className="h-[72px] p-1.5 text-[10px] leading-tight text-mute"><span className="line-clamp-4">{el.text}</span></div>
                    ) : (
                      <Thumb el={el} size={84} />
                    )}
                    <span className="absolute bottom-1 left-1 rounded-xs bg-onyx/80 px-1 text-[10px] text-inverse">@{el.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {!mention && slashMatch && slashList.length > 0 && (
          <div className="absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-lg border border-line bg-sheet shadow-[0_12px_32px_-14px_rgb(16_20_12/0.28)]">
            <div className="flex items-center justify-between border-b border-line px-2.5 py-1.5 text-[11px] text-mute">
              <span>调用 Skill · ↑↓ 选择，回车挂载</span>
              <span className="mono text-[10px]">/{slashMatch.query}</span>
            </div>
            <div className="max-h-60 overflow-y-auto p-1">
              {slashList.map((sk, i) => {
                const picked = selectedSkillIds.includes(sk.id)
                return (
                  <button
                    key={sk.id}
                    type="button"
                    onMouseDown={(e) => { e.preventDefault(); pickSlashSkill(sk.id) }}
                    onMouseEnter={() => setSlashIdx(i)}
                    className={cn(
                      'flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left transition-colors',
                      i === slashIdx ? 'bg-panel' : 'hover:bg-panel/60',
                    )}
                  >
                    <BookOpen className="mt-0.5 size-3.5 shrink-0 text-mark" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="truncate font-[650] text-editor-text">{sk.name}</span>
                        <code className="mono text-[10px] text-mute">/{sk.slug}</code>
                        <span className="ml-auto inline-flex items-center gap-0.5 text-[10px] text-mute">
                          {sk.scope === 'system' ? <><Shield className="size-2.5" />平台</> : <><User className="size-2.5" />我的</>}
                        </span>
                        {picked && <Check className="size-3 text-mark" />}
                      </div>
                      {sk.description && <div className="truncate text-[11px] text-mute">{sk.description}</div>}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {(selectedSkills.length > 0 || selectionOnly.length > 0) && (
          <div className="mb-1 flex flex-wrap items-center gap-1">
            {selectedSkills.map((sk) => (
              <span
                key={sk.id}
                className="inline-flex max-w-full items-center gap-1 rounded-sm border border-mark/50 bg-panel py-0.5 pl-1.5 pr-1 text-[11px] font-[620] text-editor-text"
                title={translate('已挂载技能') + ' · ' + translate(sk.name) + ' (/' + sk.slug + ')'}
              >
                <BookOpen className="size-3 shrink-0 text-mark" />
                <span className="truncate">{sk.name}</span>
                <button
                  type="button"
                  onClick={() => deselectSkill(sk.id)}
                  className="grid size-4 place-items-center rounded-xs text-mute hover:bg-sheet hover:text-editor-text"
                  aria-label={translate('移除技能') + ' · ' + translate(sk.name)}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
            {selectionOnly.map((el) => <SelectionChip key={el.id} el={el} onInsert={() => insert([el.label!])} />)}
          </div>
        )}

        <RefEditor
          ref={editorRef}
          value={draft}
          onChange={setDraft}
          onSubmit={submit}
          onMention={setMention}
          onMentionKey={(e) => {
            if (mention) {
              if (e.key === 'Escape') { e.preventDefault(); setMention(null); return true }
              if (!mentionList.length) return false
              const cols = 4
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault()
                setMentionIdx((i) => Math.min(mentionList.length - 1, i + (e.key === 'ArrowDown' ? cols : 1)))
                return true
              }
              if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault()
                setMentionIdx((i) => Math.max(0, i - (e.key === 'ArrowUp' ? cols : 1)))
                return true
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                insert([mentionList[mentionIdx].label!])
                return true
              }
              return false
            }
            if (slashMatch && slashList.length > 0) {
              if (e.key === 'Escape') { e.preventDefault(); setSlashDismissed(true); return true }
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSlashIdx((i) => (i + 1) % slashList.length)
                return true
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSlashIdx((i) => (i - 1 + slashList.length) % slashList.length)
                return true
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                const target = slashList[slashIdx]
                if (target) pickSlashSkill(target.id)
                return true
              }
            }
            return false
          }}
          onPasteFiles={(files) => void attach(files)}
          onChipClick={(label, anchor) => setChipMenu({ label, rect: anchor.getBoundingClientRect() })}
          placeholder={PLACEHOLDER[mode]}
        />

        <ModeFields mode={mode} />

        {videoNeedsImage && <div className="mt-1 text-[11px] text-hot">所选视频模型只支持图生视频，请先 @ 一张图片作为首帧</div>}
        {mode === 'video' && ctxEls.filter((e) => e.kind === 'image').length >= 2 && !Object.values(roles).some((r) => r === 'first_frame' || r === 'last_frame') && (
          <div className="mt-1 text-[11px] text-mute">默认第 1 张图为首帧、第 2 张为尾帧，点击标签可更改</div>
        )}

        <div className="mt-[7px] flex flex-wrap items-center justify-between gap-y-1.5 border-t border-line pt-2">
          {/* Attachments, library, talent, skills and prompts on the left. Mentions and settings on the right. */}
          <div className="flex min-w-0 flex-wrap flex-[0_0_100%] items-center gap-0.5 border-b border-line pb-1.5" aria-label="添加创作参考">
            <button type="button" className={TOOL} onClick={() => fileRef.current?.click()} title="附加图片，可拖拽或粘贴"><ImageIcon />附图</button>
            <button type="button" className={TOOL} onClick={() => setPicking('assets')} title="从素材库选择图片"><Folder />素材库</button>
            <button type="button" className={TOOL} onClick={() => setPicking('talents')} title="选择模特作为参考"><User />模特</button>
            <SkillPicker className={TOOL} />
            <PromptLibrary current={draft} onInsert={(t) => setDraft(draft.trim() ? `${draft.trimEnd()} ${t}` : t)} className={TOOL_ICON} />
            <span className="ml-auto flex items-center gap-[3px]">
              <button type="button" onClick={() => { editorRef.current?.focus(); setMention({ query: '' }) }} className={TOOL_ICON} title="引用画布素材（也可以直接把画布上的图拖进来）" aria-label="引用画布素材">
                <AtSign />
              </button>
              <ParamsPopover mode={mode} />
            </span>
          </div>
          <Segmented<StudioMode> bare size="sm" aria-label="创作方式" value={mode} onChange={setMode} options={MODES} />
          <div className="ml-auto flex items-center gap-[3px]">
            {cost != null && cost > 0 && !busy && <span className="mono mr-1 text-mute" title="按引擎标价预估，实际以结算为准">≈ {formatCost(cost)}</span>}
            {busy && (
              <button type="button" onClick={stop} className="inline-flex h-8 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-[650] text-editor-text hover:bg-panel" title={runningTools > 0 ? `停止全部任务（${runningTools} 个进行中）` : '停止'}>
                <Square className="size-[15px]" />停止{!streaming && runningTools > 0 ? ` · ${runningTools}` : ''}
              </button>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={!canSend}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-lime bg-lime px-1.5 text-[11px] font-[650] text-lime-ink transition-[filter,opacity] hover:brightness-[0.97] disabled:opacity-40"
              title="发送（Enter）"
            >
              <ArrowUp className="size-[15px]" />{hasMessages ? '发送修改' : '发送'}
            </button>
          </div>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (files.length) void attach(files)
          }}
        />
      </div>

      {chipMenu && isReferable(chipEl) && (
        <ChipMenu el={chipEl} anchor={chipMenu.rect} onClose={() => setChipMenu(null)} />
      )}
      <AssetPicker
        open={picking === 'assets'}
        onOpenChange={(v) => setPicking(v ? 'assets' : null)}
        max={12}
        label="对话"
        onPick={(list) => {
          const { imageIds } = placeImported({ title: '', text: '', source_url: '', images: list.map((a) => ({ url: normalizeMediaUrl(a.url), width: a.width ?? 1000, height: a.height ?? 1000, source_url: '' })) })
          const labels = imageIds.map((id) => useBoardStore.getState().get(id)?.label).filter(Boolean) as string[]
          if (labels.length) insert(labels)
        }}
      />
      <TalentPickDialog
        open={picking === 'talents'}
        onOpenChange={(v) => setPicking(v ? 'talents' : null)}
        onPick={(t) => { const labels = studioActions.addTalentToBoard(t); if (labels.length) insert(labels) }}
      />
    </div>
  )
})

/** Add the selected person's key views to the canvas and reference them together as one identity. */
function TalentPickDialog({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (v: boolean) => void; onPick: (t: Talent) => void }) {
  const list = useTalentStore((s) => s.list)
  const loaded = useTalentStore((s) => s.loaded)
  const [q, setQ] = useState('')
  useEffect(() => { if (open) void useTalentStore.getState().load() }, [open])
  const kw = q.trim().toLowerCase()
  const usable = list.filter((t) => isUsableTalent(t) && (!kw || t.name.toLowerCase().includes(kw)))
  return (
    <PickerDialog
      open={open}
      onOpenChange={onOpenChange}
      title="选择模特"
      desc="选中的人物会作为身份参考加入对话。"
      tools={<SearchInput value={q} onChange={setQ} placeholder="搜索模特" autoFocus />}
    >
      {usable.length ? (
        <div className="grid grid-cols-2 gap-[7px]">
          {usable.map((t) => (
            <PickerCard
              key={t.id}
              image={t.cover_url}
              displayUrl={t.cover_display_url}
              imageHeight={153}
              title={t.name}
              meta={`${t.source === 'real' ? '真人模特' : 'AI 模特'} · ${Object.keys(t.views ?? {}).length || 1} 个视角`}
              onClick={() => { onPick(t); onOpenChange(false) }}
            />
          ))}
        </div>
      ) : (
        <div className="py-8 text-center text-xs text-mute">{loaded ? (kw ? '没有匹配的模特' : '模特库里还没有可用的模特，先到「模特库」新建') : '正在加载…'}</div>
      )}
    </PickerDialog>
  )
}

/** Selecting a person from the mention picker adds their key views as a single identity pack. */
function TalentMentionRow({ onPick }: { onPick: (t: Talent) => void }) {
  const list = useTalentStore((s) => s.list)
  useEffect(() => { void useTalentStore.getState().load() }, [])
  const usable = list.filter((t) => isUsableTalent(t) && t.cover_url)
  if (!usable.length) return null
  return (
    <div className="border-b border-line px-2 pb-2">
      <div className="px-1 pb-1.5 text-[11px] text-mute">模特库 · 点一位模特，引用 TA 的身份视图</div>
      <div className="flex gap-1.5 overflow-x-auto">
        {usable.map((t) => (
          <button key={t.id} type="button" onMouseDown={(e) => { e.preventDefault(); onPick(t) }} className="w-14 shrink-0 text-left">
            <DisplayImage original={t.cover_url} displayUrl={t.cover_display_url} variant={256} alt="" className="aspect-3/4 w-full rounded-sm object-cover" />
            <span className="block truncate pt-0.5 text-[10px]">{t.name}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
