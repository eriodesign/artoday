import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, UserRound, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SlotBlock } from '@/components/flows/FormBits'
import { TalentPickerDialog } from '@/components/talents/TalentPicker'
import { getTalent, type TalentView } from '@/api/talents'
import type { FlowValue } from '@/api/flows'
import { imageSrc } from '@/lib/imageUrl'
import { people, talentFront, talentGroup, talentPack, talentPhoto } from '@/lib/talentPack'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'

/**
 * Accept uploads and library talent. Count each person's front and angle views as a single card toward
 * max. Place library entries before uploaded photos.
 */
export function ModelSlot({ label, frontOnly, max, required, values, uploading, disabled, onAdd, onPick, onRemovePerson, onAddTalent }: {
  frontOnly?: boolean
  label: string
  max: number
  required: boolean
  values: FlowValue[]
  uploading: boolean
  disabled?: boolean
  onAdd: (files: FileList | File[]) => void
  onPick: (values: FlowValue[]) => void
  /** Remove a person by index in people(values). */
  onRemovePerson: (index: number) => void
  onAddTalent: (pack: FlowValue[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const persons = people(values)
  const talents = persons.filter((p) => p[0].talent_id)
  const photos = persons.filter((p) => !p[0].talent_id).map((p) => p[0])
  const full = persons.length >= max
  const pick = async (id: string) => {
    if (values.some((v) => v.group === talentGroup(id))) return toast.message('已添加这位模特')
    setLoading(true)
    try {
      const talent = await getTalent(id)
      const pack = frontOnly ? talentFront(talent) : talentPack(talent)
      if (!pack.length) toast.error('这位模特还没有确认的正面基准，请先在模特库里选一张正面')
      else onAddTalent(pack)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '模特加载失败，请重试')
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      <SlotBlock
        slot={{ key: 'model', label, max: Math.max(0, max - talents.length), optional: !required, mode: max > 1 ? 'multi' : 'single', kind: 'image' }}
        desc={frontOnly ? '仅使用模特库已确认的正面照' : `模特库的模特会带上正面和角度视图 · 最多 ${max} 位`}
        values={photos}
        uploading={uploading}
        title={persons.length ? `已添加 ${persons.length} 位` : '从模特库选，或上传模特照片'}
        onAdd={onAdd}
        onPick={onPick}
        onRemove={(i) => onRemovePerson(talents.length + i)}
        moreActions={
          <Button type="button" variant="outline" disabled={full || uploading || loading || disabled} onClick={() => setOpen(true)}>
            {loading ? <Loader2 className="animate-spin" /> : <UserRound />}模特库
          </Button>
        }
        extra={talents.length > 0 && (
          <div className="mt-2 grid gap-1.5">
            {talents.map((pack, i) => {
              const name = /^模特「(.+?)」/.exec(pack[0].label ?? '')?.[1] ?? '模特'
              return (
                <div key={pack[0].group} data-talent-card className="flex items-center gap-2 rounded-md border border-field-line bg-field p-1.5">
                  <span className="flex shrink-0 gap-0.5">
                    {pack.map((v) => (
                      <img key={v.url} src={imageSrc(v.url, 128)} alt="" className="h-[52px] w-10 rounded-[3px] object-cover object-[50%_22%]" />
                    ))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <Link to={'/talents/' + pack[0].talent_id} className="block truncate text-[13px] font-[650] text-editor-text hover:underline">{name}</Link>
                    <span className="block truncate text-[11px] text-mute">
                      {pack.map((v) => /· (.+)$/.exec(v.label ?? '')?.[1]).filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <button type="button" aria-label={`移除模特「${name}」`} onClick={() => onRemovePerson(i)}
                    className="grid size-7 shrink-0 place-items-center rounded-[4px] text-mute hover:bg-panel hover:text-editor-text">
                    <X className="size-3.5" />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      />
      <TalentPickerDialog open={open} onOpenChange={setOpen} selected={talents.map((p) => p[0].talent_id!)}
        desc={frontOnly ? '仅使用模特库已确认的正面照' : '放进来的是这位模特的正面和角度视图，按同一个人使用。'} onPick={(t) => void pick(t.id)} />
    </>
  )
}

/**
 * Editing apps take one base image. Prefer a full-body view for try-on and a front view for other edits.
 */
export function TalentPhotoButton({ prefer, disabled, onPick }: {
  prefer: TalentView[]
  disabled?: boolean
  onPick: (value: FlowValue) => void
}) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const pick = async (id: string) => {
    setLoading(true)
    try {
      const photo = talentPhoto(await getTalent(id), prefer)
      if (!photo) return void toast.error(prefer[0] === 'full_body' ? '这位模特还没有可用的全身或正面视图' : '这位模特还没有可用的正面或全身视图')
      onPick(photo)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '模特加载失败，请重试')
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      <Button type="button" variant="outline" disabled={disabled || loading} onClick={() => setOpen(true)}>
        {loading ? <Loader2 className="animate-spin" /> : <UserRound />}模特库
      </Button>
      <TalentPickerDialog open={open} onOpenChange={setOpen} desc={prefer[0] === 'full_body' ? '放进来的是这位模特的全身照片，没有全身时用正面。' : '放进来的是这位模特的正面照片。'} onPick={(t) => void pick(t.id)} />
    </>
  )
}
