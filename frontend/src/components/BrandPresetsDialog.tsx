import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useConfirm } from '@/components/ui/confirm'
import type { BrandPresetValues } from '@/api/brandKits'
import { TEXT_STYLES } from '@/lib/opNodes'
import { useBrandStore } from '@/stores/brand'
import { useTalentStore } from '@/stores/talents'
import { cn } from '@/lib/utils'

export const PRESET_PLATFORMS = [['taobao', '淘宝 / 天猫'], ['jd', '京东'], ['amazon', '亚马逊'], ['xiaohongshu', '小红书']] as const
export const PRESET_LANGUAGES = ['简体中文', 'English', '繁體中文', '日本語'] as const

const field = 'h-[39px] w-full rounded-md border border-line bg-panel px-2.5 text-[13px] font-medium outline-none focus:border-mark'

/** Manage brand presets with a list on the left and an editor on the right. */
export function BrandPresetsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const presets = useBrandStore((s) => s.presets)
  const save = useBrandStore((s) => s.save)
  const remove = useBrandStore((s) => s.remove)
  const talents = useTalentStore((s) => s.list)
  const [sel, setSel] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [v, setV] = useState<BrandPresetValues>({})
  const [ask, confirmDialog] = useConfirm()

  useEffect(() => {
    if (!open) return
    void useBrandStore.getState().load()
    void useTalentStore.getState().load()
  }, [open])
  useEffect(() => {
    const p = presets.find((x) => x.id === sel)
    if (p) { setName(p.name); setV(p.metadata_json ?? {}) }
    else if (sel === null && presets.length && open) setSel(presets[0].id)
  }, [sel, presets, open])

  const startNew = () => { setSel('new'); setName(''); setV({ is_default: presets.length === 0 }) }
  const set = <K extends keyof BrandPresetValues>(k: K, val: BrandPresetValues[K]) => setV((x) => ({ ...x, [k]: val }))
  const editing = sel === 'new' || presets.some((p) => p.id === sel)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[min(860px,96vw)]">
        <DialogHeader>
          <DialogTitle>品牌预设</DialogTitle>
          <DialogDescription>常用的平台、语言、字体风格、模特和文案语气存一次，打开应用时自动填好（标「来自品牌预设」，随时可以改）。</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-[380px] gap-5 sm:grid-cols-[200px_minmax(0,1fr)]">
          <div className="flex flex-col gap-1 border-b border-line pb-3 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-3">
            {presets.map((p) => (
              <button key={p.id} type="button" onClick={() => setSel(p.id)}
                className={cn('flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px]', sel === p.id ? 'bg-panel font-[650]' : 'text-mute hover:text-editor-text')}>
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.metadata_json?.is_default && <span className="text-[11px] text-mute">默认</span>}
              </button>
            ))}
            <Button size="sm" variant="ghost" className="justify-start" onClick={startNew}><Plus />新建预设</Button>
          </div>
          {editing ? (
            <form className="grid content-start gap-3.5 text-[13px]" onSubmit={async (e) => {
              e.preventDefault()
              if (!name.trim()) return
              const res = await save(sel === 'new' ? null : sel, name.trim(), v)
              if (res?.id) setSel(res.id)
            }}>
              <label className="grid gap-1.5"><span className="font-[620]">名称</span>
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：天猫旗舰店 · 中文" required />
              </label>
              <div className="grid gap-3.5 sm:grid-cols-2">
                <label className="grid gap-1.5"><span className="font-[620]">平台</span>
                  <select className={field} value={v.platform ?? ''} onChange={(e) => set('platform', e.target.value || undefined)}>
                    <option value="">不指定</option>
                    {PRESET_PLATFORMS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
                <label className="grid gap-1.5"><span className="font-[620]">文字语言</span>
                  <select className={field} value={v.language ?? ''} onChange={(e) => set('language', e.target.value || undefined)}>
                    <option value="">不指定</option>
                    {PRESET_LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </label>
                <label className="grid gap-1.5"><span className="font-[620]">文字风格</span>
                  <select className={field} value={v.text_style ?? ''} onChange={(e) => set('text_style', e.target.value || undefined)}>
                    {TEXT_STYLES.map((o) => <option key={o.value} value={o.value}>{o.value ? o.label : '不指定'}</option>)}
                  </select>
                </label>
                <label className="grid gap-1.5"><span className="font-[620]">清晰度</span>
                  <select className={field} value={v.resolution ?? ''} onChange={(e) => set('resolution', e.target.value || undefined)}>
                    <option value="">不指定</option>
                    {['1K', '2K', '4K'].map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
                <label className="grid gap-1.5 sm:col-span-2"><span className="font-[620]">常用模特</span>
                  <select className={field} value={v.talent_id ?? ''} onChange={(e) => set('talent_id', e.target.value || undefined)}>
                    <option value="">不指定</option>
                    {talents.filter((t) => t.status === 'active').map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </label>
              </div>
              <label className="grid gap-1.5"><span className="font-[620]">文案语气（详情页、图文策划、分镜的文案按它写）</span>
                <textarea rows={3} value={v.tone ?? ''} onChange={(e) => set('tone', e.target.value || undefined)} maxLength={300}
                  placeholder="例如：温柔专业、不夸张；多讲「真发质感」「自然发际线」，不用感叹号"
                  className="w-full resize-none rounded-md border border-line bg-panel px-2.5 py-2 text-[13px] leading-[1.6] outline-none focus:border-mark" />
              </label>
              <Switch checked={!!v.is_default} onChange={(on) => set('is_default', on)} label="设为默认" description="打开应用时自动用这个预设" />
              <div className="flex items-center gap-2 pt-1">
                {sel !== 'new' && sel && (
                  <Button type="button" variant="ghost" size="sm" onClick={async () => {
                    if (!(await ask({ title: `删除预设「${name}」？`, description: '已经跑过的运行不受影响。', confirm: '删除' }))) return
                    await remove(sel)
                    setSel(null)
                  }}><Trash2 />删除</Button>
                )}
                <Button type="submit" className="ml-auto" disabled={!name.trim()}>保存</Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col items-start justify-center gap-3 text-[13px] text-mute">
              还没有品牌预设。
              <Button size="sm" onClick={startNew}><Plus />新建第一个</Button>
            </div>
          )}
        </div>
        {confirmDialog}
      </DialogContent>
    </Dialog>
  )
}
