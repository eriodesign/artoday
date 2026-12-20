import http from '@/lib/http'
import type { Locale } from '@/i18n'
import type { BoardDoc } from '@/types/board'

export type CommunityMedia = { type: 'image' | 'video'; url: string }
export type CommunityAccess = 'reference' | 'free' | 'paid'
export type CommunityPost = {
  id: string
  source: 'user' | 'system'
  author: string
  mine: boolean
  title: string
  body: string
  link: string
  example_app: string
  translations?: Partial<Record<Locale, { title: string; body: string }>>
  kind: 'text' | 'image' | 'video'
  preview: CommunityMedia[]
  access: CommunityAccess
  price: number
  saved: boolean
  saves: number
  remixes: number
  unlocked: boolean
  copy_id: string | null
  elements: number
  media: number
  created_at: string
}

export type CommunityInput = Pick<CommunityPost, 'title' | 'body' | 'link' | 'price' | 'access'> & {
  consent: boolean
  preview: string[]
  project_id?: string
  revision?: string
}

export const communityFeed = (params: Record<string, string>) =>
  http.get<unknown, { items: CommunityPost[]; more: boolean }>('/community', { params })

export const communityCanvas = (id: string) =>
  http.get<unknown, { revision: string; canvas_json: BoardDoc }>('/projects/' + id + '/canvas')

export const publishPost = (input: CommunityInput, management: boolean) =>
  http.post<unknown, { id: string }>(management ? '/bm/community' : '/community', input)

export const removePost = (id: string, management: boolean) =>
  http.delete((management ? '/bm/community/' : '/community/') + id)

export const savePost = (id: string, saved: boolean) =>
  http.put('/community/' + id + '/save', { saved })

export const revokeRemix = (id: string) => http.delete('/community/' + id + '/snapshot')

export const remixPost = (id: string, price: number) =>
  http.post<unknown, { project_id: string; charged: number }>('/community/' + id + '/remix', { expected_price: price })
