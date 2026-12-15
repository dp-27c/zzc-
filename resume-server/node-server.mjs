import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  WORKER_SAFE_PBKDF2_ITERATIONS,
  packPasswordVault,
  sanitizeAccountVaultData,
  sha256Bytes,
  signOwnerToken,
  signPdfToken,
  toBase64Url,
  unpackPasswordVault,
  unpackVault,
  verifyOwnerToken,
  verifyPasscode,
  verifyPdfToken
} from './vault-format.mjs'

const serverDir = path.dirname(fileURLToPath(import.meta.url))

/**
 * Loads optional local `resume-server/.env` without external dependencies.
 * Existing process.env values take precedence.
 */
async function loadDotEnv(envPath) {
  try {
    const raw = await fs.readFile(envPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eqIdx = trimmed.indexOf('=')
      if (eqIdx <= 0) continue
      const key = trimmed.slice(0, eqIdx).trim()
      let val = trimmed.slice(eqIdx + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      if (!(key in process.env)) {
        process.env[key] = val
      }
    }
  } catch {
    // .env is optional
  }
}

await loadDotEnv(path.join(serverDir, '.env'))

const PORT = Number(process.env.PORT || 8787)
const HOST = process.env.HOST || '127.0.0.1'
const VAULT_PATH = path.resolve(serverDir, process.env.RESUME_VAULT_PATH || './data/resume.vault')
const ACCOUNTS_VAULT_PATH = path.resolve(
  serverDir,
  process.env.ACCOUNTS_VAULT_PATH || './data/accounts.vault'
)
const VAULT_SECRET = (process.env.RESUME_VAULT_SECRET || '').trim()
const ACCOUNTS_VAULT_SECRET = (process.env.ACCOUNTS_VAULT_SECRET || VAULT_SECRET).trim()
const OWNER_PASSCODES = (process.env.OWNER_PASSCODES || process.env.PRIVATE_SPACE_PASSCODES || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)
const RESUME_PASSCODES = (process.env.RESUME_PASSCODES || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || 'https://dp-27c.github.io,http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
)
const TRUST_PROXY = process.env.TRUST_PROXY === 'true'
const RATE_LIMIT_MAX = Math.max(3, Number(process.env.RATE_LIMIT_MAX || 10))
const RATE_LIMIT_WINDOW_MS = Math.max(60_000, Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60_000))
const RATE_LIMIT_MAX_ENTRIES = 500
const TOKEN_TTL_SEC = Math.max(60, Math.min(3600, Number(process.env.PDF_TOKEN_TTL_SEC || 1800)))

class PayloadTooLargeError extends Error {
  constructor(message = '请求体过大。') {
    super(message)
    this.name = 'PayloadTooLargeError'
  }
}

class VaultConflictError extends Error {
  constructor(currentVault) {
    super('密码箱数据已在其他标签页或设备上更新，请刷新最新数据后再保存。')
    this.name = 'VaultConflictError'
    this.currentVault = currentVault
  }
}

if (!VAULT_SECRET && !ACCOUNTS_VAULT_SECRET) {
  console.error('缺少必需环境变量 RESUME_VAULT_SECRET（或 ACCOUNTS_VAULT_SECRET）。')
  process.exit(1)
}
if (OWNER_PASSCODES.length === 0 && RESUME_PASSCODES.length === 0) {
  console.error('缺少访问密钥：请至少配置 OWNER_PASSCODES（私人空间主密钥）或 RESUME_PASSCODES（简历访客密钥）。')
  process.exit(1)
}
if (OWNER_PASSCODES.length === 0) {
  console.warn('提示：未配置 OWNER_PASSCODES，当前仅允许简历访客访问，密码箱无法解锁。')
}

const TOKEN_SECRET =
  (process.env.TOKEN_SECRET || '').trim() ||
  toBase64Url(await sha256Bytes(`resume-token:${VAULT_SECRET || ACCOUNTS_VAULT_SECRET}`))

// Sliding-window failed-attempt limiter per client IP
const failedAttempts = new Map()

function getClientIp(req) {
  if (TRUST_PROXY) {
    const cfIp = req.headers['cf-connecting-ip']
    if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim()
    const realIp = req.headers['x-real-ip']
    if (typeof realIp === 'string' && realIp.trim()) return realIp.trim()
    const xff = req.headers['x-forwarded-for']
    if (typeof xff === 'string' && xff.trim()) {
      const parts = xff.split(',').map(s => s.trim()).filter(Boolean)
      if (parts.length > 0) return parts[parts.length - 1]
    }
  }
  return req.socket.remoteAddress || 'unknown'
}

function checkRateLimit(ip) {
  const now = Date.now()
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  const list = (failedAttempts.get(ip) || []).filter(ts => ts > cutoff)
  if (list.length > 0) {
    failedAttempts.set(ip, list)
  } else {
    failedAttempts.delete(ip)
  }

  if (list.length >= RATE_LIMIT_MAX) {
    const retryAfterSec = Math.max(1, Math.ceil((list[0] + RATE_LIMIT_WINDOW_MS - now) / 1000))
    return { limited: true, retryAfterSec }
  }
  return { limited: false, retryAfterSec: 0 }
}

function pruneFailedAttempts(now) {
  if (failedAttempts.size <= RATE_LIMIT_MAX_ENTRIES) return
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  for (const [key, list] of failedAttempts.entries()) {
    const active = list.filter(ts => ts > cutoff)
    if (active.length === 0) failedAttempts.delete(key)
    else failedAttempts.set(key, active)
  }
  while (failedAttempts.size > RATE_LIMIT_MAX_ENTRIES) {
    const oldestKey = failedAttempts.keys().next().value
    if (oldestKey === undefined) break
    failedAttempts.delete(oldestKey)
  }
}

function recordFailure(ip) {
  const now = Date.now()
  pruneFailedAttempts(now)
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  const list = (failedAttempts.get(ip) || []).filter(ts => ts > cutoff)
  list.push(now)
  failedAttempts.set(ip, list)
}

function clearFailures(ip) {
  failedAttempts.delete(ip)
}

// Auto-reloading decrypted vault caches keyed by file mtimeMs & size
let cachedResumeVault = null
let cachedAccountVault = null
let accountVaultWriteChain = Promise.resolve()

async function getUnpackedResumeVault() {
  const stat = await fs.stat(VAULT_PATH)
  if (cachedResumeVault && cachedResumeVault.mtimeMs === stat.mtimeMs && cachedResumeVault.size === stat.size) {
    return cachedResumeVault.data
  }
  const raw = await fs.readFile(VAULT_PATH)
  const data = await unpackVault(
    new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
    VAULT_SECRET
  )
  cachedResumeVault = { mtimeMs: stat.mtimeMs, size: stat.size, data }
  return data
}

async function getUnpackedAccountVault() {
  let stat
  try {
    stat = await fs.stat(ACCOUNTS_VAULT_PATH)
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      return { version: 1, revision: 0, updatedAt: '', items: [] }
    }
    throw err
  }

  if (cachedAccountVault && cachedAccountVault.mtimeMs === stat.mtimeMs && cachedAccountVault.size === stat.size) {
    return cachedAccountVault.data
  }

  const raw = await fs.readFile(ACCOUNTS_VAULT_PATH)
  const unpacked = await unpackPasswordVault(
    new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
    ACCOUNTS_VAULT_SECRET
  )
  const sanitized = sanitizeAccountVaultData(unpacked.vault)
  cachedAccountVault = { mtimeMs: stat.mtimeMs, size: stat.size, data: sanitized }
  return sanitized
}

function saveEncryptedAccountVault(rawVault, expectedRevision = undefined) {
  const run = async () => {
    const currentVault = await getUnpackedAccountVault()
    const currentRevision = currentVault.revision ?? 0
    if (
      typeof expectedRevision === 'number' &&
      Number.isInteger(expectedRevision) &&
      expectedRevision !== currentRevision
    ) {
      throw new VaultConflictError(currentVault)
    }

    const sanitized = sanitizeAccountVaultData({
      ...(rawVault && typeof rawVault === 'object' ? rawVault : {}),
      revision: currentRevision + 1
    })
    const encryptedBytes = await packPasswordVault({
      vault: sanitized,
      secret: ACCOUNTS_VAULT_SECRET,
      iterations: WORKER_SAFE_PBKDF2_ITERATIONS
    })

    await fs.mkdir(path.dirname(ACCOUNTS_VAULT_PATH), { recursive: true })
    const tmpPath = `${ACCOUNTS_VAULT_PATH}.${crypto.randomBytes(4).toString('hex')}.tmp`
    await fs.writeFile(tmpPath, encryptedBytes)
    await fs.rename(tmpPath, ACCOUNTS_VAULT_PATH)

    const stat = await fs.stat(ACCOUNTS_VAULT_PATH)
    cachedAccountVault = { mtimeMs: stat.mtimeMs, size: stat.size, data: sanitized }
    return sanitized
  }

  const next = accountVaultWriteChain.then(run, run)
  accountVaultWriteChain = next.catch(() => {})
  return next
}

function applySecurityAndCorsHeaders(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Vary', 'Origin')

  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : ''
  if (!origin) return { originAllowed: true }
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    res.setHeader('Access-Control-Max-Age', '600')
    return { originAllowed: true }
  }
  return { originAllowed: false }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v)
  }
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req, maxBytes = 16 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw new PayloadTooLargeError('请求体过大。')
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  return text ? JSON.parse(text) : {}
}

function sanitizePdfFilename(raw) {
  const cleaned = String(raw || 'resume.pdf').trim().replace(/[\\/:*?"<>|\r\n]/g, '_')
  if (!cleaned) return 'resume.pdf'
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`
}

function parseTarget(raw) {
  if (raw === 'space' || raw === 'vault' || raw === 'resume') return raw
  return 'resume'
}

function extractBearerToken(req) {
  const auth = req.headers.authorization || ''
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
}

const server = http.createServer(async (req, res) => {
  try {
    await handleNodeRequest(req, res)
  } catch (err) {
    console.error('Unhandled request error:', err)
    if (!res.headersSent) {
      sendJson(res, 500, { error: '服务端处理请求时发生内部错误。' })
    }
  }
})

async function handleNodeRequest(req, res) {
  const { originAllowed } = applySecurityAndCorsHeaders(req, res)

  if (req.method === 'OPTIONS') {
    res.statusCode = originAllowed ? 204 : 403
    res.end()
    return
  }

  if (!originAllowed) {
    sendJson(res, 403, { error: '请求来源未被允许。' })
    return
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const pathname = url.pathname.replace(/\/+$/, '') || '/'

  if (pathname === '/health' && req.method === 'GET') {
    let hasResumeVault = false
    let hasAccountsVault = false
    try {
      await fs.access(VAULT_PATH)
      hasResumeVault = true
    } catch {
      hasResumeVault = false
    }
    try {
      await fs.access(ACCOUNTS_VAULT_PATH)
      hasAccountsVault = true
    } catch {
      hasAccountsVault = false
    }
    sendJson(res, hasResumeVault || OWNER_PASSCODES.length > 0 ? 200 : 503, {
      ok: hasResumeVault || OWNER_PASSCODES.length > 0,
      mode: 'remote',
      hasData: hasResumeVault,
      hasVaultData: hasAccountsVault,
      vaultWritable: ACCOUNTS_VAULT_SECRET.length >= 8,
      hasOwnerPasscode: OWNER_PASSCODES.length > 0,
      hasResumePasscode: RESUME_PASSCODES.length > 0
    })
    return
  }

  if (pathname === '/unlock' && req.method === 'POST') {
    const ip = getClientIp(req)
    const rate = checkRateLimit(ip)
    if (rate.limited) {
      sendJson(
        res,
        429,
        { error: `尝试次数过多，请在 ${Math.ceil(rate.retryAfterSec / 60)} 分钟后重试。` },
        { 'Retry-After': String(rate.retryAfterSec) }
      )
      return
    }

    let body
    try {
      body = await readJsonBody(req, 8 * 1024)
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message })
        return
      }
      sendJson(res, 400, { error: '无效的 JSON 请求体。' })
      return
    }

    const password = typeof body?.password === 'string' ? body.password : ''
    const target = parseTarget(body?.target)

    const [ownerMatched, resumeMatched] = await Promise.all([
      verifyPasscode(password, OWNER_PASSCODES),
      verifyPasscode(password, RESUME_PASSCODES)
    ])

    const scope = ownerMatched ? 'owner' : resumeMatched ? 'resume' : null
    if (!scope) {
      recordFailure(ip)
      sendJson(res, 401, { error: '访问密钥不正确，请重试。' })
      return
    }

    if (target === 'vault' && scope !== 'owner') {
      sendJson(res, 403, {
        error: '当前输入的是简历访客密钥，无权访问密码箱，请输入私人空间主密钥。',
        scope: 'resume',
        requiredScope: 'owner'
      })
      return
    }

    clearFailures(ip)

    const permissions = scope === 'owner' ? ['space', 'vault', 'resume'] : ['resume']
    let vaultWritable = scope === 'owner' && ACCOUNTS_VAULT_SECRET.length >= 8

    let ownerToken
    let accountVault
    let vaultError
    if (scope === 'owner') {
      const ownerTokenPayload = await signOwnerToken(TOKEN_SECRET, TOKEN_TTL_SEC)
      ownerToken = ownerTokenPayload.token
      try {
        accountVault = await getUnpackedAccountVault()
      } catch (err) {
        console.error('解包 accounts.vault 失败：', err)
        accountVault = { version: 1, revision: 0, updatedAt: '', items: [] }
        vaultWritable = false
        vaultError = '服务端读取密码箱加密包失败（已自动禁止写入以防覆盖旧数据），请检查 ACCOUNTS_VAULT_SECRET 配置。'
      }
    }

    try {
      const vault = await getUnpackedResumeVault()
      const hasPdf = Boolean(vault.pdfBytes && vault.pdfBytes.length > 0)
      const pdfFileName = sanitizePdfFilename(vault.pdfFileName || vault.resume?.pdfFileName)
      const tokenPayload = hasPdf ? await signPdfToken(TOKEN_SECRET, TOKEN_TTL_SEC) : null

      sendJson(res, 200, {
        scope,
        permissions,
        vaultReady: scope === 'owner',
        vaultWritable,
        ...(ownerToken ? { ownerToken } : {}),
        ...(accountVault ? { vault: accountVault } : {}),
        ...(vaultError ? { vaultError } : {}),
        resume: vault.resume,
        hasPdf,
        pdfFileName,
        pdfToken: tokenPayload?.token,
        expiresIn: tokenPayload?.expiresIn,
        updatedAt: vault.resume?.updatedAt || vault.packedAt
      })
    } catch (err) {
      console.error('解包 resume.vault 失败：', err)
      if (scope === 'owner' && target !== 'resume') {
        sendJson(res, 200, {
          scope: 'owner',
          permissions,
          vaultReady: true,
          vaultWritable,
          ...(ownerToken ? { ownerToken } : {}),
          ...(accountVault ? { vault: accountVault } : {}),
          ...(vaultError ? { vaultError } : {}),
          resume: null,
          resumeError: '暂未读取到 resume.vault 加密包，个人简历栏目暂不可用。',
          hasPdf: false,
          pdfFileName: 'resume.pdf'
        })
        return
      }
      sendJson(res, 500, { error: '服务端读取简历加密包失败，请检查密钥与文件配置。' })
    }
    return
  }

  if (pathname === '/vault' && req.method === 'GET') {
    const token = extractBearerToken(req)
    const valid = await verifyOwnerToken(token, TOKEN_SECRET)
    if (!valid) {
      sendJson(res, 401, { error: '密码箱访问凭证无效或已过期，请重新输入主密钥解锁。' })
      return
    }

    try {
      const vault = await getUnpackedAccountVault()
      sendJson(res, 200, {
        ok: true,
        vault,
        writable: ACCOUNTS_VAULT_SECRET.length >= 8
      })
    } catch (err) {
      console.error('读取密码箱失败：', err)
      sendJson(res, 500, { error: '读取密码箱加密包失败。' })
    }
    return
  }

  if (pathname === '/vault/save' && req.method === 'POST') {
    const token = extractBearerToken(req)
    const valid = await verifyOwnerToken(token, TOKEN_SECRET)
    if (!valid) {
      sendJson(res, 401, { error: '密码箱写入凭证无效或已过期，请重新输入主密钥解锁。' })
      return
    }

    let body
    try {
      body = await readJsonBody(req, 512 * 1024)
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message })
        return
      }
      const message = err instanceof Error ? err.message : '无效的 JSON 请求体。'
      sendJson(res, 400, { error: message })
      return
    }

    try {
      const rawVault =
        body?.vault && typeof body.vault === 'object' ? body.vault : { items: body?.items }
      const expectedRevision =
        typeof body?.expectedRevision === 'number' ? body.expectedRevision : undefined
      const saved = await saveEncryptedAccountVault(rawVault, expectedRevision)
      sendJson(res, 200, { ok: true, vault: saved, writable: true })
    } catch (err) {
      if (err instanceof VaultConflictError) {
        sendJson(res, 409, {
          error: err.message,
          code: 'VAULT_CONFLICT',
          vault: err.currentVault
        })
        return
      }
      console.error('加密保存密码箱失败：', err)
      sendJson(res, 500, { error: '加密并保存密码箱失败。' })
    }
    return
  }

  if (pathname === '/pdf' && req.method === 'GET') {
    const token = extractBearerToken(req)
    const valid = await verifyPdfToken(token, TOKEN_SECRET)
    if (!valid) {
      sendJson(res, 401, { error: 'PDF 访问凭证无效或已过期，请重新输入密钥解锁。' })
      return
    }

    try {
      const vault = await getUnpackedResumeVault()
      if (!vault.pdfBytes || vault.pdfBytes.length === 0) {
        sendJson(res, 404, { error: '当前简历加密包中未包含 PDF 文件。' })
        return
      }
      const pdfFileName = sanitizePdfFilename(vault.pdfFileName || vault.resume?.pdfFileName)
      const buf = Buffer.from(vault.pdfBytes.buffer, vault.pdfBytes.byteOffset, vault.pdfBytes.byteLength)
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Length', String(buf.length))
      res.setHeader(
        'Content-Disposition',
        `inline; filename="resume.pdf"; filename*=UTF-8''${encodeURIComponent(pdfFileName)}`
      )
      res.end(buf)
    } catch (err) {
      console.error('读取 PDF 失败：', err)
      sendJson(res, 500, { error: '读取 PDF 失败。' })
    }
    return
  }

  sendJson(res, 404, { error: 'Not Found' })
}

server.listen(PORT, HOST, () => {
  console.log(`Private space & resume auth server listening on http://${HOST}:${PORT}`)
  console.log(`Resume vault path: ${VAULT_PATH}`)
  console.log(`Accounts vault path: ${ACCOUNTS_VAULT_PATH}`)
  console.log(`Allowed origins: ${[...ALLOWED_ORIGINS].join(', ')}`)
})
