import { useEffect, useState } from 'react'
import { ArrowUp, Languages, Loader2, Plus, Trash2 } from 'lucide-react'
import http from '@/lib/http'
import { studioActions } from '@/lib/studioActions'
import { cn } from '@/lib/utils'
import type { ImageElement } from '@/types/board'

/**
 * Image selection opens two AI panels. Detect text in one vision call to rewrite, delete or translate it,
 * or adjust camera angle, lighting, depth of field and color.
 */

interface DetectedText {
  text: string
  box: [number, number, number, number]
}

const LANGS = ['English', '中文（简体）', '中文（繁體）', '日本語', '한국어', 'Español', 'Français', 'Deutsch']

export function RetextPanel({ el, onDone }: { el: ImageElement; onDone: () => void }) {
  const [loading, setLoading] = useState(true)
  const [rows, setRows] = useState<Array<{ from: string; to: string }>>([])
  const [lang, setLang] = useState('')
  const [note, setNote] = useState('')

  useEffect(() => {
    let alive = true
    setLoading(true)
    http.post<unknown, { items: DetectedText[] }>('/agent/vision/text', { image_url: el.url, remote_url: el.remoteUrl })
      .then((res) => {
        if (!alive) return
        // Join lines with spaces in single-line inputs. The model matches the source semantically.
        const items = (Array.isArray(res?.items) ? res.items : []).map((i) => ({ ...i, text: i.text.replace(/\s*\n+\s*/g, ' ') }))
        setRows(items.map((i) => ({ from: i.text, to: i.text })))
        setNote(items.length ? '' : '没有识别到文字，可以手动填写要替换的原文')
        if (!items.length) setRows([{ from: '', to: '' }])
      })
      .catch(() => {
        if (!alive) return
        setNote('文字识别失败，可以手动填写要替换的原文')
        setRows([{ from: '', to: '' }])
      })
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [el.url, el.remoteUrl])

  const changed = rows.filter((r) => r.from.trim() && r.to !== r.from)
  const canApply = !loading && (changed.length > 0 || !!lang)
  const apply = () => {
    if (!canApply) return
    studioActions.retext(el.id, lang ? [] : changed, lang || undefined)
    onDone()
  }

  return (
    <div className="studio-float w-[460px] space-y-2.5 rounded-xl p-3" onKeyDown={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-3">
        <div className="text-[13px] font-bold">改文字</div>
        <div className="truncate text-[11px] text-mute">逐字渲染，保留原字体、颜色与位置</div>
      </div>
      {loading ? (
        <div className="flex h-16 items-center justify-center gap-2 text-xs text-mute">
          <Loader2 className="size-3.5 animate-spin" />正在识别图中文字…
        </div>
      ) : (
        <div className="max-h-[220px] space-y-1.5 overflow-y-auto pr-0.5">
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_14px_1fr_24px] items-center gap-1.5">
              <input
                value={r.from}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))}
                placeholder="原文字"
                disabled={!!lang}
                className="h-8 min-w-0 rounded-md border border-line bg-panel px-2 text-xs font-medium placeholder:font-normal placeholder:text-faint disabled:opacity-50"
              />
              <span className="text-center text-[11px] text-mute">→</span>
              <input
                value={r.to}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))}
                placeholder="新文字（留空 = 删除）"
                disabled={!!lang}
                className={cn('h-8 min-w-0 rounded-md border bg-sheet px-2 text-xs font-medium placeholder:font-normal placeholder:text-faint disabled:opacity-50', r.to !== r.from ? 'border-mark' : 'border-line')}
              />
              <button
                type="button"
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
                className="flex size-6 items-center justify-center rounded-sm text-mute hover:bg-panel hover:text-hot"
                aria-label="移除这一条"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={!!lang}
            onClick={() => setRows([...rows, { from: '', to: '' }])}
            className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-[620] text-mute hover:bg-panel hover:text-editor-text disabled:opacity-40"
          >
            <Plus className="size-3" />添加一条
          </button>
        </div>
      )}
      {note && <div className="text-[11px] text-mute">{note}</div>}
      <div className="flex items-center gap-2 border-t border-line pt-2.5">
        <Languages className="size-[15px] text-mute" />
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          className="h-8 min-w-0 flex-1 cursor-pointer rounded-md border border-line bg-panel px-2 text-xs font-medium"
        >
          <option value="">不翻译，只替换上面改过的文字</option>
          {LANGS.map((l) => <option key={l} value={l}>整张图的文字翻译为 {l}</option>)}
        </select>
        <button
          type="button"
          onClick={apply}
          disabled={!canApply}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-lime bg-lime px-2.5 text-xs font-[650] text-lime-ink disabled:opacity-40"
        >
          <ArrowUp className="size-3.5" />{lang ? '翻译' : `应用 ${changed.length || ''}`}
        </button>
      </div>
    </div>
  )
}

type Choice = { value: string; label: string }

const CAMERA_GROUPS: Array<{ key: 'camera_angle' | 'lighting' | 'focus' | 'color_grade'; label: string; options: Choice[] }> = [
  {
    key: 'camera_angle', label: '角度', options: [
      { value: 'front', label: '正面平视' }, { value: 'three_quarter', label: '45° 侧' }, { value: 'side', label: '侧面' },
      { value: 'high', label: '俯拍' }, { value: 'low', label: '仰拍' }, { value: 'top', label: '顶视平铺' },
      { value: 'closeup', label: '特写' }, { value: 'wide', label: '远景' },
    ],
  },
  {
    key: 'lighting', label: '光线', options: [
      { value: 'softbox', label: '柔光棚拍' }, { value: 'window', label: '窗边自然光' }, { value: 'golden', label: '黄金时刻' },
      { value: 'backlight', label: '逆光轮廓' }, { value: 'dramatic', label: '戏剧侧光' }, { value: 'overcast', label: '阴天漫射' },
      { value: 'neon', label: '城市夜光' },
    ],
  },
  {
    key: 'focus', label: '景深', options: [
      { value: 'shallow', label: '浅景深虚化' }, { value: 'deep', label: '全景清晰' }, { value: 'macro', label: '微距细节' },
    ],
  },
  {
    key: 'color_grade', label: '调色', options: [
      { value: 'clean', label: '清透商业' }, { value: 'film', label: '胶片' }, { value: 'muted', label: '高级灰' },
      { value: 'warm', label: '暖调' }, { value: 'cool', label: '冷调' }, { value: 'bw', label: '黑白' },
    ],
  },
]

export function CameraPanel({ el, onDone }: { el: ImageElement; onDone: () => void }) {
  const [pick, setPick] = useState<Record<string, string>>({})
  const chosen = CAMERA_GROUPS.flatMap((g) => {
    const o = g.options.find((x) => x.value === pick[g.key])
    return o ? [o.label] : []
  })
  return (
    <div className="studio-float w-[460px] space-y-2.5 rounded-xl p-3" onKeyDown={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-3">
        <div className="text-[13px] font-bold">镜头光影</div>
        <div className="truncate text-[11px] text-mute">同一画面重新拍：主体、商品细节与文字保持不变</div>
      </div>
      {CAMERA_GROUPS.map((g) => (
        <div key={g.key} className="grid grid-cols-[36px_1fr] items-start gap-2">
          <div className="pt-1 text-xs font-[620]">{g.label}</div>
          <div className="flex flex-wrap gap-1">
            {g.options.map((o) => (
              <button
                key={o.value}
                type="button"
                onClick={() => setPick((p) => ({ ...p, [g.key]: p[g.key] === o.value ? '' : o.value }))}
                className={cn(
                  'rounded-sm border px-[7px] py-[3px] text-[11px] font-[620] transition-colors',
                  pick[g.key] === o.value ? 'border-transparent bg-lime text-[#263416]' : 'border-line text-mute hover:border-mark hover:text-editor-text',
                )}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="flex items-center gap-2 border-t border-line pt-2.5">
        <div className="min-w-0 flex-1 truncate text-[11px] text-mute">{chosen.length ? chosen.join(' · ') : '至少选一项，没选的保持原样'}</div>
        <button
          type="button"
          disabled={!chosen.length}
          onClick={() => {
            studioActions.cameraEdit(el.id, Object.fromEntries(Object.entries(pick).filter(([, v]) => v)), `换镜头光影：${chosen.join('、')}`)
            onDone()
          }}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-lime bg-lime px-2.5 text-xs font-[650] text-lime-ink disabled:opacity-40"
        >
          <ArrowUp className="size-3.5" />重新拍摄
        </button>
      </div>
    </div>
  )
}
