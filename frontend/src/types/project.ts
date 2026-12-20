export interface Project {
  id: string
  team_role?: 'editor' | 'viewer'
  user_id: string
  folder_id?: string | null
  name: string
  description: string | null
  cover_asset_id: number | null
  cover_url: string | null
  created_at: string
  updated_at: string
}

export type ProjectFolder = Pick<Project, 'id' | 'name' | 'created_at' | 'updated_at'>
