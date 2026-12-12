import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  sha256Bytes,
  signPdfToken,
  toBase64Url,
  unpackVault,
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
const VAULT_SECRET = (process.env.RESUME_VAULT_SECRET || '').trim()
const PASSCODES = (process.env.RESUME_PASSCODES || '')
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
const PDF_TOKEN_TTL_SEC = Math.max(60, Math.min(3600, Number(process.env.PDF_TOKEN_TTL_SEC || 1800)))

if (!VAULT_SECRET) {
  console.error('缺少必需环境变量 RESUME_VAULT_SECRET（用于解密 resume.vault）。')
  process.exit(1)
}
if (PASSCODES.length === 0) {
  console.error('缺少必需环境变量 RESUME_PASSCODES（访问密码，多个可用英文逗号分隔）。')
  process.exit(1)
}

const TOKEN_SECRET =
  (process.env.TOKEN_SECRET || '').trim() ||
  toBase64Url(await sha256Bytes(`resume-token:${VAULT_SECRET}`))

// Sliding-window failed-attempt limiter per client IP
const failedAttempts = new Map()

function getClientIp(req) {
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for']
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim()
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

function recordFailure(ip) {
  const now = Date.now()
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  const list = (failedAttempts.get(ip) || []).filter(ts => ts > cutoff)
  list.push(now)
  failedAttempts.set(ip, list)
}

function clearFailures(ip) {
  failedAttempts.delete(ip)
}

// Auto-reloading decrypted vault cache keyed by file mtimeMs & size
let cachedVault = null

async function getUnpackedVault() {
  const stat = await fs.stat(VAULT_PATH)
  if (cachedVault && cachedVault.mtimeMs === stat.mtimeMs && cachedVault.size === stat.size) {
    return cachedVault.data
  }
  const raw = await fs.readFile(VAULT_PATH)
  const data = await unpackVault(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), VAULT_SECRET)
  cachedVault = { mtimeMs: stat.mtimeMs, size: stat.size, data }
  return data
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

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  const maxBytes = 16 * 1024
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw new Error('请求体过大。')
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

const server = http.createServer(async (req, res) => {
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
    try {
      await fs.access(VAULT_PATH)
      sendJson(res, 200, { ok: true, mode: 'remote' })
    } catch {
      sendJson(res, 503, { ok: false, error: '服务端尚未放置 resume.vault 加密包。' })
    }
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
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: '无效的 JSON 请求体。' })
      return
    }

    const password = typeof body?.password === 'string' ? body.password : ''
    const matched = await verifyPasscode(password, PASSCODES)
    if (!matched) {
      recordFailure(ip)
      sendJson(res, 401, { error: '访问密码不正确，请重试。' })
      return
    }

    clearFailures(ip)

    try {
      const vault = await getUnpackedVault()
      const hasPdf = Boolean(vault.pdfBytes && vault.pdfBytes.length > 0)
      const pdfFileName = sanitizePdfFilename(vault.pdfFileName || vault.resume?.pdfFileName)
      const tokenPayload = hasPdf ? await signPdfToken(TOKEN_SECRET, PDF_TOKEN_TTL_SEC) : null

      sendJson(res, 200, {
        resume: vault.resume,
        hasPdf,
        pdfFileName,
        pdfToken: tokenPayload?.token,
        expiresIn: tokenPayload?.expiresIn,
        updatedAt: vault.resume?.updatedAt || vault.packedAt
      })
    } catch (err) {
      console.error('解包 resume.vault 失败：', err)
      sendJson(res, 500, { error: '服务端读取简历加密包失败，请检查密钥与文件配置。' })
    }
    return
  }

  if (pathname === '/pdf' && req.method === 'GET') {
    const auth = req.headers.authorization || ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    const valid = await verifyPdfToken(token, TOKEN_SECRET)
    if (!valid) {
      sendJson(res, 401, { error: 'PDF 访问凭证无效或已过期，请重新输入密码解锁。' })
      return
    }

    try {
      const vault = await getUnpackedVault()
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
})

server.listen(PORT, HOST, () => {
  console.log(`Resume auth server listening on http://${HOST}:${PORT}`)
  console.log(`Vault path: ${VAULT_PATH}`)
  console.log(`Allowed origins: ${[...ALLOWED_ORIGINS].join(', ')}`)
})
