import { imageSrc, originalSize } from '@/lib/imageUrl'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown, ArrowDownUp, ChevronLeft, ChevronRight, Link, Maximize2, Upload, X,
} from 'lucide-react'
import {
  isUsableFileRecord, linkedFileRecord, localFileRecordsAsync, mediaKindFromMime, mediaKindFromName, type LocalFileRecord,
} from '@/lib/localFiles'
import { cn } from '@/lib/utils'

interface FileDropzoneProps {
  value: LocalFileRecord[] | null | undefined
  accept?: 'image' | 'video' | 'any'
  multiple?: boolean
  compact?: boolean
  onChange: (value: LocalFileRecord[]) => void
}

function acceptAttr(accept?: 'image' | 'video' | 'any') {
  if (accept === 'image') return 'image/*'
  if (accept === 'video') return 'video/*'
  return undefined
}

function acceptsFile(file: File, accept?: 'image' | 'video' | 'any') {
  if (!accept || accept === 'any') return true
  return file.type.startsWith(`${accept}/`)
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export function FileDropzone({
  value,
  accept,
  multiple,
  compact,
  onChange,
}: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)
  const [active, setActive] = useState(false)
  const [link, setLink] = useState('')
  const [index, setIndex] = useState(0)
  const [dimensions, setDimensions] = useState<Record<string, { width?: number; height?: number; duration?: number }>>({})
  const files = Array.isArray(value) ? value : []
  const usableFiles = files.filter(isUsableFileRecord)
  const activeFile = usableFiles[Math.min(index, Math.max(usableFiles.length - 1, 0))]
  const activeKind = activeFile ? activeFile.kind ?? fileRecordKind(activeFile) : 'file'
  const hasImage = activeKind === 'image'
  const hasVideo = activeKind === 'video'
  const hasFiles = files.length > 0
  const meta = activeFile ? dimensions[activeFile.url] ?? activeFile : null
  const acceptText = accept === 'image' ? '图片' : accept === 'video' ? '视频' : '文件'

  useEffect(() => {
    if (index <= usableFiles.length - 1) return
    setIndex(Math.max(usableFiles.length - 1, 0))
  }, [index, usableFiles.length])

  async function commitFiles(nextFiles: FileList | File[]) {
    const raw = Array.from(nextFiles)
    const filtered = raw.filter((file) => acceptsFile(file, accept))
    if (!filtered.length) return
    const records = await localFileRecordsAsync(multiple ? filtered : filtered.slice(0, 1))
    onChange(multiple ? [...files, ...records] : records)
    setIndex(multiple ? files.length : 0)
  }

  const sizeLabel = useMemo(() => {
    if (!meta?.width || !meta?.height) return null
    return `${Math.round(meta.width)}x${Math.round(meta.height)}`
  }, [meta?.height, meta?.width])

  function setMeta(file: LocalFileRecord, patch: { width?: number; height?: number; duration?: number }) {
    setDimensions((prev) => {
      const current = prev[file.url] ?? {}
      const next = { ...current, ...patch }
      if (
        current.width === next.width &&
        current.height === next.height &&
        current.duration === next.duration
      ) {
        return prev
      }
      return { ...prev, [file.url]: next }
    })
  }

  return (
    <div className="space-y-2">
      <div
        role="button"
        tabIndex={0}
        className={cn(
          'wf-file-dropzone nodrag relative flex w-full cursor-pointer flex-col items-center justify-center overflow-hidden rounded-md bg-editor-surface-2 text-center text-editor-text transition',
          hasFiles ? 'wf-checkerboard border border-transparent' : 'wf-checkerboard border border-[#3a3a43] hover:border-editor-muted',
          active && 'border-[#f5ff8f] shadow-[0_0_0_2px_rgba(245,255,143,0.22)]',
          compact ? 'h-44' : hasFiles && hasImage ? 'min-h-[180px]' : hasFiles ? 'h-[320px]' : 'h-[420px]',
        )}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          inputRef.current?.click()
        }}
        onDragEnter={(event) => {
          event.preventDefault()
          event.stopPropagation()
          dragDepthRef.current += 1
          if (!active) setActive(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={(event) => {
          event.preventDefault()
          event.stopPropagation()
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
          if (dragDepthRef.current === 0) setActive(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          dragDepthRef.current = 0
          setActive(false)
          void commitFiles(event.dataTransfer.files)
        }}
      >
        {activeFile && hasImage && (
          <img
            src={imageSrc(activeFile.url, 480)}
            alt=""
            title={activeFile.name}
            data-file-name={activeFile.name}
            className="relative z-0 block h-auto w-full"
            draggable={false}
            onLoad={async (event) => {
              if (activeFile.width && activeFile.height) return
              const size = await originalSize(activeFile.url, event.currentTarget)
              if (size) setMeta(activeFile, size)
            }}
          />
        )}
        {activeFile && hasVideo && (
          <video
            src={activeFile.url}
            className="absolute inset-0 h-full w-full object-contain"
            muted
            playsInline
            onLoadedMetadata={(event) => setMeta(activeFile, {
              width: event.currentTarget.videoWidth,
              height: event.currentTarget.videoHeight,
              duration: event.currentTarget.duration,
            })}
          />
        )}
        {activeFile && activeKind === 'file' && (
          <div className="wf-checkerboard absolute inset-0 flex items-center justify-center">
            <div className="max-w-[82%] rounded-lg border border-white/10 bg-black/35 px-4 py-3 text-sm text-editor-text">
              <div className="truncate">{activeFile.name}</div>
              {activeFile.size > 0 && (
                <div className="mt-1 text-xs text-editor-muted">{formatBytes(activeFile.size)}</div>
              )}
            </div>
          </div>
        )}
        {!hasFiles ? (
          <span className="relative z-10 flex max-w-[78%] flex-col items-center justify-center px-4">
            <Upload className={compact ? 'mb-2 size-5' : 'mb-4 size-8'} strokeWidth={1.7} />
            <span className={compact ? 'text-xs' : 'text-[15px] leading-tight'}>
              拖拽文件或点击上传
            </span>
          </span>
        ) : (
          <>
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-16 items-start justify-between bg-linear-to-b from-black/45 to-transparent px-4 py-3 text-white">
              <div className="flex items-center gap-5">
                <Maximize2 className="size-4" />
                {usableFiles.length > 1 && (
                  <div className="flex items-center gap-4 text-sm">
                    <button
                      type="button"
                      className="pointer-events-auto rounded p-1 hover:bg-white/10"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        setIndex((prev) => Math.max(0, prev - 1))
                      }}
                    >
                      <ChevronLeft className="size-4" />
                    </button>
                    <span>{index + 1} / {usableFiles.length}</span>
                    <button
                      type="button"
                      className="pointer-events-auto rounded p-1 hover:bg-white/10"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        setIndex((prev) => Math.min(usableFiles.length - 1, prev + 1))
                      }}
                    >
                      <ChevronRight className="size-4" />
                    </button>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-5">
                <ArrowDownUp className="size-4" />
                <ArrowDown className="size-4" />
              </div>
            </div>
            {sizeLabel && (
              <div className="pointer-events-none absolute bottom-3 left-4 z-10 rounded bg-black/30 px-2 py-1 font-mono text-sm text-white">
                {sizeLabel}
              </div>
            )}
            {!sizeLabel && activeFile?.size ? (
              <div className="pointer-events-none absolute bottom-3 left-4 z-10 rounded bg-black/30 px-2 py-1 font-mono text-xs text-white">
                {formatBytes(activeFile.size)}
              </div>
            ) : null}
            {activeFile && (
              <div className="pointer-events-none absolute bottom-3 right-4 z-10 max-w-[56%] truncate rounded bg-black/30 px-2 py-1 text-xs text-white/90">
                {activeFile.name}
              </div>
            )}
            <button
              type="button"
              className="absolute right-3 top-3 z-20 flex h-8 items-center gap-1.5 rounded-md bg-black/45 px-2.5 text-xs text-white/90 backdrop-blur-sm hover:bg-black/65"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                onChange([])
                setLink('')
                setIndex(0)
              }}
            >
              <X className="size-3.5" />
              清空
            </button>
          </>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple={multiple}
        accept={acceptAttr(accept)}
        className="hidden"
        onChange={(event) => {
          void commitFiles(event.target.files ?? [])
          event.target.value = ''
        }}
      />
      {hasFiles && multiple && (
        <button
          type="button"
          className="nodrag flex h-9 items-center px-2 text-sm font-medium text-editor-text hover:text-white"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => inputRef.current?.click()}
        >
          + 添加更多{accept === 'image' ? '图片' : accept === 'video' ? '视频' : '素材'}
        </button>
      )}
      <label className="nodrag flex h-10 items-center gap-2 rounded-md border border-card-border bg-[#08080c] px-3 text-xs text-editor-text transition-colors focus-within:border-editor-muted">
        <Link className="size-4 shrink-0 text-editor-muted" strokeWidth={1.7} />
        <input
          value={link}
          placeholder={`粘贴${acceptText}链接`}
          onPointerDown={(event) => event.stopPropagation()}
          onChange={(event) => setLink(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            const next = link.trim()
            if (!next) return
            onChange([linkedFileRecord(next)])
            setLink('')
          }}
          className="min-w-0 flex-1 bg-transparent text-xs text-editor-text placeholder:text-editor-muted"
        />
      </label>
    </div>
  )
}

function fileRecordKind(file: LocalFileRecord): 'image' | 'video' | 'file' {
  const mimeKind = mediaKindFromMime(file.type)
  if (mimeKind !== 'file') return mimeKind
  const nameKind = mediaKindFromName(file.name)
  if (nameKind !== 'file') return nameKind
  return mediaKindFromName(file.url)
}
