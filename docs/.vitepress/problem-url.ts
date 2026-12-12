import { platformNames, type Platform } from './problem-platforms'

export interface AlgorithmVocabEntry {
  id: string
  name: string
  aliases: string[]
}

export interface ParsedProblemUrl {
  platform: Platform
  problemId: string
  slug: string
  problemUrl: string
  contest?: string
  contestId?: string
  problemIndex?: string
  isGym?: boolean
  titleSlug?: string
  leetcodeHost?: 'leetcode.cn' | 'leetcode.com'
}

export interface ResolvedProblemDraft {
  platform: Platform
  problemId: string
  slug: string
  problemUrl: string
  title: string
  contest?: string
  difficulty?: number | string
  difficultyExperimental?: boolean
  algorithms: string[]
  rawTags: string[]
  unmappedTags: string[]
  savedAt: string
  warnings: string[]
}

export interface ProblemMarkdownInput {
  title: string
  platform: Platform
  problemId: string
  problemUrl: string
  contest?: string
  difficulty?: number | string | null
  algorithms: string[]
  savedAt?: string
  completed?: boolean
  solutionStatus?: 'collected' | 'written'
  note?: string
}

export function formatSavedAt(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function clipAtCoderDifficulty(raw: number): number {
  if (!Number.isFinite(raw)) return 0
  return Math.round(raw >= 400 ? raw : 400 / Math.exp((400 - raw) / 400))
}

export function normalizeTagKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '')
}

export function mapExternalTagsToAlgorithmIds(
  rawTags: string[],
  vocabulary: AlgorithmVocabEntry[]
): { matched: string[]; unmapped: string[] } {
  const index = new Map<string, string>()
  for (const entry of vocabulary) {
    index.set(normalizeTagKey(entry.id), entry.id)
    index.set(normalizeTagKey(entry.name), entry.id)
    for (const alias of entry.aliases) {
      index.set(normalizeTagKey(alias), entry.id)
    }
  }

  const matched: string[] = []
  const seen = new Set<string>()
  const unmapped: string[] = []

  for (const rawTag of rawTags) {
    const trimmed = rawTag.trim()
    if (!trimmed) continue
    const id = index.get(normalizeTagKey(trimmed))
    if (id) {
      if (!seen.has(id)) {
        seen.add(id)
        matched.push(id)
      }
    } else if (!unmapped.includes(trimmed)) {
      unmapped.push(trimmed)
    }
  }

  return { matched, unmapped }
}

export function parseProblemUrl(rawInput: string): ParsedProblemUrl {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    throw new Error('请输入题目链接。')
  }

  const normalizedInput = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(normalizedInput)
  } catch {
    throw new Error('链接格式无效，请输入完整的 HTTPS 题目链接。')
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('仅支持 HTTP/HTTPS 题目链接。')
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const pathname = url.pathname.replace(/\/+$/, '')

  // Codeforces:
  // - https://codeforces.com/problemset/problem/1352/A
  // - https://codeforces.com/contest/1352/problem/A
  // - https://codeforces.com/gym/102951/problem/A
  if (
    host === 'codeforces.com' ||
    host === 'codeforc.es' ||
    host === 'mirror.codeforces.com' ||
    host === 'm1.codeforces.com' ||
    host === 'm2.codeforces.com'
  ) {
    let match = pathname.match(/^\/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)$/i)
    let isGym = false
    if (!match) {
      match = pathname.match(/^\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)$/i)
    }
    if (!match) {
      match = pathname.match(/^\/gym\/(\d+)\/problem\/([A-Za-z0-9]+)$/i)
      if (match) isGym = true
    }
    if (!match) {
      throw new Error(
        '无法识别该 Codeforces 题目链接。示例：https://codeforces.com/problemset/problem/1352/A 或 https://codeforces.com/contest/1352/problem/A'
      )
    }

    const contestId = match[1]
    const problemIndex = match[2].toUpperCase()
    const problemId = `${contestId}${problemIndex}`
    const slug = problemId.toLowerCase()
    const canonicalUrl = isGym
      ? `https://codeforces.com/gym/${contestId}/problem/${problemIndex}`
      : `https://codeforces.com/problemset/problem/${contestId}/${problemIndex}`

    return {
      platform: 'codeforces',
      problemId,
      slug,
      problemUrl: canonicalUrl,
      contest: isGym ? `CF Gym ${contestId}` : `CF ${contestId}`,
      contestId,
      problemIndex,
      isGym
    }
  }

  // AtCoder:
  // - https://atcoder.jp/contests/abc177/tasks/abc177_d
  // - https://atcoder.jp/contests/arc150/tasks/arc150_a
  if (host === 'atcoder.jp') {
    const match = pathname.match(/^\/contests\/([A-Za-z0-9_-]+)\/tasks\/([A-Za-z0-9_-]+)$/i)
    if (!match) {
      throw new Error(
        '无法识别该 AtCoder 题目链接。示例：https://atcoder.jp/contests/abc177/tasks/abc177_d'
      )
    }

    const contestId = match[1].toLowerCase()
    const taskId = match[2].toLowerCase()
    const slug = taskId.replace(/_/g, '-')
    const contestMatch = contestId.match(/^(abc|arc|agc|ahc)(\d+)$/i)
    const contestLabel = contestMatch
      ? `${contestMatch[1].toUpperCase()}${contestMatch[2]}`
      : contestId.toUpperCase()

    return {
      platform: 'atcoder',
      problemId: taskId,
      slug,
      problemUrl: `https://atcoder.jp/contests/${contestId}/tasks/${taskId}`,
      contest: contestLabel,
      contestId
    }
  }

  // LeetCode:
  // - https://leetcode.cn/problems/k-inverse-pairs-array/
  // - https://leetcode.com/problems/two-sum/description/
  if (host === 'leetcode.cn' || host === 'leetcode.com') {
    const match = pathname.match(/^\/problems\/([A-Za-z0-9-]+)(?:\/.*)?$/i)
    if (!match) {
      throw new Error(
        '无法识别该 LeetCode 题目链接。示例：https://leetcode.cn/problems/two-sum/'
      )
    }

    const titleSlug = match[1].toLowerCase()
    return {
      platform: 'leetcode',
      problemId: titleSlug,
      slug: titleSlug,
      problemUrl: `https://${host}/problems/${titleSlug}/`,
      titleSlug,
      leetcodeHost: host
    }
  }

  throw new Error(
    '目前仅支持 Codeforces（codeforces.com）、AtCoder（atcoder.jp）和 LeetCode（leetcode.cn / leetcode.com）的题目链接。'
  )
}

export function formatDifficultyLabel(
  platform: Platform,
  difficulty?: number | string | null
): string {
  if (difficulty === undefined || difficulty === null || difficulty === '') return '—'
  if (typeof difficulty === 'number') {
    if (platform === 'codeforces') return `CF ${difficulty}`
    if (platform === 'atcoder') return `${difficulty}`
    return String(difficulty)
  }
  const lower = difficulty.toLowerCase()
  if (lower === 'easy') return '简单'
  if (lower === 'medium') return '中等'
  if (lower === 'hard') return '困难'
  return difficulty
}

export function difficultyTierClass(
  platform: Platform,
  difficulty?: number | string | null
): string {
  if (difficulty === undefined || difficulty === null || difficulty === '') return 'diff-none'
  if (typeof difficulty === 'number') {
    if (platform === 'atcoder') {
      if (difficulty < 400) return 'diff-gray'
      if (difficulty < 800) return 'diff-brown'
      if (difficulty < 1200) return 'diff-green'
      if (difficulty < 1600) return 'diff-cyan'
      if (difficulty < 2000) return 'diff-blue'
      if (difficulty < 2400) return 'diff-yellow'
      if (difficulty < 2800) return 'diff-orange'
      return 'diff-red'
    }
    // Codeforces (default numeric scale)
    if (difficulty < 1200) return 'diff-gray'
    if (difficulty < 1400) return 'diff-green'
    if (difficulty < 1600) return 'diff-cyan'
    if (difficulty < 1900) return 'diff-blue'
    if (difficulty < 2100) return 'diff-violet'
    if (difficulty < 2400) return 'diff-orange'
    return 'diff-red'
  }
  const lower = difficulty.toLowerCase()
  if (lower === 'easy' || difficulty === '简单') return 'diff-green'
  if (lower === 'medium' || difficulty === '中等') return 'diff-orange'
  if (lower === 'hard' || difficulty === '困难') return 'diff-red'
  return 'diff-gray'
}

export function yamlQuote(value: string): string {
  const sanitized = value.replace(/\r?\n/g, ' ').trim()
  return `'${sanitized.replace(/'/g, "''")}'`
}

export function yamlQuoteMultiline(value: string): string {
  const normalized = value.replace(/\r\n/g, '\n').trim()
  return JSON.stringify(normalized)
}

export function buildProblemFrontmatterLines(input: ProblemMarkdownInput): string[] {
  const lines: string[] = [
    `title: ${yamlQuote(input.title)}`,
    `platform: ${input.platform}`,
    `problem_id: ${yamlQuote(input.problemId)}`,
    `problem_url: ${yamlQuote(input.problemUrl)}`
  ]

  if (input.contest && input.contest.trim()) {
    lines.push(`contest: ${yamlQuote(input.contest)}`)
  }

  if (input.difficulty !== undefined && input.difficulty !== null && input.difficulty !== '') {
    if (typeof input.difficulty === 'number' && Number.isFinite(input.difficulty)) {
      lines.push(`difficulty: ${Math.round(input.difficulty)}`)
    } else if (typeof input.difficulty === 'string' && input.difficulty.trim()) {
      const trimmed = input.difficulty.trim()
      if (/^\d+$/.test(trimmed)) {
        lines.push(`difficulty: ${Number(trimmed)}`)
      } else {
        lines.push(`difficulty: ${yamlQuote(trimmed)}`)
      }
    }
  }

  lines.push(
    input.algorithms.length
      ? `algorithms: [${input.algorithms.join(', ')}]`
      : 'algorithms: []'
  )

  if (input.savedAt && input.savedAt.trim()) {
    lines.push(`saved_at: ${yamlQuote(input.savedAt)}`)
  }

  if (input.note && input.note.trim()) {
    lines.push(`note: ${yamlQuoteMultiline(input.note)}`)
  }

  if (input.completed === true) {
    lines.push('completed: true')
  }

  lines.push(`solution_status: ${input.solutionStatus ?? 'collected'}`)
  return lines
}

export function buildProblemHeading(input: ProblemMarkdownInput): string {
  if (input.platform === 'atcoder') {
    const suffix = input.problemId.split('_').pop()?.toUpperCase()
    if (input.contest && suffix && suffix.length <= 3) {
      return `${input.contest} ${suffix} — ${input.title}`
    }
  }
  return `${input.problemId} — ${input.title}`
}

export function buildProblemMarkdown(input: ProblemMarkdownInput): string {
  const frontmatter = buildProblemFrontmatterLines(input).join('\n')
  const heading = buildProblemHeading(input)
  const platformLabel = platformNames[input.platform]
  const metaLines: string[] = [
    `[打开 ${platformLabel} 原题](${input.problemUrl})`
  ]

  const infoItems: string[] = []
  if (input.difficulty !== undefined && input.difficulty !== null && input.difficulty !== '') {
    infoItems.push(`难度：${formatDifficultyLabel(input.platform, input.difficulty)}`)
  }
  if (input.savedAt && input.savedAt.trim()) {
    infoItems.push(`保存时间：${input.savedAt.trim()}`)
  }

  const bodyParts = [
    `# ${heading}`,
    '',
    metaLines.join('\n')
  ]

  if (infoItems.length) {
    bodyParts.push('', infoItems.join(' · '))
  }

  if (input.note && input.note.trim()) {
    bodyParts.push('', input.note.trim())
  }

  return `---\n${frontmatter}\n---\n\n${bodyParts.join('\n')}\n`
}
