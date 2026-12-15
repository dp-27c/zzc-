import { computed, ref } from 'vue'
import { withBase } from 'vitepress'
import {
  isValidResumeData,
  type PrivateAccessScope,
  type PrivateAccessTarget,
  type ResumeData,
  type ResumeHealthResponse,
  type ResumeUnlockResponse
} from './resume-types'
import {
  createEmptyVaultData,
  formatVaultTimestamp,
  isSafeVaultUrl,
  normalizeVaultData,
  type VaultAccountItem,
  type VaultCategoryId,
  type VaultData
} from './vault-types'

// Backend connection state
const apiBase = ref('')
const isLocalDev = ref(false)
const localDevStatus = ref<ResumeHealthResponse | null>(null)
const checkingBackend = ref(true)
let backendDetectPromise: Promise<void> | null = null
let pagehideRegistered = false

// Unlocked session state — kept strictly in JS memory, NEVER persisted to storage
const accessScope = ref<PrivateAccessScope | null>(null)
const ownerToken = ref('')
const vaultData = ref<VaultData>(createEmptyVaultData())
const vaultWritable = ref(false)
const vaultLoading = ref(false)
const vaultSaving = ref(false)
const vaultError = ref('')

const unlockedResume = ref<ResumeData | null>(null)
const resumeLoadError = ref('')
const hasPdf = ref(false)
const pdfFileName = ref('resume.pdf')
const pdfToken = ref('')
const updatedAt = ref('')
const pdfBlobUrl = ref<string | null>(null)
const pdfLoading = ref(false)
const pdfError = ref('')
const unlockedViaDevBypass = ref(false)
const statusAnnouncement = ref('')

const isConfigured = computed(() => apiBase.value.length > 0)
const isUnlocked = computed(() => accessScope.value !== null)
const hasOwnerAccess = computed(() => accessScope.value === 'owner')
const hasResumeAccess = computed(
  () => accessScope.value === 'owner' || accessScope.value === 'resume'
)
const vaultItems = computed<VaultAccountItem[]>(() => vaultData.value.items)

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

function revokePdfUrl() {
  if (pdfBlobUrl.value && typeof URL !== 'undefined') {
    URL.revokeObjectURL(pdfBlobUrl.value)
    pdfBlobUrl.value = null
  }
}

function registerPagehideCleanup() {
  if (pagehideRegistered || typeof window === 'undefined') return
  pagehideRegistered = true
  window.addEventListener('pagehide', () => {
    revokePdfUrl()
  })
}

async function parseErrorResponse(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown }
    if (typeof data?.error === 'string' && data.error.trim()) {
      return data.error.trim()
    }
  } catch {
    // Ignore JSON parse errors
  }
  return fallback
}

export function canAccessTarget(target: PrivateAccessTarget): boolean {
  if (target === 'vault') return accessScope.value === 'owner'
  if (target === 'space') return accessScope.value === 'owner' || accessScope.value === 'resume'
  return accessScope.value === 'owner' || accessScope.value === 'resume'
}

export async function detectPrivateBackend(force = false): Promise<void> {
  registerPagehideCleanup()
  if (backendDetectPromise && !force) return backendDetectPromise

  backendDetectPromise = (async () => {
    checkingBackend.value = true
    const configuredRemote = trimTrailingSlash((import.meta.env.VITE_RESUME_API_BASE || '').trim())

    if (import.meta.env.DEV) {
      const localBase = trimTrailingSlash(withBase('/__resume-api'))
      try {
        const res = await fetch(`${localBase}/health`, { cache: 'no-store' })
        if (res.ok) {
          const data = (await res.json()) as ResumeHealthResponse
          if (data.ok && data.mode === 'local-dev') {
            apiBase.value = localBase
            isLocalDev.value = true
            localDevStatus.value = data
            checkingBackend.value = false
            return
          }
        }
      } catch {
        // Fallback to configured remote API if local dev middleware is unavailable
      }
    }

    if (configuredRemote) {
      apiBase.value = configuredRemote
      isLocalDev.value = false
      localDevStatus.value = null
    } else {
      apiBase.value = ''
      isLocalDev.value = false
      localDevStatus.value = null
    }
    checkingBackend.value = false
  })()

  return backendDetectPromise
}

export interface UnlockOptions {
  password?: string
  target: PrivateAccessTarget
  devBypass?: boolean
  devScope?: PrivateAccessScope
}

export interface UnlockResult {
  ok: boolean
  scope?: PrivateAccessScope
  error?: string
}

export async function unlockPrivateSpace(options: UnlockOptions): Promise<UnlockResult> {
  await detectPrivateBackend()

  if (!isConfigured.value) {
    const error = '尚未配置独立的私人空间鉴权服务地址。'
    statusAnnouncement.value = error
    return { ok: false, error }
  }

  const bypass = options.devBypass === true && isLocalDev.value
  const trimmedPassword = (options.password || '').trim()

  if (!bypass && !trimmedPassword) {
    const error = '请输入访问密钥。'
    statusAnnouncement.value = error
    return { ok: false, error }
  }

  pdfError.value = ''
  vaultError.value = ''
  statusAnnouncement.value = '正在验证访问密钥…'

  try {
    const res = await fetch(`${apiBase.value}/unlock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      cache: 'no-store',
      body: JSON.stringify(
        bypass
          ? {
              devBypass: true,
              devScope: options.devScope ?? 'owner',
              target: options.target
            }
          : {
              password: trimmedPassword,
              target: options.target
            }
      )
    })

    if (!res.ok) {
      const fallback =
        res.status === 401
          ? '访问密钥不正确，请重试。'
          : res.status === 403
            ? '当前输入的是简历访客密钥，无权访问密码箱，请输入私人空间主密钥。'
            : res.status === 429
              ? '尝试次数过多，请稍后再试。'
              : `验证失败（HTTP ${res.status}）。`
      const error = await parseErrorResponse(res, fallback)
      statusAnnouncement.value = error
      return { ok: false, error }
    }

    const payload = (await res.json()) as ResumeUnlockResponse
    // Fail-closed: if an older backend omits `scope`, treat strictly as resume-only guest access
    const resolvedScope: PrivateAccessScope = payload.scope === 'owner' ? 'owner' : 'resume'

    if (options.target === 'vault' && resolvedScope !== 'owner') {
      const error = '当前密钥仅支持查看个人简历，无权进入密码箱，请使用私人空间主密钥。'
      statusAnnouncement.value = error
      return { ok: false, error }
    }

    const validResume = isValidResumeData(payload.resume) ? payload.resume : null
    if (!validResume && (options.target === 'resume' || resolvedScope === 'resume')) {
      const error = payload.resumeError || '返回的简历数据格式无效，请检查简历配置文件。'
      statusAnnouncement.value = error
      return { ok: false, error }
    }

    revokePdfUrl()
    accessScope.value = resolvedScope

    if (resolvedScope === 'owner') {
      ownerToken.value = typeof payload.ownerToken === 'string' ? payload.ownerToken : ''
      vaultData.value = payload.vault ? normalizeVaultData(payload.vault) : createEmptyVaultData()
      vaultWritable.value = Boolean(payload.vaultWritable && ownerToken.value)
      vaultError.value = payload.vaultError || ''
    } else {
      ownerToken.value = ''
      vaultData.value = createEmptyVaultData()
      vaultWritable.value = false
      vaultError.value = ''
    }

    unlockedResume.value = validResume
    resumeLoadError.value = validResume ? '' : payload.resumeError || ''
    hasPdf.value = Boolean(payload.hasPdf && validResume)
    pdfFileName.value = payload.pdfFileName || validResume?.pdfFileName || 'resume.pdf'
    pdfToken.value = typeof payload.pdfToken === 'string' ? payload.pdfToken : ''
    updatedAt.value = payload.updatedAt || validResume?.updatedAt || ''
    unlockedViaDevBypass.value = bypass

    statusAnnouncement.value =
      resolvedScope === 'owner'
        ? '主密钥验证通过，已解锁完整私人空间。'
        : '访客密钥验证通过，已解锁个人简历。'

    return { ok: true, scope: resolvedScope }
  } catch {
    const error = '无法连接到私人空间鉴权服务，请检查网络或服务状态后重试。'
    statusAnnouncement.value = error
    return { ok: false, error }
  }
}

export function lockPrivateSpace(message = '私人空间已重新锁定。') {
  revokePdfUrl()
  accessScope.value = null
  ownerToken.value = ''
  vaultData.value = createEmptyVaultData()
  vaultWritable.value = false
  vaultLoading.value = false
  vaultSaving.value = false
  vaultError.value = ''

  unlockedResume.value = null
  resumeLoadError.value = ''
  hasPdf.value = false
  pdfFileName.value = 'resume.pdf'
  pdfToken.value = ''
  updatedAt.value = ''
  pdfError.value = ''
  unlockedViaDevBypass.value = false
  statusAnnouncement.value = message
}

export interface VaultMutationResult {
  ok: boolean
  error?: string
}

export async function reloadVault(): Promise<VaultMutationResult> {
  if (!hasOwnerAccess.value || !ownerToken.value || !apiBase.value) {
    return { ok: false, error: '当前会话未持有密码箱访问凭证，请重新输入主密钥解锁。' }
  }

  vaultLoading.value = true
  vaultError.value = ''

  try {
    const res = await fetch(`${apiBase.value}/vault`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ownerToken.value}`,
        Accept: 'application/json'
      },
      cache: 'no-store'
    })

    if (!res.ok) {
      const msg = await parseErrorResponse(
        res,
        res.status === 401
          ? '密码箱会话凭证已过期，请点击「立即锁定」后重新输入主密钥解锁。'
          : `刷新密码箱失败（HTTP ${res.status}）。`
      )
      vaultError.value = msg
      return { ok: false, error: msg }
    }

    const payload = (await res.json()) as {
      ok?: boolean
      vault?: unknown
      writable?: boolean
      warning?: string
    }
    vaultData.value = normalizeVaultData(payload.vault)
    if (typeof payload.writable === 'boolean') {
      vaultWritable.value = payload.writable
    }
    vaultError.value = payload.warning || ''
    return { ok: true }
  } catch {
    const msg = '拉取密码箱数据失败，请检查网络连接后重试。'
    vaultError.value = msg
    return { ok: false, error: msg }
  } finally {
    vaultLoading.value = false
  }
}

async function persistVaultItems(nextItems: VaultAccountItem[]): Promise<VaultMutationResult> {
  if (!hasOwnerAccess.value || !ownerToken.value || !apiBase.value) {
    return { ok: false, error: '当前会话无写入权限，请重新输入私人空间主密钥解锁。' }
  }
  if (!vaultWritable.value) {
    return { ok: false, error: '当前后端未开启密码箱写入功能，请检查存储绑定与加密密钥配置。' }
  }

  vaultSaving.value = true
  vaultError.value = ''

  try {
    const expectedRevision = vaultData.value.revision ?? 0
    const nextVault: VaultData = {
      version: 1,
      revision: expectedRevision,
      updatedAt: formatVaultTimestamp(),
      items: nextItems
    }

    const res = await fetch(`${apiBase.value}/vault/save`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken.value}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      cache: 'no-store',
      body: JSON.stringify({ vault: nextVault, expectedRevision })
    })

    if (!res.ok) {
      if (res.status === 409) {
        const conflictMsg = await parseErrorResponse(
          res,
          '密码箱数据已在其他标签页或设备上更新，请先点击刷新同步最新数据后再保存。'
        )
        vaultError.value = conflictMsg
        return { ok: false, error: conflictMsg }
      }
      const msg = await parseErrorResponse(
        res,
        res.status === 401
          ? '密码箱会话凭证已过期，请点击「立即锁定」后重新输入主密钥解锁。'
          : `保存密码箱失败（HTTP ${res.status}）。`
      )
      vaultError.value = msg
      return { ok: false, error: msg }
    }

    const payload = (await res.json()) as { ok?: boolean; vault?: unknown }
    vaultData.value = normalizeVaultData(payload.vault ?? nextVault)
    return { ok: true }
  } catch {
    const msg = '保存密码箱失败，无法连接到鉴权服务。'
    vaultError.value = msg
    return { ok: false, error: msg }
  } finally {
    vaultSaving.value = false
  }
}

export interface VaultAccountDraft {
  category: VaultCategoryId
  title: string
  username?: string
  email?: string
  password?: string
  url?: string
  tags?: string[]
  notes?: string
  pinned?: boolean
}

function generateAccountId(): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `acc-${Date.now().toString(36)}-${randomPart}`
}

function validateDraftUrl(rawUrl?: string): string | undefined {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return undefined
  if (!isSafeVaultUrl(trimmed)) {
    throw new Error('登录网址须以 http:// 或 https:// 开头。')
  }
  return trimmed
}

export async function createVaultAccount(draft: VaultAccountDraft): Promise<VaultMutationResult> {
  const title = draft.title.trim()
  if (!title) return { ok: false, error: '请输入账号名称或站点标题。' }

  let url: string | undefined
  try {
    url = validateDraftUrl(draft.url)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '网址格式无效。' }
  }

  const now = formatVaultTimestamp()
  const newItem: VaultAccountItem = {
    id: generateAccountId(),
    category: draft.category,
    title,
    ...(draft.username?.trim() ? { username: draft.username.trim() } : {}),
    ...(draft.email?.trim() ? { email: draft.email.trim() } : {}),
    ...(draft.password?.trim() ? { password: draft.password } : {}),
    ...(url ? { url } : {}),
    ...(draft.tags?.length ? { tags: draft.tags } : {}),
    ...(draft.notes?.trim() ? { notes: draft.notes.trim() } : {}),
    ...(draft.pinned ? { pinned: true } : {}),
    createdAt: now,
    updatedAt: now
  }

  return persistVaultItems([newItem, ...vaultData.value.items])
}

export async function updateVaultAccount(
  id: string,
  draft: VaultAccountDraft
): Promise<VaultMutationResult> {
  const title = draft.title.trim()
  if (!title) return { ok: false, error: '请输入账号名称或站点标题。' }

  let url: string | undefined
  try {
    url = validateDraftUrl(draft.url)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '网址格式无效。' }
  }

  const exists = vaultData.value.items.some(item => item.id === id)
  if (!exists) return { ok: false, error: '未找到要修改的账号记录。' }

  const now = formatVaultTimestamp()
  const nextItems = vaultData.value.items.map(item => {
    if (item.id !== id) return item
    return {
      id: item.id,
      category: draft.category,
      title,
      ...(draft.username?.trim() ? { username: draft.username.trim() } : {}),
      ...(draft.email?.trim() ? { email: draft.email.trim() } : {}),
      ...(draft.password?.trim() ? { password: draft.password } : {}),
      ...(url ? { url } : {}),
      ...(draft.tags?.length ? { tags: draft.tags } : {}),
      ...(draft.notes?.trim() ? { notes: draft.notes.trim() } : {}),
      ...(draft.pinned ? { pinned: true } : {}),
      createdAt: item.createdAt,
      updatedAt: now
    }
  })

  return persistVaultItems(nextItems)
}

export async function deleteVaultAccount(id: string): Promise<VaultMutationResult> {
  const nextItems = vaultData.value.items.filter(item => item.id !== id)
  return persistVaultItems(nextItems)
}

export async function togglePinVaultAccount(id: string): Promise<VaultMutationResult> {
  const now = formatVaultTimestamp()
  const nextItems = vaultData.value.items.map(item => {
    if (item.id !== id) return item
    return {
      ...item,
      pinned: !item.pinned,
      updatedAt: now
    }
  })
  return persistVaultItems(nextItems)
}

export async function ensurePdfBlobUrl(): Promise<string | null> {
  if (pdfBlobUrl.value) return pdfBlobUrl.value
  if (!hasPdf.value || !pdfToken.value || !apiBase.value) {
    pdfError.value = '当前没有可下载的 PDF 文件，请先检查服务端配置。'
    return null
  }

  pdfLoading.value = true
  pdfError.value = ''

  try {
    const res = await fetch(`${apiBase.value}/pdf`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${pdfToken.value}`,
        Accept: 'application/pdf'
      },
      cache: 'no-store'
    })

    if (!res.ok) {
      const msg = await parseErrorResponse(
        res,
        res.status === 401
          ? 'PDF 临时凭证已过期，请点击「立即锁定」后重新输入密钥获取。'
          : `获取 PDF 失败（HTTP ${res.status}）。`
      )
      pdfError.value = msg
      return null
    }

    const blob = await res.blob()
    const pdfBlob =
      blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' })
    pdfBlobUrl.value = URL.createObjectURL(pdfBlob)
    return pdfBlobUrl.value
  } catch {
    pdfError.value = '拉取受保护的 PDF 失败，请稍后重试。'
    return null
  } finally {
    pdfLoading.value = false
  }
}

export async function downloadResumePdf(): Promise<void> {
  const url = await ensurePdfBlobUrl()
  if (!url || typeof document === 'undefined') return

  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = pdfFileName.value || 'resume.pdf'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

export async function refreshLocalSession(target: PrivateAccessTarget = 'resume'): Promise<void> {
  if (!isLocalDev.value) return
  const currentScope = accessScope.value ?? 'owner'
  await detectPrivateBackend(true)
  await unlockPrivateSpace({
    target,
    devBypass: true,
    devScope: currentScope
  })
}

export function usePrivateSpace() {
  return {
    apiBase,
    isLocalDev,
    localDevStatus,
    checkingBackend,
    isConfigured,
    accessScope,
    isUnlocked,
    hasOwnerAccess,
    hasResumeAccess,
    vaultData,
    vaultItems,
    vaultWritable,
    vaultLoading,
    vaultSaving,
    vaultError,
    unlockedResume,
    resumeLoadError,
    hasPdf,
    pdfFileName,
    pdfBlobUrl,
    pdfLoading,
    pdfError,
    updatedAt,
    unlockedViaDevBypass,
    statusAnnouncement,
    canAccessTarget,
    detectPrivateBackend,
    unlockPrivateSpace,
    lockPrivateSpace,
    reloadVault,
    createVaultAccount,
    updateVaultAccount,
    deleteVaultAccount,
    togglePinVaultAccount,
    ensurePdfBlobUrl,
    downloadResumePdf,
    refreshLocalSession
  }
}
