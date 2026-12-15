import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false
  const normalized = remoteAddress.trim().toLowerCase()
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  )
}

function isLocalhostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  const raw = hostHeader.trim().toLowerCase()
  if (!raw) return false
  try {
    const parsed = new URL(`http://${raw}`)
    return LOOPBACK_HOSTS.has(parsed.hostname)
  } catch {
    return false
  }
}

function isAllowedLocalOrigin(originHeader: string, hostHeader: string | undefined): boolean {
  try {
    const parsed = new URL(originHeader)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return false
    if (hostHeader && parsed.host.toLowerCase() !== hostHeader.trim().toLowerCase()) {
      return false
    }
    return true
  } catch {
    return false
  }
}

function sendGuardError(res: ServerResponse, statusCode: number, error: string) {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify({ error }))
}

/**
 * Enforces loopback-only access, Host allowlist, same-origin checks, and
 * JSON Content-Type validation on Vite dev-only filesystem write endpoints.
 */
export function enforceLocalDevApiGuard(
  req: IncomingMessage,
  res: ServerResponse,
  options: { requireJsonOnMutation?: boolean } = {}
): boolean {
  const { requireJsonOnMutation = true } = options
  const host = typeof req.headers.host === 'string' ? req.headers.host : ''

  if (!isLocalhostHeader(host) || !isLoopbackAddress(req.socket?.remoteAddress)) {
    sendGuardError(res, 403, '本地开发写接口仅允许通过本机回环地址（localhost）访问。')
    return false
  }

  const method = (req.method || 'GET').toUpperCase()
  if (MUTATION_METHODS.has(method)) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : ''
    if (origin && !isAllowedLocalOrigin(origin, host)) {
      sendGuardError(res, 403, '拒绝跨站 Origin 对本地开发接口发起写入请求。')
      return false
    }

    const fetchSite =
      typeof req.headers['sec-fetch-site'] === 'string'
        ? req.headers['sec-fetch-site'].trim().toLowerCase()
        : ''
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      sendGuardError(res, 403, '拒绝跨站写入请求（Sec-Fetch-Site 校验失败）。')
      return false
    }

    if (requireJsonOnMutation) {
      const contentType =
        typeof req.headers['content-type'] === 'string'
          ? req.headers['content-type'].trim().toLowerCase()
          : ''
      if (!contentType.startsWith('application/json')) {
        sendGuardError(res, 415, '写入接口仅接受 application/json 请求体。')
        return false
      }
    }
  }

  return true
}

/**
 * Creates a FIFO async mutex to serialize read-modify-write disk operations.
 */
export function createSerializedRunner() {
  let chain: Promise<unknown> = Promise.resolve()
  return function runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = chain.then(task, task)
    chain = next.catch(() => {})
    return next
  }
}

/**
 * Atomically writes UTF-8 text to disk via temp file + rename to prevent JSON truncation.
 */
export async function atomicWriteUtf8(targetPath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmpPath, content, 'utf8')
    await fs.rename(tmpPath, targetPath)
  } catch (err) {
    try {
      await fs.unlink(tmpPath)
    } catch {
      // Ignore cleanup errors
    }
    throw err
  }
}
