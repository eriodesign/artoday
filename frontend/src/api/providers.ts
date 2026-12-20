import http from '@/lib/http'

export interface AiProvider {
  id: string
  name: string
  kind: 'llm' | 'image' | 'video' | 'multi' | string
  display_name: string
  priority: number
  status: 'active' | 'experimental' | 'disabled' | string
}

export interface RustAIStatus {
  base_url: string
  provider_id: string
  online: boolean
  has_api_key: boolean
  balance_usd: number | null
  total_models: number
  modality_counts: {
    text: number
    vision: number
    image: number
    video: number
  }
  service?: string
  api_version?: string
  latency_ms?: number
  error?: string
}

export interface RustAIModel {
  id: string
  code: string
  display_name: string
  provider: string
  modality: 'text' | 'vision' | 'image' | 'video'
  estimated_usd: number
  capabilities: string[]
}

export interface RustAIModelsResponse {
  base_url: string
  total: number
  models: RustAIModel[]
}

export const listProviders = () =>
  http.get<AiProvider[], AiProvider[]>('/providers')

export const fetchRustAIStatus = () =>
  http.get<RustAIStatus, RustAIStatus>('/rust-ai/status')

export const fetchRustAIModels = (modality?: string, refresh = false) =>
  http.get<RustAIModelsResponse, RustAIModelsResponse>('/rust-ai/models', {
    params: { modality, refresh: refresh ? 1 : undefined },
  } as any)
