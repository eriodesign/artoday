import http from '@/lib/http'
import type { EngineModel } from '@/lib/models'

export interface EngineStatus {
  engine_name?: string
  online: boolean
  has_api_key: boolean
  balance_usd: number | null
  total_models: number
  modality_counts: Record<string, number>
  api_version?: string
  latency_ms?: number
  provider_id?: string
  error?: string
}

export interface EngineModelsResponse {
  defaults?: Record<string, string>
  total: number
  models: EngineModel[]
}

// Try /engine/* first and fall back to /rust-ai/* on older servers.
async function getWithFallback<T>(path: string, legacy: string, params?: Record<string, any>): Promise<T> {
  try {
    return await http.get<T, T>(path, { params })
  } catch (err) {
    return await http.get<T, T>(legacy, { params })
  }
}

export const fetchEngineStatus = () =>
  getWithFallback<EngineStatus>('/engine/status', '/rust-ai/status')

export const fetchEngineModels = (refresh = false) =>
  getWithFallback<EngineModelsResponse>('/engine/models', '/rust-ai/models', refresh ? { refresh: 1 } : undefined)

export interface UploadedAsset {
  id: string
  url: string
  type: string
  mime_type: string
  width: number | null
  height: number | null
  duration?: number | null
  original_filename?: string
}

export const uploadAsset = (
  file: Blob,
  projectId?: string | null,
  filename = 'upload.png',
  onProgress?: (pct: number) => void,
) => {
  const form = new FormData()
  form.append('file', file, (file as File).name || filename)
  if (projectId) form.append('project_id', String(projectId))
  return http.post<UploadedAsset, UploadedAsset>('/assets/upload', form, {
    timeout: 120_000,
    ...(onProgress && {
      onUploadProgress: (ev) => {
        if (!ev.total) return
        onProgress(Math.max(0, Math.min(100, Math.round((ev.loaded / ev.total) * 100))))
      },
    }),
  })
}
