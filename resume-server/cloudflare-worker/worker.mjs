import {
  WORKER_SAFE_PBKDF2_ITERATIONS,
  packPasswordVault,
  sanitizeAccountVaultData,
  sha256Bytes,
  sha256Hex,
  signOwnerToken,
  signPdfToken,
  toBase64Url,
  unpackPasswordVault,
  unpackVault,
  verifyOwnerToken,
  verifyPasscode,
  verifyPdfToken
} from '../vault-format.mjs'

/**
 * Standalone Cloudflare Worker for tiered password-gated Private Space (Password Vault + Resume).
 *
 * Storage bindings (configure EITHER R2 or KV in your local wrangler.toml):
 * - R2 bucket binding: `RESUME_BUCKET`
 * - KV namespace binding: `RESUME_KV`
 *
 * Required secrets (set via `wrangler secret put`):
 * - `RESUME_VAULT_SECRET`: encryption key for `resume.vault` (also fallback key for `accounts.vault`)
 * - `ACCOUNTS_VAULT_SECRET` (optional): dedicated encryption key for `accounts.vault`
 * - `OWNER_PASSCODES`: owner master key(s) unlocking full 私人空间 (密码箱 + 个人简历), comma-separated
 * - `RESUME_PASSCODES`: guest/HR passcode(s) restricted strictly to 个人简历, comma-separated
 * - `TOKEN_SECRET` (optional): secret for signing stateless PDF & owner vault tokens
 *
 * Plain vars (`wrangler.toml`):
 * - `ALLOWED_ORIGINS`: comma-separated origins, e.g. `https://dp-27c.github.io`
 * - `RESUME_VAULT_KEY`: optional storage key for resume (defaults to `resume.vault`)
 * - `ACCOUNTS_VAULT_KEY`: optional storage key for password vault (defaults to `accounts.vault`)
 */

const RATE_LIMIT_MAX = 10
const RATE_LIMIT_WINDOW_MS = 15 * 60_000
const RATE_LIMIT_MAX_ENTRIES = 500
const TOKEN_TTL_SEC = 1800
const VAULT_CACHE_TTL_MS = 5 * 60_000
const MAX_UNLOCK_PAYLOAD_BYTES = 8 * 1024
const MAX_ACCOUNT_PAYLOAD_BYTES = 512 * 1024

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

const isolateFailures = new Map()
let cachedResumeVault = null
let cachedAccountVault = null

function parseAllowedOrigins(raw) {
  return new Set(
    String(raw || 'https://dp-27c.github.io')
      .split(',')
      .map(s => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  )
}

function getOwnerPasscodesRaw(env) {
  return String(env.OWNER_PASSCODES || env.PRIVATE_SPACE_PASSCODES || '').trim()
}

function getResumePasscodesRaw(env) {
  return String(env.RESUME_PASSCODES || '').trim()
}

function getAccountsSecret(env) {
  return String(env.ACCOUNTS_VAULT_SECRET || env.RESUME_VAULT_SECRET || '').trim()
}

function hasStorageBinding(env) {
  return Boolean(env.RESUME_BUCKET || env.RESUME_KV)
}

function parseTarget(raw) {
  if (raw === 'space' || raw === 'vault' || raw === 'resume') return raw
  return 'resume'
}

function extractBearerToken(request) {
  const auth = request.headers.get('Authorization') || ''
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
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

function pruneIsolateFailures(now) {
  if (isolateFailures.size <= RATE_LIMIT_MAX_ENTRIES) return
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  for (const [key, list] of isolateFailures.entries()) {
    const active = list.filter(ts => ts > cutoff)
    if (active.length === 0) isolateFailures.delete(key)
    else isolateFailures.set(key, active)
  }
  while (isolateFailures.size > RATE_LIMIT_MAX_ENTRIES) {
    const oldestKey = isolateFailures.keys().next().value
    if (oldestKey === undefined) break
    isolateFailures.delete(oldestKey)
  }
}

function recordFailure(ip) {
  const now = Date.now()
  pruneIsolateFailures(now)
  const cutoff = now - RATE_LIMIT_WINDOW_MS
  const list = (isolateFailures.get(ip) || []).filter(ts => ts > cutoff)
  list.push(now)
  isolateFailures.set(ip, list)
}

async function readBoundedJson(request, maxBytes) {
  const declaredLen = Number(request.headers.get('Content-Length') || '0')
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new PayloadTooLargeError()
  }

  if (!request.body) return {}
  const reader = request.body.getReader()
  const chunks = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new PayloadTooLargeError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  const text = new TextDecoder().decode(merged).trim()
  return text ? JSON.parse(text) : {}
}

async function readBindingBytes(env, key) {
  if (env.RESUME_BUCKET) {
    const obj = await env.RESUME_BUCKET.get(key)
    if (!obj) return null
    const bytes = new Uint8Array(await obj.arrayBuffer())
    return {
      etag: obj.httpEtag || (await sha256Hex(bytes)),
      bytes
    }
  }

  if (env.RESUME_KV) {
    const buf = await env.RESUME_KV.get(key, { type: 'arrayBuffer' })
    if (!buf) return null
    const bytes = new Uint8Array(buf)
    return {
      etag: `kv-${await sha256Hex(bytes)}`,
      bytes
    }
  }

  throw new Error('未配置 RESUME_BUCKET (R2) 或 RESUME_KV (KV) 绑定。')
}

async function writeBindingBytes(env, key, bytes) {
  if (env.RESUME_BUCKET) {
    await env.RESUME_BUCKET.put(key, bytes)
    return
  }

  if (env.RESUME_KV) {
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    await env.RESUME_KV.put(key, copy)
    return
  }

  throw new Error('未配置 RESUME_BUCKET (R2) 或 RESUME_KV (KV) 绑定。')
}

async function getUnpackedResumeVault(env) {
  const secret = String(env.RESUME_VAULT_SECRET || '').trim()
  if (!secret) throw new Error('未配置 Worker Secret: RESUME_VAULT_SECRET。')

  const key = (env.RESUME_VAULT_KEY || 'resume.vault').trim()
  const now = Date.now()
  if (cachedResumeVault && now - cachedResumeVault.loadedAt < VAULT_CACHE_TTL_MS) {
    return cachedResumeVault.data
  }

  const found = await readBindingBytes(env, key)
  if (!found) throw new Error(`存储中未找到简历加密包 "${key}"。`)

  if (cachedResumeVault && cachedResumeVault.etag === found.etag) {
    cachedResumeVault.loadedAt = now
    return cachedResumeVault.data
  }

  const data = await unpackVault(found.bytes, secret)
  cachedResumeVault = { etag: found.etag, loadedAt: now, data }
  return data
}

async function getUnpackedAccountVault(env) {
  const secret = getAccountsSecret(env)
  if (!secret) throw new Error('未配置加密密钥 ACCOUNTS_VAULT_SECRET / RESUME_VAULT_SECRET。')

  const key = (env.ACCOUNTS_VAULT_KEY || 'accounts.vault').trim()
  const found = await readBindingBytes(env, key)
  if (!found) {
    return { version: 1, revision: 0, updatedAt: '', items: [] }
  }

  if (cachedAccountVault && cachedAccountVault.etag === found.etag) {
    return cachedAccountVault.data
  }

  const unpacked = await unpackPasswordVault(found.bytes, secret)
  const sanitized = sanitizeAccountVaultData(unpacked.vault)
  cachedAccountVault = { etag: found.etag, data: sanitized }
  return sanitized
}

async function saveEncryptedAccountVault(env, rawVault, expectedRevision = undefined) {
  const secret = getAccountsSecret(env)
  if (!secret) throw new Error('未配置加密密钥 ACCOUNTS_VAULT_SECRET / RESUME_VAULT_SECRET。')

  // Verify existing vault is readable before overwriting and enforce optimistic concurrency
  const currentVault = await getUnpackedAccountVault(env)
  const currentRevision = currentVault.revision ?? 0
  if (
    typeof expectedRevision === 'number' &&
    Number.isInteger(expectedRevision) &&
    expectedRevision !== currentRevision
  ) {
    throw new VaultConflictError(currentVault)
  }

  const key = (env.ACCOUNTS_VAULT_KEY || 'accounts.vault').trim()
  const sanitized = sanitizeAccountVaultData({
    ...(rawVault && typeof rawVault === 'object' ? rawVault : {}),
    revision: currentRevision + 1
  })
  const encryptedBytes = await packPasswordVault({
    vault: sanitized,
    secret,
    iterations: WORKER_SAFE_PBKDF2_ITERATIONS
  })
  await writeBindingBytes(env, key, encryptedBytes)
  const nextEtag = env.RESUME_KV ? `kv-${await sha256Hex(encryptedBytes)}` : await sha256Hex(encryptedBytes)
  cachedAccountVault = { etag: nextEtag, data: sanitized }
  return sanitized
}

async function getTokenSecret(env) {
  const explicit = String(env.TOKEN_SECRET || '').trim()
  if (explicit) return explicit
  const fallbackSecret = String(env.RESUME_VAULT_SECRET || env.ACCOUNTS_VAULT_SECRET || '').trim()
  if (fallbackSecret.length < 8) {
    throw new Error('未配置 TOKEN_SECRET 或有效的加密密钥（至少 8 位），无法签发会话令牌。')
  }
  return toBase64Url(await sha256Bytes(`resume-token:${fallbackSecret}`))
}

function sanitizePdfFilename(raw) {
  const cleaned = String(raw || 'resume.pdf').trim().replace(/[\\/:*?"<>|\r\n]/g, '_')
  if (!cleaned) return 'resume.pdf'
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env)
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'worker_unhandled_error',
          path: (() => {
            try {
              return new URL(request.url).pathname
            } catch {
              return 'unknown'
            }
          })(),
          message: err instanceof Error ? err.message : String(err)
        })
      )
      return jsonResponse(request, env, 500, { error: '服务端处理请求时发生内部错误。' })
    }
  }
}

async function handleRequest(request, env) {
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
      return jsonResponse(request, env, 200, {
        ok: true,
        mode: 'remote',
        vaultWritable: hasStorageBinding(env) && getAccountsSecret(env).length >= 8,
        hasOwnerPasscode: getOwnerPasscodesRaw(env).length > 0,
        hasResumePasscode: getResumePasscodesRaw(env).length > 0
      })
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
        body = await readBoundedJson(request, MAX_UNLOCK_PAYLOAD_BYTES)
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          return jsonResponse(request, env, 413, { error: err.message })
        }
        return jsonResponse(request, env, 400, { error: '无效的 JSON 请求体。' })
      }

      const password = typeof body?.password === 'string' ? body.password : ''
      const target = parseTarget(body?.target)

      // Constant-time evaluation of both owner and resume visitor passcode tiers
      const [ownerMatched, resumeMatched] = await Promise.all([
        verifyPasscode(password, getOwnerPasscodesRaw(env)),
        verifyPasscode(password, getResumePasscodesRaw(env))
      ])

      const scope = ownerMatched ? 'owner' : resumeMatched ? 'resume' : null
      if (!scope) {
        recordFailure(ip)
        return jsonResponse(request, env, 401, { error: '访问密钥不正确，请重试。' })
      }

      if (target === 'vault' && scope !== 'owner') {
        return jsonResponse(request, env, 403, {
          error: '当前输入的是简历访客密钥，无权访问密码箱，请输入私人空间主密钥。',
          scope: 'resume',
          requiredScope: 'owner'
        })
      }

      isolateFailures.delete(ip)

      const permissions = scope === 'owner' ? ['space', 'vault', 'resume'] : ['resume']
      const tokenSecret = await getTokenSecret(env)

      // Load owner password vault ONLY when owner master key matched
      let ownerToken
      let accountVault
      let vaultError
      let vaultWritable = scope === 'owner' && hasStorageBinding(env) && getAccountsSecret(env).length >= 8
      if (scope === 'owner') {
        const ownerTokenPayload = await signOwnerToken(tokenSecret, TOKEN_TTL_SEC)
        ownerToken = ownerTokenPayload.token
        try {
          accountVault = await getUnpackedAccountVault(env)
        } catch (err) {
          console.error(JSON.stringify({ event: 'unlock_account_vault_error', message: err?.message }))
          accountVault = { version: 1, revision: 0, updatedAt: '', items: [] }
          vaultWritable = false
          vaultError = '读取云端加密密码箱失败（已自动禁止写入以防覆盖旧数据），请检查 Worker 存储绑定与加密密钥。'
        }
      }

      try {
        const resumeVault = await getUnpackedResumeVault(env)
        const hasPdf = Boolean(resumeVault.pdfBytes && resumeVault.pdfBytes.length > 0)
        const pdfFileName = sanitizePdfFilename(resumeVault.pdfFileName || resumeVault.resume?.pdfFileName)
        const pdfTokenPayload = hasPdf ? await signPdfToken(tokenSecret, TOKEN_TTL_SEC) : null

        return jsonResponse(request, env, 200, {
          scope,
          permissions,
          vaultReady: scope === 'owner',
          vaultWritable,
          ...(ownerToken ? { ownerToken } : {}),
          ...(accountVault ? { vault: accountVault } : {}),
          ...(vaultError ? { vaultError } : {}),
          resume: resumeVault.resume,
          hasPdf,
          pdfFileName,
          pdfToken: pdfTokenPayload?.token,
          expiresIn: pdfTokenPayload?.expiresIn,
          updatedAt: resumeVault.resume?.updatedAt || resumeVault.packedAt
        })
      } catch (err) {
        console.error(JSON.stringify({ event: 'unlock_resume_vault_error', target, scope, message: err?.message }))
        if (scope === 'owner' && target !== 'resume') {
          return jsonResponse(request, env, 200, {
            scope: 'owner',
            permissions,
            vaultReady: true,
            vaultWritable,
            ...(ownerToken ? { ownerToken } : {}),
            ...(accountVault ? { vault: accountVault } : {}),
            ...(vaultError ? { vaultError } : {}),
            resume: null,
            resumeError: '暂未加载到简历加密包，个人简历栏目暂不可用，请检查 Worker 绑定与密钥配置。',
            hasPdf: false,
            pdfFileName: 'resume.pdf'
          })
        }
        return jsonResponse(request, env, 500, {
          error: '服务端解包简历失败，请检查 Worker 绑定与密钥配置。'
        })
      }
    }

    if (pathname === '/vault' && request.method === 'GET') {
      const token = extractBearerToken(request)
      const tokenSecret = await getTokenSecret(env)
      const valid = await verifyOwnerToken(token, tokenSecret)
      if (!valid) {
        return jsonResponse(request, env, 401, {
          error: '密码箱访问凭证无效或已过期，请重新输入主密钥解锁。'
        })
      }

      try {
        const vault = await getUnpackedAccountVault(env)
        return jsonResponse(request, env, 200, {
          ok: true,
          vault,
          writable: hasStorageBinding(env) && getAccountsSecret(env).length >= 8
        })
      } catch (err) {
        console.error(JSON.stringify({ event: 'vault_get_error', message: err?.message }))
        return jsonResponse(request, env, 500, { error: '读取加密密码箱失败。' })
      }
    }

    if (pathname === '/vault/save' && request.method === 'POST') {
      const token = extractBearerToken(request)
      const tokenSecret = await getTokenSecret(env)
      const valid = await verifyOwnerToken(token, tokenSecret)
      if (!valid) {
        return jsonResponse(request, env, 401, {
          error: '密码箱写入凭证无效或已过期，请重新输入主密钥解锁。'
        })
      }

      let body
      try {
        body = await readBoundedJson(request, MAX_ACCOUNT_PAYLOAD_BYTES)
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          return jsonResponse(request, env, 413, { error: '密码箱数据体过大。' })
        }
        return jsonResponse(request, env, 400, { error: '无效的 JSON 请求体。' })
      }

      try {
        const rawVault =
          body?.vault && typeof body.vault === 'object' ? body.vault : { items: body?.items }
        const expectedRevision =
          typeof body?.expectedRevision === 'number' ? body.expectedRevision : undefined
        const saved = await saveEncryptedAccountVault(env, rawVault, expectedRevision)
        return jsonResponse(request, env, 200, {
          ok: true,
          vault: saved,
          writable: true
        })
      } catch (err) {
        if (err instanceof VaultConflictError) {
          return jsonResponse(request, env, 409, {
            error: err.message,
            code: 'VAULT_CONFLICT',
            vault: err.currentVault
          })
        }
        console.error(JSON.stringify({ event: 'vault_save_error', message: err?.message }))
        return jsonResponse(request, env, 500, { error: '加密并保存密码箱数据失败。' })
      }
    }

    if (pathname === '/pdf' && request.method === 'GET') {
      const token = extractBearerToken(request)
      const tokenSecret = await getTokenSecret(env)
      const valid = await verifyPdfToken(token, tokenSecret)
      if (!valid) {
        return jsonResponse(request, env, 401, {
          error: 'PDF 访问凭证无效或已过期，请重新输入密钥解锁。'
        })
      }

      try {
        const vault = await getUnpackedResumeVault(env)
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
        console.error(JSON.stringify({ event: 'pdf_fetch_error', message: err?.message }))
        return jsonResponse(request, env, 500, { error: '读取 PDF 失败。' })
      }
    }

    return jsonResponse(request, env, 404, { error: 'Not Found' })
}
