export interface ResumeLink {
  label: string
  url: string
  /** 是否为站内路由（如 /algo/templates/），会自动补全 VitePress base */
  internal?: boolean
}

export interface ResumeProfile {
  name: string
  /** 英文名或常用昵称（可选） */
  alias?: string
  /** 一句话定位，如「计算机科学 · C++ 后端与算法方向」 */
  headline: string
  /** 求职/实习状态徽章（可选） */
  statusBadge?: string
  location?: string
  email?: string
  phone?: string
  wechat?: string
  links?: ResumeLink[]
  summary?: string
}

export interface ResumeEducation {
  school: string
  degree: string
  major: string
  period: string
  location?: string
  gpa?: string
  highlights?: string[]
}

export interface ResumeExperience {
  organization: string
  role: string
  period: string
  location?: string
  tags?: string[]
  highlights: string[]
}

export interface ResumeProject {
  name: string
  role?: string
  period: string
  summary?: string
  tags?: string[]
  links?: ResumeLink[]
  highlights: string[]
  /** 仅在网页版展开查看的补充细节（架构说明、难点拆解等） */
  webDetails?: string[]
}

export interface ResumeContestHighlight {
  title: string
  result: string
  date?: string
  note?: string
  link?: ResumeLink
}

export interface ResumeRatingBadge {
  platform: string
  handle?: string
  rating: string
  url?: string
}

export interface ResumeSkillGroup {
  category: string
  items: string[]
}

export interface ResumeHonor {
  title: string
  issuer?: string
  date?: string
}

export interface ResumeData {
  updatedAt?: string
  pdfFileName?: string
  profile: ResumeProfile
  education?: ResumeEducation[]
  experience?: ResumeExperience[]
  projects?: ResumeProject[]
  contests?: {
    ratings?: ResumeRatingBadge[]
    awards?: ResumeContestHighlight[]
    siteLinks?: ResumeLink[]
  }
  skills?: ResumeSkillGroup[]
  honors?: ResumeHonor[]
}

import type { VaultData } from './vault-types'

export type PrivateAccessScope = 'owner' | 'resume'

export type PrivateAccessTarget = 'space' | 'vault' | 'resume'

export interface ResumeUnlockResponse {
  scope?: PrivateAccessScope
  permissions?: PrivateAccessTarget[]
  vaultReady?: boolean
  vaultWritable?: boolean
  ownerToken?: string
  vault?: VaultData | null
  vaultError?: string
  resume?: ResumeData | null
  resumeError?: string
  hasPdf: boolean
  pdfFileName: string
  pdfToken?: string
  expiresIn?: number
  updatedAt?: string
}

export interface ResumeHealthResponse {
  ok: boolean
  mode: 'local-dev' | 'remote'
  hasData?: boolean
  hasPdf?: boolean
  hasVaultData?: boolean
  vaultWritable?: boolean
  hasOwnerPasscode?: boolean
  hasResumePasscode?: boolean
  devHint?: string
  ownerDevHint?: string
  resumeDevHint?: string
}

const SAFE_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:'])

/**
 * Only allow safe external URLs (http/https/mailto) or root-relative site paths.
 */
export function isSafeResumeHref(rawUrl: string | undefined, internal = false): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  if (internal || trimmed.startsWith('/')) {
    return trimmed.startsWith('/') && !trimmed.startsWith('//')
  }
  try {
    const parsed = new URL(trimmed)
    return SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)
  } catch {
    return false
  }
}

export function isValidResumeData(value: unknown): value is ResumeData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (!record.profile || typeof record.profile !== 'object' || Array.isArray(record.profile)) {
    return false
  }
  const profile = record.profile as Record<string, unknown>
  return typeof profile.name === 'string' && profile.name.trim().length > 0
}
