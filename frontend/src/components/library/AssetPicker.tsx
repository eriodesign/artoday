import { PickerDialog } from '@/components/ui/picker'
import { LibraryPicker } from './LibraryBrowser'
import type { LibraryAsset } from '@/api/library'
import type { FlowValue } from '@/api/flows'
import { libraryKind } from '@/lib/libraryMedia'
import { normalizeMediaUrl } from '@/lib/media'

/** Convert a library image to a form or run input. */
export const assetToValue = (a: LibraryAsset): FlowValue => ({
  kind: libraryKind(a) === 'video' ? 'video' : 'image',
  url: normalizeMediaUrl(a.url),
  width: a.width ?? undefined,
  height: a.height ?? undefined,
  label: a.name,
})

/** Asset picker shared by upload areas, the home page and the canvas. */
export function AssetPicker({ open, onOpenChange, max = 12, label, startInGallery, allowVideo = false, onlyVideo = false, onPick }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  startInGallery?: boolean
  max?: number
  allowVideo?: boolean
  onlyVideo?: boolean
  label?: string
  onPick: (assets: LibraryAsset[]) => void
}) {
  return (
    <PickerDialog
      open={open}
      onOpenChange={onOpenChange}
      title={label ? `素材库 · ${label}` : '素材库'}
      wide className="lib-dialog max-h-[90dvh] max-w-[1024px]"
      desc={onlyVideo ? '可选择视频素材，其他文件仅供预览。' : allowVideo ? '可选择图片和视频，其他文件仅供预览。' : '可选择图片，其他文件仅供预览。'}
    >
      {open && <LibraryPicker startInGallery={startInGallery} allowVideo={allowVideo || onlyVideo} onlyVideo={onlyVideo} max={max} pickLabel={label} onCancel={() => onOpenChange(false)} onPick={(a) => { onPick(a); onOpenChange(false) }} />}
    </PickerDialog>
  )
}
