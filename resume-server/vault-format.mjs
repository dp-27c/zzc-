/**
 * Shared zero-dependency Web Crypto utilities for packing/unpacking the encrypted
 * resume vault (`resume.vault`), timing-safe passcode verification, and stateless
 * HMAC-SHA256 PDF download tokens.
 *
 * Compatible with both Node.js 22+ and Cloudflare Workers (`globalThis.crypto.subtle`).
 */

const VAULT_MAGIC = new Uint8Array([0x5a, 0x5a, 0x43, 0x56]) // "ZZCV"
const VAULT_VERSION = 1
const SALT_BYTES = 16
const IV_BYTES = 12
const HEADER_BYTES = 4 + 1 + 4 + SALT_BYTES + IV_BYTES // 37 bytes
export const DEFAULT_PBKDF2_ITERATIONS = 600_000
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

export function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false
  if (a.length !== b.length) return false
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

/**
 * Packs structured resume JSON + optional PDF binary into a single AES-256-GCM
 * encrypted binary vault (`Uint8Array`).
 *
 * Binary layout:
 * - [0..3]   Magic "ZZCV"
 * - [4]      Version (1)
 * - [5..8]   PBKDF2 iterations (uint32 BE)
 * - [9..24]  Salt (16 bytes)
 * - [25..36] AES-GCM IV (12 bytes)
 * - [37..]   AES-GCM ciphertext + auth tag
 *
 * Inner plaintext layout:
 * - [0..3]              JSON byte length (uint32 BE)
 * - [4..4+jsonLen-1]    UTF-8 JSON `{ resume, pdfFileName, packedAt }`
 * - [4+jsonLen..]       Raw PDF bytes (may be empty)
 */
export async function packVault({
  resume,
  pdfBytes = null,
  pdfFileName = 'resume.pdf',
  secret,
  iterations = DEFAULT_PBKDF2_ITERATIONS
}) {
  if (!secret || typeof secret !== 'string' || secret.length < 8) {
    throw new Error('Vault secret must be a string with at least 8 characters.')
  }

  const cryptoApi = getCrypto()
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

  const salt = cryptoApi.getRandomValues(new Uint8Array(SALT_BYTES))
  const iv = cryptoApi.getRandomValues(new Uint8Array(IV_BYTES))
  const key = await deriveAesKey(secret, salt, iterations, ['encrypt'])

  const encrypted = new Uint8Array(
    await cryptoApi.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      plaintext
    )
  )

  const vault = new Uint8Array(HEADER_BYTES + encrypted.length)
  vault.set(VAULT_MAGIC, 0)
  vault[4] = VAULT_VERSION
  new DataView(vault.buffer).setUint32(5, iterations, false)
  vault.set(salt, 9)
  vault.set(iv, 9 + SALT_BYTES)
  vault.set(encrypted, HEADER_BYTES)
  return vault
}

/**
 * Decrypts and unpacks a binary vault produced by `packVault`.
 */
export async function unpackVault(vaultBytes, secret) {
  const bytes = vaultBytes instanceof Uint8Array ? vaultBytes : new Uint8Array(vaultBytes)
  if (bytes.length <= HEADER_BYTES + 16) {
    throw new Error('Invalid vault file: file is too small.')
  }

  for (let i = 0; i < VAULT_MAGIC.length; i += 1) {
    if (bytes[i] !== VAULT_MAGIC[i]) {
      throw new Error('Invalid vault file: bad magic header.')
    }
  }

  const version = bytes[4]
  if (version !== VAULT_VERSION) {
    throw new Error(`Unsupported vault version: ${version}`)
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const iterations = view.getUint32(5, false)
  if (iterations < 10_000 || iterations > 5_000_000) {
    throw new Error(`Invalid PBKDF2 iteration count: ${iterations}`)
  }

  const salt = bytes.subarray(9, 9 + SALT_BYTES)
  const iv = bytes.subarray(9 + SALT_BYTES, HEADER_BYTES)
  const ciphertext = bytes.subarray(HEADER_BYTES)

  const key = await deriveAesKey(secret, salt, iterations, ['decrypt'])
  let plaintextBuffer
  try {
    plaintextBuffer = await getCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    )
  } catch {
    throw new Error('Failed to decrypt resume vault: wrong vault secret or corrupted data.')
  }

  const plaintext = new Uint8Array(plaintextBuffer)
  if (plaintext.length < 4) {
    throw new Error('Corrupted vault payload.')
  }

  const jsonLength = new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength).getUint32(0, false)
  if (4 + jsonLength > plaintext.length) {
    throw new Error('Corrupted vault payload length.')
  }

  const metaJson = textDecoder.decode(plaintext.subarray(4, 4 + jsonLength))
  const parsed = JSON.parse(metaJson)
  const pdfSlice = plaintext.subarray(4 + jsonLength)

  return {
    resume: parsed.resume,
    pdfFileName: typeof parsed.pdfFileName === 'string' && parsed.pdfFileName.trim()
      ? parsed.pdfFileName.trim()
      : 'resume.pdf',
    packedAt: typeof parsed.packedAt === 'string' ? parsed.packedAt : undefined,
    pdfBytes: pdfSlice.length > 0 ? pdfSlice : null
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
 * Signs a short-lived stateless HMAC-SHA256 Bearer token scoped for PDF retrieval.
 */
export async function signPdfToken(secret, ttlSeconds = 1800) {
  const ttl = Math.min(Math.max(60, Math.floor(ttlSeconds)), MAX_PDF_TOKEN_TTL_SEC)
  const nowSec = Math.floor(Date.now() / 1000)
  const payload = {
    scope: 'resume-pdf',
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
 * Verifies a stateless HMAC-SHA256 Bearer token for PDF download.
 */
export async function verifyPdfToken(token, secret) {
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
    if (payload?.scope !== 'resume-pdf') return false
    const nowSec = Math.floor(Date.now() / 1000)
    return typeof payload.exp === 'number' && payload.exp > nowSec
  } catch {
    return false
  }
}
