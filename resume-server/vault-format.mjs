/**
 * Shared zero-dependency Web Crypto utilities for packing/unpacking:
 * 1) Encrypted resume vault (`resume.vault`, magic "ZZCV")
 * 2) Encrypted personal account password vault (`accounts.vault`, magic "ZZCP")
 * 3) Timing-safe passcode verification & stateless HMAC-SHA256 scoped Bearer tokens.
 *
 * Compatible with both Node.js 22+ and Cloudflare Workers (`globalThis.crypto.subtle`).
 */

const VAULT_MAGIC = new Uint8Array([0x5a, 0x5a, 0x43, 0x56]) // "ZZCV"
const ACCOUNT_VAULT_MAGIC = new Uint8Array([0x5a, 0x5a, 0x43, 0x50]) // "ZZCP"
const VAULT_VERSION_V1 = 1
const VAULT_VERSION = 2
const SALT_BYTES = 16
const IV_BYTES = 12
const HEADER_BYTES = 4 + 1 + 4 + SALT_BYTES + IV_BYTES // 37 bytes
export const DEFAULT_PBKDF2_ITERATIONS = 100_000
/** Cloudflare Workers `workerd` caps Web Crypto PBKDF2 at 100,000 iterations. */
export const WORKER_SAFE_PBKDF2_ITERATIONS = 100_000
export const MAX_PDF_TOKEN_TTL_SEC = 3600

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function getCrypto() {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is not available in this runtime.')
  }
  return globalThis.crypto
}

export function toBase64Url(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/')
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4))
  const binary = atob(normalized + padding)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export async function sha256Bytes(input) {
  const data = typeof input === 'string' ? textEncoder.encode(input) : input
  const digest = await getCrypto().subtle.digest('SHA-256', data)
  return new Uint8Array(digest)
}

export async function sha256Hex(input) {
  const bytes = await sha256Bytes(input)
  let hex = ''
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

export function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false
  if (a.length !== b.length) return false
  const subtle = globalThis.crypto?.subtle
  if (subtle && typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(a, b)
  }
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

/**
 * Verifies a candidate passcode against one or more configured passcodes (constant-time
 * SHA-256 digest comparison across all configured candidates to avoid timing leaks).
 */
export async function verifyPasscode(candidate, allowedPasscodes) {
  if (typeof candidate !== 'string' || candidate.length === 0) return false
  const list = Array.isArray(allowedPasscodes)
    ? allowedPasscodes.map(s => String(s).trim()).filter(Boolean)
    : String(allowedPasscodes || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)

  if (list.length === 0) return false

  const candidateHash = await sha256Bytes(candidate)
  let matched = false
  for (const expected of list) {
    const expectedHash = await sha256Bytes(expected)
    if (timingSafeEqualBytes(candidateHash, expectedHash)) {
      matched = true
    }
  }
  return matched
}

async function deriveAesKey(secret, salt, iterations, usages) {
  const cryptoApi = getCrypto()
  const baseKey = await cryptoApi.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  )
}

async function encryptBinaryEnvelope({ magic, plaintext, secret, iterations }) {
  if (!secret || typeof secret !== 'string' || secret.length < 8) {
    throw new Error('Vault secret must be a string with at least 8 characters.')
  }

  const cryptoApi = getCrypto()
  const salt = cryptoApi.getRandomValues(new Uint8Array(SALT_BYTES))
  const iv = cryptoApi.getRandomValues(new Uint8Array(IV_BYTES))
  const key = await deriveAesKey(secret, salt, iterations, ['encrypt'])

  const header = new Uint8Array(HEADER_BYTES)
  header.set(magic, 0)
  header[4] = VAULT_VERSION
  new DataView(header.buffer).setUint32(5, iterations, false)
  header.set(salt, 9)
  header.set(iv, 9 + SALT_BYTES)

  const encrypted = new Uint8Array(
    await cryptoApi.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: header },
      key,
      plaintext
    )
  )

  const out = new Uint8Array(HEADER_BYTES + encrypted.length)
  out.set(header, 0)
  out.set(encrypted, HEADER_BYTES)
  return out
}

async function decryptBinaryEnvelope({ vaultBytes, expectedMagic, secret, label }) {
  const bytes = vaultBytes instanceof Uint8Array ? vaultBytes : new Uint8Array(vaultBytes)
  if (bytes.length <= HEADER_BYTES + 16) {
    throw new Error(`Invalid ${label} file: file is too small.`)
  }

  for (let i = 0; i < expectedMagic.length; i += 1) {
    if (bytes[i] !== expectedMagic[i]) {
      throw new Error(`Invalid ${label} file: bad magic header.`)
    }
  }

  const version = bytes[4]
  if (version !== VAULT_VERSION_V1 && version !== VAULT_VERSION) {
    throw new Error(`Unsupported ${label} version: ${version}`)
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const iterations = view.getUint32(5, false)
  if (iterations < 10_000 || iterations > 5_000_000) {
    throw new Error(`Invalid PBKDF2 iteration count: ${iterations}`)
  }

  const header = bytes.subarray(0, HEADER_BYTES)
  const salt = bytes.subarray(9, 9 + SALT_BYTES)
  const iv = bytes.subarray(9 + SALT_BYTES, HEADER_BYTES)
  const ciphertext = bytes.subarray(HEADER_BYTES)

  const key = await deriveAesKey(secret, salt, iterations, ['decrypt'])
  try {
    const aesParams =
      version >= VAULT_VERSION
        ? { name: 'AES-GCM', iv, additionalData: header }
        : { name: 'AES-GCM', iv }
    const plaintextBuffer = await getCrypto().subtle.decrypt(
      aesParams,
      key,
      ciphertext
    )
    return new Uint8Array(plaintextBuffer)
  } catch {
    throw new Error(`Failed to decrypt ${label}: wrong vault secret or corrupted data.`)
  }
}

/**
 * Packs structured resume JSON + optional PDF binary into a single AES-256-GCM
 * encrypted binary vault (`Uint8Array`, magic "ZZCV").
 */
export async function packVault({
  resume,
  pdfBytes = null,
  pdfFileName = 'resume.pdf',
  secret,
  iterations = DEFAULT_PBKDF2_ITERATIONS
}) {
  const metaJson = JSON.stringify({
    resume,
    pdfFileName,
    packedAt: new Date().toISOString()
  })
  const jsonBytes = textEncoder.encode(metaJson)
  const pdfArray = pdfBytes ? new Uint8Array(pdfBytes) : new Uint8Array(0)

  const plaintext = new Uint8Array(4 + jsonBytes.length + pdfArray.length)
  new DataView(plaintext.buffer).setUint32(0, jsonBytes.length, false)
  plaintext.set(jsonBytes, 4)
  if (pdfArray.length > 0) {
    plaintext.set(pdfArray, 4 + jsonBytes.length)
  }

  return encryptBinaryEnvelope({
    magic: VAULT_MAGIC,
    plaintext,
    secret,
    iterations
  })
}

/**
 * Decrypts and unpacks a binary resume vault produced by `packVault`.
 */
export async function unpackVault(vaultBytes, secret) {
  const plaintext = await decryptBinaryEnvelope({
    vaultBytes,
    expectedMagic: VAULT_MAGIC,
    secret,
    label: 'resume vault'
  })

  if (plaintext.length < 4) {
    throw new Error('Corrupted vault payload.')
  }

  const jsonLength = new DataView(
    plaintext.buffer,
    plaintext.byteOffset,
    plaintext.byteLength
  ).getUint32(0, false)
  if (4 + jsonLength > plaintext.length) {
    throw new Error('Corrupted vault payload length.')
  }

  const metaJson = textDecoder.decode(plaintext.subarray(4, 4 + jsonLength))
  const parsed = JSON.parse(metaJson)
  const pdfSlice = plaintext.subarray(4 + jsonLength)

  return {
    resume: parsed.resume,
    pdfFileName:
      typeof parsed.pdfFileName === 'string' && parsed.pdfFileName.trim()
        ? parsed.pdfFileName.trim()
        : 'resume.pdf',
    packedAt: typeof parsed.packedAt === 'string' ? parsed.packedAt : undefined,
    pdfBytes: pdfSlice.length > 0 ? pdfSlice : null
  }
}

/**
 * Packs personal account password vault JSON into an AES-256-GCM encrypted binary
 * container (`accounts.vault`, magic "ZZCP"). Defaults to 100,000 PBKDF2 iterations
 * so encryption/decryption works identically on Cloudflare Workers and Node.js 22+.
 */
export async function packPasswordVault({
  vault,
  secret,
  iterations = WORKER_SAFE_PBKDF2_ITERATIONS
}) {
  const jsonText = JSON.stringify({
    vault,
    packedAt: new Date().toISOString()
  })
  const plaintext = textEncoder.encode(jsonText)
  return encryptBinaryEnvelope({
    magic: ACCOUNT_VAULT_MAGIC,
    plaintext,
    secret,
    iterations
  })
}

/**
 * Decrypts and unpacks a binary personal account vault produced by `packPasswordVault`.
 */
export async function unpackPasswordVault(vaultBytes, secret) {
  const plaintext = await decryptBinaryEnvelope({
    vaultBytes,
    expectedMagic: ACCOUNT_VAULT_MAGIC,
    secret,
    label: 'account vault'
  })

  const parsed = JSON.parse(textDecoder.decode(plaintext))
  if (!parsed || typeof parsed !== 'object' || !parsed.vault || typeof parsed.vault !== 'object') {
    throw new Error('Corrupted account vault payload.')
  }

  return {
    vault: parsed.vault,
    packedAt: typeof parsed.packedAt === 'string' ? parsed.packedAt : undefined
  }
}

async function importHmacKey(secret) {
  return getCrypto().subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
}

/**
 * Signs a short-lived stateless HMAC-SHA256 Bearer token for a specific scope.
 */
export async function signScopedToken(secret, scope, ttlSeconds = 1800) {
  const ttl = Math.min(Math.max(60, Math.floor(ttlSeconds)), MAX_PDF_TOKEN_TTL_SEC)
  const nowSec = Math.floor(Date.now() / 1000)
  const payload = {
    scope,
    iat: nowSec,
    exp: nowSec + ttl
  }
  const encodedPayload = toBase64Url(textEncoder.encode(JSON.stringify(payload)))
  const key = await importHmacKey(secret)
  const sig = new Uint8Array(
    await getCrypto().subtle.sign('HMAC', key, textEncoder.encode(encodedPayload))
  )
  return {
    token: `${encodedPayload}.${toBase64Url(sig)}`,
    expiresIn: ttl
  }
}

/**
 * Verifies a stateless HMAC-SHA256 Bearer token against its expected scope.
 */
export async function verifyScopedToken(token, secret, expectedScope) {
  if (typeof token !== 'string' || !token.includes('.')) return false
  const parts = token.split('.')
  if (parts.length !== 2) return false
  const [encodedPayload, encodedSig] = parts
  if (!encodedPayload || !encodedSig) return false

  let providedSig
  try {
    providedSig = fromBase64Url(encodedSig)
  } catch {
    return false
  }

  const key = await importHmacKey(secret)
  const expectedSig = new Uint8Array(
    await getCrypto().subtle.sign('HMAC', key, textEncoder.encode(encodedPayload))
  )
  if (!timingSafeEqualBytes(providedSig, expectedSig)) return false

  try {
    const payload = JSON.parse(textDecoder.decode(fromBase64Url(encodedPayload)))
    if (payload?.scope !== expectedScope) return false
    const nowSec = Math.floor(Date.now() / 1000)
    return typeof payload.exp === 'number' && payload.exp > nowSec
  } catch {
    return false
  }
}

/**
 * Signs a short-lived stateless HMAC-SHA256 Bearer token scoped for PDF retrieval.
 */
export async function signPdfToken(secret, ttlSeconds = 1800) {
  return signScopedToken(secret, 'resume-pdf', ttlSeconds)
}

/**
 * Verifies a stateless HMAC-SHA256 Bearer token for PDF download.
 */
export async function verifyPdfToken(token, secret) {
  return verifyScopedToken(token, secret, 'resume-pdf')
}

/**
 * Signs a short-lived stateless HMAC-SHA256 Bearer token scoped for owner Password Vault CRUD.
 */
export async function signOwnerToken(secret, ttlSeconds = 1800) {
  return signScopedToken(secret, 'private-vault', ttlSeconds)
}

/**
 * Verifies a stateless HMAC-SHA256 Bearer token for owner Password Vault CRUD.
 */
export async function verifyOwnerToken(token, secret) {
  return verifyScopedToken(token, secret, 'private-vault')
}

const ALLOWED_VAULT_CATEGORIES = new Set([
  'platforms',
  'mail-domain',
  'servers-dev',
  'notes-recovery'
])

function formatUtcTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`
}

function cleanStr(value, maxLen) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\r\n/g, '\n').trim()
  return trimmed ? trimmed.slice(0, maxLen) : undefined
}

function cleanSecret(value, maxLen) {
  if (typeof value !== 'string') return undefined
  const normalized = value.replace(/\r\n/g, '\n')
  return normalized.trim() ? normalized.slice(0, maxLen) : undefined
}

function cleanSafeHttpUrl(value) {
  const candidate = cleanStr(value, 500)
  if (!candidate) return undefined
  try {
    const parsed = new URL(candidate)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? candidate : undefined
  } catch {
    return undefined
  }
}

/**
 * Validates and sanitizes a personal account vault payload before saving or returning.
 */
export function sanitizeAccountVaultData(raw) {
  const now = formatUtcTimestamp()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { version: 1, revision: 0, updatedAt: now, items: [] }
  }

  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items = []
  const seen = new Set()

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const title = cleanStr(entry.title, 120)
    if (!title) continue

    const id =
      cleanStr(entry.id, 80) ||
      `acc-${Date.now().toString(36)}-${items.length.toString(36)}`
    if (seen.has(id)) continue
    seen.add(id)

    const category = ALLOWED_VAULT_CATEGORIES.has(entry.category) ? entry.category : 'platforms'
    const username = cleanStr(entry.username, 200)
    const email = cleanStr(entry.email, 200)
    const password = cleanSecret(entry.password, 1000)
    const url = cleanSafeHttpUrl(entry.url)
    const notes = cleanStr(entry.notes, 4000)
    const pinned = entry.pinned === true
    const createdAt = cleanStr(entry.createdAt, 40) || now
    const updatedAt = cleanStr(entry.updatedAt, 40) || createdAt

    let tags
    if (Array.isArray(entry.tags)) {
      const tagSet = new Set()
      const cleanTagList = []
      for (const t of entry.tags) {
        const cleaned = cleanStr(t, 32)
        if (!cleaned || tagSet.has(cleaned)) continue
        tagSet.add(cleaned)
        cleanTagList.push(cleaned)
        if (cleanTagList.length >= 12) break
      }
      if (cleanTagList.length > 0) tags = cleanTagList
    }

    items.push({
      id,
      category,
      title,
      ...(username ? { username } : {}),
      ...(email ? { email } : {}),
      ...(password ? { password } : {}),
      ...(url ? { url } : {}),
      ...(tags ? { tags } : {}),
      ...(notes ? { notes } : {}),
      ...(pinned ? { pinned: true } : {}),
      createdAt,
      updatedAt
    })

    if (items.length >= 500) break
  }

  const revision =
    typeof raw.revision === 'number' && Number.isInteger(raw.revision) && raw.revision >= 0
      ? raw.revision
      : 0

  return {
    version: 1,
    revision,
    updatedAt: cleanStr(raw.updatedAt, 40) || now,
    items
  }
}
