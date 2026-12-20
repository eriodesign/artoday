import { useEffect, useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
import { useT } from '@/stores/locale'
import { imageSrc } from '@/lib/imageUrl'

const examples = [
  { key: 'front', title: '正面基准' },
  { key: '3q-left', title: '左前侧' },
  { key: 'profile-left', title: '左侧面' },
  { key: 'back', title: '背面' },
  { key: 'smile', title: '微笑' },
]

export interface Portrait {
  key: string
  name: string
  /** A locally uploaded file. */
  file?: File
  /** Use the library thumbnail for preview and let the server copy the image on profile creation. */
  url?: string
  uploaded?: boolean
}

function PortraitImage({ photo, example, alt, width }: { photo?: Portrait; example?: string; alt: string; width: 128 | 800 }) {
  const [url, setUrl] = useState<string>()
  const file = photo?.file
  useEffect(() => {
    if (!file) return
    const src = URL.createObjectURL(file)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  const src = photo ? (photo.url ? imageSrc(photo.url, width) : url) : '/examples/amara-' + example + '.jpg'
  return <img src={src} alt={alt} decoding="async" />
}

export function TalentPreview({ photos, loading, onRemove }: { photos: Portrait[]; loading: boolean; onRemove: (key: string) => void }) {
  const t = useT()
  const [index, setIndex] = useState(0)
  const actual = photos.length > 0
  const items = actual ? photos.map(({ name }) => ({ title: name, key: undefined })) : examples
  const current = Math.min(index, items.length - 1)
  const item = items[current]
  const photo = photos[current]
  const label = actual ? item.title : t(item.title)

  return (
    <aside className="talent-preview" data-original={actual} aria-label={t(actual ? '原始照片' : '标准视图示例')}>
      <div className="talent-portrait">
        <PortraitImage key={photo?.key ?? label} photo={photo} example={item.key} alt={label} width={800} />
      </div>
      <div className="talent-badges">
        <span>{actual ? '原始照片' : '标准视图示例'}</span>
        <span>{String(current + 1).padStart(2, '0')} / {String(items.length).padStart(2, '0')}</span>
      </div>
      <div className="talent-caption" aria-live="polite">
        {actual ? <>
          <span className="truncate" title={label} data-i18n-skip>{label}</span>
          {photo.uploaded ? <span className="inline-flex items-center gap-1"><Check size={14} />已上传</span> :
            <button type="button" disabled={loading} aria-label={t('移除') + ' ' + label} title={t('移除')} onClick={() => onRemove(photo.key)}>
              <Trash2 size={16} />
            </button>}
        </> : <><strong>Amara</strong><span>{label}</span></>}
      </div>
      <div className="talent-filmstrip">
        {items.map(({ key, title }, i) => (
          <button type="button" key={key ?? i} title={actual ? title : t(title)}
            aria-label={actual ? title : t(title)} aria-pressed={current === i} onClick={() => setIndex(i)}>
            <PortraitImage photo={photos[i]} example={key} alt="" width={128} />
            {photos[i]?.uploaded && <Check size={15} />}
          </button>
        ))}
      </div>
    </aside>
  )
}
