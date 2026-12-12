import {
  sha256Bytes,
  signPdfToken,
  toBase64Url,
  unpackVault,
  verifyPasscode,
  verifyPdfToken
} from '../vault-format.mjs'

/**
 * Standalone Cloudflare Worker for private password-gated resume access.
 *
 * Storage bindings (configure EITHER R2 or KV in your local wrangler.toml):
 * - R2 bucket binding: `RESUME_BUCKET` (object key: `env.RESUME_VAULT_KEY || 'resume.vault'`)
 * - KV namespace binding: `RESUME_KV` (key: `env.RESUME_VAULT_KEY || 'resume.vault'`)
 *
 * Required secrets (set via `wrangler secret put`):
 * - `RESUME_VAULT_SECRET`: encryption key used with `npm run resume:pack`
 * - `RESUME_PASSCODES`: visitor/HR passcode(s), comma-separated
 * - `TOKEN_SECRET` (optional): secret for signing stateless PDF download tokens
 *
 * Plain vars (`wrangler.toml`):
 * - `ALLOWED_ORIGINS`: comma-separated origins, e.g. `https://dp-27c.github.io`
 * - `RESUME_VAULT_KEY`: optional storage key (defaults to `resume.vault`)
 */

const RATE_LIMIT_MAX = 10
const RATE_LIMIT_WINDOW_MS = 15 * 60_000
const PDF_TOKEN_TTL_SEC = 1800
const VAULT_CACHE_TTL_MS = 5 * 60_000

const isolateFailures = new Map()
let cachedVault = null

function parseAllowedOrigins(raw) {
  return new Set(
    String(raw || 'https://dp-27c.github.io')
      .split(',')
      .map(s => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  )
}

function buildHeaders(request, env, extra = {}) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    Vary: 'Origin',
    ...extra
  })

  const origin = (request.headers.get('Origin') || '').replace(/\/+$/, '')
  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS)
  const originAllowed = !origin || allowedOrigins.has(origin)

  if (origin && originAllowed) {
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    headers.set('Access-Control-Max-Age', '600')
  }

  return { headers, originAllowed }
}

function jsonResponse(request, env, status, body, extraHeaders = {}) {
  const { headers } = buildHeaders(request, env, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders
  })
  return new Response(JSON.stringify(body), { status, headers })
}

function checkIsolateRateLimit(ip) {
  const now = Date.now()
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  const list = (isolateFailures.get(ip) || []).filter(ts => ts > cutoff)
  if (list.length > 0) isolateFailures.set(ip, list)
  else isolateFailures.delete(ip)

  if (list.length >= RATE_LIMIT_MAX) {
    return {
      limited: true,
      retryAfterSec: Math.max(1, Math.ceil((list[0] + RATE_LIMIT_WINDOW_MS - now) / 1000))
    }
  }
  return { limited: false, retryAfterSec: 0 }
}

function recordFailure(ip) {
  const now = Date.now()
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  const list = (isolateFailures.get(ip) || []).filter(ts => ts > cutoff)
  list.push(now)
  isolateFailures.set(ip, list)
}

async function loadEncryptedVaultBytes(env) {
  const key = (env.RESUME_VAULT_KEY || 'resume.vault').trim()

  if (env.RESUME_BUCKET) {
    const obj = await env.RESUME_BUCKET.get(key)
    if (!obj) throw new Error(`R2 中未找到加密包对象 "${key}"。`)
    return {
      etag: obj.httpEtag || String(Date.now()),
      bytes: new Uint8Array(await obj.arrayBuffer())
    }
  }

  if (env.RESUME_KV) {
    const buf = await env.RESUME_KV.get(key, { type: 'arrayBuffer' })
    if (!buf) throw new Error(`KV 中未找到加密包键 "${key}"。`)
    return {
      etag: `kv-${buf.byteLength}`,
      bytes: new Uint8Array(buf)
    }
  }

  throw new Error('未配置 RESUME_BUCKET (R2) 或 RESUME_KV (KV) 绑定。')
}

async function getUnpackedVault(env) {
  const secret = String(env.RESUME_VAULT_SECRET || '').trim()
  if (!secret) throw new Error('未配置 Worker Secret: RESUME_VAULT_SECRET。')

  const now = Date.now()
  if (cachedVault && now - cachedVault.loadedAt < VAULT_CACHE_TTL_MS) {
    return cachedVault.data
  }

  const { etag, bytes } = await loadEncryptedVaultBytes(env)
  if (cachedVault && cachedVault.etag === etag) {
    cachedVault.loadedAt = now
    return cachedVault.data
  }

  const data = await unpackVault(bytes, secret)
  cachedVault = { etag, loadedAt: now, data }
  return data
}

async function getTokenSecret(env) {
  const explicit = String(env.TOKEN_SECRET || '').trim()
  if (explicit) return explicit
  return toBase64Url(await sha256Bytes(`resume-token:${env.RESUME_VAULT_SECRET || ''}`))
}

function sanitizePdfFilename(raw) {
  const cleaned = String(raw || 'resume.pdf').trim().replace(/[\\/:*?"<>|\r\n]/g, '_')
  if (!cleaned) return 'resume.pdf'
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`
}

export default {
  async fetch(request, env) {
    const { headers, originAllowed } = buildHeaders(request, env)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: originAllowed ? 204 : 403, headers })
    }

    if (!originAllowed) {
      return jsonResponse(request, env, 403, { error: '请求来源未被允许。' })
    }

    const url = new URL(request.url)
    const pathname = url.pathname.replace(/\/+$/, '') || '/'

    if (pathname === '/health' && request.method === 'GET') {
      return jsonResponse(request, env, 200, { ok: true, mode: 'remote' })
    }

    if (pathname === '/unlock' && request.method === 'POST') {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
      const rate = checkIsolateRateLimit(ip)
      if (rate.limited) {
        return jsonResponse(
          request,
          env,
          429,
          { error: `尝试次数过多，请在 ${Math.ceil(rate.retryAfterSec / 60)} 分钟后重试。` },
          { 'Retry-After': String(rate.retryAfterSec) }
        )
      }

      let body
      try {
        body = await request.json()
      } catch {
        return jsonResponse(request, env, 400, { error: '无效的 JSON 请求体。' })
      }

      const password = typeof body?.password === 'string' ? body.password : ''
      const matched = await verifyPasscode(password, env.RESUME_PASSCODES)
      if (!matched) {
        recordFailure(ip)
        return jsonResponse(request, env, 401, { error: '访问密码不正确，请重试。' })
      }

      isolateFailures.delete(ip)

      try {
        const vault = await getUnpackedVault(env)
        const hasPdf = Boolean(vault.pdfBytes && vault.pdfBytes.length > 0)
        const pdfFileName = sanitizePdfFilename(vault.pdfFileName || vault.resume?.pdfFileName)
        const tokenSecret = await getTokenSecret(env)
        const tokenPayload = hasPdf ? await signPdfToken(tokenSecret, PDF_TOKEN_TTL_SEC) : null

        return jsonResponse(request, env, 200, {
          resume: vault.resume,
          hasPdf,
          pdfFileName,
          pdfToken: tokenPayload?.token,
          expiresIn: tokenPayload?.expiresIn,
          updatedAt: vault.resume?.updatedAt || vault.packedAt
        })
      } catch (err) {
        console.error('Unlock error:', err)
        return jsonResponse(request, env, 500, {
          error: '服务端解包简历失败，请检查 Worker 绑定与密钥配置。'
        })
      }
    }

    if (pathname === '/pdf' && request.method === 'GET') {
      const auth = request.headers.get('Authorization') || ''
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
      const tokenSecret = await getTokenSecret(env)
      const valid = await verifyPdfToken(token, tokenSecret)
      if (!valid) {
        return jsonResponse(request, env, 401, {
          error: 'PDF 访问凭证无效或已过期，请重新输入密码解锁。'
        })
      }

      try {
        const vault = await getUnpackedVault(env)
        if (!vault.pdfBytes || vault.pdfBytes.length === 0) {
          return jsonResponse(request, env, 404, { error: '当前简历加密包中未包含 PDF 文件。' })
        }

        const pdfFileName = sanitizePdfFilename(vault.pdfFileName || vault.resume?.pdfFileName)
        const { headers: pdfHeaders } = buildHeaders(request, env, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="resume.pdf"; filename*=UTF-8''${encodeURIComponent(pdfFileName)}`
        })
        return new Response(vault.pdfBytes, { status: 200, headers: pdfHeaders })
      } catch (err) {
        console.error('PDF fetch error:', err)
        return jsonResponse(request, env, 500, { error: '读取 PDF 失败。' })
      }
    }

    return jsonResponse(request, env, 404, { error: 'Not Found' })
  }
}
