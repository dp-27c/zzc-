import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import {
  atomicWriteUtf8,
  createSerializedRunner,
  enforceLocalDevApiGuard
} from './dev-api-guard'
import {
  createDefaultOvoCategories,
  formatOvoTimestamp,
  isOvoDailyFreq,
  isOvoHypeLevel,
  normalizeCategoryNameKey,
  normalizeOvoData,
  normalizeOvoWorkTags,
  normalizeWorkImagesAndPoster,
  type OvoCategory,
  type OvoData,
  type OvoSubcategory,
  type OvoWork
} from './ovo-types'

const vitepressDir = path.dirname(fileURLToPath(import.meta.url))
const docsDir = path.resolve(vitepressDir, '..')
const ovoJsonPath = path.join(vitepressDir, 'life-ovo.json')
const postersDir = path.join(docsDir, 'public', 'ovo-posters')

const MAX_JSON_BYTES = 256 * 1024
const MAX_UPLOAD_JSON_BYTES = 16 * 1024 * 1024
const MAX_POSTER_RAW_BYTES = 10 * 1024 * 1024

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif'
}

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif'
}

async function readJsonBody<T>(req: IncomingMessage, maxBytes = MAX_JSON_BYTES): Promise<T> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > maxBytes) {
      throw new Error('请求体过大，请压缩图片后再试。')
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

async function readOvoFromDisk(): Promise<OvoData> {
  try {
    const raw = await fs.readFile(ovoJsonPath, 'utf8')
    return normalizeOvoData(JSON.parse(raw))
  } catch {
    return {
      categories: createDefaultOvoCategories(),
      works: []
    }
  }
}

const runOvoSerialized = createSerializedRunner()

async function writeOvoToDisk(data: OvoData): Promise<OvoData> {
  const normalized = normalizeOvoData(data)
  await atomicWriteUtf8(ovoJsonPath, `${JSON.stringify(normalized, null, 2)}\n`)
  return normalized
}

function invalidateOvoModule(server: ViteDevServer) {
  for (const [id, mod] of server.moduleGraph.idToModuleMap) {
    if (id.includes('life-ovo.json')) {
      server.moduleGraph.invalidateModule(mod)
    }
  }
}

function makeUniqueId(prefix: string, existingIds: Set<string>): string {
  let id = `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
  while (existingIds.has(id)) {
    id = `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
  }
  return id
}

function matchesImageSignature(buf: Buffer, ext: string): boolean {
  if (buf.length < 12) return false
  if (ext === 'png') {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    )
  }
  if (ext === 'jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  }
  if (ext === 'gif') {
    const sig = buf.subarray(0, 6).toString('ascii')
    return sig === 'GIF87a' || sig === 'GIF89a'
  }
  if (ext === 'webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    )
  }
  if (ext === 'avif') {
    return buf.subarray(4, 8).toString('ascii') === 'ftyp'
  }
  return false
}

function collectWorkImageUrls(work: OvoWork): string[] {
  const urls = new Set<string>()
  if (work.poster) urls.add(work.poster)
  for (const img of work.images) {
    if (img) urls.add(img)
  }
  return Array.from(urls)
}

async function cleanupUnusedLocalImages(candidateUrls: string[], remainingWorks: OvoWork[]) {
  const referenced = new Set<string>()
  for (const w of remainingWorks) {
    if (w.poster) referenced.add(w.poster)
    for (const img of w.images) {
      if (img) referenced.add(img)
    }
  }

  for (const imageUrl of new Set(candidateUrls)) {
    if (!/^\/ovo-posters\/[a-zA-Z0-9._-]+$/.test(imageUrl) || imageUrl.includes('..')) {
      continue
    }
    if (referenced.has(imageUrl)) {
      continue
    }
    const filename = imageUrl.slice('/ovo-posters/'.length)
    const resolved = path.resolve(postersDir, filename)
    if (!resolved.startsWith(postersDir + path.sep)) continue
    try {
      await fs.unlink(resolved)
    } catch {
      // Ignore if already removed
    }
  }
}

export function ovoDevPlugin(): Plugin {
  return {
    name: 'zzc-life-ovo-dev-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || ''
        const pathname = rawUrl.split('?')[0]

        // Serve newly uploaded posters directly from disk in dev so previews load immediately
        if (req.method === 'GET' || req.method === 'HEAD') {
          const posterMatch = pathname.match(/\/ovo-posters\/([a-zA-Z0-9._-]+)$/)
          if (posterMatch) {
            const filename = posterMatch[1]
            if (!filename.includes('..')) {
              const ext = path.extname(filename).slice(1).toLowerCase()
              const mime = EXT_TO_MIME[ext]
              const resolved = path.resolve(postersDir, filename)
              if (mime && resolved.startsWith(postersDir + path.sep)) {
                try {
                  const fileBuf = await fs.readFile(resolved)
                  res.statusCode = 200
                  res.setHeader('Content-Type', mime)
                  res.setHeader('Content-Length', String(fileBuf.length))
                  res.setHeader('Cache-Control', 'no-cache')
                  res.end(req.method === 'HEAD' ? undefined : fileBuf)
                  return
                } catch {
                  // Fall through to next() if not found
                }
              }
            }
          }
        }

        if (!pathname.includes('/__ovo-api/')) return next()

        if (!enforceLocalDevApiGuard(req, res)) return

        // Serialize all mutating /__ovo-api/* requests to prevent concurrent read-modify-write races
        const handleOvoApi = async () => {

        if (pathname.endsWith('/__ovo-api/health') && req.method === 'GET') {
          sendJson(res, 200, { ok: true, mode: 'local-fs' })
          return
        }

        if (pathname.endsWith('/__ovo-api/data') && req.method === 'GET') {
          try {
            const data = await readOvoFromDisk()
            sendJson(res, 200, { ok: true, data })
          } catch (err) {
            const message = err instanceof Error ? err.message : '读取 OVO 数据失败。'
            sendJson(res, 500, { error: message })
          }
          return
        }

        // Upload local poster image -> docs/public/ovo-posters/
        if (pathname.endsWith('/__ovo-api/poster/upload') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              mimeType?: unknown
              dataBase64?: unknown
            }>(req, MAX_UPLOAD_JSON_BYTES)

            const mimeType =
              typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : ''
            const ext = MIME_TO_EXT[mimeType]
            if (!ext) {
              throw new Error('仅支持 PNG、JPG、WebP、GIF、AVIF 格式的图片。')
            }

            let rawBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : ''
            const commaIdx = rawBase64.indexOf(',')
            if (rawBase64.startsWith('data:') && commaIdx >= 0) {
              rawBase64 = rawBase64.slice(commaIdx + 1)
            }
            if (!rawBase64) {
              throw new Error('缺少图片数据。')
            }

            const buffer = Buffer.from(rawBase64, 'base64')
            if (buffer.length === 0 || buffer.length > MAX_POSTER_RAW_BYTES) {
              throw new Error('海报图片大小需在 10MB 以内。')
            }
            if (!matchesImageSignature(buffer, ext)) {
              throw new Error('图片内容与格式不匹配，请重新选择有效的图片文件。')
            }

            await fs.mkdir(postersDir, { recursive: true })
            const filename = `poster-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`
            const targetPath = path.resolve(postersDir, filename)
            if (!targetPath.startsWith(postersDir + path.sep)) {
              throw new Error('非法的海报保存路径。')
            }

            await fs.writeFile(targetPath, buffer)
            sendJson(res, 200, { ok: true, poster: `/ovo-posters/${filename}` })
          } catch (err) {
            const message = err instanceof Error ? err.message : '上传海报失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        // Major category CRUD
        if (pathname.endsWith('/__ovo-api/category/create') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ name?: unknown }>(req)
            const name = typeof body.name === 'string' ? body.name.trim() : ''
            if (!name) throw new Error('请输入大类名称。')
            if (name.length > 24) throw new Error('大类名称请控制在 24 个字符以内。')
            const nameKey = normalizeCategoryNameKey(name)
            if (
              nameKey === '未分类' ||
              nameKey === '综合' ||
              nameKey === '备受期待' ||
              nameKey === '日活区' ||
              nameKey === '日活'
            ) {
              throw new Error('「综合」、「日活区」、「备受期待」和「未分类」为系统保留标签名。')
            }

            const data = await readOvoFromDisk()
            if (data.categories.some(c => normalizeCategoryNameKey(c.name) === nameKey)) {
              throw new Error(`大类「${name}」已存在。`)
            }

            const existingIds = new Set(data.categories.map(c => c.id))
            const category: OvoCategory = {
              id: makeUniqueId('cat', existingIds),
              name,
              subcategories: []
            }
            const nextData = await writeOvoToDisk({
              categories: [...data.categories, category],
              works: data.works
            })
            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, category, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '新增大类失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__ovo-api/category/update') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ id?: unknown; name?: unknown }>(req)
            const id = typeof body.id === 'string' ? body.id.trim() : ''
            const name = typeof body.name === 'string' ? body.name.trim() : ''
            if (!id) throw new Error('缺少大类 ID。')
            if (!name) throw new Error('大类名称不能为空。')
            if (name.length > 24) throw new Error('大类名称请控制在 24 个字符以内。')
            const nameKey = normalizeCategoryNameKey(name)
            if (
              nameKey === '未分类' ||
              nameKey === '综合' ||
              nameKey === '备受期待' ||
              nameKey === '日活区' ||
              nameKey === '日活'
            ) {
              throw new Error('「综合」、「日活区」、「备受期待」和「未分类」为系统保留标签名。')
            }

            const data = await readOvoFromDisk()
            const index = data.categories.findIndex(c => c.id === id)
            if (index < 0) {
              sendJson(res, 404, { error: '未找到对应的大类。' })
              return
            }

            if (data.categories.some(c => c.id !== id && normalizeCategoryNameKey(c.name) === nameKey)) {
              throw new Error(`大类「${name}」已存在。`)
            }

            const nextCategories = data.categories.map(c =>
              c.id === id ? { ...c, name } : c
            )
            const nextData = await writeOvoToDisk({
              categories: nextCategories,
              works: data.works
            })
            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, category: nextCategories[index], data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '修改大类失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__ovo-api/category/delete') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ id?: unknown }>(req)
            const id = typeof body.id === 'string' ? body.id.trim() : ''
            if (!id) throw new Error('缺少大类 ID。')

            const data = await readOvoFromDisk()
            const nextCategories = data.categories.filter(c => c.id !== id)
            if (nextCategories.length === data.categories.length) {
              sendJson(res, 404, { error: '未找到对应的大类。' })
              return
            }

            const nextWorks = data.works.map(work => ({
              ...work,
              tags: work.tags.filter(tag => tag.categoryId !== id)
            }))
            const nextData = await writeOvoToDisk({
              categories: nextCategories,
              works: nextWorks
            })
            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, deletedId: id, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '删除大类失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        // Subcategory CRUD
        if (pathname.endsWith('/__ovo-api/subcategory/create') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ categoryId?: unknown; name?: unknown }>(req)
            const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : ''
            const name = typeof body.name === 'string' ? body.name.trim() : ''
            if (!categoryId) throw new Error('缺少所属大类 ID。')
            if (!name) throw new Error('请输入小类名称。')
            if (name.length > 24) throw new Error('小类名称请控制在 24 个字符以内。')

            const data = await readOvoFromDisk()
            const parent = data.categories.find(c => c.id === categoryId)
            if (!parent) {
              sendJson(res, 404, { error: '未找到所属大类。' })
              return
            }

            const nameKey = normalizeCategoryNameKey(name)
            if (parent.subcategories.some(s => normalizeCategoryNameKey(s.name) === nameKey)) {
              throw new Error(`「${parent.name}」下已存在小类「${name}」。`)
            }

            const existingSubIds = new Set(parent.subcategories.map(s => s.id))
            const subcategory: OvoSubcategory = {
              id: makeUniqueId('sub', existingSubIds),
              name
            }
            const nextCategories = data.categories.map(c =>
              c.id === categoryId
                ? { ...c, subcategories: [...c.subcategories, subcategory] }
                : c
            )
            const nextData = await writeOvoToDisk({
              categories: nextCategories,
              works: data.works
            })
            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, subcategory, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '新增小类失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__ovo-api/subcategory/update') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              categoryId?: unknown
              id?: unknown
              name?: unknown
            }>(req)
            const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : ''
            const id = typeof body.id === 'string' ? body.id.trim() : ''
            const name = typeof body.name === 'string' ? body.name.trim() : ''
            if (!categoryId || !id) throw new Error('缺少分类 ID。')
            if (!name) throw new Error('小类名称不能为空。')
            if (name.length > 24) throw new Error('小类名称请控制在 24 个字符以内。')

            const data = await readOvoFromDisk()
            const parent = data.categories.find(c => c.id === categoryId)
            if (!parent || !parent.subcategories.some(s => s.id === id)) {
              sendJson(res, 404, { error: '未找到对应的小类。' })
              return
            }

            const nameKey = normalizeCategoryNameKey(name)
            if (
              parent.subcategories.some(
                s => s.id !== id && normalizeCategoryNameKey(s.name) === nameKey
              )
            ) {
              throw new Error(`「${parent.name}」下已存在小类「${name}」。`)
            }

            const nextCategories = data.categories.map(c =>
              c.id === categoryId
                ? {
                    ...c,
                    subcategories: c.subcategories.map(s => (s.id === id ? { ...s, name } : s))
                  }
                : c
            )
            const nextData = await writeOvoToDisk({
              categories: nextCategories,
              works: data.works
            })
            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '修改小类失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__ovo-api/subcategory/delete') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ categoryId?: unknown; id?: unknown }>(req)
            const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : ''
            const id = typeof body.id === 'string' ? body.id.trim() : ''
            if (!categoryId || !id) throw new Error('缺少分类 ID。')

            const data = await readOvoFromDisk()
            const parent = data.categories.find(c => c.id === categoryId)
            if (!parent || !parent.subcategories.some(s => s.id === id)) {
              sendJson(res, 404, { error: '未找到对应的小类。' })
              return
            }

            const nextCategories = data.categories.map(c =>
              c.id === categoryId
                ? { ...c, subcategories: c.subcategories.filter(s => s.id !== id) }
                : c
            )
            const nextWorks = data.works.map(work => ({
              ...work,
              tags: work.tags.map(tag =>
                tag.categoryId === categoryId
                  ? { ...tag, subcategoryIds: tag.subcategoryIds.filter(sid => sid !== id) }
                  : tag
              )
            }))
            const nextData = await writeOvoToDisk({
              categories: nextCategories,
              works: nextWorks
            })
            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, deletedId: id, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '删除小类失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        // Works CRUD + Tag updates
        if (pathname.endsWith('/__ovo-api/work/create') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              title?: unknown
              poster?: unknown
              images?: unknown
              note?: unknown
              tags?: unknown
              dailyActive?: unknown
              dailyFreq?: unknown
              dailyStatus?: unknown
              anticipated?: unknown
              expectedRelease?: unknown
              hypeLevel?: unknown
              prequelWorkId?: unknown
              prequelTitle?: unknown
            }>(req)

            const title = typeof body.title === 'string' ? body.title.trim() : ''
            if (!title) throw new Error('请输入作品名称。')

            const data = await readOvoFromDisk()
            const { images, poster } = normalizeWorkImagesAndPoster(body.images, body.poster)
            const note =
              typeof body.note === 'string' && body.note.replace(/\r\n/g, '\n').trim()
                ? body.note.replace(/\r\n/g, '\n').trim()
                : undefined
            const tags = normalizeOvoWorkTags(body.tags, data.categories)
            const anticipated = body.anticipated === true
            const dailyActive = !anticipated && body.dailyActive === true
            const dailyFreq =
              dailyActive && isOvoDailyFreq(body.dailyFreq)
                ? body.dailyFreq
                : undefined
            const dailyStatus =
              dailyActive && typeof body.dailyStatus === 'string' && body.dailyStatus.trim()
                ? body.dailyStatus.trim().slice(0, 24)
                : undefined
            const expectedRelease =
              anticipated && typeof body.expectedRelease === 'string' && body.expectedRelease.trim()
                ? body.expectedRelease.trim().slice(0, 32)
                : undefined
            const hypeLevel =
              anticipated && isOvoHypeLevel(body.hypeLevel)
                ? body.hypeLevel
                : undefined
            const prequelWorkId =
              typeof body.prequelWorkId === 'string' && body.prequelWorkId.trim()
                ? body.prequelWorkId.trim()
                : undefined
            const prequelTitle =
              typeof body.prequelTitle === 'string' && body.prequelTitle.trim()
                ? body.prequelTitle.trim().slice(0, 60)
                : undefined
            const now = formatOvoTimestamp()
            const existingIds = new Set(data.works.map(w => w.id))

            const work: OvoWork = {
              id: makeUniqueId('ovo', existingIds),
              title,
              poster,
              images,
              ...(note ? { note } : {}),
              tags,
              ...(dailyActive ? { dailyActive: true } : {}),
              ...(dailyFreq ? { dailyFreq } : {}),
              ...(dailyStatus ? { dailyStatus } : {}),
              ...(anticipated ? { anticipated: true } : {}),
              ...(expectedRelease ? { expectedRelease } : {}),
              ...(hypeLevel ? { hypeLevel } : {}),
              ...(prequelWorkId ? { prequelWorkId } : {}),
              ...(prequelTitle ? { prequelTitle } : {}),
              createdAt: now,
              updatedAt: now
            }

            const nextData = await writeOvoToDisk({
              categories: data.categories,
              works: [work, ...data.works]
            })
            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, work, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '添加作品失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__ovo-api/work/update') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              id?: unknown
              title?: unknown
              poster?: unknown
              images?: unknown
              note?: unknown
              tags?: unknown
              dailyActive?: unknown
              dailyFreq?: unknown
              dailyStatus?: unknown
              anticipated?: unknown
              expectedRelease?: unknown
              hypeLevel?: unknown
              prequelWorkId?: unknown
              prequelTitle?: unknown
            }>(req)

            const id = typeof body.id === 'string' ? body.id.trim() : ''
            if (!id) throw new Error('缺少作品 ID。')

            const data = await readOvoFromDisk()
            const index = data.works.findIndex(w => w.id === id)
            if (index < 0) {
              sendJson(res, 404, { error: '未找到对应的作品，可能已被删除。' })
              return
            }

            const prev = data.works[index]
            let nextTitle = prev.title
            if (body.title !== undefined) {
              if (typeof body.title !== 'string' || !body.title.trim()) {
                throw new Error('作品名称不能为空。')
              }
              nextTitle = body.title.trim()
            }

            const rawNextImages = body.images !== undefined ? body.images : prev.images
            const rawNextPoster = body.poster !== undefined ? body.poster : prev.poster
            const { images: nextImages, poster: nextPoster } = normalizeWorkImagesAndPoster(
              rawNextImages,
              rawNextPoster
            )

            let nextNote = prev.note
            if (body.note !== undefined) {
              nextNote =
                typeof body.note === 'string' && body.note.replace(/\r\n/g, '\n').trim()
                  ? body.note.replace(/\r\n/g, '\n').trim()
                  : undefined
            }

            const nextTags =
              body.tags !== undefined
                ? normalizeOvoWorkTags(body.tags, data.categories)
                : prev.tags

            let nextAnticipated = prev.anticipated === true
            let nextDailyActive = !nextAnticipated && prev.dailyActive === true

            if (body.anticipated !== undefined || body.dailyActive !== undefined) {
              if (body.anticipated === true) {
                nextAnticipated = true
                nextDailyActive = false
              } else if (body.dailyActive === true) {
                nextDailyActive = true
                nextAnticipated = false
              } else {
                if (body.anticipated === false) nextAnticipated = false
                if (body.dailyActive === false) nextDailyActive = false
              }
            }

            let nextDailyFreq = nextDailyActive ? prev.dailyFreq : undefined
            if (body.dailyFreq !== undefined) {
              nextDailyFreq =
                nextDailyActive && isOvoDailyFreq(body.dailyFreq)
                  ? body.dailyFreq
                  : undefined
            }

            let nextDailyStatus = nextDailyActive ? prev.dailyStatus : undefined
            if (body.dailyStatus !== undefined) {
              nextDailyStatus =
                nextDailyActive &&
                typeof body.dailyStatus === 'string' &&
                body.dailyStatus.trim()
                  ? body.dailyStatus.trim().slice(0, 24)
                  : undefined
            }

            let nextExpectedRelease = nextAnticipated ? prev.expectedRelease : undefined
            if (body.expectedRelease !== undefined) {
              nextExpectedRelease =
                nextAnticipated &&
                typeof body.expectedRelease === 'string' &&
                body.expectedRelease.trim()
                  ? body.expectedRelease.trim().slice(0, 32)
                  : undefined
            }

            let nextHypeLevel = nextAnticipated ? prev.hypeLevel : undefined
            if (body.hypeLevel !== undefined) {
              nextHypeLevel =
                nextAnticipated && isOvoHypeLevel(body.hypeLevel)
                  ? body.hypeLevel
                  : undefined
            }

            let nextPrequelWorkId = prev.prequelWorkId
            if (body.prequelWorkId !== undefined) {
              nextPrequelWorkId =
                typeof body.prequelWorkId === 'string' &&
                body.prequelWorkId.trim() &&
                body.prequelWorkId.trim() !== prev.id
                  ? body.prequelWorkId.trim()
                  : undefined
            }

            let nextPrequelTitle = prev.prequelTitle
            if (body.prequelTitle !== undefined) {
              nextPrequelTitle =
                typeof body.prequelTitle === 'string' && body.prequelTitle.trim()
                  ? body.prequelTitle.trim().slice(0, 60)
                  : undefined
            }

            const updated: OvoWork = {
              id: prev.id,
              title: nextTitle,
              poster: nextPoster,
              images: nextImages,
              ...(nextNote ? { note: nextNote } : {}),
              tags: nextTags,
              ...(nextDailyActive ? { dailyActive: true } : {}),
              ...(nextDailyFreq ? { dailyFreq: nextDailyFreq } : {}),
              ...(nextDailyStatus ? { dailyStatus: nextDailyStatus } : {}),
              ...(nextAnticipated ? { anticipated: true } : {}),
              ...(nextExpectedRelease ? { expectedRelease: nextExpectedRelease } : {}),
              ...(nextHypeLevel ? { hypeLevel: nextHypeLevel } : {}),
              ...(nextPrequelWorkId ? { prequelWorkId: nextPrequelWorkId } : {}),
              ...(nextPrequelTitle ? { prequelTitle: nextPrequelTitle } : {}),
              createdAt: prev.createdAt,
              updatedAt: formatOvoTimestamp()
            }

            const nextWorks = [...data.works]
            nextWorks[index] = updated
            const nextData = await writeOvoToDisk({
              categories: data.categories,
              works: nextWorks
            })

            const prevUrls = collectWorkImageUrls(prev)
            await cleanupUnusedLocalImages(prevUrls, nextData.works)

            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, work: updated, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '更新作品失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__ovo-api/work/delete') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ id?: unknown }>(req)
            const id = typeof body.id === 'string' ? body.id.trim() : ''
            if (!id) throw new Error('缺少作品 ID。')

            const data = await readOvoFromDisk()
            const target = data.works.find(w => w.id === id)
            if (!target) {
              sendJson(res, 404, { error: '未找到对应的作品。' })
              return
            }

            const nextWorks = data.works.filter(w => w.id !== id)
            const nextData = await writeOvoToDisk({
              categories: data.categories,
              works: nextWorks
            })

            await cleanupUnusedLocalImages(collectWorkImageUrls(target), nextData.works)

            invalidateOvoModule(server)
            sendJson(res, 200, { ok: true, deletedId: id, data: nextData })
          } catch (err) {
            const message = err instanceof Error ? err.message : '删除作品失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        next()
        }

        if (req.method === 'POST') {
          await runOvoSerialized(handleOvoApi)
        } else {
          await handleOvoApi()
        }
      })
    }
  }
}
