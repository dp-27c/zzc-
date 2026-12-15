export interface OvoSubcategory {
  id: string
  name: string
}

export interface OvoCategory {
  id: string
  name: string
  subcategories: OvoSubcategory[]
}

export interface OvoWorkTag {
  categoryId: string
  subcategoryIds: string[]
}

export type OvoHypeLevel = 'must' | 'high' | 'watch'

export const ovoHypeLabels: Record<OvoHypeLevel, string> = {
  must: '必看/必玩',
  high: '高期待',
  watch: '观望'
}

export function isOvoHypeLevel(value: unknown): value is OvoHypeLevel {
  return value === 'must' || value === 'high' || value === 'watch'
}

export type OvoDailyFreq = 'daily' | 'weekly' | 'often'

export const ovoDailyFreqLabels: Record<OvoDailyFreq, string> = {
  daily: '每日打卡',
  weekly: '每周常玩/追更',
  often: '常驻关注'
}

export const ovoDailyFreqShortLabels: Record<OvoDailyFreq, string> = {
  daily: '每日',
  weekly: '每周',
  often: '常驻'
}

export function isOvoDailyFreq(value: unknown): value is OvoDailyFreq {
  return value === 'daily' || value === 'weekly' || value === 'often'
}

export interface OvoWork {
  id: string
  title: string
  poster: string
  images: string[]
  note?: string
  tags: OvoWorkTag[]
  dailyActive?: boolean
  dailyFreq?: OvoDailyFreq
  dailyStatus?: string
  anticipated?: boolean
  expectedRelease?: string
  hypeLevel?: OvoHypeLevel
  prequelWorkId?: string
  prequelTitle?: string
  createdAt: string
  updatedAt: string
}

export interface OvoData {
  categories: OvoCategory[]
  works: OvoWork[]
}

export function createDefaultOvoCategories(): OvoCategory[] {
  return [
    {
      id: 'anime',
      name: '动漫',
      subcategories: [
        { id: 'anime-cn', name: '国创' },
        { id: 'anime-overseas', name: '海外' }
      ]
    },
    {
      id: 'film',
      name: '影视',
      subcategories: [
        { id: 'film-movie', name: '电影' },
        { id: 'film-series', name: '连续剧' },
        { id: 'film-jp', name: '日' },
        { id: 'film-us', name: '美' },
        { id: 'film-cn', name: '中国' }
      ]
    },
    {
      id: 'game',
      name: '游戏',
      subcategories: [
        { id: 'game-action', name: '动作' },
        { id: 'game-multi', name: '多人' },
        { id: 'game-story', name: '剧情' },
        { id: 'game-roguelike', name: '肉鸽' }
      ]
    }
  ]
}

export function formatOvoTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function normalizeCategoryNameKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase()
}

export function sanitizePosterUrl(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''

  // Local uploaded poster under docs/public/ovo-posters/
  if (/^\/ovo-posters\/[a-zA-Z0-9._-]+$/.test(trimmed) && !trimmed.includes('..')) {
    return trimmed
  }

  // Inline compressed data URL (used in static browser-only fallback mode)
  if (/^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed
  }

  // External HTTP(S) poster URL
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href
    }
  } catch {
    return ''
  }

  return ''
}

export function normalizeOvoCategories(raw: unknown): OvoCategory[] {
  if (!Array.isArray(raw)) return createDefaultOvoCategories()

  const categories: OvoCategory[] = []
  const seenCategoryIds = new Set<string>()

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const obj = entry as Record<string, unknown>
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    const name = typeof obj.name === 'string' ? obj.name.trim() : ''
    if (!id || !name || seenCategoryIds.has(id)) continue
    seenCategoryIds.add(id)

    const subcategories: OvoSubcategory[] = []
    const seenSubIds = new Set<string>()
    if (Array.isArray(obj.subcategories)) {
      for (const subEntry of obj.subcategories) {
        if (!subEntry || typeof subEntry !== 'object') continue
        const subObj = subEntry as Record<string, unknown>
        const subId = typeof subObj.id === 'string' ? subObj.id.trim() : ''
        const subName = typeof subObj.name === 'string' ? subObj.name.trim() : ''
        if (!subId || !subName || seenSubIds.has(subId)) continue
        seenSubIds.add(subId)
        subcategories.push({ id: subId, name: subName })
      }
    }

    categories.push({ id, name, subcategories })
  }

  return categories
}

export function normalizeOvoWorkTags(raw: unknown, categories: OvoCategory[]): OvoWorkTag[] {
  if (!Array.isArray(raw)) return []

  const categoryMap = new Map<string, Set<string>>()
  for (const cat of categories) {
    categoryMap.set(cat.id, new Set(cat.subcategories.map(sub => sub.id)))
  }

  const merged = new Map<string, Set<string>>()
  const order: string[] = []

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const obj = entry as Record<string, unknown>
    const categoryId = typeof obj.categoryId === 'string' ? obj.categoryId.trim() : ''
    const validSubs = categoryMap.get(categoryId)
    if (!categoryId || !validSubs) continue

    let subSet = merged.get(categoryId)
    if (!subSet) {
      subSet = new Set<string>()
      merged.set(categoryId, subSet)
      order.push(categoryId)
    }

    if (Array.isArray(obj.subcategoryIds)) {
      for (const subId of obj.subcategoryIds) {
        if (typeof subId === 'string') {
          const trimmedSub = subId.trim()
          if (trimmedSub && validSubs.has(trimmedSub)) {
            subSet.add(trimmedSub)
          }
        }
      }
    }
  }

  return order.map(categoryId => ({
    categoryId,
    subcategoryIds: Array.from(merged.get(categoryId) ?? [])
  }))
}

export function normalizeWorkImagesAndPoster(
  rawImages: unknown,
  rawPoster: unknown
): { images: string[]; poster: string } {
  const images: string[] = []
  const seen = new Set<string>()

  if (Array.isArray(rawImages)) {
    for (const entry of rawImages) {
      const sanitized = sanitizePosterUrl(entry)
      if (sanitized && !seen.has(sanitized)) {
        seen.add(sanitized)
        images.push(sanitized)
      }
    }
  }

  const sanitizedPoster = sanitizePosterUrl(rawPoster)
  if (sanitizedPoster && !seen.has(sanitizedPoster)) {
    seen.add(sanitizedPoster)
    images.unshift(sanitizedPoster)
  }

  const poster =
    sanitizedPoster && seen.has(sanitizedPoster)
      ? sanitizedPoster
      : images[0] ?? ''

  return { images, poster }
}

export function normalizeOvoWork(raw: unknown, categories: OvoCategory[]): OvoWork | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const id = typeof obj.id === 'string' ? obj.id.trim() : ''
  const title = typeof obj.title === 'string' ? obj.title.trim() : ''
  if (!id || !title) return null

  const { images, poster } = normalizeWorkImagesAndPoster(obj.images, obj.poster)
  const note =
    typeof obj.note === 'string' && obj.note.replace(/\r\n/g, '\n').trim()
      ? obj.note.replace(/\r\n/g, '\n').trim()
      : undefined
  const tags = normalizeOvoWorkTags(obj.tags, categories)
  const anticipated = obj.anticipated === true
  const dailyActive = !anticipated && obj.dailyActive === true
  const dailyFreq =
    dailyActive && isOvoDailyFreq(obj.dailyFreq)
      ? obj.dailyFreq
      : undefined
  const dailyStatus =
    dailyActive && typeof obj.dailyStatus === 'string' && obj.dailyStatus.trim()
      ? obj.dailyStatus.trim().slice(0, 24)
      : undefined
  const expectedRelease =
    anticipated && typeof obj.expectedRelease === 'string' && obj.expectedRelease.trim()
      ? obj.expectedRelease.trim().slice(0, 32)
      : undefined
  const hypeLevel =
    anticipated && isOvoHypeLevel(obj.hypeLevel)
      ? obj.hypeLevel
      : undefined
  const rawPrequelId =
    typeof obj.prequelWorkId === 'string' && obj.prequelWorkId.trim() && obj.prequelWorkId.trim() !== id
      ? obj.prequelWorkId.trim()
      : undefined
  const prequelTitle =
    typeof obj.prequelTitle === 'string' && obj.prequelTitle.trim()
      ? obj.prequelTitle.trim().slice(0, 60)
      : undefined
  const fallbackTime = formatOvoTimestamp()
  const createdAt =
    typeof obj.createdAt === 'string' && obj.createdAt.trim()
      ? obj.createdAt.trim()
      : fallbackTime
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
      ? obj.updatedAt.trim()
      : createdAt

  return {
    id,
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
    ...(rawPrequelId ? { prequelWorkId: rawPrequelId } : {}),
    ...(prequelTitle ? { prequelTitle } : {}),
    createdAt,
    updatedAt
  }
}

export function normalizeOvoData(raw: unknown): OvoData {
  if (!raw || typeof raw !== 'object') {
    return {
      categories: createDefaultOvoCategories(),
      works: []
    }
  }

  const obj = raw as Record<string, unknown>
  const categories = normalizeOvoCategories(obj.categories)
  const works: OvoWork[] = []
  const seenWorkIds = new Set<string>()

  if (Array.isArray(obj.works)) {
    for (const entry of obj.works) {
      const work = normalizeOvoWork(entry, categories)
      if (work && !seenWorkIds.has(work.id)) {
        seenWorkIds.add(work.id)
        works.push(work)
      }
    }
  }

  // Strip dangling prequelWorkId references while preserving display title
  const validWorkMap = new Map(works.map(w => [w.id, w]))
  const sanitizedWorks = works.map(work => {
    if (!work.prequelWorkId) return work
    const target = validWorkMap.get(work.prequelWorkId)
    if (!target || target.id === work.id) {
      const { prequelWorkId: _drop, ...rest } = work
      return rest
    }
    if (!work.prequelTitle) {
      return { ...work, prequelTitle: target.title }
    }
    return work
  })

  return { categories, works: sanitizedWorks }
}

export function isWorkUncategorized(work: OvoWork): boolean {
  return work.tags.length === 0
}

export function workMatchesMajor(work: OvoWork, categoryId: string): boolean {
  return work.tags.some(tag => tag.categoryId === categoryId)
}

export function workMatchesSub(
  work: OvoWork,
  categoryId: string,
  subcategoryId: string
): boolean {
  return work.tags.some(
    tag => tag.categoryId === categoryId && tag.subcategoryIds.includes(subcategoryId)
  )
}

export function generateClientId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}
