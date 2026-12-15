import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import {
  atomicWriteUtf8,
  createSerializedRunner,
  enforceLocalDevApiGuard,
  isLoopbackAddress
} from './dev-api-guard'
import {
  isValidResumeData,
  type PrivateAccessScope,
  type PrivateAccessTarget,
  type ResumeData
} from './resume-types'
import { createEmptyVaultData, formatVaultTimestamp, type VaultData } from './vault-types'
import {
  sanitizeAccountVaultData,
  signOwnerToken,
  signPdfToken,
  verifyOwnerToken,
  verifyPasscode,
  verifyPdfToken
} from '../../resume-server/vault-format.mjs'

const vitepressDir = path.dirname(fileURLToPath(import.meta.url))
const docsDir = path.resolve(vitepressDir, '..')
const privateResumeDir = path.join(docsDir, 'resume', 'private')
const privateResumeJsonPath = path.join(privateResumeDir, 'resume.json')
const privateResumePdfPath = path.join(privateResumeDir, 'resume.pdf')
const privateDevConfigPath = path.join(privateResumeDir, 'dev-config.json')
const privateVaultDir = path.join(docsDir, 'private', 'private')
const privateVaultJsonPath = path.join(privateVaultDir, 'vault.json')

const DEFAULT_OWNER_DEV_PASSCODE = 'zzc-owner-2026'
const DEFAULT_RESUME_DEV_PASSCODE = 'zzc-local-2026'

interface LocalDevConfig {
  ownerPasscode?: string
  ownerPasscodes?: string[]
  resumePasscode?: string
  resumePasscodes?: string[]
  devPasscode?: string
  devPasscodes?: string[]
}

interface TieredPasscodeConfig {
  ownerPasscodes: string[]
  ownerSource: string
  resumePasscodes: string[]
  resumeSource: string
}

async function readJsonBody<T>(req: IncomingMessage, maxBytes = 64 * 1024): Promise<T> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > maxBytes) {
      throw new Error('请求体过大。')
    }
    chunks.push(buf)
  }

  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {} as T
  return JSON.parse(text) as T
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath)
    return true
  } catch {
    return false
  }
}

function collectStrings(single?: string, list?: string[]): string[] {
  const out: string[] = []
  if (typeof single === 'string' && single.trim()) {
    out.push(single.trim())
  }
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) out.push(item.trim())
    }
  }
  return out
}

async function loadLocalDevConfig(): Promise<LocalDevConfig | null> {
  try {
    const raw = await fs.readFile(privateDevConfigPath, 'utf8')
    return JSON.parse(raw) as LocalDevConfig
  } catch {
    return null
  }
}

async function loadTieredDevPasscodes(): Promise<TieredPasscodeConfig> {
  const parsed = await loadLocalDevConfig()

  // 1. Owner master passcode(s) for full 私人空间 (密码箱 + 个人简历)
  const ownerEnvRaw = (process.env.PRIVATE_OWNER_PASSWORD || process.env.OWNER_DEV_PASSWORD || '').trim()
  let ownerPasscodes: string[]
  let ownerSource: string
  if (ownerEnvRaw) {
    ownerPasscodes = ownerEnvRaw.split(',').map(item => item.trim()).filter(Boolean)
    ownerSource = '环境变量 PRIVATE_OWNER_PASSWORD'
  } else {
    const fromConfig = parsed ? collectStrings(parsed.ownerPasscode, parsed.ownerPasscodes) : []
    if (fromConfig.length > 0) {
      ownerPasscodes = fromConfig
      ownerSource = 'dev-config.json (ownerPasscode)'
    } else {
      ownerPasscodes = [DEFAULT_OWNER_DEV_PASSCODE]
      ownerSource = `默认主密钥 (${DEFAULT_OWNER_DEV_PASSCODE})`
    }
  }

  // 2. Resume visitor passcode(s) restricted strictly to 个人简历
  const resumeEnvRaw = process.env.RESUME_DEV_PASSWORD?.trim() || ''
  let resumePasscodes: string[]
  let resumeSource: string
  if (resumeEnvRaw) {
    resumePasscodes = resumeEnvRaw.split(',').map(item => item.trim()).filter(Boolean)
    resumeSource = '环境变量 RESUME_DEV_PASSWORD'
  } else {
    const fromConfig = parsed
      ? [
          ...collectStrings(parsed.resumePasscode, parsed.resumePasscodes),
          ...collectStrings(parsed.devPasscode, parsed.devPasscodes)
        ]
      : []
    if (fromConfig.length > 0) {
      resumePasscodes = fromConfig
      resumeSource = 'dev-config.json (简历访客密钥)'
    } else {
      resumePasscodes = [DEFAULT_RESUME_DEV_PASSCODE]
      resumeSource = `默认简历密钥 (${DEFAULT_RESUME_DEV_PASSCODE})`
    }
  }

  return {
    ownerPasscodes,
    ownerSource,
    resumePasscodes,
    resumeSource
  }
}

async function loadLocalResumeJson(): Promise<{ data?: ResumeData; error?: string }> {
  if (!(await fileExists(privateResumeJsonPath))) {
    return {
      error: '未找到本地简历文件 docs/resume/private/resume.json，请先从 docs/resume/resume.example.json 复制一份到该路径。'
    }
  }

  try {
    const raw = await fs.readFile(privateResumeJsonPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isValidResumeData(parsed)) {
      return {
        error: 'docs/resume/private/resume.json 格式不完整，请确保包含 profile.name 等基础字段。'
      }
    }
    return { data: parsed }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return {
      error: `解析 docs/resume/private/resume.json 失败：${reason}`
    }
  }
}

async function loadLocalVaultJson(): Promise<{ data: VaultData; error?: string }> {
  if (!(await fileExists(privateVaultJsonPath))) {
    return { data: createEmptyVaultData() }
  }

  try {
    const raw = (await fs.readFile(privateVaultJsonPath, 'utf8')).replace(/^\uFEFF/, '')
    const parsed: unknown = JSON.parse(raw)
    return { data: sanitizeAccountVaultData(parsed) as VaultData }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return {
      data: createEmptyVaultData(),
      error: `解析本地密码箱文件 docs/private/private/vault.json 失败：${reason}`
    }
  }
}

const runVaultSerialized = createSerializedRunner()

class LocalVaultConflictError extends Error {
  currentVault: VaultData
  constructor(currentVault: VaultData) {
    super('本地密码箱数据已被其他标签页或外部修改，请先刷新最新数据后再保存。')
    this.name = 'LocalVaultConflictError'
    this.currentVault = currentVault
  }
}

async function writeLocalVaultJson(
  vault: VaultData,
  expectedRevision?: number
): Promise<VaultData> {
  return runVaultSerialized(async () => {
    const existing = await loadLocalVaultJson()
    if (existing.error) {
      throw new Error(`本地密码箱读取异常（已禁止覆写以防清空旧数据）：${existing.error}`)
    }

    const currentRevision = existing.data.revision ?? 0
    if (
      typeof expectedRevision === 'number' &&
      Number.isInteger(expectedRevision) &&
      expectedRevision !== currentRevision
    ) {
      throw new LocalVaultConflictError(existing.data)
    }

    const sanitized = sanitizeAccountVaultData({
      ...vault,
      revision: currentRevision + 1,
      updatedAt: formatVaultTimestamp()
    }) as VaultData

    await atomicWriteUtf8(privateVaultJsonPath, `${JSON.stringify(sanitized, null, 2)}\n`)
    return sanitized
  })
}

function sanitizePdfFilename(raw: string | undefined): string {
  const candidate = (raw || 'resume.pdf').trim().replace(/[\\/:*?"<>|\r\n]/g, '_')
  if (!candidate) return 'resume.pdf'
  return candidate.toLowerCase().endsWith('.pdf') ? candidate : `${candidate}.pdf`
}

function parseTarget(raw: unknown): PrivateAccessTarget {
  if (raw === 'space' || raw === 'vault' || raw === 'resume') return raw
  return 'resume'
}

function extractBearerToken(req: IncomingMessage): string {
  const authHeader = req.headers.authorization || ''
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
}

/**
 * Dev-only Vite middleware serving `docs/resume/private/` & `docs/private/private/`
 * through the exact same tiered `/unlock`, `/pdf`, `/vault`, and `/vault/save` API
 * contract as the production independent backend.
 *
 * `configureServer` runs ONLY during `vitepress dev`; nothing from private folders
 * is ever bundled or emitted during `vitepress build`.
 */
export function resumeDevPlugin(): Plugin {
  const devTokenSecret = crypto.randomBytes(32).toString('hex')

  return {
    name: 'zzc-resume-dev-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        const reqUrl = req.url
        if (!reqUrl) return next()

        const pathname = reqUrl.split('?')[0]
        if (!pathname.includes('/__resume-api/')) return next()

        if (!enforceLocalDevApiGuard(req, res)) return

        if (pathname.endsWith('/__resume-api/health') && req.method === 'GET') {
          const [hasData, hasPdf, hasVaultData, passcodeInfo] = await Promise.all([
            fileExists(privateResumeJsonPath),
            fileExists(privateResumePdfPath),
            fileExists(privateVaultJsonPath),
            loadTieredDevPasscodes()
          ])
          sendJson(res, 200, {
            ok: true,
            mode: 'local-dev',
            hasData,
            hasPdf,
            hasVaultData,
            vaultWritable: true,
            hasOwnerPasscode: passcodeInfo.ownerPasscodes.length > 0,
            hasResumePasscode: passcodeInfo.resumePasscodes.length > 0,
            devHint: `本地开发模式 · 主密钥：${passcodeInfo.ownerSource} / 访客：${passcodeInfo.resumeSource}`,
            ownerDevHint: passcodeInfo.ownerSource,
            resumeDevHint: passcodeInfo.resumeSource
          })
          return
        }

        if (pathname.endsWith('/__resume-api/unlock') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              password?: unknown
              target?: unknown
              devBypass?: unknown
              devScope?: unknown
            }>(req)
            const target = parseTarget(body.target)
            const isDevBypass = body.devBypass === true && isLoopbackAddress(req.socket?.remoteAddress)

            let scope: PrivateAccessScope | null = null

            if (isDevBypass) {
              scope = body.devScope === 'resume' ? 'resume' : 'owner'
            } else {
              const candidate = typeof body.password === 'string' ? body.password : ''
              const { ownerPasscodes, resumePasscodes } = await loadTieredDevPasscodes()
              // Always evaluate both tiers in constant time to avoid leaking tier distinction on failure
              const [ownerMatched, resumeMatched] = await Promise.all([
                verifyPasscode(candidate, ownerPasscodes),
                verifyPasscode(candidate, resumePasscodes)
              ])
              if (ownerMatched) {
                scope = 'owner'
              } else if (resumeMatched) {
                scope = 'resume'
              }
            }

            if (!scope) {
              sendJson(res, 401, { error: '访问密钥不正确，请检查后重试。' })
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

            const loaded = await loadLocalResumeJson()
            if (!loaded.data && (target === 'resume' || scope === 'resume')) {
              sendJson(res, 404, { error: loaded.error || '未找到本地简历数据。' })
              return
            }

            const hasPdf = loaded.data ? await fileExists(privateResumePdfPath) : false
            const pdfFileName = sanitizePdfFilename(loaded.data?.pdfFileName)
            const pdfTokenPayload = hasPdf ? await signPdfToken(devTokenSecret, 1800) : null
            const permissions: PrivateAccessTarget[] =
              scope === 'owner' ? ['space', 'vault', 'resume'] : ['resume']

            let ownerToken: string | undefined
            let vaultData: VaultData | undefined
            let vaultError: string | undefined
            if (scope === 'owner') {
              const [ownerTokenPayload, loadedVault] = await Promise.all([
                signOwnerToken(devTokenSecret, 1800),
                loadLocalVaultJson()
              ])
              ownerToken = ownerTokenPayload.token
              vaultData = loadedVault.data
              vaultError = loadedVault.error
            }

            sendJson(res, 200, {
              scope,
              permissions,
              vaultReady: scope === 'owner',
              vaultWritable: scope === 'owner' && !vaultError,
              ...(ownerToken ? { ownerToken } : {}),
              ...(vaultData ? { vault: vaultData } : {}),
              ...(vaultError ? { vaultError } : {}),
              resume: loaded.data ?? null,
              resumeError: loaded.data ? undefined : loaded.error,
              hasPdf,
              pdfFileName,
              pdfToken: pdfTokenPayload?.token,
              expiresIn: pdfTokenPayload?.expiresIn,
              updatedAt: loaded.data?.updatedAt
            })
          } catch (err) {
            const message = err instanceof Error ? err.message : '解锁私人空间失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__resume-api/vault') && req.method === 'GET') {
          const token = extractBearerToken(req)
          const valid = await verifyOwnerToken(token, devTokenSecret)
          if (!valid) {
            sendJson(res, 401, { error: '密码箱凭证无效或已过期，请重新输入主密钥解锁。' })
            return
          }

          const loadedVault = await loadLocalVaultJson()
          sendJson(res, 200, {
            ok: true,
            vault: loadedVault.data,
            writable: !loadedVault.error,
            ...(loadedVault.error ? { warning: loadedVault.error } : {})
          })
          return
        }

        if (pathname.endsWith('/__resume-api/vault/save') && req.method === 'POST') {
          const token = extractBearerToken(req)
          const valid = await verifyOwnerToken(token, devTokenSecret)
          if (!valid) {
            sendJson(res, 401, { error: '密码箱写入凭证无效或已过期，请重新输入主密钥解锁。' })
            return
          }

          try {
            const body = await readJsonBody<{
              vault?: unknown
              items?: unknown
              expectedRevision?: unknown
            }>(req, 512 * 1024)
            const rawVault =
              body.vault && typeof body.vault === 'object' ? body.vault : { items: body.items }
            const expectedRevision =
              typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined
            const saved = await writeLocalVaultJson(rawVault as VaultData, expectedRevision)
            sendJson(res, 200, {
              ok: true,
              vault: saved,
              writable: true
            })
          } catch (err) {
            if (err instanceof LocalVaultConflictError) {
              sendJson(res, 409, {
                error: err.message,
                code: 'VAULT_CONFLICT',
                vault: err.currentVault
              })
              return
            }
            const message = err instanceof Error ? err.message : '保存本地密码箱数据失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__resume-api/pdf') && req.method === 'GET') {
          const token = extractBearerToken(req)
          const valid = await verifyPdfToken(token, devTokenSecret)
          if (!valid) {
            sendJson(res, 401, { error: 'PDF 下载凭证无效或已过期，请重新输入密钥解锁。' })
            return
          }

          if (!(await fileExists(privateResumePdfPath))) {
            sendJson(res, 404, { error: '本地尚未放置 docs/resume/private/resume.pdf 文件。' })
            return
          }

          try {
            const loaded = await loadLocalResumeJson()
            const pdfFileName = sanitizePdfFilename(loaded.data?.pdfFileName)
            const pdfBuffer = await fs.readFile(privateResumePdfPath)
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/pdf')
            res.setHeader('Content-Length', String(pdfBuffer.length))
            res.setHeader('Cache-Control', 'no-store')
            res.setHeader(
              'Content-Disposition',
              `inline; filename="resume.pdf"; filename*=UTF-8''${encodeURIComponent(pdfFileName)}`
            )
            res.end(pdfBuffer)
          } catch (err) {
            const message = err instanceof Error ? err.message : '读取本地 PDF 失败。'
            sendJson(res, 500, { error: message })
          }
          return
        }

        next()
      })
    }
  }
}
