import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import { isValidResumeData, type ResumeData } from './resume-types'
import { signPdfToken, verifyPasscode, verifyPdfToken } from '../../resume-server/vault-format.mjs'

const vitepressDir = path.dirname(fileURLToPath(import.meta.url))
const docsDir = path.resolve(vitepressDir, '..')
const privateResumeDir = path.join(docsDir, 'resume', 'private')
const privateResumeJsonPath = path.join(privateResumeDir, 'resume.json')
const privateResumePdfPath = path.join(privateResumeDir, 'resume.pdf')
const privateDevConfigPath = path.join(privateResumeDir, 'dev-config.json')

const DEFAULT_DEV_PASSCODE = 'zzc-local-2026'

interface LocalDevConfig {
  devPasscode?: string
  devPasscodes?: string[]
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  const maxBytes = 64 * 1024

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

async function loadDevPasscodes(): Promise<{ passcodes: string[]; source: string }> {
  const envRaw = process.env.RESUME_DEV_PASSWORD?.trim()
  if (envRaw) {
    return {
      passcodes: envRaw.split(',').map(item => item.trim()).filter(Boolean),
      source: '环境变量 RESUME_DEV_PASSWORD'
    }
  }

  try {
    const raw = await fs.readFile(privateDevConfigPath, 'utf8')
    const parsed = JSON.parse(raw) as LocalDevConfig
    const list: string[] = []
    if (typeof parsed.devPasscode === 'string' && parsed.devPasscode.trim()) {
      list.push(parsed.devPasscode.trim())
    }
    if (Array.isArray(parsed.devPasscodes)) {
      for (const item of parsed.devPasscodes) {
        if (typeof item === 'string' && item.trim()) list.push(item.trim())
      }
    }
    if (list.length > 0) {
      return { passcodes: list, source: 'docs/resume/private/dev-config.json' }
    }
  } catch {
    // Fallback to default local dev passcode
  }

  return {
    passcodes: [DEFAULT_DEV_PASSCODE],
    source: `默认开发密码 (${DEFAULT_DEV_PASSCODE})`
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

function sanitizePdfFilename(raw: string | undefined): string {
  const candidate = (raw || 'resume.pdf').trim().replace(/[\\/:*?"<>|\r\n]/g, '_')
  if (!candidate) return 'resume.pdf'
  return candidate.toLowerCase().endsWith('.pdf') ? candidate : `${candidate}.pdf`
}

/**
 * Dev-only Vite middleware serving `docs/resume/private/` through the exact same
 * `/unlock` and `/pdf` API contract as the production independent backend.
 *
 * `configureServer` runs ONLY during `vitepress dev`; nothing from `docs/resume/private/`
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

        if (pathname.endsWith('/__resume-api/health') && req.method === 'GET') {
          const [hasData, hasPdf, passcodeInfo] = await Promise.all([
            fileExists(privateResumeJsonPath),
            fileExists(privateResumePdfPath),
            loadDevPasscodes()
          ])
          sendJson(res, 200, {
            ok: true,
            mode: 'local-dev',
            hasData,
            hasPdf,
            devHint: `本地开发模式（${passcodeInfo.source}）`
          })
          return
        }

        if (pathname.endsWith('/__resume-api/unlock') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ password?: unknown; devBypass?: unknown }>(req)
            const isDevBypass = body.devBypass === true

            if (!isDevBypass) {
              const candidate = typeof body.password === 'string' ? body.password : ''
              const { passcodes } = await loadDevPasscodes()
              const matched = await verifyPasscode(candidate, passcodes)
              if (!matched) {
                sendJson(res, 401, { error: '访问密码不正确，请检查后重试。' })
                return
              }
            }

            const loaded = await loadLocalResumeJson()
            if (!loaded.data) {
              sendJson(res, 404, { error: loaded.error || '未找到本地简历数据。' })
              return
            }

            const hasPdf = await fileExists(privateResumePdfPath)
            const pdfFileName = sanitizePdfFilename(loaded.data.pdfFileName)
            const tokenPayload = hasPdf ? await signPdfToken(devTokenSecret, 1800) : null

            sendJson(res, 200, {
              resume: loaded.data,
              hasPdf,
              pdfFileName,
              pdfToken: tokenPayload?.token,
              expiresIn: tokenPayload?.expiresIn,
              updatedAt: loaded.data.updatedAt
            })
          } catch (err) {
            const message = err instanceof Error ? err.message : '解锁本地简历失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__resume-api/pdf') && req.method === 'GET') {
          const authHeader = req.headers.authorization || ''
          const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
          const valid = await verifyPdfToken(token, devTokenSecret)
          if (!valid) {
            sendJson(res, 401, { error: 'PDF 下载凭证无效或已过期，请重新输入密码解锁。' })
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
