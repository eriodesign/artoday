// The shared loopback relay holds a single browser connection. Native tools
// and one-shot commands use the same protocol, including on first install.
import { spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { WebSocket } from 'ws'

export const origin = process.env.ARTODAY_ORIGIN || 'http://127.0.0.1:5173'
const isLoopbackHost = host => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host.toLowerCase())
export function originEnv(raw = origin) {
  const site = URL.canParse(raw) && new URL(raw)
  return site && !isLoopbackHost(site.hostname) ? 'prod' : 'dev'
}
export const envName = originEnv(origin)
const client = process.env.ARTODAY_CLIENT || 'mcp'
const profile = process.env.ARTODAY_AGENT?.trim()
const envAgentToken = process.env.ARTODAY_AGENT_TOKEN?.trim()
const hash = value => createHash('sha256').update(value).digest('hex')
const directory = join(homedir(), '.artoday', 'mcp', 'run')
const sessionPath = name => join(directory, `v3-${envName}-${hash(JSON.stringify([origin, client, name]))}.json`)
const legacySessionPath = name => join(directory, 'v3-' + hash(JSON.stringify([origin, client, name])) + '.json')
const path = sessionPath(profile)
const legacyPath = legacySessionPath(profile)
const lifetime = 365 * 24 * 60 * 60 * 1000
const clockSkew = 5 * 60 * 1000
const agentTokenRe = /^atm_(dev|prod)_[a-f0-9]{48}$/
const missing = '请在 Artoday 的 MCP 面板选择助手，点击「复制连接指令」并发送给该助手，由助手调用 canvas_connect。'
const failed = '本机连接未通过验证。请检查 Artoday 站点和连接指令，并保持页面打开。'
const instance = randomUUID()
const nonce = () => randomBytes(16).toString('hex')
const sign = (key, data) => createHmac('sha256', Buffer.from(key, 'hex')).update(data).digest('hex')
const matches = (a, b) => typeof b === 'string' && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))

function checkConfig() {
  const site = URL.canParse(origin) && new URL(origin)
  if (!site || origin !== site.origin || !(site.protocol === 'https:' ||
    (site.protocol === 'http:' && isLoopbackHost(site.hostname)))) {
    throw new Error('请将 ARTODAY_ORIGIN 设为 Artoday 的 HTTPS 或本机开发站点地址。')
  }
  if (!/^[\w.-]{1,48}$/.test(client)) throw new Error('ARTODAY_CLIENT 必须为客户端标识。')
}

function checkPrivate(filename, directory = false) {
  const stat = lstatSync(filename)
  if (!(directory ? stat.isDirectory() : stat.isFile()) ||
    (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error('本机配对会话目录权限不安全。')
  }
}

function readSessionFile(file) {
  try {
    checkPrivate(dirname(file), true)
    checkPrivate(file)
    const session = JSON.parse(readFileSync(file, 'utf8'))
    if (session.origin && session.origin !== origin) return undefined
    if (session.env && session.env !== envName) return undefined
    if (Number.isInteger(session.port) && session.port >= 20000 && session.port < 44000 &&
      /^[a-f0-9]{64}$/.test(session.key) && session.expires > Date.now()) return session
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

function readSession() {
  return readSessionFile(path) ?? readSessionFile(legacyPath)
}

function saveSession(session, targetPath) {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 })
  checkPrivate(dirname(targetPath), true)
  const tmp = targetPath + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify({ ...session, env: envName, origin }), { flag: 'wx', mode: 0o600 })
  renameSync(tmp, targetPath)
}

function removeSessionFile(file) {
  try {
    checkPrivate(file)
    unlinkSync(file)
  } catch { /* File may already be gone. */ }
}

// Only discard profiles for this grant. Another site or a rotated grant
// may already have registered a different profile on the same computer.
export function forgetGrant(key) {
  try {
    checkPrivate(directory, true)
    for (const entry of readdirSync(directory)) {
      if (!/^v3-(?:(?:dev|prod)-)?[0-9a-f]{64}\.json$/.test(entry)) continue
      const filename = join(directory, entry)
      try {
        checkPrivate(filename)
        if (JSON.parse(readFileSync(filename, 'utf8')).key === key) unlinkSync(filename)
      } catch { /* A concurrent update may have replaced the profile. */ }
    }
  } catch { /* Closing the relay must not depend on filesystem access. */ }
}

function forgetAgentSession(key, agentId, tokenPrefix) {
  try {
    checkPrivate(directory, true)
    for (const entry of readdirSync(directory)) {
      if (!/^v3-(?:(?:dev|prod)-)?[0-9a-f]{64}\.json$/.test(entry)) continue
      const filename = join(directory, entry)
      try {
        checkPrivate(filename)
        const data = JSON.parse(readFileSync(filename, 'utf8'))
        if (data.key === key && data.agent?.id === agentId && (!tokenPrefix || data.agent?.tokenPrefix === tokenPrefix)) {
          unlinkSync(filename)
        }
      } catch { /* Ignore concurrent updates. */ }
    }
  } catch { /* Best-effort cleanup. */ }
}

function validateAgentTokenEnv(token) {
  const m = agentTokenRe.exec(token)
  if (!m) throw new Error('无效的助手令牌格式（须为 atm_dev_ 或 atm_prod_ 开头）。')
  const tokenEnv = m[1]
  if (tokenEnv !== envName) {
    const err = new Error(tokenEnv === 'dev'
      ? `令牌环境不匹配：此令牌属于本机开发环境 (dev)，不能用于线上站点 ${origin}。`
      : `令牌环境不匹配：此令牌属于线上环境 (prod)，不能用于本机开发站点 ${origin}。`)
    err.fatal = true
    throw err
  }
  return tokenEnv
}

async function resolveAgentToken(token) {
  validateAgentTokenEnv(token)
  let res
  try {
    res = await fetch(origin + '/api/mcp/resolve', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ origin }),
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    const err = new Error(`无法连接 ${origin} 验证助手令牌，请检查网络或服务是否启动。`)
    err.fatal = false
    throw err
  }
  let body = null
  try { body = await res.json() } catch { /* non-JSON error */ }
  const msg = body?.message || body?.data?.message || `验证助手令牌失败（HTTP ${res.status}）`
  if (res.status === 401 || res.status === 403) {
    const err = new Error(msg)
    err.fatal = true
    throw err
  }
  if (!res.ok || (body && 'code' in body && body.code !== 0)) {
    const err = new Error(msg)
    err.fatal = false
    throw err
  }
  const data = body && 'data' in body ? body.data : body
  if (!data?.grant?.port || !data?.grant?.relayKey || !data?.agent?.id || !data?.agent?.name) {
    const err = new Error('站点返回了无效的助手令牌配置。')
    err.fatal = false
    throw err
  }
  if (data.env !== envName || data.origin !== origin) {
    const err = new Error(`站点环境不匹配：令牌绑定 ${data.origin} (${data.env})，当前为 ${origin} (${envName})。`)
    err.fatal = true
    throw err
  }
  return {
    port: Number(data.grant.port),
    expires: Number(data.grant.expires),
    key: data.grant.relayKey,
    env: data.env,
    origin: data.origin,
    agentToken: token,
    agent: {
      id: data.agent.id,
      client: data.agent.client || client,
      name: data.agent.name,
      tokenPrefix: data.agent.tokenPrefix,
      env: data.env,
    },
  }
}

function credentials(code) {
  const match = /^AT3-(\d{5})-(\d{13})-[a-f0-9]{32}$/.exec(code)
  if (!match || +match[1] < 20000 || +match[1] >= 44000) throw new Error(missing)
  const expires = Number(match[2])
  if (expires <= Date.now() || expires > Date.now() + lifetime + clockSkew) throw new Error('配对号已过期或无效。')
  return { port: Number(match[1]), expires, key: hash(origin + '|' + code), env: envName, origin }
}

export function challenge(socket, key, role, requestNonce, verified) {
  const salt = nonce()
  const payload = role + '|' + requestNonce + '|' + salt
  socket.send(JSON.stringify({ challenge: salt, proof: sign(key, 'relay|' + payload) }))
  const timeout = setTimeout(() => socket.terminate(), 5000)
  socket.once('close', () => clearTimeout(timeout))
  socket.once('message', raw => {
    clearTimeout(timeout)
    try {
      const data = JSON.parse(raw.toString())
      if (!matches(sign(key, 'join|' + payload), data.proof)) return socket.terminate()
      verified(data)
    } catch { socket.terminate() }
  })
}

function startRelay({ port, key, expires }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [process.argv[1], '--bridge'], {
      detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { HOME: homedir(), USERPROFILE: homedir(), SystemRoot: process.env.SystemRoot, ARTODAY_ORIGIN: origin },
    })
    let settled = false
    const done = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      fn(value)
    }
    const timeout = setTimeout(() => {
      child.kill()
      done(reject, new Error('本机连接器启动失败。'))
    }, 8000)
    child.on('error', err => done(reject, err))
    child.once('exit', () => done(reject, new Error('本机连接器启动失败。')))
    child.once('message', message => {
      if (child.connected) child.disconnect()
      child.unref()
      // Simultaneous first connections can race to bind. Both must still
      // authenticate against the winner before sending any command.
      if (message === 'ready' || message === 'EADDRINUSE') done(resolve, message)
      else done(reject, new Error(failed))
    })
    child.send({ port, key, expires })
  })
}

const refused = Symbol('refused')
function call(session, name, args) {
  return new Promise((resolve, reject) => {
    const requestNonce = nonce()
    const socket = new WebSocket('ws://127.0.0.1:' + session.port + '/control', requestNonce, {
      handshakeTimeout: 3000, maxPayload: 2 ** 20,
    })
    let challenged = false
    let sent = false
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      fn(value)
    }
    const timeout = setTimeout(() => socket.terminate(), 80000)
    socket.on('error', err => {
      if (!challenged && !sent && (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET')) {
        return finish(resolve, refused)
      }
      finish(reject, new Error(failed))
    })
    socket.once('close', () => {
      if (!challenged && !sent) return finish(resolve, refused)
      finish(reject, new Error('本机连接已断开，重试写入前请先检查画布。'))
    })
    socket.on('message', raw => {
      try {
        const data = JSON.parse(raw.toString())
        if (!sent) {
          challenged = true
          const payload = 'agent|' + requestNonce + '|' + data.challenge
          if (!matches(sign(session.key, 'relay|' + payload), data.proof)) throw new Error(failed)
          sent = true
          socket.send(JSON.stringify({ proof: sign(session.key, 'join|' + payload), agent: session.agent, name, args }))
          return
        }
        if (data.error) finish(reject, new Error(data.error))
        else finish(resolve, data.result)
      } catch (err) { finish(reject, err) }
      socket.close()
    })
  })
}

let current
let watching = false
let watchTarget = null
let watchSocket = null
let watchTimer = null
let watchAttempt = 0
let watchGen = 0

function safeReadSession() {
  try { return readSession() } catch { return undefined }
}

function stopCurrentWatch(gen) {
  if (gen !== watchGen) return
  watchTarget = null
  clearTimeout(watchTimer)
  watchTimer = null
}

function scheduleWatcher(gen) {
  if (!watching || gen !== watchGen || !watchTarget) return
  if (watchTarget.expires <= Date.now()) return stopCurrentWatch(gen)
  const saved = safeReadSession()
  if (!saved || saved.key !== watchTarget.key) {
    if (current?.key === watchTarget.key) current = undefined
    return stopCurrentWatch(gen)
  }
  clearTimeout(watchTimer)
  const delayMs = Math.min(15_000, 1000 * 2 ** Math.min(watchAttempt++, 4))
  watchTimer = setTimeout(() => {
    watchTimer = null
    void connectWatcher(gen)
  }, delayMs)
  watchTimer.unref()
}

async function connectWatcher(gen, spawned = false) {
  if (!watching || gen !== watchGen || !watchTarget) return
  const target = watchTarget
  if (target.expires <= Date.now()) return stopCurrentWatch(gen)
  const saved = safeReadSession()
  if (!saved || saved.key !== target.key) {
    if (current?.key === target.key) current = undefined
    return stopCurrentWatch(gen)
  }
  const requestNonce = nonce()
  let socket
  try {
    socket = new WebSocket('ws://127.0.0.1:' + target.port + '/watch', requestNonce, {
      handshakeTimeout: 3000, maxPayload: 64 * 1024,
    })
  } catch {
    return scheduleWatcher(gen)
  }
  watchSocket = socket
  let authed = false
  let revoked = false
  let revokedInfo = null
  let unsupported = false
  let refusedErr = false
  let handled = false
  const onEnd = async () => {
    if (handled) return
    handled = true
    if (watchSocket === socket) watchSocket = null
    if (!watching || gen !== watchGen || watchTarget !== target) return
    if (revoked) {
      if (revokedInfo?.agentId) forgetAgentSession(target.key, revokedInfo.agentId, revokedInfo.tokenPrefix)
      if (current?.key === target.key) current = undefined
      return stopCurrentWatch(gen)
    }
    if (unsupported) return stopCurrentWatch(gen)
    const stillSaved = safeReadSession()
    if (!stillSaved || stillSaved.key !== target.key || stillSaved.expires <= Date.now()) {
      if (current?.key === target.key) current = undefined
      return stopCurrentWatch(gen)
    }
    if (refusedErr && !spawned) {
      try {
        await startRelay(target)
        if (!watching || gen !== watchGen || watchTarget !== target) return
        return void connectWatcher(gen, true)
      } catch {
        return scheduleWatcher(gen)
      }
    }
    scheduleWatcher(gen)
  }
  socket.on('unexpected-response', () => {
    // An older relay binary without /watch rejects with 401; stop passively without disturbing RPCs.
    unsupported = true
    socket.terminate()
  })
  socket.on('error', err => {
    if (!authed && (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET')) refusedErr = true
  })
  socket.once('close', () => { void onEnd() })
  socket.on('message', raw => {
    try {
      const data = JSON.parse(raw.toString())
      if (!authed) {
        const payload = 'watch|' + requestNonce + '|' + data.challenge
        if (!matches(sign(target.key, 'relay|' + payload), data.proof)) {
          unsupported = true
          return socket.terminate()
        }
        authed = true
        const join = { proof: sign(target.key, 'join|' + payload) }
        if (target.agent) join.agent = target.agent
        socket.send(JSON.stringify(join))
        return
      }
      if (data.type === 'watching') {
        watchAttempt = 0
      } else if (data.type === 'revoked') {
        revoked = true
        revokedInfo = data
        socket.terminate()
      }
    } catch {
      socket.terminate()
    }
  })
}

function syncWatcher(session) {
  if (!watching || !session || session.expires <= Date.now()) return
  const same = watchTarget &&
    watchTarget.key === session.key &&
    watchTarget.port === session.port &&
    watchTarget.agent?.id === session.agent?.id &&
    watchTarget.agent?.name === session.agent?.name &&
    watchTarget.agent?.tokenPrefix === session.agent?.tokenPrefix
  if (same && (watchSocket?.readyState === WebSocket.OPEN || watchSocket?.readyState === WebSocket.CONNECTING)) return
  watchGen++
  watchTarget = { port: session.port, key: session.key, expires: session.expires, agent: session.agent }
  watchAttempt = 0
  clearTimeout(watchTimer)
  watchTimer = null
  const prev = watchSocket
  watchSocket = null
  if (prev) {
    try { prev.close() } catch {}
  }
  void connectWatcher(watchGen)
}

async function warmWatcher() {
  try {
    checkConfig()
    const saved = current ?? safeReadSession()
    const token = envAgentToken || saved?.agentToken
    if (token && agentTokenRe.test(token)) {
      try {
        const resolved = await resolveAgentToken(token)
        if (!watching) return
        saveSession(resolved, path)
        current = resolved
        syncWatcher(resolved)
        return
      } catch (err) {
        if (err?.fatal) {
          if (saved?.agentToken === token) {
            removeSessionFile(path)
            removeSessionFile(legacyPath)
          }
          if (current?.agentToken === token) current = undefined
          return
        }
        // Server temporarily unreachable: fall back to cached loopback session if still valid.
      }
    }
    if (saved && saved.expires > Date.now()) {
      syncWatcher({
        port: saved.port,
        key: saved.key,
        expires: saved.expires,
        agent: saved.agentToken ? saved.agent : current?.agent,
      })
    }
  } catch { /* Startup warming is best-effort; tool calls still surface config errors. */ }
}

export function startWatcher() {
  watching = true
  void warmWatcher()
}

export function stopWatcher() {
  watching = false
  watchGen++
  watchTarget = null
  clearTimeout(watchTimer)
  watchTimer = null
  const socket = watchSocket
  watchSocket = null
  if (socket) {
    try { socket.terminate() } catch {}
  }
}

export async function relayCall(name, args, cli = false) {
  checkConfig()
  const pairing = name === 'canvas_connect'
  const rawToken = pairing && typeof args.token === 'string' ? args.token.trim() : ''
  const rawCode = pairing && typeof args.code === 'string' ? args.code.trim() : ''
  const suppliedToken = rawToken || (agentTokenRe.test(rawCode) ? rawCode : '')
  const code = suppliedToken ? '' : rawCode

  let session
  const saved = readSession()
  const tokenToResolve = suppliedToken || (!code && !current && (envAgentToken || saved?.agentToken)) || (!code && pairing && (current?.agentToken || envAgentToken || saved?.agentToken))
  if (code) {
    session = credentials(code)
  } else if (tokenToResolve) {
    try {
      session = await resolveAgentToken(tokenToResolve)
    } catch (err) {
      if (err?.fatal) {
        if (saved?.agentToken === tokenToResolve) {
          removeSessionFile(path)
          removeSessionFile(legacyPath)
        }
        if (current?.agentToken === tokenToResolve) current = undefined
        throw err
      }
      // If an explicit token was supplied, surface the error; otherwise allow offline fallback to cached session.
      const fallback = current?.agentToken === tokenToResolve ? current : saved?.agentToken === tokenToResolve ? saved : null
      if (suppliedToken || !fallback) throw err
      session = fallback
    }
  } else {
    session = current ?? saved
  }

  if (!session || session.expires <= Date.now()) throw new Error(missing)
  const hasTokenIdentity = Boolean(session.agentToken && session.agent?.id)
  const agentName = hasTokenIdentity
    ? session.agent.name
    : ((pairing && args.agentName?.trim()) || profile || session.agent?.name)
  if (!agentName || agentName.length > 64 || /[\x00-\x1f\x7f]/.test(agentName)) throw new Error('请通过 agentName 说明助手名称和分工。')
  const previous = cli && code ? saved : session
  const id = hasTokenIdentity
    ? session.agent.id
    : (cli && previous?.key === session.key && previous.agent?.name === agentName ? previous.agent.id : instance)
  const agent = {
    id,
    client: hasTokenIdentity ? (session.agent.client || client) : client,
    name: agentName,
    ...(session.agent?.tokenPrefix ? { tokenPrefix: session.agent.tokenPrefix } : {}),
    ...(session.agent?.env ? { env: session.agent.env } : {}),
  }
  let next = { ...session, agent }
  const params = pairing ? {} : args
  let result = await call(next, name, params)
  if (result === refused) {
    // Only a refused connection is retried. Never replay a dispatched write.
    if (next.agentToken) {
      try {
        const refreshed = await resolveAgentToken(next.agentToken)
        next = { ...refreshed, agent: refreshed.agent }
      } catch (err) {
        if (err?.fatal) {
          removeSessionFile(path)
          removeSessionFile(legacyPath)
          current = undefined
          throw err
        }
      }
    } else if (!code) {
      const fresh = readSession()
      if (!fresh || fresh.key !== next.key) {
        current = undefined
        throw new Error(missing)
      }
    }
    const started = await startRelay(next)
    result = await call(next, name, params)
    // A shutting-down relay may briefly hold the port while exiting.
    if (result === refused && started === 'EADDRINUSE') {
      await new Promise(resolve => setTimeout(resolve, 150))
      await startRelay(next)
      result = await call(next, name, params)
    }
  }
  if (result === refused || result === undefined) throw new Error(failed)

  // If the browser automatically minted a persistent 1-year agent_token on first pairing,
  // persist it locally (0600) and never echo the raw secret back into chat output.
  let output = result
  if (pairing && result && typeof result === 'object' && typeof result.agentToken === 'string' && agentTokenRe.test(result.agentToken)) {
    const enrolledAgent = result.agent ? { ...agent, ...result.agent } : agent
    next = {
      ...next,
      agentToken: result.agentToken,
      env: result.env || envName,
      origin: result.origin || origin,
      agent: enrolledAgent,
    }
    const { agentToken: _secret, ...safe } = result
    output = { ...safe, tokenSaved: true }
  }

  if (pairing || next.agentToken) {
    saveSession(next, path)
    // Native STDIO starts with a client ID but no per-conversation CLI profile.
    if (cli && profile && (code || suppliedToken)) saveSession(next, sessionPath())
  }
  current = next
  if (!cli && watching) syncWatcher(next)
  return output
}

export async function runCli(mode) {
  checkConfig()
  if (mode === '--upload') {
    const { stat, readFile } = await import('node:fs/promises')
    const { basename } = await import('node:path')
    const [, , , file, maybeProjectId, ...rest] = process.argv
    if (!file || !/\.(png|jpe?g|webp|mp4|webm|mp3|wav)$/i.test(file)) {
      throw new Error('用法：--upload 图片/视频/音频路径 [项目ID] [--op 节点ID] [--claim 令牌] [--provider 算力来源] [--model 模型名] [--summary 摘要]')
    }
    const info = await stat(file)
    if (!info.isFile() || info.size > 24 * 1024 * 1024) throw new Error('文件不能超过 24 MiB')
    const projectId = maybeProjectId && !maybeProjectId.startsWith('--') ? maybeProjectId : undefined
    const flags = projectId === undefined && maybeProjectId ? [maybeProjectId, ...rest] : rest
    const extra = {}
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i]
      const v = flags[i + 1]
      if (f === '--op' && v) { extra.opId = v; i++ }
      else if (f === '--claim' && v) { extra.claimId = v; i++ }
      else if (f === '--provider' && v) { extra.provider = v; i++ }
      else if (f === '--model' && v) { extra.model = v; i++ }
      else if (f === '--summary' && v) { extra.summary = v; i++ }
      else if (f === '--prompt' && v) { extra.prompt = v; i++ }
      else throw new Error('不支持的参数：' + f)
    }
    return relayCall('canvas_upload', {
      name: basename(file),
      ...(projectId ? { projectId } : {}),
      ...extra,
      data: await readFile(file, 'base64'),
    }, true)
  }
  if (mode === '--pair') {
    if (process.stdin.isTTY) throw new Error('请按 mcp.txt 从标准输入传入配对号或助手令牌。')
    let input = ''
    for await (const chunk of process.stdin) {
      input += chunk
      if (input.length > 256) throw new Error(missing)
    }
    const secret = input.trim()
    if (!secret) throw new Error(missing)
    if (agentTokenRe.test(secret)) {
      return relayCall('canvas_connect', { token: secret, agentName: profile }, true)
    }
    return relayCall('canvas_connect', { code: secret, agentName: profile }, true)
  }
  const name = process.argv[3]
  if (!name) throw new Error('用法：--call 工具名 [JSON 参数]')
  const args = JSON.parse(process.argv[4] ?? '{}')
  if (name === 'canvas_connect' && (args.code || args.token)) throw new Error('请用 --pair 从标准输入传入配对号或助手令牌。')
  return relayCall(name, args, true)
}
