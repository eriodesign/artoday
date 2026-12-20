import http from '@/lib/http'

/** Brand presets use ai_brand_kits with common settings stored in metadata_json. */
export interface BrandPresetValues {
  logo?: string
  colors?: string[]
  font?: string
  platform?: string
  language?: string
  text_style?: string
  resolution?: string
  talent_id?: string
  tone?: string
  is_default?: boolean
}

export interface BrandKit {
  id: string
  name: string
  metadata_json: BrandPresetValues | null
  updated_at: string
}

export const listBrandKits = () => http.get<any, BrandKit[]>('/brand-kits')
export const createBrandKit = (name: string, values: BrandPresetValues) => http.post<any, BrandKit>('/brand-kits', { name, metadata_json: values })
export const updateBrandKit = (id: string, name: string, values: BrandPresetValues) => http.put<any, BrandKit>(`/brand-kits/${id}`, { name, metadata_json: values })
export const deleteBrandKit = (id: string) => http.delete(`/brand-kits/${id}`)
