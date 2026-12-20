import type { NodeSpec, PortSpec, WorkflowNodeDTO } from '@/types/workflow'
import { mediaKindFromMime, mediaKindFromName } from '@/lib/localFiles'

export type MediaOutputKind = 'image' | 'video' | 'file'

export function mediaKindFromRecord(file: any): MediaOutputKind | null {
  if (!file) return null
  if (file.kind === 'image' || file.kind === 'video') return file.kind
  const mimeKind = mediaKindFromMime(typeof file.type === 'string' ? file.type : null)
  if (mimeKind === 'image' || mimeKind === 'video') return mimeKind
  const nameKind = mediaKindFromName(
    typeof file.name === 'string'
      ? file.name
      : typeof file.url === 'string'
        ? file.url
        : null,
  )
  if (nameKind === 'image' || nameKind === 'video') return nameKind
  if (file.url) return 'file'
  return null
}

function normalizeUploadKinds(kinds: Set<MediaOutputKind>) {
  if (kinds.size <= 1) return kinds
  // Mixed media uploads should degrade to generic file output to avoid
  // ambiguous autowiring into image/video-only inputs.
  return new Set<MediaOutputKind>(['file'])
}

export function uploadOutputKinds(node: Pick<WorkflowNodeDTO, 'type' | 'config_json' | 'result'>): Set<MediaOutputKind> {
  const kinds = new Set<MediaOutputKind>()
  if (node.type !== 'upload_file') return kinds
  const files = Array.isArray(node.config_json?.files) ? node.config_json.files : []
  for (const file of files) {
    const kind = mediaKindFromRecord(file)
    if (kind) kinds.add(kind)
  }
  if (kinds.size === 0 && node.result) {
    if (node.result.imageUrl) kinds.add('image')
    else if (node.result.videoUrl) kinds.add('video')
    else if (node.result.fileUrl) kinds.add('file')
  }
  return normalizeUploadKinds(kinds)
}

export function filterUploadOutputs(outputs: PortSpec[], kinds: Set<MediaOutputKind>): PortSpec[] {
  if (kinds.size === 0) return outputs
  return outputs.filter((port) => {
    if (port.key === 'image' || port.type === 'image') return kinds.has('image')
    if (port.key === 'video' || port.type === 'video') return kinds.has('video')
    if (port.key === 'file' || port.type === 'file') return kinds.has('file')
    return true
  })
}

export function effectiveNodeOutputs(node: WorkflowNodeDTO, spec?: NodeSpec): PortSpec[] {
  if (node.type === 'upload_file') {
    const catalogOutputs = spec?.outputs ?? node.outputs ?? []
    return filterUploadOutputs(catalogOutputs, uploadOutputKinds(node))
  }
  return node.outputs ?? spec?.outputs ?? []
}
