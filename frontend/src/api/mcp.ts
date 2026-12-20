import http from '@/lib/http'
import type { McpEnv } from '@/lib/canvasPairing'
import { workspaceRequest } from '@/stores/workspacePrefs'

export type ServerMcpGrant = {
  id: string
  scope: 'workspace'
  workspaceId: string | null
  env: McpEnv
  origin: string
  code: string
  port: number
  expires: number
  expiresAt: string
  createdAt?: string
}

export type ServerMcpAgent = {
  id: string
  recordId?: string
  client: string
  name: string
  tokenPrefix: string
  env: McpEnv
  origin: string
  expires: number
  expiresAt: string
  lastSeenAt?: string | null
  createdAt?: string
}

export type ServerMcpState = {
  env: McpEnv
  origin: string
  grant: ServerMcpGrant | null
  agents: ServerMcpAgent[]
}

export type CreatedMcpAgent = {
  env: McpEnv
  origin: string
  agentToken: string
  grant: ServerMcpGrant
  agent: ServerMcpAgent
}

export type RotatedMcpAgent = {
  env: McpEnv
  origin: string
  agentToken: string
  agent: ServerMcpAgent
}

const silentConfig = () => ({ ...workspaceRequest(), inlineErrors: true, working: false })

export async function getMcpState(origin: string): Promise<ServerMcpState | null> {
  const resp = await http.get<ServerMcpState, ServerMcpState>('/mcp/state', {
    ...silentConfig(),
    params: { origin },
  })
  if (!resp || typeof resp !== 'object' || !('grant' in resp) || typeof resp.origin !== 'string') return null
  return resp
}

export async function createMcpGrant(origin: string, opts: { code?: string; rotate?: boolean } = {}): Promise<ServerMcpState | null> {
  const resp = await http.post<ServerMcpState, ServerMcpState>('/mcp/grants', { origin, ...opts }, silentConfig())
  if (!resp || typeof resp !== 'object' || !('grant' in resp)) return null
  return resp
}

export async function revokeMcpGrant(origin: string): Promise<void> {
  await http.delete('/mcp/grants/current', { ...silentConfig(), params: { origin } })
}

export async function createMcpAgent(payload: { origin: string; client: string; name: string; agentUid?: string }): Promise<CreatedMcpAgent> {
  return http.post<CreatedMcpAgent, CreatedMcpAgent>('/mcp/agents', payload, { ...workspaceRequest(), inlineErrors: true })
}

export async function revokeMcpAgent(id: string): Promise<void> {
  await http.delete('/mcp/agents/' + encodeURIComponent(id), { ...workspaceRequest(), inlineErrors: true })
}

export async function rotateMcpAgent(id: string): Promise<RotatedMcpAgent> {
  return http.post<RotatedMcpAgent, RotatedMcpAgent>('/mcp/agents/' + encodeURIComponent(id) + '/rotate', {}, { ...workspaceRequest(), inlineErrors: true })
}
