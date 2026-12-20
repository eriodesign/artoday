import http from '@/lib/http'
import { workspaceRequest } from '@/stores/workspacePrefs'
import type { Project, ProjectFolder } from '@/types/project'

export const priorProjects = () => http.get<Project[], Project[]>('/projects?personal=1')

export const listProjects = (scope?: 'trash') =>
  http.get<Project[], Project[]>(scope ? '/projects?scope=trash' : '/projects', workspaceRequest())

export const createProject = (data: { name: string; folder_id?: string | null; description?: string; width?: number; height?: number }) =>
  http.post<Project, Project>('/projects', data, workspaceRequest())

export const getProject = (id: string) => http.get<Project, Project>(`/projects/${id}`)

export const updateProject = (id: string, data: Partial<Project>) =>
  http.put<Project, Project>(`/projects/${id}`, data)

export const deleteProject = (id: string) =>
  http.delete<{ id: string; deleted: boolean }, { id: string; deleted: boolean }>(`/projects/${id}`)

export const duplicateProject = (id: string) =>
  http.post<Project, Project>(`/projects/${id}/duplicate`)

export const listFolders = () =>
  http.get<ProjectFolder[], ProjectFolder[]>('/project-folders', workspaceRequest())

export const createFolder = (name: string) =>
  http.post<ProjectFolder, ProjectFolder>('/project-folders', { name }, workspaceRequest())

export const renameFolder = (id: string, name: string) =>
  http.put<ProjectFolder, ProjectFolder>('/project-folders/' + id, { name }, workspaceRequest())

export const deleteFolder = (id: string) =>
  http.delete('/project-folders/' + id, workspaceRequest())

export const moveProject = (id: string, folder_id: string | null) =>
  http.put<Project, Project>('/projects/' + id + '/folder', { folder_id }, workspaceRequest())
