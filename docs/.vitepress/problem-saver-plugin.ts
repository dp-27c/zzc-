import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import { enforceLocalDevApiGuard } from './dev-api-guard'
import { isPlatform, type Platform } from './problem-platforms'
import {
  buildProblemFrontmatterLines,
  buildProblemMarkdown,
  clipAtCoderDifficulty,
  formatSavedAt,
  mapExternalTagsToAlgorithmIds,
  normalizeTagKey,
  parseProblemUrl,
  yamlQuoteMultiline,
  type AlgorithmVocabEntry,
  type ProblemMarkdownInput,
  type ResolvedProblemDraft
} from './problem-url'

const vitepressDir = path.dirname(fileURLToPath(import.meta.url))
const docsDir = path.resolve(vitepressDir, '..')
const problemsRootDir = path.join(docsDir, 'algo', 'problems')
const algorithmsJsonPath = path.join(vitepressDir, 'algorithms.json')

const CACHE_TTL_MS = 15 * 60 * 1000
const FETCH_TIMEOUT_MS = 15_000

interface CfProblemRecord {
  contestId?: number
  index?: string
  name?: string
  rating?: number
  tags?: string[]
}

interface KenkooooProblemRecord {
  id: string
  contest_id: string
  problem_index?: string
  name?: string
  title?: string
}

interface KenkooooModelRecord {
  difficulty?: number
  is_experimental?: boolean
}

interface ExistingProblemMatch {
  filePath: string
  relativePath: string
  url: string
  frontmatter: Record<string, string>
}

interface NewAlgorithmInput {
  id?: string
  name: string
  aliases?: string[]
}

interface SaveRequestBody {
  url?: string
  platform?: string
  problemId?: string
  slug?: string
  title?: string
  contest?: string
  difficulty?: number | string | null
  algorithms?: string[]
  newAlgorithms?: NewAlgorithmInput[]
  savedAt?: string
  note?: string
  solutionStatus?: 'collected' | 'written'
  overwrite?: boolean
}

let cfCache: { fetchedAt: number; map: Map<string, CfProblemRecord> } | null = null
let kenkooooCache: {
  fetchedAt: number
  problems: KenkooooProblemRecord[]
  models: Record<string, KenkooooModelRecord>
} | null = null

async function readVocabulary(): Promise<AlgorithmVocabEntry[]> {
  const raw = await fs.readFile(algorithmsJsonPath, 'utf8')
  return JSON.parse(raw) as AlgorithmVocabEntry[]
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  const maxBytes = 256 * 1024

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

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
}

async function getCodeforcesProblemMap(): Promise<Map<string, CfProblemRecord>> {
  if (cfCache && Date.now() - cfCache.fetchedAt < CACHE_TTL_MS) {
    return cfCache.map
  }

  const response = await fetch('https://codeforces.com/api/problemset.problems', {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    throw new Error(`Codeforces API 返回状态 ${response.status}`)
  }
  const payload = (await response.json()) as {
    status?: string
    comment?: string
    result?: { problems?: CfProblemRecord[] }
  }
  if (payload.status !== 'OK' || !Array.isArray(payload.result?.problems)) {
    throw new Error(payload.comment || 'Codeforces API 返回异常数据')
  }

  const map = new Map<string, CfProblemRecord>()
  for (const problem of payload.result.problems) {
    if (problem.contestId !== undefined && problem.index) {
      map.set(`${problem.contestId}:${problem.index.toUpperCase()}`, problem)
    }
  }
  cfCache = { fetchedAt: Date.now(), map }
  return map
}

async function getKenkooooData(): Promise<{
  problems: KenkooooProblemRecord[]
  models: Record<string, KenkooooModelRecord>
}> {
  if (kenkooooCache && Date.now() - kenkooooCache.fetchedAt < CACHE_TTL_MS) {
    return { problems: kenkooooCache.problems, models: kenkooooCache.models }
  }

  const [problemsRes, modelsRes] = await Promise.all([
    fetch('https://kenkoooo.com/atcoder/resources/problems.json', {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json' }
    }),
    fetch('https://kenkoooo.com/atcoder/resources/problem-models.json', {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json' }
    })
  ])

  if (!problemsRes.ok) {
    throw new Error(`Kenkoooo problems.json 返回状态 ${problemsRes.status}`)
  }
  if (!modelsRes.ok) {
    throw new Error(`Kenkoooo problem-models.json 返回状态 ${modelsRes.status}`)
  }

  const [problems, models] = (await Promise.all([
    problemsRes.json(),
    modelsRes.json()
  ])) as [KenkooooProblemRecord[], Record<string, KenkooooModelRecord>]

  kenkooooCache = { fetchedAt: Date.now(), problems, models }
  return { problems, models }
}

async function fetchAtCoderHtmlTitle(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'text/html' }
    })
    if (!response.ok) return undefined
    const html = await response.text()
    const match = html.match(/<title>([^<]+)<\/title>/i)
    if (!match?.[1]) return undefined
    const rawTitle = decodeHtmlEntities(match[1].trim())
    return rawTitle.replace(/^[A-Za-z0-9]+\s*-\s*/, '').trim() || rawTitle
  } catch {
    return undefined
  }
}

async function fetchLeetCodeQuestion(
  titleSlug: string,
  preferredHost: 'leetcode.cn' | 'leetcode.com'
): Promise<{
  frontendId?: string
  title?: string
  difficulty?: string
  rawTags: string[]
} | null> {
  const hosts: Array<'leetcode.cn' | 'leetcode.com'> =
    preferredHost === 'leetcode.cn'
      ? ['leetcode.cn', 'leetcode.com']
      : ['leetcode.com', 'leetcode.cn']

  const query = `query($slug: String!) {
    question(titleSlug: $slug) {
      questionFrontendId
      title
      translatedTitle
      difficulty
      topicTags {
        slug
        name
        translatedName
      }
    }
  }`

  for (const host of hosts) {
    try {
      const response = await fetch(`https://${host}/graphql/`, {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({ query, variables: { slug: titleSlug } })
      })
      if (!response.ok) continue
      const payload = (await response.json()) as {
        data?: {
          question?: {
            questionFrontendId?: string
            title?: string
            translatedTitle?: string
            difficulty?: string
            topicTags?: Array<{ slug?: string; name?: string; translatedName?: string }>
          } | null
        }
      }
      const q = payload.data?.question
      if (!q) continue

      const rawTags: string[] = []
      for (const tag of q.topicTags ?? []) {
        const candidate = tag.slug || tag.name || tag.translatedName
        if (candidate) rawTags.push(candidate)
      }

      return {
        frontendId: q.questionFrontendId?.trim(),
        title: (q.translatedTitle || q.title || '').trim(),
        difficulty: q.difficulty?.trim(),
        rawTags
      }
    } catch {
      continue
    }
  }
  return null
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed === 'string') return parsed
    } catch {
      // Fallback to raw slice below
    }
    return trimmed.slice(1, -1)
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  return trimmed
}

function parseSimpleFrontmatter(content: string): {
  rawLines: string[]
  fields: Record<string, string>
  body: string
} | null {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/)
  if (!match) return null

  const rawLines = match[1].split(/\r?\n/)
  const fields: Record<string, string> = {}
  for (const line of rawLines) {
    const kv = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/)
    if (kv) {
      fields[kv[1]] = unquoteYamlScalar(kv[2])
    }
  }
  return { rawLines, fields, body: match[2] ?? '' }
}

async function findExistingProblem(
  platform: Platform,
  problemId: string
): Promise<ExistingProblemMatch | null> {
  const dir = path.join(problemsRootDir, platform)
  let entries: string[]
  try {
    entries = await fs.readdir(dir)
  } catch {
    return null
  }

  const targetKey = problemId.normalize('NFKC').toLowerCase()
  for (const name of entries) {
    if (!name.endsWith('.md') || name.toLowerCase() === 'index.md') continue
    const filePath = path.join(dir, name)
    try {
      const content = await fs.readFile(filePath, 'utf8')
      const parsed = parseSimpleFrontmatter(content)
      const fileProblemId = parsed?.fields.problem_id
      if (fileProblemId && fileProblemId.normalize('NFKC').toLowerCase() === targetKey) {
        const slug = name.replace(/\.md$/i, '')
        return {
          filePath,
          relativePath: `docs/algo/problems/${platform}/${name}`,
          url: `/algo/problems/${platform}/${slug}.html`,
          frontmatter: parsed.fields
        }
      }
    } catch {
      continue
    }
  }
  return null
}

function sanitizeSlug(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

function makeCustomAlgorithmId(name: string, existingIds: Set<string>, preferredId?: string): string {
  const candidateBase = preferredId ? sanitizeSlug(preferredId) : sanitizeSlug(name)
  let base = candidateBase || `tag-${crypto.createHash('sha1').update(name).digest('hex').slice(0, 8)}`
  if (!existingIds.has(base)) return base
  let suffix = 2
  while (existingIds.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

async function resolveProblemFromUrl(rawUrl: string): Promise<{
  draft: ResolvedProblemDraft
  existing: ExistingProblemMatch | null
}> {
  const parsed = parseProblemUrl(rawUrl)
  const vocabulary = await readVocabulary()
  const warnings: string[] = []
  const savedAt = formatSavedAt()

  let title = parsed.problemId
  let problemId = parsed.problemId
  let slug = parsed.slug
  let contest = parsed.contest
  let difficulty: number | string | undefined
  let difficultyExperimental = false
  let rawTags: string[] = []

  if (parsed.platform === 'codeforces') {
    if (parsed.isGym) {
      title = `Gym ${parsed.problemId}`
      warnings.push('Gym 题目不在 Codeforces 公开题库列表中，难度分与算法标签可手动补充。')
    } else {
      try {
        const map = await getCodeforcesProblemMap()
        const key = `${parsed.contestId}:${parsed.problemIndex}`
        const cfProblem = map.get(key)
        if (cfProblem) {
          title = cfProblem.name?.trim() || parsed.problemId
          if (typeof cfProblem.rating === 'number' && Number.isFinite(cfProblem.rating)) {
            difficulty = cfProblem.rating
          } else {
            warnings.push('该 Codeforces 题目暂未评定 Rating 难度分，可手动补充。')
          }
          rawTags = Array.isArray(cfProblem.tags) ? cfProblem.tags : []
        } else {
          warnings.push('未在 Codeforces 公开题库中查到该题（可能是新比赛题目），可手动补充标题、难度和标签。')
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        warnings.push(`拉取 Codeforces 元信息失败（${reason}），已根据链接解析基础信息，可手动补充后保存。`)
      }
    }
  } else if (parsed.platform === 'atcoder') {
    try {
      const { problems, models } = await getKenkooooData()
      const candidates = problems.filter(item => item.id.toLowerCase() === parsed.problemId)
      const matched =
        candidates.find(item => item.contest_id.toLowerCase() === parsed.contestId) ??
        candidates[0]

      if (matched) {
        const rawName = matched.name || matched.title || ''
        title = rawName.replace(/^[A-Za-z0-9]+\.\s*/, '').trim() || parsed.problemId
      } else {
        const htmlTitle = await fetchAtCoderHtmlTitle(parsed.problemUrl)
        if (htmlTitle) {
          title = htmlTitle
        } else {
          warnings.push('暂未查到该 AtCoder 题目标题（可能是新比赛），可手动填写标题。')
        }
      }

      const model = models[parsed.problemId]
      if (model && typeof model.difficulty === 'number' && Number.isFinite(model.difficulty)) {
        difficulty = clipAtCoderDifficulty(model.difficulty)
        difficultyExperimental = model.is_experimental === true
      } else {
        warnings.push('Kenkoooo 暂未收录该 AtCoder 题目的难度分，可手动补充。')
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      const htmlTitle = await fetchAtCoderHtmlTitle(parsed.problemUrl)
      if (htmlTitle) title = htmlTitle
      warnings.push(`拉取 Kenkoooo 难度数据失败（${reason}），可手动补充难度分后保存。`)
    }
    warnings.push('AtCoder 官方不提供算法标签，请在下方勾选或新增算法标签（也可留空保存为「待标注」）。')
  } else if (parsed.platform === 'leetcode' && parsed.titleSlug) {
    const question = await fetchLeetCodeQuestion(
      parsed.titleSlug,
      parsed.leetcodeHost ?? 'leetcode.cn'
    )
    if (question) {
      if (question.frontendId) {
        problemId = question.frontendId
        const numericSlug = sanitizeSlug(question.frontendId)
        if (numericSlug) slug = numericSlug
      }
      if (question.title) title = question.title
      if (question.difficulty) difficulty = question.difficulty
      rawTags = question.rawTags
    } else {
      title = parsed.titleSlug
      warnings.push('拉取 LeetCode 题目信息失败，可手动补充题号、标题和标签。')
    }
  }

  const { matched: algorithms, unmapped: unmappedTags } = mapExternalTagsToAlgorithmIds(
    rawTags,
    vocabulary
  )
  const existing = await findExistingProblem(parsed.platform, problemId)

  return {
    draft: {
      platform: parsed.platform,
      problemId,
      slug,
      problemUrl: parsed.problemUrl,
      title,
      contest,
      difficulty,
      difficultyExperimental,
      algorithms,
      rawTags,
      unmappedTags,
      savedAt,
      warnings
    },
    existing
  }
}

function updateExistingMarkdownFrontmatter(
  existingContent: string,
  input: ProblemMarkdownInput
): string {
  const parsed = parseSimpleFrontmatter(existingContent)
  if (!parsed) {
    return buildProblemMarkdown(input)
  }

  const managedKeys = new Set([
    'title',
    'platform',
    'problem_id',
    'problem_url',
    'contest',
    'difficulty',
    'algorithms',
    'saved_at',
    'note',
    'completed',
    'solution_status'
  ])

  // Preserve existing written status, note & completed state unless explicitly overridden
  const preservedStatus =
    parsed.fields.solution_status === 'written'
      ? 'written'
      : input.solutionStatus ?? 'collected'
  const preservedCompleted =
    input.completed !== undefined
      ? input.completed
      : parsed.fields.completed === 'true'
  const preservedNote =
    input.note !== undefined && input.note.trim() !== ''
      ? input.note
      : parsed.fields.note

  const preservedExtraLines: string[] = []
  let skippingBlockList = false
  for (const line of parsed.rawLines) {
    const kv = line.match(/^([A-Za-z0-9_]+)\s*:/)
    if (kv) {
      skippingBlockList = managedKeys.has(kv[1])
      if (!skippingBlockList) preservedExtraLines.push(line)
      continue
    }
    if (!skippingBlockList && line.trim()) {
      preservedExtraLines.push(line)
    }
  }

  const frontmatterLines = [
    ...buildProblemFrontmatterLines({
      ...input,
      note: preservedNote,
      completed: preservedCompleted,
      solutionStatus: preservedStatus
    }),
    ...preservedExtraLines
  ]

  return `---\n${frontmatterLines.join('\n')}\n---\n${parsed.body}`
}

async function saveProblemToDisk(body: SaveRequestBody) {
  if (!isPlatform(body.platform)) {
    throw new Error('无效的平台类型，必须是 atcoder、codeforces 或 leetcode。')
  }
  const platform: Platform = body.platform

  const title = typeof body.title === 'string' ? body.title.trim() : ''
  if (!title) throw new Error('请填写题目标题。')

  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : ''
  if (!problemId) throw new Error('缺少官方题号（problemId）。')

  const problemUrl = typeof body.url === 'string' ? body.url.trim() : ''
  if (!URL.canParse(problemUrl) || new URL(problemUrl).protocol !== 'https:') {
    throw new Error('题目链接必须是有效的 HTTPS 地址。')
  }

  const contest = typeof body.contest === 'string' && body.contest.trim()
    ? body.contest.trim()
    : undefined

  let difficulty: number | string | undefined
  if (body.difficulty !== undefined && body.difficulty !== null && body.difficulty !== '') {
    if (typeof body.difficulty === 'number' && Number.isFinite(body.difficulty) && body.difficulty >= 0) {
      difficulty = Math.round(body.difficulty)
    } else if (typeof body.difficulty === 'string' && body.difficulty.trim()) {
      const trimmed = body.difficulty.trim()
      difficulty = /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed
    } else {
      throw new Error('难度分数必须是非负数字或非空文字。')
    }
  }

  const savedAt =
    typeof body.savedAt === 'string' && body.savedAt.trim()
      ? body.savedAt.trim()
      : formatSavedAt()

  const vocabulary = await readVocabulary()
  const existingIds = new Set(vocabulary.map(item => item.id))
  const byNormName = new Map<string, string>()
  for (const item of vocabulary) {
    byNormName.set(normalizeTagKey(item.id), item.id)
    byNormName.set(normalizeTagKey(item.name), item.id)
    for (const alias of item.aliases) {
      byNormName.set(normalizeTagKey(alias), item.id)
    }
  }

  const finalAlgorithms: string[] = []
  const seenAlgo = new Set<string>()
  for (const id of Array.isArray(body.algorithms) ? body.algorithms : []) {
    if (typeof id === 'string' && existingIds.has(id) && !seenAlgo.has(id)) {
      seenAlgo.add(id)
      finalAlgorithms.push(id)
    }
  }

  let vocabChanged = false
  if (Array.isArray(body.newAlgorithms) && body.newAlgorithms.length > 0) {
    for (const item of body.newAlgorithms) {
      const name = typeof item?.name === 'string' ? item.name.trim() : ''
      if (!name) continue
      const existingMatch = byNormName.get(normalizeTagKey(name))
      if (existingMatch) {
        if (!seenAlgo.has(existingMatch)) {
          seenAlgo.add(existingMatch)
          finalAlgorithms.push(existingMatch)
        }
        continue
      }
      const newId = makeCustomAlgorithmId(name, existingIds, item.id)
      const aliases = Array.isArray(item.aliases)
        ? item.aliases.map(a => a.trim()).filter(Boolean)
        : []
      const entry: AlgorithmVocabEntry = {
        id: newId,
        name,
        aliases: aliases.length ? aliases : [name]
      }
      vocabulary.push(entry)
      existingIds.add(newId)
      byNormName.set(normalizeTagKey(newId), newId)
      byNormName.set(normalizeTagKey(name), newId)
      seenAlgo.add(newId)
      finalAlgorithms.push(newId)
      vocabChanged = true
    }
  }

  if (vocabChanged) {
    await fs.writeFile(algorithmsJsonPath, `${JSON.stringify(vocabulary, null, 2)}\n`, 'utf8')
  }

  const existing = await findExistingProblem(platform, problemId)
  if (existing && !body.overwrite) {
    return {
      conflict: true as const,
      existing
    }
  }

  const platformDir = path.join(problemsRootDir, platform)
  await fs.mkdir(platformDir, { recursive: true })

  let targetFilePath: string
  let targetSlug: string

  if (existing) {
    targetFilePath = existing.filePath
    targetSlug = path.basename(existing.filePath, '.md')
  } else {
    const rawSlug = typeof body.slug === 'string' && body.slug.trim() ? body.slug : problemId
    targetSlug = sanitizeSlug(rawSlug)
    if (!targetSlug || targetSlug === 'index') {
      targetSlug = `problem-${crypto.createHash('sha1').update(problemId).digest('hex').slice(0, 8)}`
    }
    targetFilePath = path.resolve(platformDir, `${targetSlug}.md`)
    if (!targetFilePath.startsWith(platformDir + path.sep)) {
      throw new Error('非法的题目文件名。')
    }
    // Avoid filename collision with a different problem_id
    let counter = 2
    while (true) {
      try {
        await fs.access(targetFilePath)
        targetSlug = `${sanitizeSlug(rawSlug)}-${counter}`
        targetFilePath = path.resolve(platformDir, `${targetSlug}.md`)
        counter += 1
      } catch {
        break
      }
    }
  }

  const markdownInput: ProblemMarkdownInput = {
    title,
    platform,
    problemId,
    problemUrl,
    contest,
    difficulty,
    algorithms: finalAlgorithms,
    savedAt,
    solutionStatus: body.solutionStatus === 'written' ? 'written' : 'collected',
    note: typeof body.note === 'string' ? body.note.trim() : undefined
  }

  let content: string
  if (existing) {
    const previousContent = await fs.readFile(existing.filePath, 'utf8')
    content = updateExistingMarkdownFrontmatter(previousContent, markdownInput)
  } else {
    content = buildProblemMarkdown(markdownInput)
  }

  await fs.writeFile(targetFilePath, content, 'utf8')

  const relativePath = `docs/algo/problems/${platform}/${path.basename(targetFilePath)}`
  const url = `/algo/problems/${platform}/${targetSlug}.html`

  return {
    conflict: false as const,
    updated: Boolean(existing),
    filePath: relativePath,
    vocabulary,
    saved: {
      title,
      url,
      platform,
      problemId,
      problemUrl,
      algorithms: finalAlgorithms,
      contest,
      difficulty,
      savedAt,
      note:
        markdownInput.note !== undefined && markdownInput.note.trim() !== ''
          ? markdownInput.note.trim()
          : existing?.frontmatter.note || undefined,
      completed: existing?.frontmatter.completed === 'true',
      solutionStatus:
        existing?.frontmatter.solution_status === 'written'
          ? 'written'
          : markdownInput.solutionStatus,
      sample: existing?.frontmatter.sample === 'true'
    }
  }
}

async function updateProblemNoteOnDisk(body: {
  platform?: string
  problemId?: string
  note?: unknown
}) {
  if (!isPlatform(body.platform)) {
    throw new Error('无效的平台类型，必须是 atcoder、codeforces 或 leetcode。')
  }
  const platform: Platform = body.platform
  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : ''
  if (!problemId) {
    throw new Error('缺少题号（problemId）。')
  }
  if (typeof body.note !== 'string') {
    throw new Error('note 必须是字符串。')
  }

  const existing = await findExistingProblem(platform, problemId)
  if (!existing) {
    return null
  }

  const platformDir = path.join(problemsRootDir, platform)
  const resolved = path.resolve(existing.filePath)
  if (
    !resolved.startsWith(platformDir + path.sep) ||
    path.basename(resolved).toLowerCase() === 'index.md'
  ) {
    throw new Error('非法的题目文件路径。')
  }

  const content = await fs.readFile(resolved, 'utf8')
  const parsed = parseSimpleFrontmatter(content)
  if (!parsed) {
    throw new Error('题目文件缺少有效的 frontmatter。')
  }

  const normalizedNote = body.note.replace(/\r\n/g, '\n').trim()
  const nextLines = parsed.rawLines.filter(line => !/^note\s*:/.test(line))
  if (normalizedNote) {
    const insertIdx = nextLines.findIndex(line => /^(completed|solution_status)\s*:/.test(line))
    const noteLine = `note: ${yamlQuoteMultiline(normalizedNote)}`
    if (insertIdx >= 0) {
      nextLines.splice(insertIdx, 0, noteLine)
    } else {
      nextLines.push(noteLine)
    }
  }

  const nextContent = `---\n${nextLines.join('\n')}\n---\n${parsed.body}`
  await fs.writeFile(resolved, nextContent, 'utf8')

  return {
    platform,
    problemId,
    note: normalizedNote,
    filePath: existing.relativePath
  }
}

async function updateProblemSolutionOnDisk(body: {
  platform?: string
  problemId?: string
  idea?: unknown
  code?: unknown
  lang?: unknown
}) {
  if (!isPlatform(body.platform)) {
    throw new Error('无效的平台类型，必须是 atcoder、codeforces 或 leetcode。')
  }
  const platform: Platform = body.platform
  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : ''
  if (!problemId) {
    throw new Error('缺少题号（problemId）。')
  }
  if (body.idea !== undefined && typeof body.idea !== 'string') {
    throw new Error('解题思路（idea）必须是字符串。')
  }
  if (body.code !== undefined && typeof body.code !== 'string') {
    throw new Error('通过代码（code）必须是字符串。')
  }
  if (body.lang !== undefined && typeof body.lang !== 'string') {
    throw new Error('代码语言（lang）必须是字符串。')
  }

  const existing = await findExistingProblem(platform, problemId)
  if (!existing) {
    return null
  }

  const platformDir = path.join(problemsRootDir, platform)
  const resolved = path.resolve(existing.filePath)
  if (
    !resolved.startsWith(platformDir + path.sep) ||
    path.basename(resolved).toLowerCase() === 'index.md'
  ) {
    throw new Error('非法的题目文件路径。')
  }

  const content = await fs.readFile(resolved, 'utf8')
  const parsed = parseSimpleFrontmatter(content)
  if (!parsed) {
    throw new Error('题目文件缺少有效的 frontmatter。')
  }

  const nextIdea =
    body.idea !== undefined
      ? body.idea.replace(/\r\n/g, '\n').trim()
      : (parsed.fields.solution_idea ?? '').replace(/\r\n/g, '\n').trim()
  const nextCode =
    body.code !== undefined
      ? body.code.replace(/\r\n/g, '\n').replace(/\s+$/, '')
      : (parsed.fields.solution_code ?? '').replace(/\r\n/g, '\n').replace(/\s+$/, '')
  const nextLang =
    body.lang !== undefined
      ? body.lang.trim() || 'cpp'
      : parsed.fields.solution_lang?.trim() || 'cpp'

  const hasSolution = Boolean(nextIdea || nextCode)
  const nextStatus: 'collected' | 'written' = hasSolution ? 'written' : 'collected'

  const nextLines = parsed.rawLines.filter(
    line => !/^(solution_idea|solution_code|solution_lang|solution_status)\s*:/.test(line)
  )

  if (nextIdea) {
    nextLines.push(`solution_idea: ${yamlQuoteMultiline(nextIdea)}`)
  }
  if (nextCode) {
    nextLines.push(`solution_lang: ${yamlQuoteMultiline(nextLang)}`)
    nextLines.push(`solution_code: ${JSON.stringify(nextCode)}`)
  }
  nextLines.push(`solution_status: ${nextStatus}`)

  const nextContent = `---\n${nextLines.join('\n')}\n---\n${parsed.body}`
  await fs.writeFile(resolved, nextContent, 'utf8')

  return {
    platform,
    problemId,
    idea: nextIdea,
    code: nextCode,
    lang: nextLang,
    solutionStatus: nextStatus,
    filePath: existing.relativePath,
    resolvedPath: resolved
  }
}

async function toggleProblemCompletedOnDisk(body: {
  platform?: string
  problemId?: string
  completed?: unknown
}) {
  if (!isPlatform(body.platform)) {
    throw new Error('无效的平台类型，必须是 atcoder、codeforces 或 leetcode。')
  }
  const platform: Platform = body.platform
  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : ''
  if (!problemId) {
    throw new Error('缺少题号（problemId）。')
  }
  if (typeof body.completed !== 'boolean') {
    throw new Error('completed 必须是布尔值。')
  }

  const existing = await findExistingProblem(platform, problemId)
  if (!existing) {
    return null
  }

  const platformDir = path.join(problemsRootDir, platform)
  const resolved = path.resolve(existing.filePath)
  if (
    !resolved.startsWith(platformDir + path.sep) ||
    path.basename(resolved).toLowerCase() === 'index.md'
  ) {
    throw new Error('非法的题目文件路径。')
  }

  const content = await fs.readFile(resolved, 'utf8')
  const parsed = parseSimpleFrontmatter(content)
  if (!parsed) {
    throw new Error('题目文件缺少有效的 frontmatter。')
  }

  const nextLines = parsed.rawLines.filter(line => !/^completed\s*:/.test(line))
  if (body.completed) {
    const statusIdx = nextLines.findIndex(line => /^solution_status\s*:/.test(line))
    if (statusIdx >= 0) {
      nextLines.splice(statusIdx, 0, 'completed: true')
    } else {
      nextLines.push('completed: true')
    }
  }

  const nextContent = `---\n${nextLines.join('\n')}\n---\n${parsed.body}`
  await fs.writeFile(resolved, nextContent, 'utf8')

  return {
    platform,
    problemId,
    completed: body.completed,
    filePath: existing.relativePath
  }
}

async function deleteProblemFromDisk(body: { platform?: string; problemId?: string }) {
  if (!isPlatform(body.platform)) {
    throw new Error('无效的平台类型，必须是 atcoder、codeforces 或 leetcode。')
  }
  const platform: Platform = body.platform
  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : ''
  if (!problemId) {
    throw new Error('缺少要删除的题号（problemId）。')
  }

  const existing = await findExistingProblem(platform, problemId)
  if (!existing) {
    return null
  }

  const platformDir = path.join(problemsRootDir, platform)
  const resolved = path.resolve(existing.filePath)
  if (
    !resolved.startsWith(platformDir + path.sep) ||
    path.basename(resolved).toLowerCase() === 'index.md'
  ) {
    throw new Error('非法的题目文件路径，已拒绝删除。')
  }

  await fs.unlink(resolved)
  return {
    platform,
    problemId,
    filePath: existing.relativePath,
    url: existing.url
  }
}

function invalidateProblemsData(server: ViteDevServer, extraFilePath?: string) {
  const normalizedExtra = extraFilePath ? extraFilePath.replace(/\\/g, '/').toLowerCase() : ''
  for (const [id, mod] of server.moduleGraph.idToModuleMap) {
    if (
      id.includes('problems.data') ||
      (normalizedExtra && id.replace(/\\/g, '/').toLowerCase().includes(normalizedExtra))
    ) {
      server.moduleGraph.invalidateModule(mod)
    }
  }
}

export function problemSaverPlugin(): Plugin {
  return {
    name: 'zzc-problem-saver',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || ''
        const pathname = rawUrl.split('?')[0]
        if (!pathname.includes('/__problem-api/')) return next()

        if (!enforceLocalDevApiGuard(req, res)) return

        if (pathname.endsWith('/__problem-api/health') && req.method === 'GET') {
          sendJson(res, 200, { ok: true, mode: 'local-fs' })
          return
        }

        if (pathname.endsWith('/__problem-api/resolve') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ url?: string }>(req)
            const result = await resolveProblemFromUrl(body.url ?? '')
            sendJson(res, 200, result)
          } catch (err) {
            const message = err instanceof Error ? err.message : '解析题目链接失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__problem-api/save') && req.method === 'POST') {
          try {
            const body = await readJsonBody<SaveRequestBody>(req)
            const result = await saveProblemToDisk(body)
            if (result.conflict) {
              sendJson(res, 409, {
                error: `该题目已收录于 ${result.existing.relativePath}。`,
                existing: result.existing
              })
              return
            }
            invalidateProblemsData(server)
            sendJson(res, 200, {
              ok: true,
              updated: result.updated,
              filePath: result.filePath,
              saved: result.saved,
              vocabulary: result.vocabulary
            })
          } catch (err) {
            const message = err instanceof Error ? err.message : '保存题目失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__problem-api/delete') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ platform?: string; problemId?: string }>(req)
            const deleted = await deleteProblemFromDisk(body)
            if (!deleted) {
              sendJson(res, 404, { error: '未找到对应的题目文件，可能已被删除。' })
              return
            }
            invalidateProblemsData(server)
            sendJson(res, 200, { ok: true, deleted })
          } catch (err) {
            const message = err instanceof Error ? err.message : '删除题目失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__problem-api/toggle-complete') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              platform?: string
              problemId?: string
              completed?: unknown
            }>(req)
            const updated = await toggleProblemCompletedOnDisk(body)
            if (!updated) {
              sendJson(res, 404, { error: '未找到对应的题目文件。' })
              return
            }
            invalidateProblemsData(server)
            sendJson(res, 200, { ok: true, ...updated })
          } catch (err) {
            const message = err instanceof Error ? err.message : '更新完成状态失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__problem-api/update-note') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              platform?: string
              problemId?: string
              note?: unknown
            }>(req)
            const updated = await updateProblemNoteOnDisk(body)
            if (!updated) {
              sendJson(res, 404, { error: '未找到对应的题目文件。' })
              return
            }
            invalidateProblemsData(server)
            sendJson(res, 200, { ok: true, ...updated })
          } catch (err) {
            const message = err instanceof Error ? err.message : '保存备注失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__problem-api/update-solution') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              platform?: string
              problemId?: string
              idea?: unknown
              code?: unknown
              lang?: unknown
            }>(req)
            const updated = await updateProblemSolutionOnDisk(body)
            if (!updated) {
              sendJson(res, 404, { error: '未找到对应的题目文件。' })
              return
            }
            invalidateProblemsData(server, updated.resolvedPath)
            const { resolvedPath: _ignored, ...publicPayload } = updated
            sendJson(res, 200, { ok: true, ...publicPayload })
          } catch (err) {
            const message = err instanceof Error ? err.message : '保存题解与代码失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        next()
      })
    }
  }
}
