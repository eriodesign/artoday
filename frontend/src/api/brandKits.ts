import http from '@/lib/http'

/** 品牌预设（CLAUDE.md §35 N4）：后端品牌包（ai_brand_kits），常用设置放在 metadata_json 里 */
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
