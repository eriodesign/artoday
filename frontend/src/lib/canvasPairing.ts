export const pairingLifetime = 365 * 24 * 60 * 60 * 1000

const hex = (bytes: Uint8Array) => Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('')
const random = () => hex(crypto.getRandomValues(new Uint8Array(16)))
const encode = (text: string) => new TextEncoder().encode(text)

export function issuePairingCode(now = Date.now()) {
  // The browser chooses the rendezvous port. No network service receives the code.
  const port = 20000 + crypto.getRandomValues(new Uint16Array(1))[0] % 24000
  const expires = now + pairingLifetime
  return { code: 'AT3-' + port + '-' + expires + '-' + random(), expires, port }
}

export function parsePairingCode(input: string, now = Date.now()) {
  const match = /^AT3-(\d{5})-(\d{13})-[a-f0-9]{32}$/.exec(input)
  if (!match) return null
  const port = Number(match[1])
  const expires = Number(match[2])
  if (port < 20000 || port >= 44000 || expires <= now || expires > now + pairingLifetime) return null
  return { port, expires }
}

export type McpEnv = 'dev' | 'prod'
export type McpEnvironment = {
  env: McpEnv
  origin: string
  host: string
  label: string
  serverName: string
  tokenPrefix: 'atm_dev_' | 'atm_prod_'
}

export function isLoopbackHostname(hostname: string) {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname.toLowerCase())
}

export function mcpEnvironment(url = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:5173'): McpEnvironment {
  try {
    const parsed = new URL(url)
    const dev = isLoopbackHostname(parsed.hostname)
    return {
      env: dev ? 'dev' : 'prod',
      origin: parsed.origin,
      host: parsed.host,
      label: dev ? '开发环境' : '线上环境',
      serverName: dev ? 'artoday_canvas_dev' : 'artoday_canvas',
      tokenPrefix: dev ? 'atm_dev_' : 'atm_prod_',
    }
  } catch {
    return {
      env: 'dev',
      origin: 'http://127.0.0.1:5173',
      host: '127.0.0.1:5173',
      label: '开发环境',
      serverName: 'artoday_canvas_dev',
      tokenPrefix: 'atm_dev_',
    }
  }
}

export function canvasInstallPrompt(url: string, code: string, assistant?: { client: string; name: string }) {
  const { origin, protocol, hostname } = new URL(url)
  const local = protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  if ((protocol !== 'https:' && !local) || !/^[a-z0-9._-]+$|^\[[a-f0-9:]+\]$/i.test(hostname) || !parsePairingCode(code)) {
    throw new Error('无效的站点或配对号')
  }
  const { serverName, label } = mcpEnvironment(origin)
  const client = assistant ? `，ARTODAY_CLIENT=${assistant.client}` : ''
  const name = assistant ? `agentName=${JSON.stringify(assistant.name)}` : '能区分你身份的 agentName（客户端名称和分工）'
  return `请按 ${origin}/mcp.txt 在本机安装或更新 ${serverName} MCP（${label}${client}）。使用 Artoday 配对号 ${code} 调用 canvas_connect，传入 code 和${name}。仅连接当前画布。工具未加载或版本旧时直接执行说明中的 --pair。连接成功只回复你的名称、连接状态、环境和授权范围，不要回显配对号。`
}

export function canvasTokenInstallPrompt(url: string, token: string, client: string, agentName: string) {
  const info = mcpEnvironment(url)
  const expected = info.env === 'dev' ? /^atm_dev_[a-f0-9]{48}$/ : /^atm_prod_[a-f0-9]{48}$/
  if (!expected.test(token)) throw new Error('无效的助手令牌或环境不匹配')
  return `请按 ${info.origin}/mcp.txt 在本机配置 ${info.serverName} MCP（${info.label}，ARTODAY_ORIGIN=${info.origin}，ARTODAY_CLIENT=${client}），使用专属助手令牌 ${token} 调用 canvas_connect 的 token 参数验证工作空间连接（助手名称 ${JSON.stringify(agentName)}）。工具未加载时用 --pair 经标准输入绑定。请勿将令牌写入项目、命令行参数或日志。已配置 ARTODAY_AGENT_TOKEN 时请保持一致。连接成功只回复你的名称、连接状态、环境和授权范围，不要回显令牌。`
}

// A random loopback port may belong to another application. Verify the relay
// before granting it access, using independent nonces and role-bound proofs.
export async function browserHandshake(origin: string, code: string) {
  const nonce = random()
  const digest = await crypto.subtle.digest('SHA-256', encode(origin + '|' + code))
  const key = await crypto.subtle.importKey('raw', digest, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sign = async (message: string) => hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encode(message))))
  return {
    nonce,
    async respond(challenge: string, proof: string) {
      if (!/^[a-f0-9]{32}$/.test(challenge)) return null
      const payload = 'browser|' + nonce + '|' + challenge
      if (proof !== await sign('relay|' + payload)) return null
      return sign('join|' + payload)
    },
  }
}
