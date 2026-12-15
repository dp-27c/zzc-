export type VaultCategoryId =
  | 'platforms'
  | 'mail-domain'
  | 'servers-dev'
  | 'notes-recovery'

export type VaultCategoryTone = 'indigo' | 'teal' | 'amber' | 'rose'

export interface VaultCategoryMeta {
  id: VaultCategoryId
  title: string
  shortTitle: string
  desc: string
  tone: VaultCategoryTone
  exampleTitle: string
}

export const VAULT_CATEGORIES: VaultCategoryMeta[] = [
  {
    id: 'platforms',
    title: '常用平台账号',
    shortTitle: '常用平台',
    desc: 'GitHub、算法 OJ、社区与日常高频站点的登录名、绑定邮箱与凭据。',
    tone: 'indigo',
    exampleTitle: '如：GitHub / Codeforces / Bilibili'
  },
  {
    id: 'mail-domain',
    title: '邮箱与域名资产',
    shortTitle: '邮箱域名',
    desc: '个人主副邮箱、域名注册商、DNS 与证书托管入口记录。',
    tone: 'teal',
    exampleTitle: '如：QQ 邮箱 / Gmail / 域名注册商'
  },
  {
    id: 'servers-dev',
    title: '服务器与开发凭据',
    shortTitle: '服务器开发',
    desc: '云主机、Cloudflare、数据库、SSH 与常用 API 凭据索引。',
    tone: 'amber',
    exampleTitle: '如：Cloudflare / 云服务器 / 数据库'
  },
  {
    id: 'notes-recovery',
    title: '重要备忘与恢复码',
    shortTitle: '备忘恢复码',
    desc: '二次验证恢复码、关键编号与仅自己可见的私密备忘。',
    tone: 'rose',
    exampleTitle: '如：GitHub 2FA 恢复码 / 重要编号'
  }
]

const VALID_CATEGORY_IDS = new Set<string>(VAULT_CATEGORIES.map(c => c.id))

export interface VaultAccountItem {
  id: string
  category: VaultCategoryId
  title: string
  username?: string
  email?: string
  password?: string
  url?: string
  tags?: string[]
  notes?: string
  pinned?: boolean
  createdAt: string
  updatedAt: string
}

export interface VaultData {
  version: 1
  revision?: number
  updatedAt: string
  items: VaultAccountItem[]
}

export function isVaultCategoryId(value: unknown): value is VaultCategoryId {
  return typeof value === 'string' && VALID_CATEGORY_IDS.has(value)
}

export function getVaultCategoryMeta(id: VaultCategoryId): VaultCategoryMeta {
  return VAULT_CATEGORIES.find(c => c.id === id) ?? VAULT_CATEGORIES[0]
}

export function formatVaultTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`
}

export function createEmptyVaultData(): VaultData {
  return {
    version: 1,
    revision: 0,
    updatedAt: '',
    items: []
  }
}

export function isSafeVaultUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function cleanOptionalText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\r\n/g, '\n').trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, maxLength)
}

function cleanOptionalSecret(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.replace(/\r\n/g, '\n')
  if (!normalized.trim()) return undefined
  return normalized.slice(0, maxLength)
}

function cleanTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().slice(0, 32)
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= 12) break
  }
  return out.length > 0 ? out : undefined
}

export function normalizeVaultItem(raw: unknown): VaultAccountItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>

  const title = cleanOptionalText(record.title, 120)
  if (!title) return null

  const id =
    cleanOptionalText(record.id, 80) ||
    `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const category: VaultCategoryId = isVaultCategoryId(record.category)
    ? record.category
    : 'platforms'
  const username = cleanOptionalText(record.username, 200)
  const email = cleanOptionalText(record.email, 200)
  const password = cleanOptionalSecret(record.password, 1000)
  const rawUrl = cleanOptionalText(record.url, 500)
  const url = rawUrl && isSafeVaultUrl(rawUrl) ? rawUrl : undefined
  const tags = cleanTags(record.tags)
  const notes = cleanOptionalText(record.notes, 4000)
  const pinned = record.pinned === true
  const fallbackNow = formatVaultTimestamp()
  const createdAt = cleanOptionalText(record.createdAt, 40) || fallbackNow
  const updatedAt = cleanOptionalText(record.updatedAt, 40) || createdAt

  return {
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
  }
}

export function normalizeVaultData(raw: unknown): VaultData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyVaultData()
  }
  const record = raw as Record<string, unknown>
  const rawItems = Array.isArray(record.items) ? record.items : []
  const items: VaultAccountItem[] = []
  const seenIds = new Set<string>()

  for (const entry of rawItems) {
    const normalized = normalizeVaultItem(entry)
    if (!normalized || seenIds.has(normalized.id)) continue
    seenIds.add(normalized.id)
    items.push(normalized)
  }

  const revision =
    typeof record.revision === 'number' &&
    Number.isInteger(record.revision) &&
    record.revision >= 0
      ? record.revision
      : 0

  return {
    version: 1,
    revision,
    updatedAt: cleanOptionalText(record.updatedAt, 40) || '',
    items
  }
}
