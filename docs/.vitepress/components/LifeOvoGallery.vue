<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import {
  clearVersionedSnapshot,
  computeDataSignature,
  readVersionedSnapshot,
  writeVersionedSnapshot
} from '../browser-snapshot'
import { builtOvoDataRef } from '../ovo-store'
import {
  formatOvoTimestamp,
  generateClientId,
  isWorkUncategorized,
  normalizeCategoryNameKey,
  normalizeOvoData,
  normalizeOvoWorkTags,
  normalizeWorkImagesAndPoster,
  ovoDailyFreqLabels,
  ovoDailyFreqShortLabels,
  ovoHypeLabels,
  sanitizePosterUrl,
  workMatchesMajor,
  workMatchesSub,
  type OvoCategory,
  type OvoDailyFreq,
  type OvoData,
  type OvoHypeLevel,
  type OvoSubcategory,
  type OvoWork,
  type OvoWorkTag
} from '../ovo-types'

type ActiveFilter =
  | { type: 'all' }
  | { type: 'uncategorized' }
  | { type: 'major'; categoryId: string }
  | { type: 'sub'; categoryId: string; subcategoryId: string }

type StatusFilter = 'all' | 'daily' | 'anticipated'
type FormWorkStatus = 'normal' | 'daily' | 'anticipated'

const STORAGE_KEY = 'zzc_life_ovo_v1'
const ALLOWED_UPLOAD_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif'
])

const localFsMode = ref(import.meta.env.DEV)
const runtimeData = ref<OvoData | null>(null)
const loadingData = ref(false)
const pageError = ref('')
const statusToast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null

// Progressive 2-stage filter bar state
const showCategories = ref(false)
const showSubcategories = ref(false)
const allSubsManuallyExpanded = ref(false)
const statusFilter = ref<StatusFilter>('all')
const hideDailyOnly = ref(false)
const activeFilter = ref<ActiveFilter>({ type: 'all' })
const searchQuery = ref('')

// Track poster load errors
const brokenPosterIds = ref<Set<string>>(new Set())

// Native <dialog> refs
const viewDialogRef = ref<HTMLDialogElement | null>(null)
const viewShellRef = ref<HTMLElement | null>(null)
const workDialogRef = ref<HTMLDialogElement | null>(null)
const categoryDialogRef = ref<HTMLDialogElement | null>(null)
const posterFileInputRef = ref<HTMLInputElement | null>(null)
const workTitleInputRef = ref<HTMLInputElement | null>(null)
const newMajorInputRef = ref<HTMLInputElement | null>(null)

// Read-only card presentation dialog state (Scheme A revised)
const viewingWorkId = ref<string | null>(null)
const viewingImageIndex = ref(0)
const returnToViewId = ref<string | null>(null)
const graduatingWork = ref(false)
const togglingDailyWork = ref(false)
let viewBackdropPressed = false

// Work Add / Edit dialog state
const editingWorkId = ref<string | null>(null)
const formTitle = ref('')
const formPoster = ref('')
const formImages = ref<string[]>([])
const formImageUrlDraft = ref('')
const formNote = ref('')
const formTags = ref<OvoWorkTag[]>([])
const formStatus = ref<FormWorkStatus>('normal')
const formDailyFreq = ref<OvoDailyFreq | ''>('')
const formDailyStatus = ref('')
const formExpectedRelease = ref('')
const formHypeLevel = ref<OvoHypeLevel | ''>('')
const formPrequelInput = ref('')
const formError = ref('')
const savingWork = ref(false)
const uploadingPoster = ref(false)
const dragOverPoster = ref(false)
const confirmDeleteWork = ref(false)
const deletingWork = ref(false)
const quickNewMajorOpen = ref(false)
const quickNewMajorName = ref('')
const quickSubDrafts = ref<Record<string, string>>({})

// Category Manager dialog state
const catSearchQuery = ref('')
const newMajorName = ref('')
const catModalError = ref('')
const catBusy = ref(false)
const renamingMajorId = ref<string | null>(null)
const renameMajorDraft = ref('')
const confirmDeleteMajorId = ref<string | null>(null)
const newSubDrafts = ref<Record<string, string>>({})
const renamingSubKey = ref<string | null>(null)
const renameSubDraft = ref('')
const confirmDeleteSubKey = ref<string | null>(null)

function apiUrl(endpoint: string): string {
  return withBase(`/__ovo-api/${endpoint}`)
}

const ovoData = computed<OvoData>(() => runtimeData.value ?? builtOvoDataRef.value)
const categories = computed<OvoCategory[]>(() => ovoData.value.categories)
const works = computed<OvoWork[]>(() => ovoData.value.works)

const dailyActiveCount = computed(() =>
  works.value.filter(work => work.dailyActive === true).length
)

const nonDailyCount = computed(() =>
  works.value.filter(work => work.dailyActive !== true).length
)

const anticipatedCount = computed(() =>
  works.value.filter(work => work.anticipated === true).length
)

const scopedWorksForCounts = computed(() => {
  if (statusFilter.value === 'daily') {
    return works.value.filter(work => work.dailyActive === true)
  }
  if (statusFilter.value === 'anticipated') {
    return works.value.filter(work => work.anticipated === true)
  }
  if (hideDailyOnly.value) {
    return works.value.filter(work => work.dailyActive !== true)
  }
  return works.value
})

const uncategorizedCount = computed(() =>
  scopedWorksForCounts.value.filter(work => isWorkUncategorized(work)).length
)

const totalUncategorizedCount = computed(() =>
  works.value.filter(work => isWorkUncategorized(work)).length
)

const hasAnySubcategories = computed(() =>
  categories.value.some(cat => cat.subcategories.length > 0)
)

function showToast(msg: string) {
  statusToast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    statusToast.value = ''
  }, 2400)
}

const scopedCounts = computed(() => {
  const major = new Map<string, number>()
  const sub = new Map<string, number>()
  for (const work of scopedWorksForCounts.value) {
    for (const tag of work.tags) {
      major.set(tag.categoryId, (major.get(tag.categoryId) ?? 0) + 1)
      for (const sid of tag.subcategoryIds) {
        const key = `${tag.categoryId}::${sid}`
        sub.set(key, (sub.get(key) ?? 0) + 1)
      }
    }
  }
  return { major, sub }
})

const totalCounts = computed(() => {
  const major = new Map<string, number>()
  const sub = new Map<string, number>()
  for (const work of works.value) {
    for (const tag of work.tags) {
      major.set(tag.categoryId, (major.get(tag.categoryId) ?? 0) + 1)
      for (const sid of tag.subcategoryIds) {
        const key = `${tag.categoryId}::${sid}`
        sub.set(key, (sub.get(key) ?? 0) + 1)
      }
    }
  }
  return { major, sub }
})

function getMajorCount(categoryId: string): number {
  return scopedCounts.value.major.get(categoryId) ?? 0
}

function getSubCount(categoryId: string, subcategoryId: string): number {
  return scopedCounts.value.sub.get(`${categoryId}::${subcategoryId}`) ?? 0
}

function getTotalMajorCount(categoryId: string): number {
  return totalCounts.value.major.get(categoryId) ?? 0
}

function getTotalSubCount(categoryId: string, subcategoryId: string): number {
  return totalCounts.value.sub.get(`${categoryId}::${subcategoryId}`) ?? 0
}

function getCategoryById(id: string): OvoCategory | undefined {
  return categories.value.find(c => c.id === id)
}

function getSubcategoryById(categoryId: string, subId: string): OvoSubcategory | undefined {
  return getCategoryById(categoryId)?.subcategories.find(s => s.id === subId)
}

function isMajorSelected(categoryId: string): boolean {
  return activeFilter.value.type === 'major' && activeFilter.value.categoryId === categoryId
}

function isMajorAncestorOfSelectedSub(categoryId: string): boolean {
  return activeFilter.value.type === 'sub' && activeFilter.value.categoryId === categoryId
}

function isSubSelected(categoryId: string, subcategoryId: string): boolean {
  return (
    activeFilter.value.type === 'sub' &&
    activeFilter.value.categoryId === categoryId &&
    activeFilter.value.subcategoryId === subcategoryId
  )
}

const activeMajorCategoryId = computed<string | null>(() => {
  const f = activeFilter.value
  if (f.type === 'major' || f.type === 'sub') {
    return f.categoryId
  }
  return null
})

const visibleSubGroups = computed<OvoCategory[]>(() => {
  if (!showSubcategories.value) return []
  if (activeMajorCategoryId.value) {
    const activeCat = getCategoryById(activeMajorCategoryId.value)
    return activeCat ? [activeCat] : []
  }
  return categories.value
})

function selectAll() {
  statusFilter.value = 'all'
  hideDailyOnly.value = false
  activeFilter.value = { type: 'all' }
  if (!allSubsManuallyExpanded.value) {
    showSubcategories.value = false
  }
}

function selectDailyActive() {
  hideDailyOnly.value = false
  if (statusFilter.value !== 'daily') {
    statusFilter.value = 'daily'
    return
  }
  if (activeFilter.value.type !== 'all') {
    activeFilter.value = { type: 'all' }
    if (!allSubsManuallyExpanded.value) {
      showSubcategories.value = false
    }
    return
  }
  statusFilter.value = 'all'
}

function selectAnticipated() {
  hideDailyOnly.value = false
  if (statusFilter.value !== 'anticipated') {
    statusFilter.value = 'anticipated'
    return
  }
  if (activeFilter.value.type !== 'all') {
    activeFilter.value = { type: 'all' }
    if (!allSubsManuallyExpanded.value) {
      showSubcategories.value = false
    }
    return
  }
  statusFilter.value = 'all'
}

function toggleHideDailyOnly() {
  if (statusFilter.value !== 'all') {
    statusFilter.value = 'all'
    hideDailyOnly.value = true
    return
  }
  hideDailyOnly.value = !hideDailyOnly.value
}

function selectMajor(categoryId: string) {
  activeFilter.value = { type: 'major', categoryId }
  showSubcategories.value = true
}

function selectSub(categoryId: string, subcategoryId: string) {
  activeFilter.value = { type: 'sub', categoryId, subcategoryId }
  showSubcategories.value = true
}

function selectUncategorized() {
  activeFilter.value = { type: 'uncategorized' }
  if (!allSubsManuallyExpanded.value) {
    showSubcategories.value = false
  }
}

function toggleShowCategories() {
  if (showCategories.value) {
    showCategories.value = false
    showSubcategories.value = false
    allSubsManuallyExpanded.value = false
  } else {
    showCategories.value = true
  }
}

function toggleShowSubcategories() {
  if (showSubcategories.value) {
    showSubcategories.value = false
    allSubsManuallyExpanded.value = false
  } else {
    showSubcategories.value = true
    if (!activeMajorCategoryId.value) {
      allSubsManuallyExpanded.value = true
    }
  }
}

const activeFilterLabel = computed(() => {
  const f = activeFilter.value
  let categoryPart = ''
  if (f.type === 'uncategorized') {
    categoryPart = '未分类'
  } else if (f.type === 'major') {
    categoryPart = getCategoryById(f.categoryId)?.name ?? '已选大类'
  } else if (f.type === 'sub') {
    const cat = getCategoryById(f.categoryId)
    const sub = getSubcategoryById(f.categoryId, f.subcategoryId)
    categoryPart = `${cat?.name ?? ''} / ${sub?.name ?? ''}`
  }

  if (statusFilter.value === 'daily') {
    return categoryPart ? `● 日活区 · ${categoryPart}` : '● 日活区'
  }
  if (statusFilter.value === 'anticipated') {
    return categoryPart ? `★ 备受期待 · ${categoryPart}` : '★ 备受期待'
  }
  if (hideDailyOnly.value) {
    return categoryPart ? `其他（非日活） · ${categoryPart}` : '其他（非日活）'
  }
  return categoryPart || '综合'
})

const filteredWorks = computed(() => {
  const f = activeFilter.value
  const q = searchQuery.value.trim().toLowerCase()

  return works.value.filter(work => {
    if (statusFilter.value === 'daily' && !work.dailyActive) return false
    if (statusFilter.value === 'anticipated' && !work.anticipated) return false
    if (statusFilter.value === 'all' && hideDailyOnly.value && work.dailyActive) return false
    if (f.type === 'uncategorized' && !isWorkUncategorized(work)) return false
    if (f.type === 'major' && !workMatchesMajor(work, f.categoryId)) return false
    if (f.type === 'sub' && !workMatchesSub(work, f.categoryId, f.subcategoryId)) return false

    if (q) {
      const tagNames = work.tags
        .flatMap(t => {
          const cat = getCategoryById(t.categoryId)
          if (!cat) return []
          const subNames = t.subcategoryIds
            .map(sid => cat.subcategories.find(s => s.id === sid)?.name ?? '')
            .filter(Boolean)
          return [cat.name, ...subNames]
        })
        .join(' ')
      const dailyFreqText = work.dailyFreq ? ovoDailyFreqLabels[work.dailyFreq] : ''
      const haystack = `${work.title}\n${work.note ?? ''}\n${work.dailyStatus ?? ''}\n${dailyFreqText}\n${work.expectedRelease ?? ''}\n${work.prequelTitle ?? ''}\n${tagNames}`.toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })
})

const filteredManageCategories = computed(() => {
  const q = catSearchQuery.value.trim().toLowerCase()
  if (!q) return categories.value
  return categories.value.filter(cat => {
    if (cat.name.toLowerCase().includes(q)) return true
    return cat.subcategories.some(sub => sub.name.toLowerCase().includes(q))
  })
})

function resolvePosterSrc(poster: string): string {
  if (!poster) return ''
  if (poster.startsWith('/')) return withBase(poster)
  return poster
}

function markPosterBroken(workId: string) {
  const next = new Set(brokenPosterIds.value)
  next.add(workId)
  brokenPosterIds.value = next
}

function clearBrokenPoster(workId: string) {
  if (!brokenPosterIds.value.has(workId)) return
  const next = new Set(brokenPosterIds.value)
  next.delete(workId)
  brokenPosterIds.value = next
}

function getInitialGlyph(title: string): string {
  const trimmed = title.trim()
  return trimmed ? Array.from(trimmed)[0] : 'O'
}

function getPlaceholderStyle(title: string): Record<string, string> {
  let hash = 0
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0
  }
  const hue = Math.abs(hash) % 360
  const hue2 = (hue + 42) % 360
  return {
    background: `linear-gradient(145deg, hsl(${hue} 34% 26% / 0.16), hsl(${hue2} 42% 38% / 0.24))`
  }
}

// Browser-only localStorage persistence (versioned against deployed builtOvoDataRef)
const hasBrowserOverride = ref(false)

function loadBrowserData(): OvoData | null {
  const baseHash = computeDataSignature(builtOvoDataRef.value)
  const result = readVersionedSnapshot(STORAGE_KEY, baseHash, normalizeOvoData)
  hasBrowserOverride.value = result.hasOverride
  return result.data
}

function persistBrowserData(data: OvoData): boolean {
  const baseHash = computeDataSignature(builtOvoDataRef.value)
  const ok = writeVersionedSnapshot(STORAGE_KEY, baseHash, data)
  if (ok) {
    hasBrowserOverride.value = true
    return true
  }
  pageError.value = '浏览器本地存储空间不足，建议使用外部图片链接或更小的海报图片。'
  return false
}

function resetBrowserDataToDefault() {
  clearVersionedSnapshot(STORAGE_KEY)
  runtimeData.value = null
  hasBrowserOverride.value = false
  pageError.value = ''
  activeFilter.value = { type: 'all' }
  showToast('已恢复为站点最新发布的 OVO 收藏数据')
}

function applyDataUpdate(next: OvoData) {
  const normalized = normalizeOvoData(next)
  runtimeData.value = normalized
  if (!localFsMode.value) {
    persistBrowserData(normalized)
  }

  // Keep activeFilter valid if a category or subcategory was deleted
  const f = activeFilter.value
  if (f.type === 'major' && !normalized.categories.some(c => c.id === f.categoryId)) {
    activeFilter.value = { type: 'all' }
  } else if (f.type === 'sub') {
    const parent = normalized.categories.find(c => c.id === f.categoryId)
    if (!parent) {
      activeFilter.value = { type: 'all' }
    } else if (!parent.subcategories.some(s => s.id === f.subcategoryId)) {
      activeFilter.value = { type: 'major', categoryId: parent.id }
    }
  }
}

// Fallback light-dismiss for browsers without native <dialog closedby="any">
const cleanups: Array<() => void> = []

function attachClosedByFallback(dialog: HTMLDialogElement | null) {
  if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return

  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect()
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
  }

  let pressedOutside = false
  const onPointerDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e)
  }
  const onPointerUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      dialog.close()
    }
    pressedOutside = false
  }

  dialog.addEventListener('pointerdown', onPointerDown)
  dialog.addEventListener('pointerup', onPointerUp)
  cleanups.push(() => {
    dialog.removeEventListener('pointerdown', onPointerDown)
    dialog.removeEventListener('pointerup', onPointerUp)
  })
}

onMounted(async () => {
  attachClosedByFallback(viewDialogRef.value)
  attachClosedByFallback(workDialogRef.value)
  attachClosedByFallback(categoryDialogRef.value)

  loadingData.value = true
  if (import.meta.env.DEV) {
    try {
      const res = await fetch(apiUrl('health'), { cache: 'no-store' })
      if (res.ok) {
        const payload = (await res.json()) as { ok?: boolean; mode?: string }
        localFsMode.value = payload.ok === true && payload.mode === 'local-fs'
      } else {
        localFsMode.value = false
      }
    } catch {
      localFsMode.value = false
    }
  } else {
    localFsMode.value = false
  }

  if (localFsMode.value) {
    try {
      const dataRes = await fetch(apiUrl('data'), { cache: 'no-store' })
      if (dataRes.ok) {
        const payload = (await dataRes.json()) as { ok?: boolean; data?: OvoData }
        if (payload.ok && payload.data) {
          runtimeData.value = normalizeOvoData(payload.data)
        }
      }
    } catch {
      // Fallback to builtOvoDataRef
    }
  } else {
    const cached = loadBrowserData()
    if (cached) {
      runtimeData.value = cached
    }
  }
  loadingData.value = false
})

onBeforeUnmount(() => {
  if (toastTimer) clearTimeout(toastTimer)
  for (const fn of cleanups) fn()
})

// ---------------- Work Read-Only Presentation Dialog (Scheme A Revised) ----------------

const viewingWork = computed<OvoWork | null>(() => {
  if (!viewingWorkId.value) return null
  return works.value.find(w => w.id === viewingWorkId.value) ?? null
})

const viewingImages = computed<string[]>(() => {
  if (!viewingWork.value) return []
  return normalizeWorkImagesAndPoster(viewingWork.value.images, viewingWork.value.poster).images
})

const viewingActiveImage = computed<string>(() => {
  const imgs = viewingImages.value
  if (!imgs.length) return ''
  const idx = Math.min(Math.max(0, viewingImageIndex.value), imgs.length - 1)
  return imgs[idx]
})

const viewingResolvedTags = computed(() => {
  if (!viewingWork.value) return []
  return viewingWork.value.tags
    .map(tag => {
      const cat = getCategoryById(tag.categoryId)
      if (!cat) return null
      const subcategories = tag.subcategoryIds
        .map(sid => cat.subcategories.find(s => s.id === sid))
        .filter((s): s is OvoSubcategory => Boolean(s))
      return {
        categoryId: cat.id,
        categoryName: cat.name,
        subcategories
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
})

function formatShortDate(timestamp: string): string {
  const trimmed = timestamp.trim()
  return trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed
}

async function openViewWorkModal(work: OvoWork) {
  viewingWorkId.value = work.id
  const { images, poster } = normalizeWorkImagesAndPoster(work.images, work.poster)
  const coverIdx = poster ? images.indexOf(poster) : 0
  viewingImageIndex.value = coverIdx >= 0 ? coverIdx : 0
  await nextTick()
  if (viewDialogRef.value && !viewDialogRef.value.open) {
    viewDialogRef.value.showModal()
  }
}

function closeViewModal() {
  if (viewDialogRef.value?.open) {
    viewDialogRef.value.close()
  }
}

function onViewDialogClose() {
  if (viewDialogRef.value) {
    viewDialogRef.value.returnValue = ''
  }
  viewBackdropPressed = false
  viewingWorkId.value = null
  viewingImageIndex.value = 0
}

function onViewPointerDown(e: PointerEvent) {
  viewBackdropPressed = e.target === viewDialogRef.value || e.target === viewShellRef.value
}

function onViewPointerUp(e: PointerEvent) {
  if (
    viewBackdropPressed &&
    (e.target === viewDialogRef.value || e.target === viewShellRef.value)
  ) {
    closeViewModal()
  }
  viewBackdropPressed = false
}

function stepViewingImage(delta: number) {
  const len = viewingImages.value.length
  if (len <= 1) return
  viewingImageIndex.value = (viewingImageIndex.value + delta + len) % len
}

function selectViewingImage(index: number) {
  if (index >= 0 && index < viewingImages.value.length) {
    viewingImageIndex.value = index
  }
}

function onViewDialogKeydown(e: KeyboardEvent) {
  if (viewingImages.value.length <= 1) return
  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    stepViewingImage(-1)
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    stepViewingImage(1)
  }
}

const viewingPrequelWork = computed<OvoWork | null>(() => {
  const w = viewingWork.value
  if (!w?.prequelWorkId) return null
  return works.value.find(item => item.id === w.prequelWorkId) ?? null
})

const viewingLinkedSequels = computed<OvoWork[]>(() => {
  const w = viewingWork.value
  if (!w) return []
  return works.value.filter(item => item.id !== w.id && item.prequelWorkId === w.id)
})

const prequelCandidates = computed<OvoWork[]>(() =>
  works.value.filter(w => w.id !== editingWorkId.value)
)

function jumpToWorkInView(target: OvoWork) {
  viewingWorkId.value = target.id
  const { images, poster } = normalizeWorkImagesAndPoster(target.images, target.poster)
  const coverIdx = poster ? images.indexOf(poster) : 0
  viewingImageIndex.value = coverIdx >= 0 ? coverIdx : 0
}

async function graduateViewingWork() {
  const target = viewingWork.value
  if (!target || !target.anticipated || graduatingWork.value) return
  pageError.value = ''

  if (!localFsMode.value) {
    const now = formatOvoTimestamp()
    const nextWorks = works.value.map(w => {
      if (w.id !== target.id) return w
      const { anticipated: _a, expectedRelease: _e, hypeLevel: _h, ...rest } = w
      return { ...rest, updatedAt: now }
    })
    applyDataUpdate({ categories: categories.value, works: nextWorks })
    showToast(`「${target.title}」已移入正式收藏`)
    return
  }

  graduatingWork.value = true
  try {
    const res = await fetch(apiUrl('work/update'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: target.id,
        anticipated: false,
        expectedRelease: '',
        hypeLevel: ''
      })
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || '移入正式收藏失败。')
    }
    applyDataUpdate(payload.data)
    showToast(`「${target.title}」已移入正式收藏`)
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : '移入正式收藏失败。'
  } finally {
    graduatingWork.value = false
  }
}

async function toggleViewingDailyActive(nextDaily: boolean) {
  const target = viewingWork.value
  if (!target || togglingDailyWork.value) return
  if (nextDaily && target.dailyActive) return
  if (!nextDaily && !target.dailyActive) return
  pageError.value = ''

  if (!localFsMode.value) {
    const now = formatOvoTimestamp()
    const nextWorks = works.value.map(w => {
      if (w.id !== target.id) return w
      if (nextDaily) {
        const { anticipated: _a, expectedRelease: _e, hypeLevel: _h, ...rest } = w
        return { ...rest, dailyActive: true, updatedAt: now }
      }
      const { dailyActive: _d, dailyFreq: _f, dailyStatus: _s, ...rest } = w
      return { ...rest, updatedAt: now }
    })
    applyDataUpdate({ categories: categories.value, works: nextWorks })
    showToast(nextDaily ? `「${target.title}」已加入日活区` : `「${target.title}」已移出日活区`)
    return
  }

  togglingDailyWork.value = true
  try {
    const payloadBody = nextDaily
      ? {
          id: target.id,
          dailyActive: true,
          anticipated: false,
          expectedRelease: '',
          hypeLevel: ''
        }
      : {
          id: target.id,
          dailyActive: false,
          dailyFreq: '',
          dailyStatus: ''
        }
    const res = await fetch(apiUrl('work/update'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadBody)
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || (nextDaily ? '加入日活区失败。' : '移出日活区失败。'))
    }
    applyDataUpdate(payload.data)
    showToast(nextDaily ? `「${target.title}」已加入日活区` : `「${target.title}」已移出日活区`)
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : '更新日活状态失败。'
  } finally {
    togglingDailyWork.value = false
  }
}

async function openEditFromView() {
  const target = viewingWork.value
  if (!target) return
  returnToViewId.value = target.id
  closeViewModal()
  await nextTick()
  await openEditWorkModal(target)
}

// ---------------- Work Add / Edit & Tag Operations ----------------

function cloneTags(tags: OvoWorkTag[]): OvoWorkTag[] {
  return tags.map(t => ({ categoryId: t.categoryId, subcategoryIds: [...t.subcategoryIds] }))
}

function getDefaultTagsForNewWork(): OvoWorkTag[] {
  const f = activeFilter.value
  if (f.type === 'major') {
    return [{ categoryId: f.categoryId, subcategoryIds: [] }]
  }
  if (f.type === 'sub') {
    return [{ categoryId: f.categoryId, subcategoryIds: [f.subcategoryId] }]
  }
  return []
}

async function openCreateWorkModal() {
  returnToViewId.value = null
  editingWorkId.value = null
  formTitle.value = ''
  formPoster.value = ''
  formImages.value = []
  formImageUrlDraft.value = ''
  formNote.value = ''
  formTags.value = getDefaultTagsForNewWork()
  formStatus.value =
    statusFilter.value === 'daily'
      ? 'daily'
      : statusFilter.value === 'anticipated'
        ? 'anticipated'
        : 'normal'
  formDailyFreq.value = ''
  formDailyStatus.value = ''
  formExpectedRelease.value = ''
  formHypeLevel.value = ''
  formPrequelInput.value = ''
  formError.value = ''
  confirmDeleteWork.value = false
  quickNewMajorOpen.value = false
  quickNewMajorName.value = ''
  quickSubDrafts.value = {}
  workDialogRef.value?.showModal()
  await nextTick()
  workTitleInputRef.value?.focus()
}

async function openEditWorkModal(work: OvoWork) {
  editingWorkId.value = work.id
  formTitle.value = work.title
  const { images, poster } = normalizeWorkImagesAndPoster(work.images, work.poster)
  formImages.value = images
  formPoster.value = poster
  formImageUrlDraft.value = ''
  formNote.value = work.note ?? ''
  formTags.value = cloneTags(work.tags)
  formStatus.value = work.anticipated ? 'anticipated' : work.dailyActive ? 'daily' : 'normal'
  formDailyFreq.value = work.dailyFreq ?? ''
  formDailyStatus.value = work.dailyStatus ?? ''
  formExpectedRelease.value = work.expectedRelease ?? ''
  formHypeLevel.value = work.hypeLevel ?? ''
  const linkedPrequel = work.prequelWorkId
    ? works.value.find(w => w.id === work.prequelWorkId)
    : undefined
  formPrequelInput.value = linkedPrequel?.title ?? work.prequelTitle ?? ''
  formError.value = ''
  confirmDeleteWork.value = false
  quickNewMajorOpen.value = false
  quickNewMajorName.value = ''
  quickSubDrafts.value = {}
  workDialogRef.value?.showModal()
  await nextTick()
  workTitleInputRef.value?.focus()
}

function closeWorkModal() {
  if (workDialogRef.value?.open) {
    workDialogRef.value.close()
  }
}

function onWorkDialogClose() {
  if (workDialogRef.value) {
    workDialogRef.value.returnValue = ''
  }
  confirmDeleteWork.value = false
  dragOverPoster.value = false
  formError.value = ''

  const backId = returnToViewId.value
  returnToViewId.value = null
  if (backId) {
    const refreshed = works.value.find(w => w.id === backId)
    if (refreshed) {
      nextTick(() => {
        openViewWorkModal(refreshed)
      })
    }
  }
}

function formHasMajor(categoryId: string): boolean {
  return formTags.value.some(t => t.categoryId === categoryId)
}

function formHasSub(categoryId: string, subcategoryId: string): boolean {
  const entry = formTags.value.find(t => t.categoryId === categoryId)
  return Boolean(entry?.subcategoryIds.includes(subcategoryId))
}

function toggleFormMajor(categoryId: string) {
  if (formHasMajor(categoryId)) {
    formTags.value = formTags.value.filter(t => t.categoryId !== categoryId)
  } else {
    formTags.value = [...formTags.value, { categoryId, subcategoryIds: [] }]
  }
}

function toggleFormSub(categoryId: string, subcategoryId: string) {
  const exists = formTags.value.find(t => t.categoryId === categoryId)
  if (!exists) {
    formTags.value = [...formTags.value, { categoryId, subcategoryIds: [subcategoryId] }]
    return
  }
  formTags.value = formTags.value.map(t => {
    if (t.categoryId !== categoryId) return t
    const has = t.subcategoryIds.includes(subcategoryId)
    return {
      ...t,
      subcategoryIds: has
        ? t.subcategoryIds.filter(id => id !== subcategoryId)
        : [...t.subcategoryIds, subcategoryId]
    }
  })
}

function clearFormTags() {
  formTags.value = []
}

const formSelectedCategories = computed(() =>
  categories.value.filter(cat => formHasMajor(cat.id))
)

// Poster upload helpers (local-fs upload OR canvas compression in static mode)
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片文件失败。'))
    reader.readAsDataURL(file)
  })
}

function compressImageToDataUrl(file: File, maxWidth = 480, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      try {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          URL.revokeObjectURL(objectUrl)
          reject(new Error('浏览器不支持画布压缩。'))
          return
        }
        ctx.drawImage(img, 0, 0, w, h)
        const webp = canvas.toDataURL('image/webp', quality)
        const result = webp.startsWith('data:image/webp')
          ? webp
          : canvas.toDataURL('image/jpeg', quality)
        URL.revokeObjectURL(objectUrl)
        resolve(result)
      } catch (err) {
        URL.revokeObjectURL(objectUrl)
        reject(err instanceof Error ? err : new Error('压缩图片失败。'))
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('无法解析该图片文件。'))
    }
    img.src = objectUrl
  })
}

function appendFormImage(url: string) {
  const sanitized = sanitizePosterUrl(url)
  if (!sanitized) return
  if (!formImages.value.includes(sanitized)) {
    formImages.value = [...formImages.value, sanitized]
  }
  if (!formPoster.value) {
    formPoster.value = sanitized
  }
}

function setFormCover(url: string) {
  if (!formImages.value.includes(url)) return
  formPoster.value = url
}

function removeFormImage(url: string) {
  const nextImages = formImages.value.filter(img => img !== url)
  formImages.value = nextImages
  if (formPoster.value === url) {
    formPoster.value = nextImages[0] ?? ''
  }
}

function addImageFromUrlDraft() {
  formError.value = ''
  const raw = formImageUrlDraft.value.trim()
  if (!raw) return
  const sanitized = sanitizePosterUrl(raw)
  if (!sanitized) {
    formError.value = '图片链接格式无效，请输入有效的 http(s):// 图片地址。'
    return
  }
  if (formImages.value.includes(sanitized)) {
    formPoster.value = sanitized
    formImageUrlDraft.value = ''
    return
  }
  appendFormImage(sanitized)
  formImageUrlDraft.value = ''
}

async function uploadSingleImageFile(file: File): Promise<string> {
  const mime = (file.type || '').toLowerCase()
  if (!ALLOWED_UPLOAD_MIMES.has(mime)) {
    throw new Error('请选择 PNG、JPG、WebP、GIF 或 AVIF 格式的图片。')
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('单张图片请控制在 10MB 以内。')
  }

  if (localFsMode.value) {
    let uploadDataUrl: string
    let uploadMime = mime

    // Optimize static non-GIF uploads to crisp <=960px WebP so multi-MB raw PNG/JPGs never bloat git/Pages
    if (mime !== 'image/gif') {
      try {
        const compressed = await compressImageToDataUrl(file, 960, 0.86)
        const rawDataUrl = await readFileAsDataUrl(file)
        if (compressed.length < rawDataUrl.length) {
          uploadDataUrl = compressed
          uploadMime = compressed.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg'
        } else {
          uploadDataUrl = rawDataUrl
        }
      } catch {
        uploadDataUrl = await readFileAsDataUrl(file)
      }
    } else {
      uploadDataUrl = await readFileAsDataUrl(file)
    }

    const res = await fetch(apiUrl('poster/upload'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mimeType: uploadMime,
        dataBase64: uploadDataUrl
      })
    })
    const payload = (await res.json()) as { ok?: boolean; poster?: string; error?: string }
    if (!res.ok || !payload.ok || !payload.poster) {
      throw new Error(payload.error || '上传图片失败。')
    }
    return payload.poster
  }

  return compressImageToDataUrl(file)
}

async function handlePosterFiles(fileList: FileList | File[]) {
  const files = Array.from(fileList)
  if (!files.length) return
  formError.value = ''
  uploadingPoster.value = true
  try {
    for (const file of files) {
      const uploadedUrl = await uploadSingleImageFile(file)
      appendFormImage(uploadedUrl)
    }
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '上传图片失败。'
  } finally {
    uploadingPoster.value = false
  }
}

function triggerPosterPick() {
  posterFileInputRef.value?.click()
}

async function onPosterFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  if (files.length) {
    await handlePosterFiles(files)
  }
}

async function onPosterDrop(e: DragEvent) {
  dragOverPoster.value = false
  const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : []
  if (files.length) {
    await handlePosterFiles(files)
  }
}

async function onWorkDialogPaste(e: ClipboardEvent) {
  const items = e.clipboardData?.items
  if (!items) return
  const pastedFiles: File[] = []
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile()
      if (file) pastedFiles.push(file)
    }
  }
  if (pastedFiles.length) {
    e.preventDefault()
    await handlePosterFiles(pastedFiles)
  }
}

async function quickCreateMajorInWorkModal() {
  formError.value = ''
  const name = quickNewMajorName.value.trim()
  if (!name) return
  const created = await createMajorCategory(name, msg => {
    formError.value = msg
  })
  if (created) {
    quickNewMajorName.value = ''
    quickNewMajorOpen.value = false
    if (!formHasMajor(created.id)) {
      formTags.value = [...formTags.value, { categoryId: created.id, subcategoryIds: [] }]
    }
  }
}

async function quickCreateSubInWorkModal(categoryId: string) {
  formError.value = ''
  const name = (quickSubDrafts.value[categoryId] ?? '').trim()
  if (!name) return
  const created = await createSubcategory(categoryId, name, msg => {
    formError.value = msg
  })
  if (created) {
    quickSubDrafts.value[categoryId] = ''
    if (!formHasSub(categoryId, created.id)) {
      toggleFormSub(categoryId, created.id)
    }
  }
}

async function submitWorkForm() {
  if (savingWork.value || uploadingPoster.value) return
  formError.value = ''

  const title = formTitle.value.trim()
  if (!title) {
    formError.value = '请输入作品名称。'
    workTitleInputRef.value?.focus()
    return
  }

  const pendingUrl = formImageUrlDraft.value.trim()
  let workingImages = [...formImages.value]
  let workingPoster = formPoster.value.trim()
  if (pendingUrl) {
    const sanitizedPending = sanitizePosterUrl(pendingUrl)
    if (!sanitizedPending) {
      formError.value = '待添加的图片链接格式无效，请输入有效的 http(s):// 图片地址。'
      return
    }
    if (!workingImages.includes(sanitizedPending)) {
      workingImages = [...workingImages, sanitizedPending]
    }
    if (!workingPoster) {
      workingPoster = sanitizedPending
    }
    formImageUrlDraft.value = ''
  }

  const { images, poster } = normalizeWorkImagesAndPoster(workingImages, workingPoster)

  const note = formNote.value.replace(/\r\n/g, '\n').trim()
  const tags = normalizeOvoWorkTags(formTags.value, categories.value)
  const anticipated = formStatus.value === 'anticipated'
  const dailyActive = formStatus.value === 'daily'
  const dailyFreq: OvoDailyFreq | undefined =
    dailyActive && formDailyFreq.value ? formDailyFreq.value : undefined
  const dailyStatus =
    dailyActive && formDailyStatus.value.trim()
      ? formDailyStatus.value.trim().slice(0, 24)
      : undefined
  const expectedRelease =
    anticipated && formExpectedRelease.value.trim()
      ? formExpectedRelease.value.trim().slice(0, 32)
      : undefined
  const hypeLevel: OvoHypeLevel | undefined =
    anticipated && formHypeLevel.value ? formHypeLevel.value : undefined

  const rawPrequel = formPrequelInput.value.trim().slice(0, 60)
  const matchedPrequel = rawPrequel
    ? works.value.find(
        w =>
          w.id !== editingWorkId.value &&
          normalizeCategoryNameKey(w.title) === normalizeCategoryNameKey(rawPrequel)
      )
    : undefined
  const prequelWorkId = matchedPrequel?.id
  const prequelTitle = matchedPrequel ? matchedPrequel.title : rawPrequel || undefined

  if (!localFsMode.value) {
    const now = formatOvoTimestamp()
    if (editingWorkId.value) {
      const targetId = editingWorkId.value
      const nextWorks = works.value.map(w => {
        if (w.id !== targetId) return w
        return {
          id: w.id,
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
          createdAt: w.createdAt,
          updatedAt: now
        }
      })
      applyDataUpdate({ categories: categories.value, works: nextWorks })
      clearBrokenPoster(targetId)
      showToast(`已更新「${title}」`)
    } else {
      const created: OvoWork = {
        id: generateClientId('ovo'),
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
      applyDataUpdate({ categories: categories.value, works: [created, ...works.value] })
      showToast(`已添加「${title}」`)
    }
    closeWorkModal()
    return
  }

  savingWork.value = true
  try {
    const isEdit = Boolean(editingWorkId.value)
    const endpoint = isEdit ? 'work/update' : 'work/create'
    const commonPayload = {
      title,
      poster,
      images,
      note,
      tags,
      dailyActive,
      dailyFreq: dailyFreq ?? '',
      dailyStatus: dailyStatus ?? '',
      anticipated,
      expectedRelease: expectedRelease ?? '',
      hypeLevel: hypeLevel ?? '',
      prequelWorkId: prequelWorkId ?? '',
      prequelTitle: prequelTitle ?? ''
    }
    const payloadBody = isEdit
      ? { id: editingWorkId.value, ...commonPayload }
      : commonPayload

    const res = await fetch(apiUrl(endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadBody)
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || (isEdit ? '保存作品失败。' : '添加作品失败。'))
    }
    applyDataUpdate(payload.data)
    if (editingWorkId.value) {
      clearBrokenPoster(editingWorkId.value)
    }
    showToast(isEdit ? `已更新「${title}」` : `已添加「${title}」`)
    closeWorkModal()
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '保存作品失败。'
  } finally {
    savingWork.value = false
  }
}

async function deleteCurrentWork() {
  if (!editingWorkId.value || deletingWork.value) return
  formError.value = ''
  const targetId = editingWorkId.value
  const targetTitle = formTitle.value.trim()

  if (!localFsMode.value) {
    returnToViewId.value = null
    const nextWorks = works.value.filter(w => w.id !== targetId)
    applyDataUpdate({ categories: categories.value, works: nextWorks })
    closeWorkModal()
    showToast(`已删除「${targetTitle}」`)
    return
  }

  deletingWork.value = true
  try {
    const res = await fetch(apiUrl('work/delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId })
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || '删除作品失败。')
    }
    returnToViewId.value = null
    applyDataUpdate(payload.data)
    closeWorkModal()
    showToast(`已删除「${targetTitle}」`)
  } catch (err) {
    formError.value = err instanceof Error ? err.message : '删除作品失败。'
  } finally {
    deletingWork.value = false
  }
}

// ---------------- Category & Subcategory CRUD ----------------

async function openCategoryModal() {
  catSearchQuery.value = ''
  newMajorName.value = ''
  catModalError.value = ''
  renamingMajorId.value = null
  confirmDeleteMajorId.value = null
  renamingSubKey.value = null
  confirmDeleteSubKey.value = null
  newSubDrafts.value = {}
  categoryDialogRef.value?.showModal()
  await nextTick()
  newMajorInputRef.value?.focus()
}

function closeCategoryModal() {
  if (categoryDialogRef.value?.open) {
    categoryDialogRef.value.close()
  }
}

function onCategoryDialogClose() {
  if (categoryDialogRef.value) {
    categoryDialogRef.value.returnValue = ''
  }
  catModalError.value = ''
  renamingMajorId.value = null
  confirmDeleteMajorId.value = null
  renamingSubKey.value = null
  confirmDeleteSubKey.value = null
}

async function createMajorCategory(
  rawName: string,
  onError: (msg: string) => void
): Promise<OvoCategory | null> {
  const name = rawName.trim()
  if (!name) {
    onError('请输入大类名称。')
    return null
  }
  if (name.length > 24) {
    onError('大类名称请控制在 24 个字符以内。')
    return null
  }
  const key = normalizeCategoryNameKey(name)
  if (key === '综合' || key === '未分类' || key === '备受期待' || key === '日活区' || key === '日活') {
    onError('「综合」、「日活区」、「备受期待」和「未分类」为系统保留标签名。')
    return null
  }
  if (categories.value.some(c => normalizeCategoryNameKey(c.name) === key)) {
    onError(`大类「${name}」已存在。`)
    return null
  }

  if (!localFsMode.value) {
    const created: OvoCategory = {
      id: generateClientId('cat'),
      name,
      subcategories: []
    }
    applyDataUpdate({
      categories: [...categories.value, created],
      works: works.value
    })
    showToast(`已新增大类「${name}」`)
    return created
  }

  catBusy.value = true
  try {
    const res = await fetch(apiUrl('category/create'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    })
    const payload = (await res.json()) as {
      ok?: boolean
      category?: OvoCategory
      data?: OvoData
      error?: string
    }
    if (!res.ok || !payload.ok || !payload.data || !payload.category) {
      throw new Error(payload.error || '新增大类失败。')
    }
    applyDataUpdate(payload.data)
    showToast(`已新增大类「${name}」`)
    return payload.category
  } catch (err) {
    onError(err instanceof Error ? err.message : '新增大类失败。')
    return null
  } finally {
    catBusy.value = false
  }
}

async function handleAddMajorFromModal() {
  catModalError.value = ''
  const created = await createMajorCategory(newMajorName.value, msg => {
    catModalError.value = msg
  })
  if (created) {
    newMajorName.value = ''
  }
}

function startRenameMajor(cat: OvoCategory) {
  catModalError.value = ''
  confirmDeleteMajorId.value = null
  renamingMajorId.value = cat.id
  renameMajorDraft.value = cat.name
}

async function saveRenameMajor(cat: OvoCategory) {
  catModalError.value = ''
  const name = renameMajorDraft.value.trim()
  if (!name) {
    catModalError.value = '大类名称不能为空。'
    return
  }
  if (name === cat.name) {
    renamingMajorId.value = null
    return
  }
  const key = normalizeCategoryNameKey(name)
  if (key === '综合' || key === '未分类' || key === '备受期待' || key === '日活区' || key === '日活') {
    catModalError.value = '「综合」、「日活区」、「备受期待」和「未分类」为系统保留标签名。'
    return
  }
  if (categories.value.some(c => c.id !== cat.id && normalizeCategoryNameKey(c.name) === key)) {
    catModalError.value = `大类「${name}」已存在。`
    return
  }

  if (!localFsMode.value) {
    const nextCategories = categories.value.map(c => (c.id === cat.id ? { ...c, name } : c))
    applyDataUpdate({ categories: nextCategories, works: works.value })
    renamingMajorId.value = null
    showToast(`已重命名为「${name}」`)
    return
  }

  catBusy.value = true
  try {
    const res = await fetch(apiUrl('category/update'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cat.id, name })
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || '修改大类名称失败。')
    }
    applyDataUpdate(payload.data)
    renamingMajorId.value = null
    showToast(`已重命名为「${name}」`)
  } catch (err) {
    catModalError.value = err instanceof Error ? err.message : '修改大类名称失败。'
  } finally {
    catBusy.value = false
  }
}

function getFallbackUncatCountForMajor(categoryId: string): number {
  return works.value.filter(
    w => w.tags.length === 1 && w.tags[0].categoryId === categoryId
  ).length
}

async function confirmDeleteMajor(cat: OvoCategory) {
  catModalError.value = ''

  if (!localFsMode.value) {
    const nextCategories = categories.value.filter(c => c.id !== cat.id)
    const nextWorks = works.value.map(w => ({
      ...w,
      tags: w.tags.filter(t => t.categoryId !== cat.id)
    }))
    applyDataUpdate({ categories: nextCategories, works: nextWorks })
    confirmDeleteMajorId.value = null
    showToast(`已删除大类「${cat.name}」`)
    return
  }

  catBusy.value = true
  try {
    const res = await fetch(apiUrl('category/delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cat.id })
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || '删除大类失败。')
    }
    applyDataUpdate(payload.data)
    confirmDeleteMajorId.value = null
    showToast(`已删除大类「${cat.name}」`)
  } catch (err) {
    catModalError.value = err instanceof Error ? err.message : '删除大类失败。'
  } finally {
    catBusy.value = false
  }
}

async function createSubcategory(
  categoryId: string,
  rawName: string,
  onError: (msg: string) => void
): Promise<OvoSubcategory | null> {
  const name = rawName.trim()
  if (!name) {
    onError('请输入小类名称。')
    return null
  }
  if (name.length > 24) {
    onError('小类名称请控制在 24 个字符以内。')
    return null
  }
  const parent = getCategoryById(categoryId)
  if (!parent) {
    onError('未找到所属大类。')
    return null
  }
  const key = normalizeCategoryNameKey(name)
  if (parent.subcategories.some(s => normalizeCategoryNameKey(s.name) === key)) {
    onError(`「${parent.name}」下已存在小类「${name}」。`)
    return null
  }

  if (!localFsMode.value) {
    const created: OvoSubcategory = {
      id: generateClientId('sub'),
      name
    }
    const nextCategories = categories.value.map(c =>
      c.id === categoryId ? { ...c, subcategories: [...c.subcategories, created] } : c
    )
    applyDataUpdate({ categories: nextCategories, works: works.value })
    showToast(`已新增小类「${name}」`)
    return created
  }

  catBusy.value = true
  try {
    const res = await fetch(apiUrl('subcategory/create'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId, name })
    })
    const payload = (await res.json()) as {
      ok?: boolean
      subcategory?: OvoSubcategory
      data?: OvoData
      error?: string
    }
    if (!res.ok || !payload.ok || !payload.data || !payload.subcategory) {
      throw new Error(payload.error || '新增小类失败。')
    }
    applyDataUpdate(payload.data)
    showToast(`已新增小类「${name}」`)
    return payload.subcategory
  } catch (err) {
    onError(err instanceof Error ? err.message : '新增小类失败。')
    return null
  } finally {
    catBusy.value = false
  }
}

async function handleAddSubFromModal(categoryId: string) {
  catModalError.value = ''
  const draft = newSubDrafts.value[categoryId] ?? ''
  const created = await createSubcategory(categoryId, draft, msg => {
    catModalError.value = msg
  })
  if (created) {
    newSubDrafts.value[categoryId] = ''
  }
}

function subKey(categoryId: string, subId: string): string {
  return `${categoryId}::${subId}`
}

function startRenameSub(categoryId: string, sub: OvoSubcategory) {
  catModalError.value = ''
  confirmDeleteSubKey.value = null
  renamingSubKey.value = subKey(categoryId, sub.id)
  renameSubDraft.value = sub.name
}

async function saveRenameSub(categoryId: string, sub: OvoSubcategory) {
  catModalError.value = ''
  const name = renameSubDraft.value.trim()
  if (!name) {
    catModalError.value = '小类名称不能为空。'
    return
  }
  if (name === sub.name) {
    renamingSubKey.value = null
    return
  }
  const parent = getCategoryById(categoryId)
  if (!parent) return
  const key = normalizeCategoryNameKey(name)
  if (parent.subcategories.some(s => s.id !== sub.id && normalizeCategoryNameKey(s.name) === key)) {
    catModalError.value = `「${parent.name}」下已存在小类「${name}」。`
    return
  }

  if (!localFsMode.value) {
    const nextCategories = categories.value.map(c =>
      c.id === categoryId
        ? {
            ...c,
            subcategories: c.subcategories.map(s => (s.id === sub.id ? { ...s, name } : s))
          }
        : c
    )
    applyDataUpdate({ categories: nextCategories, works: works.value })
    renamingSubKey.value = null
    showToast(`已重命名小类为「${name}」`)
    return
  }

  catBusy.value = true
  try {
    const res = await fetch(apiUrl('subcategory/update'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId, id: sub.id, name })
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || '修改小类失败。')
    }
    applyDataUpdate(payload.data)
    renamingSubKey.value = null
    showToast(`已重命名小类为「${name}」`)
  } catch (err) {
    catModalError.value = err instanceof Error ? err.message : '修改小类失败。'
  } finally {
    catBusy.value = false
  }
}

async function confirmDeleteSub(categoryId: string, sub: OvoSubcategory) {
  catModalError.value = ''

  if (!localFsMode.value) {
    const nextCategories = categories.value.map(c =>
      c.id === categoryId
        ? { ...c, subcategories: c.subcategories.filter(s => s.id !== sub.id) }
        : c
    )
    const nextWorks = works.value.map(w => ({
      ...w,
      tags: w.tags.map(t =>
        t.categoryId === categoryId
          ? { ...t, subcategoryIds: t.subcategoryIds.filter(sid => sid !== sub.id) }
          : t
      )
    }))
    applyDataUpdate({ categories: nextCategories, works: nextWorks })
    confirmDeleteSubKey.value = null
    showToast(`已删除小类「${sub.name}」`)
    return
  }

  catBusy.value = true
  try {
    const res = await fetch(apiUrl('subcategory/delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId, id: sub.id })
    })
    const payload = (await res.json()) as { ok?: boolean; data?: OvoData; error?: string }
    if (!res.ok || !payload.ok || !payload.data) {
      throw new Error(payload.error || '删除小类失败。')
    }
    applyDataUpdate(payload.data)
    confirmDeleteSubKey.value = null
    showToast(`已删除小类「${sub.name}」`)
  } catch (err) {
    catModalError.value = err instanceof Error ? err.message : '删除小类失败。'
  } finally {
    catBusy.value = false
  }
}

function exportOvoJson() {
  const blob = new Blob([`${JSON.stringify(ovoData.value, null, 2)}\n`], {
    type: 'application/json;charset=utf-8'
  })
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = 'life-ovo.json'
  a.click()
  URL.revokeObjectURL(href)
}
</script>

<template>
  <div class="ovo-gallery">
    <!-- 顶部筛选栏（两级渐进展开） -->
    <section class="ovo-filter-panel" aria-label="作品分类筛选">
      <div class="filter-top-row">
        <div class="filter-primary-group">
          <button
            type="button"
            class="tag-rect tag-major tag-all"
            :class="{ active: statusFilter === 'all' && !hideDailyOnly && activeFilter.type === 'all' }"
            :aria-pressed="statusFilter === 'all' && !hideDailyOnly && activeFilter.type === 'all'"
            @click="selectAll"
          >
            <span class="tag-label">综合</span>
            <span class="tag-count">{{ works.length }}</span>
          </button>

          <button
            type="button"
            class="tag-rect tag-major tag-daily"
            :class="{ active: statusFilter === 'daily' }"
            :aria-pressed="statusFilter === 'daily'"
            title="筛选当前还在常玩、追更或持续关注的日活区作品，可与大类和小类叠加"
            @click="selectDailyActive"
          >
            <span class="tag-label tag-label-with-dot">
              <span class="daily-dot" aria-hidden="true" />
              <span>日活区</span>
            </span>
            <span class="tag-count">{{ dailyActiveCount }}</span>
          </button>

          <button
            type="button"
            class="tag-rect tag-major tag-anticipated"
            :class="{ active: statusFilter === 'anticipated' }"
            :aria-pressed="statusFilter === 'anticipated'"
            title="筛选尚未上映或发售的后续作品 / 备受期待作品，可与大类和小类叠加"
            @click="selectAnticipated"
          >
            <span class="tag-label">★ 备受期待</span>
            <span class="tag-count">{{ anticipatedCount }}</span>
          </button>

          <button
            type="button"
            class="expand-rect-btn"
            :class="{ 'is-open': showCategories }"
            :aria-expanded="showCategories"
            aria-controls="ovo-major-drawer"
            @click="toggleShowCategories"
          >
            <span>{{ showCategories ? '收起分类' : '展开分类' }}</span>
            <svg class="chevron-icon" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path
                d="M2.25 4.25 6 8l3.75-3.75"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>

          <button
            v-if="!showCategories && (activeFilter.type !== 'all' || hideDailyOnly)"
            type="button"
            class="active-filter-chip"
            :aria-label="`清除筛选：${activeFilterLabel}`"
            @click="selectAll"
          >
            <span>{{ activeFilterLabel }}</span>
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <div class="filter-actions-group">
          <span class="mode-badge" :class="localFsMode ? 'mode-local' : 'mode-browser'">
            <span class="mode-dot" aria-hidden="true" />
            {{ localFsMode ? '本地文件直写' : '浏览器本地保存' }}
          </span>

          <input
            v-model="searchQuery"
            type="search"
            class="ovo-search-input"
            placeholder="搜索作品…"
            aria-label="搜索作品名称或备注"
          />

          <button type="button" class="btn-secondary btn-sm" @click="openCategoryModal">
            管理分类
          </button>

          <button type="button" class="btn-primary btn-sm" @click="openCreateWorkModal">
            + 添加作品
          </button>

          <button
            v-if="!localFsMode && hasBrowserOverride"
            type="button"
            class="ghost-btn"
            title="清除浏览器本地草稿并恢复为站点最新发布的数据"
            @click="resetBrowserDataToDefault"
          >
            恢复站点最新
          </button>

          <button
            v-if="!localFsMode && (works.length > 0 || categories.length > 0)"
            type="button"
            class="ghost-btn"
            @click="exportOvoJson"
          >
            导出 JSON
          </button>
        </div>
      </div>

      <!-- 一级展开：所有大类矩形框 + 未分类独立标签 + 展开小类按钮 -->
      <div
        v-if="showCategories"
        id="ovo-major-drawer"
        class="filter-drawer"
      >
        <div class="major-row">
          <button
            v-for="cat in categories"
            :key="cat.id"
            type="button"
            class="tag-rect tag-major"
            :class="{
              active: isMajorSelected(cat.id),
              'has-active-sub': isMajorAncestorOfSelectedSub(cat.id)
            }"
            :aria-pressed="isMajorSelected(cat.id)"
            @click="selectMajor(cat.id)"
          >
            <span class="tag-label">{{ cat.name }}</span>
            <span class="tag-count">{{ getMajorCount(cat.id) }}</span>
          </button>

          <!-- 未分类独立标签 -->
          <button
            type="button"
            class="tag-rect tag-major tag-uncategorized"
            :class="{ active: activeFilter.type === 'uncategorized' }"
            :aria-pressed="activeFilter.type === 'uncategorized'"
            @click="selectUncategorized"
          >
            <span class="tag-label">未分类</span>
            <span class="tag-count">{{ uncategorizedCount }}</span>
          </button>

          <!-- 二级展开控制按钮 -->
          <button
            type="button"
            class="expand-rect-btn expand-sub-btn"
            :class="{ 'is-open': showSubcategories }"
            :aria-expanded="showSubcategories"
            :title="hasAnySubcategories ? undefined : '当前暂无小类，可在管理分类中添加'"
            @click="toggleShowSubcategories"
          >
            <span>{{ showSubcategories ? '收起小类' : '展开小类' }}</span>
            <svg class="chevron-icon" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path
                d="M2.25 4.25 6 8l3.75-3.75"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        </div>

        <!-- 二级展开：铺满整行的横向流式小类区（选大类时仅显该大类小类；未选大类时按大类分横行整合展示） -->
        <div v-if="showSubcategories && visibleSubGroups.length > 0" class="sub-tray">
          <div
            v-for="(group, groupIdx) in visibleSubGroups"
            :key="group.id"
            class="sub-group-row"
            :class="{
              'has-group-divider': groupIdx > 0,
              'is-single-group': visibleSubGroups.length === 1
            }"
          >
            <button
              v-if="visibleSubGroups.length > 1"
              type="button"
              class="sub-group-label"
              :title="`仅筛选「${group.name}」`"
              @click="selectMajor(group.id)"
            >
              {{ group.name }}
            </button>

            <div v-if="group.subcategories.length > 0" class="sub-chip-strip">
              <div
                v-for="(sub, idx) in group.subcategories"
                :key="sub.id"
                class="sub-chip-item"
              >
                <button
                  type="button"
                  class="tag-rect tag-sub"
                  :class="{ active: isSubSelected(group.id, sub.id) }"
                  :aria-pressed="isSubSelected(group.id, sub.id)"
                  @click="selectSub(group.id, sub.id)"
                >
                  <span class="tag-label">{{ sub.name }}</span>
                  <span class="tag-count">{{ getSubCount(group.id, sub.id) }}</span>
                </button>
                <span
                  v-if="idx < group.subcategories.length - 1"
                  class="sub-v-divider"
                  aria-hidden="true"
                />
              </div>
            </div>
            <span v-else class="sub-empty-label">暂无小类</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 状态提示条 -->
    <div v-if="pageError" class="ovo-alert" role="alert">{{ pageError }}</div>
    <div class="ovo-meta-bar">
      <span class="ovo-count-summary">
        当前分类：<strong>{{ activeFilterLabel }}</strong>
        · 显示 <strong>{{ filteredWorks.length }}</strong> / {{ works.length }} 部作品
      </span>
      <div class="ovo-meta-right">
        <span v-if="statusToast" class="ovo-toast" role="status" aria-live="polite">
          {{ statusToast }}
        </span>
        <button
          v-if="statusFilter === 'all'"
          type="button"
          class="meta-filter-toggle"
          :class="{ active: hideDailyOnly }"
          :aria-pressed="hideDailyOnly"
          title="隐藏日活区作品，仅查看其他归档作品"
          @click="toggleHideDailyOnly"
        >
          <span>{{ hideDailyOnly ? '✓ 仅看其他（非日活）' : '仅看其他（非日活）' }}</span>
          <span class="meta-toggle-count">{{ nonDailyCount }}</span>
        </button>
      </div>
    </div>

    <!-- 作品海报卡片网格 -->
    <div v-if="loadingData && !works.length" class="ovo-empty-box">
      正在加载 OVO 收藏…
    </div>

    <ul v-else-if="filteredWorks.length" class="ovo-grid" role="list">
      <li v-for="work in filteredWorks" :key="work.id" class="ovo-card-item">
        <button
          type="button"
          class="ovo-card-btn"
          :aria-label="`查看作品详情：${work.title}`"
          @click="openViewWorkModal(work)"
        >
          <div class="ovo-poster-frame">
            <img
              v-if="work.poster && !brokenPosterIds.has(work.id)"
              :src="resolvePosterSrc(work.poster)"
              :alt="`${work.title} 海报`"
              class="ovo-poster-img"
              loading="lazy"
              decoding="async"
              @error="markPosterBroken(work.id)"
            />
            <div
              v-else
              class="ovo-poster-placeholder"
              :style="getPlaceholderStyle(work.title)"
            >
              <span class="placeholder-glyph" aria-hidden="true">{{ getInitialGlyph(work.title) }}</span>
              <span class="placeholder-hint">暂无海报</span>
            </div>
            <span v-if="work.dailyActive" class="ovo-card-daily-badge">
              <span class="daily-dot" aria-hidden="true" />
              <span class="ovo-badge-text">{{
                work.dailyStatus || (work.dailyFreq ? ovoDailyFreqShortLabels[work.dailyFreq] : '日活')
              }}</span>
            </span>
            <span v-else-if="work.anticipated" class="ovo-card-anticipated-badge">
              ★ {{ work.expectedRelease || '备受期待' }}
            </span>
            <span class="ovo-card-hover-hint" aria-hidden="true">查看详情</span>
          </div>

          <div class="ovo-card-title-bar">
            <span class="ovo-card-title">{{ work.title }}</span>
          </div>
        </button>
      </li>
    </ul>

    <div v-else class="ovo-empty-box">
      <template v-if="works.length > 0">
        <p class="empty-msg">
          「{{ activeFilterLabel }}」下暂时没有符合条件的作品。
        </p>
        <div class="empty-actions">
          <button
            v-if="statusFilter !== 'all' || hideDailyOnly || activeFilter.type !== 'all' || searchQuery.trim()"
            type="button"
            class="btn-secondary btn-sm"
            @click="selectAll(); searchQuery = ''"
          >
            查看全部作品
          </button>
          <button type="button" class="btn-primary btn-sm" @click="openCreateWorkModal">
            + 在当前分类添加作品
          </button>
        </div>
      </template>
      <template v-else>
        <p class="empty-msg">还没有收录作品，点击下方按钮添加你喜欢的第一部动漫、影视或游戏吧。</p>
        <div class="empty-actions">
          <button type="button" class="btn-primary" @click="openCreateWorkModal">
            + 添加第一部作品
          </button>
        </div>
      </template>
    </div>

    <!-- 弹窗 0：作品呈现界面（改良版方案 A：上大图多图 + 下信息简评 + 右侧外挂编辑/关闭） -->
    <dialog
      ref="viewDialogRef"
      class="ovo-view-dialog"
      closedby="any"
      aria-labelledby="ovo-view-dialog-title"
      @close="onViewDialogClose"
      @keydown="onViewDialogKeydown"
      @pointerdown="onViewPointerDown"
      @pointerup="onViewPointerUp"
    >
      <div v-if="viewingWork" ref="viewShellRef" class="view-layout-shell">
        <article class="view-card">
          <!-- 上半部：大比例海报与多图浏览区 -->
          <div class="view-media-section">
            <div
              class="view-stage"
              :class="{ 'view-stage-empty': viewingImages.length === 0 }"
            >
              <template v-if="viewingActiveImage">
                <img
                  :src="resolvePosterSrc(viewingActiveImage)"
                  :alt="`${viewingWork.title} 图片 ${viewingImageIndex + 1}`"
                  class="view-hero-img"
                />

                <span
                  v-if="viewingWork.dailyActive || viewingWork.anticipated || viewingActiveImage === viewingWork.poster"
                  class="view-cover-badge"
                  :class="{
                    'is-daily': viewingWork.dailyActive,
                    'is-anticipated': viewingWork.anticipated
                  }"
                >
                  <template v-if="viewingWork.dailyActive && viewingActiveImage === viewingWork.poster">
                    <span class="daily-dot" aria-hidden="true" /> 日活 · 封面海报
                  </template>
                  <template v-else-if="viewingWork.dailyActive">
                    <span class="daily-dot" aria-hidden="true" /> 日活
                  </template>
                  <template v-else-if="viewingWork.anticipated && viewingActiveImage === viewingWork.poster">
                    ★ 备受期待 · 封面海报
                  </template>
                  <template v-else-if="viewingWork.anticipated">★ 备受期待</template>
                  <template v-else>封面海报</template>
                </span>

                <span v-if="viewingImages.length > 1" class="view-counter-badge">
                  {{ viewingImageIndex + 1 }} / {{ viewingImages.length }}
                </span>

                <template v-if="viewingImages.length > 1">
                  <button
                    type="button"
                    class="view-nav-btn view-nav-prev"
                    aria-label="上一张图片"
                    @click="stepViewingImage(-1)"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    class="view-nav-btn view-nav-next"
                    aria-label="下一张图片"
                    @click="stepViewingImage(1)"
                  >
                    ›
                  </button>
                </template>
              </template>

              <div
                v-else
                class="view-stage-placeholder"
                :style="getPlaceholderStyle(viewingWork.title)"
              >
                <span class="placeholder-glyph" aria-hidden="true">
                  {{ getInitialGlyph(viewingWork.title) }}
                </span>
                <span class="placeholder-hint">暂未添加海报或图片</span>
              </div>
            </div>

            <!-- 多图缩略图条（仅多于 1 张图时显示） -->
            <div v-if="viewingImages.length > 1" class="view-thumb-strip">
              <div class="view-thumb-list">
                <button
                  v-for="(imgUrl, idx) in viewingImages"
                  :key="imgUrl"
                  type="button"
                  class="view-thumb-btn"
                  :class="{ active: idx === viewingImageIndex }"
                  :aria-label="`查看第 ${idx + 1} 张图片`"
                  :aria-pressed="idx === viewingImageIndex"
                  @click="selectViewingImage(idx)"
                >
                  <img
                    :src="resolvePosterSrc(imgUrl)"
                    :alt="`${viewingWork.title} 缩略图 ${idx + 1}`"
                    class="view-thumb-img"
                    loading="lazy"
                    decoding="async"
                  />
                  <span v-if="imgUrl === viewingWork.poster" class="view-thumb-cover-tag">封面</span>
                </button>
              </div>
              <span class="view-thumb-count">共 {{ viewingImages.length }} 张图片</span>
            </div>
          </div>

          <!-- 下半部：名称、收录日期、所属分类、个人简评 -->
          <div class="view-info-section">
            <div class="view-title-row">
              <h2 id="ovo-view-dialog-title" class="view-work-title">{{ viewingWork.title }}</h2>
              <div class="view-title-meta">
                <button
                  v-if="!viewingWork.dailyActive && !viewingWork.anticipated"
                  type="button"
                  class="view-quick-daily-btn"
                  :disabled="togglingDailyWork"
                  @click="toggleViewingDailyActive(true)"
                >
                  <span class="daily-dot" aria-hidden="true" />
                  <span>{{ togglingDailyWork ? '处理中…' : '加入日活' }}</span>
                </button>
                <span
                  class="view-date"
                  :title="`创建于 ${viewingWork.createdAt}${viewingWork.updatedAt !== viewingWork.createdAt ? ` · 更新于 ${viewingWork.updatedAt}` : ''}`"
                >
                  收录于 {{ formatShortDate(viewingWork.createdAt) }}
                </span>
              </div>
            </div>

            <!-- 日活区专属状态栏 + 一键移出日活 -->
            <div v-if="viewingWork.dailyActive" class="view-daily-bar">
              <div class="view-daily-meta">
                <span class="view-daily-pill">
                  <span class="daily-dot" aria-hidden="true" />
                  <span>{{ viewingWork.dailyFreq ? ovoDailyFreqLabels[viewingWork.dailyFreq] : '日活区' }}</span>
                </span>
                <span v-if="viewingWork.dailyStatus" class="view-daily-status-text">
                  {{ viewingWork.dailyStatus }}
                </span>
              </div>
              <button
                type="button"
                class="view-daily-leave-btn"
                :disabled="togglingDailyWork"
                @click="toggleViewingDailyActive(false)"
              >
                {{ togglingDailyWork ? '处理中…' : '移出日活' }}
              </button>
            </div>

            <!-- 备受期待专属状态栏 + 一键移入正式收藏 -->
            <div v-if="viewingWork.anticipated" class="view-anticipated-bar">
              <div class="view-anticipated-meta">
                <span class="view-hype-pill">
                  ★ {{ viewingWork.hypeLevel ? ovoHypeLabels[viewingWork.hypeLevel] : '备受期待' }}
                </span>
                <span v-if="viewingWork.expectedRelease" class="view-expected-text">
                  预计：{{ viewingWork.expectedRelease }}
                </span>
                <button
                  v-if="viewingPrequelWork"
                  type="button"
                  class="view-prequel-link"
                  @click="jumpToWorkInView(viewingPrequelWork)"
                >
                  续作自：{{ viewingPrequelWork.title }} ↗
                </button>
                <span v-else-if="viewingWork.prequelTitle" class="view-prequel-text">
                  续作自：{{ viewingWork.prequelTitle }}
                </span>
              </div>
              <button
                type="button"
                class="view-graduate-btn"
                :disabled="graduatingWork"
                @click="graduateViewingWork"
              >
                {{ graduatingWork ? '处理中…' : '✓ 已出・移入收藏' }}
              </button>
            </div>

            <div
              v-if="!viewingWork.anticipated && (viewingPrequelWork || viewingWork.prequelTitle)"
              class="view-prequel-line"
            >
              <span class="view-meta-label">前作</span>
              <button
                v-if="viewingPrequelWork"
                type="button"
                class="view-prequel-link"
                @click="jumpToWorkInView(viewingPrequelWork)"
              >
                {{ viewingPrequelWork.title }} ↗
              </button>
              <span v-else class="view-prequel-text">{{ viewingWork.prequelTitle }}</span>
            </div>

            <div class="view-tags-row">
              <span class="view-meta-label">分类</span>
              <div v-if="viewingResolvedTags.length > 0" class="view-tag-groups">
                <div
                  v-for="group in viewingResolvedTags"
                  :key="group.categoryId"
                  class="view-tag-group"
                >
                  <span class="view-tag-major">{{ group.categoryName }}</span>
                  <template v-for="(sub, idx) in group.subcategories" :key="sub.id">
                    <span v-if="idx > 0" class="view-tag-sep" aria-hidden="true">┆</span>
                    <span class="view-tag-sub">{{ sub.name }}</span>
                  </template>
                </div>
              </div>
              <span v-else class="view-tag-uncat">未分类</span>
            </div>

            <div class="view-note-block">
              <span class="view-meta-label">个人简评</span>
              <p v-if="viewingWork.note" class="view-note-text">{{ viewingWork.note }}</p>
              <p v-else class="view-note-empty">暂无简评，可点击右侧「编辑」补充记录。</p>
            </div>

            <!-- 关联的后续作品快捷跳转 -->
            <div v-if="viewingLinkedSequels.length > 0" class="view-sequels-block">
              <span class="view-meta-label">关联后续作品</span>
              <div class="view-sequel-list">
                <button
                  v-for="sequel in viewingLinkedSequels"
                  :key="sequel.id"
                  type="button"
                  class="view-sequel-item"
                  :class="{
                    'is-anticipated': sequel.anticipated,
                    'is-daily': sequel.dailyActive
                  }"
                  @click="jumpToWorkInView(sequel)"
                >
                  <span class="view-sequel-title">
                    <span v-if="sequel.dailyActive" class="daily-dot daily-dot-inline" aria-hidden="true" />
                    <template v-else-if="sequel.anticipated">★ </template>{{ sequel.title }}
                  </span>
                  <span class="view-sequel-meta">
                    {{
                      sequel.dailyActive
                        ? (sequel.dailyStatus || '日活中')
                        : sequel.anticipated
                          ? (sequel.expectedRelease || '备受期待')
                          : '已收录'
                    }} →
                  </span>
                </button>
              </div>
            </div>
          </div>
        </article>

        <!-- 右侧外挂操作栏：编辑 + 关闭（保持方案 A 原位置） -->
        <aside class="view-side-rail" aria-label="作品操作">
          <button
            type="button"
            class="side-rail-btn side-rail-edit"
            aria-label="编辑作品与标签"
            autofocus
            @click="openEditFromView"
          >
            <span class="side-rail-icon" aria-hidden="true">✎</span>
            <span>编辑</span>
          </button>
          <button
            type="button"
            class="side-rail-btn side-rail-close"
            aria-label="关闭作品详情"
            @click="closeViewModal"
          >
            <span class="side-rail-icon" aria-hidden="true">×</span>
            <span>关闭</span>
          </button>
        </aside>
      </div>
    </dialog>

    <!-- 弹窗 1：新增 / 编辑作品与增删改标签 -->
    <dialog
      ref="workDialogRef"
      class="ovo-dialog ovo-work-dialog"
      closedby="any"
      aria-labelledby="ovo-work-dialog-title"
      @close="onWorkDialogClose"
      @paste="onWorkDialogPaste"
    >
      <div class="dialog-shell">
        <header class="dialog-header">
          <h2 id="ovo-work-dialog-title" class="dialog-title">
            {{ editingWorkId ? '编辑作品与标签' : '添加新作品' }}
          </h2>
          <button
            type="button"
            class="dialog-close-btn"
            aria-label="关闭弹窗"
            @click="closeWorkModal"
          >
            ×
          </button>
        </header>

        <form class="dialog-body" @submit.prevent="submitWorkForm">
          <div class="work-form-top">
            <!-- 左侧当前封面海报预览与多图上传区 -->
            <div class="poster-editor-col">
              <div
                class="poster-preview-box"
                :class="{ 'is-dragover': dragOverPoster }"
                @dragover.prevent="dragOverPoster = true"
                @dragleave.prevent="dragOverPoster = false"
                @drop.prevent="onPosterDrop"
              >
                <img
                  v-if="formPoster"
                  :src="resolvePosterSrc(formPoster)"
                  :alt="formTitle ? `${formTitle} 封面海报预览` : '封面海报预览'"
                  class="poster-preview-img"
                />
                <div v-else class="poster-preview-empty">
                  <span class="preview-empty-icon" aria-hidden="true">🖼</span>
                  <span>拖拽 / 粘贴图片</span>
                  <span class="preview-empty-sub">支持添加多张图片</span>
                </div>
                <span v-if="formPoster" class="cover-preview-badge">封面海报</span>
                <div v-if="uploadingPoster" class="poster-uploading-mask">上传中…</div>
              </div>

              <input
                ref="posterFileInputRef"
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                class="sr-only-input"
                @change="onPosterFileChange"
              />

              <div class="poster-upload-actions">
                <button
                  type="button"
                  class="btn-secondary btn-sm"
                  :disabled="uploadingPoster"
                  @click="triggerPosterPick"
                >
                  {{ uploadingPoster ? '处理中…' : '+ 上传图片' }}
                </button>
              </div>
            </div>

            <!-- 右侧名称、添加图片链接、备注 -->
            <div class="work-fields-col">
              <div class="form-field">
                <label for="ovo-work-title" class="form-label">
                  作品名称 <span class="required-star" aria-hidden="true">*</span>
                </label>
                <input
                  id="ovo-work-title"
                  ref="workTitleInputRef"
                  v-model="formTitle"
                  type="text"
                  class="form-input"
                  placeholder="例如：进击的巨人、星际穿越、塞尔达传说…"
                  required
                  autofocus
                />
              </div>

              <div class="form-field">
                <label for="ovo-work-image-url" class="form-label">通过链接添加图片（可选）</label>
                <div class="image-url-add-row">
                  <input
                    id="ovo-work-image-url"
                    v-model="formImageUrlDraft"
                    type="text"
                    class="form-input"
                    placeholder="粘贴 https:// 图片链接，或直接 Ctrl+V 粘贴截图"
                    @keydown.enter.prevent="addImageFromUrlDraft"
                  />
                  <button
                    type="button"
                    class="btn-secondary btn-sm"
                    :disabled="!formImageUrlDraft.trim()"
                    @click="addImageFromUrlDraft"
                  >
                    + 添加图片
                  </button>
                </div>
              </div>

              <div class="form-field">
                <label for="ovo-work-note" class="form-label">个人简评 / 备注（可选）</label>
                <textarea
                  id="ovo-work-note"
                  v-model="formNote"
                  rows="3"
                  class="form-textarea"
                  placeholder="写下你的评价、观看进度或收藏理由…"
                />
              </div>
            </div>
          </div>

          <!-- 作品多图管理与封面海报选择区 -->
          <div class="work-images-section">
            <div class="work-images-head">
              <div class="work-images-title-wrap">
                <span class="form-label">作品图片集</span>
                <span class="tag-state-pill state-uncat">共 {{ formImages.length }} 张</span>
              </div>
              <span class="work-images-hint">可添加多张图片，并任选一张作为封面海报</span>
            </div>

            <div class="work-images-grid">
              <div
                v-for="(imgUrl, idx) in formImages"
                :key="imgUrl"
                class="work-image-thumb"
                :class="{ 'is-cover': formPoster === imgUrl }"
              >
                <img
                  :src="resolvePosterSrc(imgUrl)"
                  :alt="`作品图片 ${idx + 1}`"
                  class="thumb-img"
                />

                <span v-if="formPoster === imgUrl" class="thumb-cover-pill">当前封面</span>

                <button
                  type="button"
                  class="thumb-remove-btn"
                  :aria-label="`移除第 ${idx + 1} 张图片`"
                  @click="removeFormImage(imgUrl)"
                >
                  ×
                </button>

                <button
                  v-if="formPoster !== imgUrl"
                  type="button"
                  class="thumb-set-cover-btn"
                  :aria-label="`将第 ${idx + 1} 张图片设为封面海报`"
                  @click="setFormCover(imgUrl)"
                >
                  设为封面
                </button>
              </div>

              <button
                type="button"
                class="work-image-add-tile"
                :disabled="uploadingPoster"
                @click="triggerPosterPick"
              >
                <span class="add-tile-plus" aria-hidden="true">+</span>
                <span>{{ uploadingPoster ? '上传中…' : '添加图片' }}</span>
              </button>
            </div>
          </div>

          <!-- 作品状态配置：普通收藏 / 日活区 / 备受期待（三选一互斥） -->
          <div
            class="work-status-section"
            :class="{
              'is-daily': formStatus === 'daily',
              'is-anticipated': formStatus === 'anticipated'
            }"
          >
            <div class="work-status-head">
              <span class="form-label">参与状态</span>
              <span class="work-status-hint">
                <template v-if="formStatus === 'daily'">当前常玩、追更或持续关注的作品</template>
                <template v-else-if="formStatus === 'anticipated'">尚未上映或发售的续作、新作</template>
                <template v-else>常规归档收藏，可随时一键切换进出日活区</template>
              </span>
            </div>

            <div class="status-segment-row" role="group" aria-label="选择作品状态">
              <button
                type="button"
                class="status-segment-btn"
                :class="{ active: formStatus === 'normal' }"
                :aria-pressed="formStatus === 'normal'"
                @click="formStatus = 'normal'"
              >
                普通收藏
              </button>
              <button
                type="button"
                class="status-segment-btn status-segment-daily"
                :class="{ active: formStatus === 'daily' }"
                :aria-pressed="formStatus === 'daily'"
                @click="formStatus = 'daily'"
              >
                <span class="daily-dot" aria-hidden="true" />
                <span>日活区</span>
              </button>
              <button
                type="button"
                class="status-segment-btn status-segment-anticipated"
                :class="{ active: formStatus === 'anticipated' }"
                :aria-pressed="formStatus === 'anticipated'"
                @click="formStatus = 'anticipated'"
              >
                <span>★ 备受期待</span>
              </button>
            </div>

            <div v-if="formStatus === 'daily'" class="daily-fields-grid">
              <div class="form-field">
                <span class="form-label">参与频率（可选）</span>
                <div class="daily-freq-row" role="group" aria-label="选择日活参与频率">
                  <button
                    v-for="freq in (['daily', 'weekly', 'often'] as const)"
                    :key="freq"
                    type="button"
                    class="daily-option-btn"
                    :class="{ active: formDailyFreq === freq }"
                    :aria-pressed="formDailyFreq === freq"
                    @click="formDailyFreq = formDailyFreq === freq ? '' : freq"
                  >
                    {{ ovoDailyFreqLabels[freq] }}
                  </button>
                </div>
              </div>

              <div class="form-field">
                <label for="ovo-work-daily-status" class="form-label">当前近况（可选）</label>
                <input
                  id="ovo-work-daily-status"
                  v-model="formDailyStatus"
                  type="text"
                  class="form-input form-input-sm"
                  placeholder="例如：每日清体力、追更第6季、开黑常驻"
                  maxlength="24"
                />
              </div>
            </div>

            <div v-if="formStatus === 'anticipated'" class="anticipated-fields-grid">
              <div class="form-field">
                <label for="ovo-work-expected" class="form-label">预计上线 / 发售（可选）</label>
                <input
                  id="ovo-work-expected"
                  v-model="formExpectedRelease"
                  type="text"
                  class="form-input form-input-sm"
                  placeholder="例如：2027-01、2027 春节、待定"
                  maxlength="32"
                />
              </div>

              <div class="form-field">
                <span class="form-label">期待程度（可选）</span>
                <div class="hype-pill-row" role="group" aria-label="选择期待程度">
                  <button
                    v-for="level in (['must', 'high', 'watch'] as const)"
                    :key="level"
                    type="button"
                    class="hype-option-btn"
                    :class="{ active: formHypeLevel === level }"
                    :aria-pressed="formHypeLevel === level"
                    @click="formHypeLevel = formHypeLevel === level ? '' : level"
                  >
                    {{ ovoHypeLabels[level] }}
                  </button>
                </div>
              </div>
            </div>

            <div class="form-field anticipated-field-full">
              <label for="ovo-work-prequel" class="form-label">关联前作（可选，支持已发售续作与待上映新作）</label>
              <input
                id="ovo-work-prequel"
                v-model="formPrequelInput"
                type="text"
                list="ovo-prequel-datalist"
                class="form-input form-input-sm"
                placeholder="可从已有作品中选择，或直接手填前作名称（如：葬送的芙莉莲）"
                maxlength="60"
              />
              <datalist id="ovo-prequel-datalist">
                <option v-for="cand in prequelCandidates" :key="cand.id" :value="cand.title" />
              </datalist>
            </div>
          </div>

          <!-- 分类标签选择器（支持给未分类/已分类作品增删改大类与小类） -->
          <div class="tag-picker-section">
            <div class="tag-picker-head">
              <div class="tag-picker-title-wrap">
                <span class="form-label">分类标签（大类 / 小类）</span>
                <span
                  class="tag-state-pill"
                  :class="formTags.length === 0 ? 'state-uncat' : 'state-tagged'"
                >
                  {{ formTags.length === 0 ? '当前：未分类' : `已选 ${formTags.length} 个大类` }}
                </span>
              </div>

              <div class="tag-picker-head-actions">
                <button
                  type="button"
                  class="ghost-btn"
                  @click="quickNewMajorOpen = !quickNewMajorOpen"
                >
                  {{ quickNewMajorOpen ? '取消新增' : '+ 新增大类' }}
                </button>
                <button
                  v-if="formTags.length > 0"
                  type="button"
                  class="ghost-btn"
                  @click="clearFormTags"
                >
                  设为未分类
                </button>
              </div>
            </div>

            <!-- 快速新增大类输入框 -->
            <div v-if="quickNewMajorOpen" class="quick-create-row">
              <input
                v-model="quickNewMajorName"
                type="text"
                class="form-input form-input-sm"
                placeholder="输入新大类名称（如：影视作品、漫画）"
                maxlength="24"
                @keydown.enter.prevent="quickCreateMajorInWorkModal"
              />
              <button
                type="button"
                class="btn-primary btn-sm"
                :disabled="catBusy"
                @click="quickCreateMajorInWorkModal"
              >
                创建并选中
              </button>
            </div>

            <!-- 大类选择矩形框 -->
            <div class="picker-major-grid">
              <button
                v-for="cat in categories"
                :key="cat.id"
                type="button"
                class="tag-rect tag-major picker-major-btn"
                :class="{ active: formHasMajor(cat.id) }"
                :aria-pressed="formHasMajor(cat.id)"
                @click="toggleFormMajor(cat.id)"
              >
                <span class="tag-check" aria-hidden="true">{{ formHasMajor(cat.id) ? '✓' : '+' }}</span>
                <span class="tag-label">{{ cat.name }}</span>
              </button>
            </div>

            <!-- 已选大类对应的小类选择区 -->
            <div v-if="formSelectedCategories.length > 0" class="picker-sub-groups">
              <div
                v-for="cat in formSelectedCategories"
                :key="cat.id"
                class="picker-sub-group"
              >
                <div class="picker-sub-group-title">{{ cat.name }} · 小类</div>
                <div class="picker-sub-row">
                  <button
                    v-for="sub in cat.subcategories"
                    :key="sub.id"
                    type="button"
                    class="tag-rect tag-sub"
                    :class="{ active: formHasSub(cat.id, sub.id) }"
                    :aria-pressed="formHasSub(cat.id, sub.id)"
                    @click="toggleFormSub(cat.id, sub.id)"
                  >
                    <span class="tag-label">{{ sub.name }}</span>
                  </button>

                  <div class="inline-add-sub">
                    <input
                      v-model="quickSubDrafts[cat.id]"
                      type="text"
                      class="inline-sub-input"
                      placeholder="+ 新增小类"
                      maxlength="24"
                      @keydown.enter.prevent="quickCreateSubInWorkModal(cat.id)"
                    />
                    <button
                      v-if="(quickSubDrafts[cat.id] ?? '').trim()"
                      type="button"
                      class="ghost-btn"
                      :disabled="catBusy"
                      @click="quickCreateSubInWorkModal(cat.id)"
                    >
                      添加
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <p v-else class="picker-hint">
              不选择任何大类时，作品将自动归入「未分类」，之后可随时点击卡片修改标签。
            </p>
          </div>

          <p v-if="formError" class="ovo-alert" role="alert">{{ formError }}</p>

          <footer class="dialog-footer">
            <div class="dialog-footer-left">
              <template v-if="editingWorkId">
                <div v-if="confirmDeleteWork" class="confirm-inline">
                  <button
                    type="button"
                    class="btn-danger-solid btn-sm"
                    :disabled="deletingWork"
                    @click="deleteCurrentWork"
                  >
                    {{ deletingWork ? '删除中…' : '确认删除' }}
                  </button>
                  <button
                    type="button"
                    class="btn-secondary btn-sm"
                    :disabled="deletingWork"
                    @click="confirmDeleteWork = false"
                  >
                    取消
                  </button>
                </div>
                <button
                  v-else
                  type="button"
                  class="btn-danger-outline btn-sm"
                  @click="confirmDeleteWork = true"
                >
                  删除作品
                </button>
              </template>
            </div>

            <div class="dialog-footer-right">
              <button
                type="button"
                class="btn-secondary"
                :disabled="savingWork"
                @click="closeWorkModal"
              >
                取消
              </button>
              <button
                type="submit"
                class="btn-primary"
                :disabled="savingWork || uploadingPoster"
              >
                {{ savingWork ? '保存中…' : editingWorkId ? '保存修改' : '添加作品' }}
              </button>
            </div>
          </footer>
        </form>
      </div>
    </dialog>

    <!-- 弹窗 2：大类 / 小类增删改查管理 -->
    <dialog
      ref="categoryDialogRef"
      class="ovo-dialog ovo-category-dialog"
      closedby="any"
      aria-labelledby="ovo-cat-dialog-title"
      @close="onCategoryDialogClose"
    >
      <div class="dialog-shell">
        <header class="dialog-header">
          <h2 id="ovo-cat-dialog-title" class="dialog-title">管理分类标签</h2>
          <button
            type="button"
            class="dialog-close-btn"
            aria-label="关闭分类管理"
            @click="closeCategoryModal"
          >
            ×
          </button>
        </header>

        <div class="dialog-body">
          <!-- 新增大类表单 -->
          <form class="cat-add-major-form" @submit.prevent="handleAddMajorFromModal">
            <label for="ovo-new-major-name" class="visually-hidden">新增大类名称</label>
            <input
              id="ovo-new-major-name"
              ref="newMajorInputRef"
              v-model="newMajorName"
              type="text"
              class="form-input"
              placeholder="输入新大类名称，例如：影视作品、漫画、轻小说…"
              maxlength="24"
              :disabled="catBusy"
            />
            <button type="submit" class="btn-primary" :disabled="catBusy">
              添加大类
            </button>
          </form>

          <!-- 查找分类 -->
          <div class="cat-search-row">
            <label for="ovo-cat-search" class="visually-hidden">搜索大类或小类</label>
            <input
              id="ovo-cat-search"
              v-model="catSearchQuery"
              type="search"
              class="form-input form-input-sm"
              placeholder="查找大类或小类名称…"
            />
          </div>

          <p v-if="catModalError" class="ovo-alert" role="alert">{{ catModalError }}</p>

          <!-- 分类列表 -->
          <ul v-if="filteredManageCategories.length" class="cat-manage-list" role="list">
            <li
              v-for="cat in filteredManageCategories"
              :key="cat.id"
              class="cat-manage-card"
            >
              <div class="cat-manage-major-row">
                <template v-if="renamingMajorId === cat.id">
                  <input
                    v-model="renameMajorDraft"
                    type="text"
                    class="form-input form-input-sm rename-input"
                    maxlength="24"
                    aria-label="修改大类名称"
                    @keydown.enter.prevent="saveRenameMajor(cat)"
                    @keydown.esc.stop="renamingMajorId = null"
                  />
                  <div class="cat-row-actions">
                    <button
                      type="button"
                      class="btn-primary btn-sm"
                      :disabled="catBusy"
                      @click="saveRenameMajor(cat)"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      class="btn-secondary btn-sm"
                      @click="renamingMajorId = null"
                    >
                      取消
                    </button>
                  </div>
                </template>

                <template v-else>
                  <div class="cat-major-title-wrap">
                    <span class="cat-major-rect">{{ cat.name }}</span>
                    <span class="cat-work-count">{{ getTotalMajorCount(cat.id) }} 部作品</span>
                  </div>

                  <div class="cat-row-actions">
                    <button
                      type="button"
                      class="ghost-btn"
                      :disabled="catBusy"
                      @click="startRenameMajor(cat)"
                    >
                      重命名
                    </button>

                    <template v-if="confirmDeleteMajorId === cat.id">
                      <button
                        type="button"
                        class="btn-danger-solid btn-sm"
                        :disabled="catBusy"
                        @click="confirmDeleteMajor(cat)"
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        class="ghost-btn"
                        @click="confirmDeleteMajorId = null"
                      >
                        取消
                      </button>
                    </template>
                    <button
                      v-else
                      type="button"
                      class="btn-danger-outline btn-sm"
                      :disabled="catBusy"
                      @click="confirmDeleteMajorId = cat.id"
                    >
                      删除
                    </button>
                  </div>
                </template>
              </div>

              <p v-if="confirmDeleteMajorId === cat.id" class="delete-impact-note">
                删除「{{ cat.name }}」将同时移除其下所有小类。
                <template v-if="getFallbackUncatCountForMajor(cat.id) > 0">
                  仅属于该大类的 {{ getFallbackUncatCountForMajor(cat.id) }} 部作品将自动归入「未分类」。
                </template>
              </p>

              <!-- 该大类下的小类管理 -->
              <div class="cat-manage-subs">
                <div v-if="cat.subcategories.length" class="manage-sub-list">
                  <div
                    v-for="(sub, idx) in cat.subcategories"
                    :key="sub.id"
                    class="manage-sub-item"
                    :class="{ 'has-dashed-top': idx > 0 }"
                  >
                    <template v-if="renamingSubKey === subKey(cat.id, sub.id)">
                      <input
                        v-model="renameSubDraft"
                        type="text"
                        class="form-input form-input-sm rename-input"
                        maxlength="24"
                        aria-label="修改小类名称"
                        @keydown.enter.prevent="saveRenameSub(cat.id, sub)"
                        @keydown.esc.stop="renamingSubKey = null"
                      />
                      <div class="cat-row-actions">
                        <button
                          type="button"
                          class="btn-primary btn-sm"
                          :disabled="catBusy"
                          @click="saveRenameSub(cat.id, sub)"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          class="ghost-btn"
                          @click="renamingSubKey = null"
                        >
                          取消
                        </button>
                      </div>
                    </template>

                    <template v-else>
                      <div class="sub-item-left">
                        <span class="cat-sub-rect">{{ sub.name }}</span>
                        <span class="cat-work-count">{{ getTotalSubCount(cat.id, sub.id) }} 部</span>
                      </div>

                      <div class="cat-row-actions">
                        <button
                          type="button"
                          class="ghost-btn"
                          :disabled="catBusy"
                          @click="startRenameSub(cat.id, sub)"
                        >
                          重命名
                        </button>

                        <template v-if="confirmDeleteSubKey === subKey(cat.id, sub.id)">
                          <button
                            type="button"
                            class="btn-danger-solid btn-sm"
                            :disabled="catBusy"
                            @click="confirmDeleteSub(cat.id, sub)"
                          >
                            确认
                          </button>
                          <button
                            type="button"
                            class="ghost-btn"
                            @click="confirmDeleteSubKey = null"
                          >
                            取消
                          </button>
                        </template>
                        <button
                          v-else
                          type="button"
                          class="ghost-btn ghost-btn-danger"
                          :disabled="catBusy"
                          @click="confirmDeleteSubKey = subKey(cat.id, sub.id)"
                        >
                          删除
                        </button>
                      </div>
                    </template>
                  </div>
                </div>
                <p v-else class="manage-sub-empty">该大类下暂无小类</p>

                <form
                  class="cat-add-sub-form"
                  @submit.prevent="handleAddSubFromModal(cat.id)"
                >
                  <input
                    v-model="newSubDrafts[cat.id]"
                    type="text"
                    class="form-input form-input-sm"
                    :placeholder="`为「${cat.name}」添加小类…`"
                    maxlength="24"
                    :disabled="catBusy"
                    :aria-label="`为${cat.name}添加小类`"
                  />
                  <button type="submit" class="btn-secondary btn-sm" :disabled="catBusy">
                    + 添加小类
                  </button>
                </form>
              </div>
            </li>
          </ul>
          <p v-else class="manage-sub-empty">没有匹配到相关分类。</p>

          <!-- 系统保留：日活区、备受期待与未分类说明 -->
          <div class="uncat-system-note">
            <span class="cat-major-rect cat-daily-rect">
              <span class="daily-dot daily-dot-inline" aria-hidden="true" />日活区
            </span>
            <span class="uncat-system-desc">
              独立状态标签（当前 {{ dailyActiveCount }} 部作品）· 区分当前常玩/追更与归档作品，支持详情页一键进出日活并与大类/小类叠加筛选
            </span>
          </div>

          <div class="uncat-system-note">
            <span class="cat-major-rect cat-anticipated-rect">★ 备受期待</span>
            <span class="uncat-system-desc">
              独立状态标签（当前 {{ anticipatedCount }} 部作品）· 可与任意大类/小类叠加筛选，在编辑作品中开启或一键转入正式收藏
            </span>
          </div>

          <div class="uncat-system-note">
            <span class="cat-major-rect cat-uncat-rect">未分类</span>
            <span class="uncat-system-desc">
              系统自动归类（当前 {{ totalUncategorizedCount }} 部作品）· 点击作品卡片并点右侧「编辑」可随时增删改标签
            </span>
          </div>
        </div>

        <footer class="dialog-footer dialog-footer-end">
          <button type="button" class="btn-primary" @click="closeCategoryModal">完成</button>
        </footer>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.ovo-gallery {
  margin: 18px 0 40px;
}

/* ---------------- 顶部筛选栏 ---------------- */
.ovo-filter-panel {
  padding: 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
}

.filter-top-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.filter-primary-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.filter-actions-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

/* 矩形类别标签体系：大类大一点，小类小一点，一律矩形框 */
.tag-rect {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  cursor: pointer;
  white-space: nowrap;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease,
    box-shadow 0.15s ease;
}

.tag-major {
  min-inline-size: 92px;
  min-block-size: 38px;
  padding: 7px 14px;
  border: 1.5px solid var(--vp-c-border);
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.3;
}

.tag-major:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.tag-major.active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .tag-major.active {
  color: #161618;
}

.tag-major.has-active-sub {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.tag-uncategorized {
  border-style: dashed;
}

.tag-uncategorized.active {
  border-style: solid;
}

.tag-daily {
  border-color: rgba(5, 150, 105, 0.55);
  background: rgba(16, 185, 129, 0.07);
  color: #047857;
}

.dark .tag-daily {
  border-color: rgba(52, 211, 153, 0.45);
  background: rgba(16, 185, 129, 0.11);
  color: #34d399;
}

.tag-daily:hover {
  border-color: #059669;
  background: rgba(16, 185, 129, 0.14);
  color: #065f46;
}

.dark .tag-daily:hover {
  border-color: #34d399;
  background: rgba(16, 185, 129, 0.2);
  color: #a7f3d0;
}

.tag-daily.active {
  border-color: #047857;
  background: #047857;
  color: #fff;
}

.dark .tag-daily.active {
  border-color: #10b981;
  background: #10b981;
  color: #0f172a;
}

.tag-label-with-dot {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.daily-dot {
  display: inline-block;
  flex: 0 0 auto;
  inline-size: 7px;
  block-size: 7px;
  border-radius: 50%;
  background: currentColor;
}

.daily-dot-inline {
  margin-inline-end: 5px;
  vertical-align: middle;
  color: #059669;
}

.dark .daily-dot-inline {
  color: #34d399;
}

.tag-anticipated {
  border-color: rgba(217, 119, 6, 0.55);
  background: rgba(245, 158, 11, 0.06);
  color: #b45309;
}

.dark .tag-anticipated {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(245, 158, 11, 0.1);
  color: #fbbf24;
}

.tag-anticipated:hover {
  border-color: #d97706;
  background: rgba(245, 158, 11, 0.14);
  color: #92400e;
}

.dark .tag-anticipated:hover {
  border-color: #fbbf24;
  background: rgba(245, 158, 11, 0.18);
  color: #fde68a;
}

.tag-anticipated.active {
  border-color: #d97706;
  background: #d97706;
  color: #fff;
}

.dark .tag-anticipated.active {
  border-color: #f59e0b;
  background: #f59e0b;
  color: #161618;
}

.tag-sub {
  inline-size: auto;
  min-block-size: 28px;
  padding: 4px 10px;
  border: 1px solid var(--vp-c-border);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--vp-c-text-2);
}

.tag-sub:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.tag-sub.active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}

.tag-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.tag-count {
  font-size: 11.5px;
  font-weight: 500;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
}

.tag-major.active .tag-count {
  opacity: 0.9;
}

/* 展开 / 收起按钮（矩形边框，与分类标签区分） */
.expand-rect-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-block-size: 38px;
  padding: 7px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}

.expand-rect-btn:hover,
.expand-rect-btn.is-open {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.expand-rect-btn.is-open {
  background: var(--vp-c-brand-soft);
}

.chevron-icon {
  transition: transform 0.18s ease;
}

.expand-rect-btn.is-open .chevron-icon {
  transform: rotate(180deg);
}

.active-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-block-size: 30px;
  padding: 3px 10px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 4px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

/* 一级与二级展开区域 */
.filter-drawer {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--vp-c-divider);
}

.major-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
}

.expand-sub-btn {
  border-style: dashed;
}

/* 铺满整行的横向流式小类区 */
.sub-tray {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--vp-c-border);
}

.sub-group-row {
  display: flex;
  align-items: flex-start;
  gap: 10px 12px;
}

.sub-group-row.has-group-divider {
  padding-top: 10px;
  border-top: 1px dashed var(--vp-c-divider);
}

.sub-group-label {
  flex: 0 0 auto;
  min-inline-size: 54px;
  min-block-size: 28px;
  padding: 3px 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  text-align: center;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, color 0.15s ease;
}

.sub-group-label:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.sub-chip-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 0;
  flex: 1 1 auto;
  min-inline-size: 0;
}

.sub-chip-item {
  display: inline-flex;
  align-items: center;
}

.sub-v-divider {
  display: inline-block;
  block-size: 16px;
  margin-inline: 8px;
  border-inline-start: 1.5px dashed var(--vp-c-border);
}

.sub-empty-label {
  padding: 4px 6px;
  color: var(--vp-c-text-3);
  font-size: 12px;
}

/* 顶部右侧操作区 */
.mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
}

.mode-local {
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}

.dark .mode-local {
  color: #34d399;
}

.mode-browser {
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
}

.mode-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.ovo-search-input {
  inline-size: 164px;
  min-block-size: 32px;
  padding: 4px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 13px;
}

/* 元信息行 */
.ovo-meta-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 14px;
  min-block-size: 24px;
}

.ovo-count-summary {
  color: var(--vp-c-text-2);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.ovo-count-summary strong {
  color: var(--vp-c-text-1);
}

.ovo-meta-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.meta-filter-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-block-size: 28px;
  padding: 3px 10px;
  border: 1px dashed var(--vp-c-border);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.meta-filter-toggle:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.meta-filter-toggle.active {
  border-style: solid;
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.meta-toggle-count {
  font-size: 11px;
  font-weight: 500;
  opacity: 0.78;
  font-variant-numeric: tabular-nums;
}

.ovo-toast {
  padding: 2px 9px;
  border-radius: 4px;
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
  font-size: 12px;
  font-weight: 600;
}

.dark .ovo-toast {
  color: #34d399;
}

.ovo-alert {
  margin: 10px 0 0 !important;
  padding: 8px 11px;
  border: 1px solid rgba(239, 68, 68, 0.35);
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
  font-size: 12.5px;
}

.dark .ovo-alert {
  color: #f87171;
}

/* ---------------- 作品海报卡片网格 ---------------- */
.ovo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(164px, 1fr));
  gap: 16px;
  margin: 16px 0 32px !important;
  padding: 0 !important;
  list-style: none !important;
}

.ovo-card-item {
  margin: 0 !important;
  min-inline-size: 0;
}

.ovo-card-btn {
  display: flex;
  flex-direction: column;
  inline-size: 100%;
  block-size: 100%;
  padding: 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
  overflow: clip;
  text-align: center;
  cursor: pointer;
  transition:
    transform 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}

.ovo-card-btn:hover {
  transform: translateY(-2px);
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.08);
}

.dark .ovo-card-btn:hover {
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.34);
}

.ovo-poster-frame {
  position: relative;
  inline-size: 100%;
  aspect-ratio: 3 / 4;
  background: var(--vp-c-bg-soft);
  overflow: clip;
}

.ovo-poster-img {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  object-fit: cover;
}

.ovo-poster-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  inline-size: 100%;
  block-size: 100%;
  padding: 16px;
  color: var(--vp-c-text-2);
}

.placeholder-glyph {
  display: grid;
  place-items: center;
  inline-size: 48px;
  block-size: 48px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 22px;
  font-weight: 700;
}

.placeholder-hint {
  font-size: 12px;
  color: var(--vp-c-text-3);
}

.ovo-card-daily-badge {
  position: absolute;
  inset-block-start: 8px;
  inset-inline-start: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-inline-size: calc(100% - 16px);
  padding: 2px 7px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.8);
  backdrop-filter: blur(4px);
  color: #6ee7b7;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
  pointer-events: none;
}

.ovo-badge-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ovo-card-anticipated-badge {
  position: absolute;
  inset-block-start: 8px;
  inset-inline-start: 8px;
  max-inline-size: calc(100% - 16px);
  padding: 2px 7px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.78);
  backdrop-filter: blur(4px);
  color: #fcd34d;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
}

.ovo-card-hover-hint {
  position: absolute;
  inset-block-start: 8px;
  inset-inline-end: 8px;
  padding: 2px 7px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #f8fafc;
  font-size: 11px;
  font-weight: 600;
  opacity: 0;
  transition: opacity 0.16s ease;
  pointer-events: none;
}

.ovo-card-btn:hover .ovo-card-hover-hint,
.ovo-card-btn:focus-visible .ovo-card-hover-hint {
  opacity: 1;
}

.ovo-card-title-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 0 auto;
  min-block-size: 46px;
  padding: 9px 10px;
  border-top: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
}

.ovo-card-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  line-clamp: 2;
  overflow: clip;
  color: var(--vp-c-text-1);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.38;
  word-break: break-word;
}

.ovo-empty-box {
  margin-top: 18px;
  padding: 36px 18px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  text-align: center;
  color: var(--vp-c-text-2);
  font-size: 14px;
}

.empty-msg {
  margin: 0 0 14px !important;
}

.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}

/* ---------------- 按钮体系 ---------------- */
.btn-primary,
.btn-secondary,
.ghost-btn,
.btn-danger-outline,
.btn-danger-solid {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border-radius: 4px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 0.15s ease, border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.btn-primary {
  min-block-size: 34px;
  padding: 6px 14px;
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .btn-primary {
  color: #161618;
}

.btn-secondary {
  min-block-size: 34px;
  padding: 6px 12px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}

.btn-secondary:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.btn-sm {
  min-block-size: 30px;
  padding: 4px 10px;
  font-size: 12.5px;
}

.ghost-btn {
  min-block-size: 28px;
  padding: 3px 9px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
}

.ghost-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.ghost-btn-danger {
  border-color: rgba(239, 68, 68, 0.35);
  color: #dc2626;
}

.dark .ghost-btn-danger {
  color: #f87171;
}

.btn-danger-outline {
  min-block-size: 30px;
  padding: 4px 10px;
  border: 1px solid rgba(239, 68, 68, 0.4);
  background: transparent;
  color: #dc2626;
}

.btn-danger-outline:hover {
  border-color: #dc2626;
  background: rgba(239, 68, 68, 0.1);
}

.dark .btn-danger-outline {
  color: #f87171;
}

.btn-danger-solid {
  min-block-size: 30px;
  padding: 4px 10px;
  border: 1px solid #dc2626;
  background: #dc2626;
  color: #fff;
}

.btn-danger-solid:hover {
  background: #b91c1c;
}

.ovo-gallery button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* ---------------- 原生 <dialog> 弹窗样式 ---------------- */
.ovo-dialog {
  padding: 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  inline-size: min(680px, calc(100dvw - 28px));
  max-block-size: calc(100dvh - 36px);
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.24);
  margin: auto;
}

.ovo-category-dialog {
  inline-size: min(600px, calc(100dvw - 28px));
}

.ovo-dialog[open] {
  display: flex;
  flex-direction: column;
}

.ovo-dialog:modal {
  overscroll-behavior: contain;
}

.ovo-dialog::backdrop {
  background: rgba(15, 23, 42, 0.52);
  backdrop-filter: blur(2px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.dialog-shell {
  display: flex;
  flex-direction: column;
  max-block-size: calc(100dvh - 38px);
  min-block-size: 0;
}

.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}

.dialog-title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  font-size: 16.5px !important;
  font-weight: 700;
  line-height: 1.3 !important;
}

.dialog-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 30px;
  min-block-size: 30px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.dialog-close-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.dialog-body {
  padding: 16px 18px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.dialog-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--vp-c-divider);
}

.dialog-footer-end {
  justify-content: flex-end;
  margin-top: 0;
  padding: 12px 18px;
  background: var(--vp-c-bg-soft);
}

.dialog-footer-left,
.dialog-footer-right,
.confirm-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

/* ---------------- 作品表单内部布局 ---------------- */
.work-form-top {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}

.poster-editor-col {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.poster-preview-box {
  position: relative;
  inline-size: 100%;
  aspect-ratio: 3 / 4;
  border: 1.5px dashed var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  overflow: clip;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.poster-preview-box.is-dragover {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}

.poster-preview-img {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  object-fit: cover;
}

.poster-preview-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  inline-size: 100%;
  block-size: 100%;
  padding: 12px;
  text-align: center;
  color: var(--vp-c-text-2);
  font-size: 12.5px;
}

.preview-empty-icon {
  font-size: 24px;
}

.preview-empty-sub {
  font-size: 11.5px;
  color: var(--vp-c-text-3);
}

.poster-uploading-mask {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(15, 23, 42, 0.56);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
}

.cover-preview-badge {
  position: absolute;
  inset-block-start: 6px;
  inset-inline-start: 6px;
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--vp-c-brand-1);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  pointer-events: none;
}

.dark .cover-preview-badge {
  color: #161618;
}

.image-url-add-row {
  display: flex;
  gap: 8px;
}

.image-url-add-row > .form-input {
  flex: 1 1 auto;
  min-inline-size: 0;
}

/* 多图管理区 */
.work-images-section {
  margin-top: 14px;
  padding: 12px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
}

.work-images-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  margin-bottom: 10px;
}

.work-images-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.work-images-hint {
  color: var(--vp-c-text-3);
  font-size: 12px;
}

.work-images-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
  gap: 10px;
}

.work-image-thumb {
  position: relative;
  aspect-ratio: 3 / 4;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 6px;
  background: var(--vp-c-bg);
  overflow: clip;
}

.work-image-thumb.is-cover {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 0 0 1px var(--vp-c-brand-1);
}

.thumb-img {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  object-fit: cover;
}

.thumb-cover-pill {
  position: absolute;
  inset-block-end: 0;
  inset-inline: 0;
  padding: 2px 4px;
  background: var(--vp-c-brand-1);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
}

.dark .thumb-cover-pill {
  color: #161618;
}

.thumb-remove-btn {
  position: absolute;
  inset-block-start: 4px;
  inset-inline-end: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 24px;
  min-block-size: 24px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #fff;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.thumb-remove-btn:hover {
  background: #dc2626;
}

.thumb-set-cover-btn {
  position: absolute;
  inset-block-end: 0;
  inset-inline: 0;
  min-block-size: 24px;
  padding: 2px 4px;
  border: none;
  background: rgba(15, 23, 42, 0.76);
  color: #f8fafc;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.thumb-set-cover-btn:hover {
  background: var(--vp-c-brand-1);
}

.work-image-add-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  aspect-ratio: 3 / 4;
  padding: 6px;
  border: 1.5px dashed var(--vp-c-border);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}

.work-image-add-tile:hover {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.add-tile-plus {
  font-size: 20px;
  line-height: 1;
}

.poster-upload-actions {
  display: flex;
  gap: 6px;
}

.poster-upload-actions > .btn-secondary {
  flex: 1 1 auto;
}

.sr-only-input {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  opacity: 0;
  pointer-events: none;
}

.work-fields-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-inline-size: 0;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.form-label {
  color: var(--vp-c-text-1);
  font-size: 13px;
  font-weight: 600;
}

.required-star {
  color: #dc2626;
}

.form-input,
.form-textarea {
  inline-size: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-family: inherit;
  font-size: 13.5px;
}

.form-input-sm {
  padding: 5px 9px;
  font-size: 13px;
}

.form-textarea {
  line-height: 1.55;
  resize: vertical;
}

/* 标签选择区 */
.tag-picker-section {
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
}

.tag-picker-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.tag-picker-title-wrap,
.tag-picker-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tag-state-pill {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
}

.state-uncat {
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
}

.state-tagged {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.quick-create-row {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}

.picker-major-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.picker-major-btn {
  min-inline-size: auto;
  min-block-size: 34px;
  padding: 5px 12px;
  font-size: 13.5px;
}

.tag-check {
  font-size: 12px;
  font-weight: 700;
}

.picker-sub-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--vp-c-divider);
}

.picker-sub-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.picker-sub-group-title {
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
}

.picker-sub-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.picker-sub-row > .tag-sub {
  inline-size: auto;
}

.inline-add-sub {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.inline-sub-input {
  inline-size: 108px;
  min-block-size: 28px;
  padding: 3px 8px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12px;
}

.picker-hint {
  margin: 10px 0 0 !important;
  color: var(--vp-c-text-3);
  font-size: 12px;
}

/* ---------------- 分类管理弹窗 ---------------- */
.cat-add-major-form {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}

.cat-search-row {
  margin-bottom: 12px;
}

.cat-manage-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0 !important;
  padding: 0 !important;
  list-style: none !important;
}

.cat-manage-card {
  margin: 0 !important;
  padding: 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
}

.cat-manage-major-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cat-major-title-wrap,
.sub-item-left,
.cat-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.cat-major-rect {
  display: inline-block;
  padding: 4px 12px;
  border: 1.5px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 14px;
  font-weight: 600;
}

.cat-sub-rect {
  display: inline-block;
  padding: 2px 9px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12.5px;
  font-weight: 500;
}

.cat-uncat-rect {
  border-style: dashed;
  font-size: 13px;
}

.cat-daily-rect {
  border-color: rgba(5, 150, 105, 0.55);
  color: #047857;
  font-size: 13px;
}

.dark .cat-daily-rect {
  border-color: rgba(52, 211, 153, 0.45);
  color: #34d399;
}

.cat-anticipated-rect {
  border-color: rgba(217, 119, 6, 0.55);
  color: #b45309;
  font-size: 13px;
}

.dark .cat-anticipated-rect {
  border-color: rgba(251, 191, 36, 0.45);
  color: #fbbf24;
}

/* 作品表单：三态参与状态配置区（普通收藏 / 日活区 / 备受期待） */
.work-status-section {
  margin-top: 14px;
  padding: 12px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.work-status-section.is-daily {
  border-color: rgba(5, 150, 105, 0.48);
  background: rgba(16, 185, 129, 0.06);
}

.dark .work-status-section.is-daily {
  border-color: rgba(52, 211, 153, 0.4);
  background: rgba(16, 185, 129, 0.09);
}

.work-status-section.is-anticipated {
  border-color: rgba(217, 119, 6, 0.5);
  background: rgba(245, 158, 11, 0.06);
}

.dark .work-status-section.is-anticipated {
  border-color: rgba(251, 191, 36, 0.4);
  background: rgba(245, 158, 11, 0.09);
}

.work-status-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 10px;
  margin-bottom: 10px;
}

.work-status-hint {
  color: var(--vp-c-text-3);
  font-size: 12px;
}

.status-segment-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.status-segment-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-block-size: 34px;
  padding: 5px 10px;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 5px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.status-segment-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.status-segment-btn.active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .status-segment-btn.active {
  color: #161618;
}

.status-segment-daily:hover {
  border-color: #059669;
  color: #047857;
}

.dark .status-segment-daily:hover {
  border-color: #34d399;
  color: #34d399;
}

.status-segment-daily.active {
  border-color: #047857;
  background: #047857;
  color: #fff;
}

.dark .status-segment-daily.active {
  border-color: #10b981;
  background: #10b981;
  color: #0f172a;
}

.status-segment-anticipated:hover {
  border-color: #d97706;
  color: #b45309;
}

.dark .status-segment-anticipated:hover {
  border-color: #fbbf24;
  color: #fbbf24;
}

.status-segment-anticipated.active {
  border-color: #d97706;
  background: #d97706;
  color: #fff;
}

.dark .status-segment-anticipated.active {
  border-color: #f59e0b;
  background: #f59e0b;
  color: #161618;
}

.daily-fields-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--vp-c-border);
}

.daily-freq-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.daily-option-btn {
  min-block-size: 30px;
  padding: 4px 10px;
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.daily-option-btn:hover {
  border-color: #059669;
  color: #047857;
}

.dark .daily-option-btn:hover {
  border-color: #34d399;
  color: #34d399;
}

.daily-option-btn.active {
  border-color: #047857;
  background: #047857;
  color: #fff;
}

.dark .daily-option-btn.active {
  border-color: #10b981;
  background: #10b981;
  color: #0f172a;
}

.anticipated-fields-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--vp-c-border);
}

.anticipated-field-full {
  grid-column: 1 / -1;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--vp-c-divider);
}

.hype-pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.hype-option-btn {
  min-block-size: 30px;
  padding: 4px 10px;
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.hype-option-btn:hover {
  border-color: #d97706;
  color: #b45309;
}

.dark .hype-option-btn:hover {
  border-color: #fbbf24;
  color: #fbbf24;
}

.hype-option-btn.active {
  border-color: #d97706;
  background: #d97706;
  color: #fff;
}

.dark .hype-option-btn.active {
  border-color: #f59e0b;
  background: #f59e0b;
  color: #161618;
}

.cat-work-count {
  color: var(--vp-c-text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.rename-input {
  flex: 1 1 180px;
  min-inline-size: 0;
}

.delete-impact-note {
  margin: 8px 0 0 !important;
  padding: 6px 9px;
  border-radius: 4px;
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
  font-size: 12px;
}

.dark .delete-impact-note {
  color: #f87171;
}

.cat-manage-subs {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--vp-c-divider);
}

.manage-sub-list {
  display: flex;
  flex-direction: column;
  margin-bottom: 10px;
}

.manage-sub-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 2px;
}

.manage-sub-item.has-dashed-top {
  border-top: 1px dashed var(--vp-c-divider);
}

.manage-sub-empty {
  margin: 0 0 8px !important;
  color: var(--vp-c-text-3);
  font-size: 12.5px;
}

.cat-add-sub-form {
  display: flex;
  gap: 8px;
}

.uncat-system-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
  padding: 10px 12px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
}

.uncat-system-desc {
  color: var(--vp-c-text-2);
  font-size: 12.5px;
}

/* ---------------- 弹窗 0：作品呈现界面（改良版方案 A） ---------------- */
.ovo-view-dialog {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--vp-c-text-1);
  max-inline-size: calc(100dvw - 24px);
  max-block-size: calc(100dvh - 28px);
  overflow: visible;
  margin: auto;
}

.ovo-view-dialog[open] {
  display: flex;
  align-items: center;
  justify-content: center;
}

.ovo-view-dialog:modal {
  overscroll-behavior: contain;
}

.ovo-view-dialog::backdrop {
  background: rgba(15, 23, 42, 0.52);
  backdrop-filter: blur(2px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.view-layout-shell {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-inline-size: 100%;
  max-block-size: calc(100dvh - 32px);
}

.view-card {
  display: flex;
  flex-direction: column;
  inline-size: min(460px, calc(100dvw - 96px));
  max-block-size: calc(100dvh - 34px);
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.view-media-section {
  flex: 0 0 auto;
  background: var(--vp-c-bg-soft);
}

.view-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  inline-size: 100%;
  block-size: min(48dvh, 380px);
  background: radial-gradient(circle at center, #202436 0%, #11131d 100%);
  overflow: clip;
}

.view-stage.view-stage-empty {
  block-size: 220px;
  background: var(--vp-c-bg-soft);
}

.view-hero-img {
  display: block;
  max-inline-size: 100%;
  max-block-size: 100%;
  inline-size: auto;
  block-size: auto;
  object-fit: contain;
}

.view-stage-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  inline-size: 100%;
  block-size: 100%;
}

.view-cover-badge,
.view-counter-badge {
  position: absolute;
  inset-block-start: 10px;
  padding: 2px 8px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.68);
  backdrop-filter: blur(4px);
  color: #f8fafc;
  font-size: 11.5px;
  font-weight: 600;
  pointer-events: none;
}

.view-cover-badge {
  inset-inline-start: 10px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.view-cover-badge.is-daily {
  color: #6ee7b7;
}

.view-cover-badge.is-anticipated {
  color: #fcd34d;
}

.view-counter-badge {
  inset-inline-end: 10px;
  font-variant-numeric: tabular-nums;
}

.view-nav-btn {
  position: absolute;
  inset-block-start: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: 32px;
  block-size: 36px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.52);
  color: #fff;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.view-nav-btn:hover {
  background: rgba(15, 23, 42, 0.82);
}

.view-nav-prev {
  inset-inline-start: 10px;
}

.view-nav-next {
  inset-inline-end: 10px;
}

.view-thumb-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-top: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}

.view-thumb-list {
  display: flex;
  align-items: center;
  gap: 7px;
  overflow-x: auto;
  padding-block: 2px;
}

.view-thumb-btn {
  position: relative;
  flex: 0 0 auto;
  inline-size: 44px;
  block-size: 56px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 4px;
  background: var(--vp-c-bg);
  overflow: clip;
  opacity: 0.72;
  cursor: pointer;
  transition: opacity 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
}

.view-thumb-btn:hover {
  opacity: 0.95;
}

.view-thumb-btn.active {
  border-color: var(--vp-c-brand-1);
  opacity: 1;
}

.view-thumb-img {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  object-fit: cover;
}

.view-thumb-cover-tag {
  position: absolute;
  inset-block-end: 0;
  inset-inline: 0;
  padding: 1px 2px;
  background: rgba(15, 23, 42, 0.78);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.25;
  text-align: center;
}

.view-thumb-count {
  flex: 0 0 auto;
  color: var(--vp-c-text-3);
  font-size: 11.5px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.view-info-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 15px 18px 17px;
  border-top: 1px solid var(--vp-c-divider);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.view-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}

.view-title-meta {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.view-quick-daily-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-block-size: 26px;
  padding: 2px 9px;
  border: 1px solid rgba(5, 150, 105, 0.5);
  border-radius: 4px;
  background: rgba(16, 185, 129, 0.07);
  color: #047857;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.view-quick-daily-btn:hover {
  border-color: #047857;
  background: #047857;
  color: #fff;
}

.dark .view-quick-daily-btn {
  border-color: rgba(52, 211, 153, 0.45);
  background: rgba(16, 185, 129, 0.12);
  color: #34d399;
}

.dark .view-quick-daily-btn:hover {
  border-color: #10b981;
  background: #10b981;
  color: #0f172a;
}

.view-work-title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--vp-c-text-1);
  font-size: 17px !important;
  font-weight: 700;
  line-height: 1.35 !important;
  word-break: break-word;
}

.view-date {
  color: var(--vp-c-text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.view-tags-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.view-meta-label {
  color: var(--vp-c-text-3);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.view-tag-groups {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}

.view-tag-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}

.view-tag-major {
  display: inline-block;
  padding: 2px 9px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 4px;
  background: var(--vp-c-brand-1);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
}

.dark .view-tag-major {
  color: #161618;
}

.view-tag-sub {
  display: inline-block;
  padding: 1px 7px;
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.45;
}

.view-tag-sep {
  color: var(--vp-c-text-3);
  font-size: 11px;
  user-select: none;
}

.view-tag-uncat {
  display: inline-block;
  padding: 2px 9px;
  border: 1px dashed var(--vp-c-border);
  border-radius: 4px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 500;
}

.view-note-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 10px;
  border-top: 1.5px dashed var(--vp-c-border);
}

.view-note-text {
  margin: 0 !important;
  max-block-size: 140px;
  overflow-y: auto;
  overscroll-behavior: contain;
  color: var(--vp-c-text-1);
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.view-note-empty {
  margin: 0 !important;
  color: var(--vp-c-text-3);
  font-size: 12.5px;
}

/* 呈现卡：日活区与备受期待状态栏、前作/后续作品跳转 */
.view-daily-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 8px 10px;
  border: 1px solid rgba(5, 150, 105, 0.45);
  border-radius: 6px;
  background: rgba(16, 185, 129, 0.08);
}

.dark .view-daily-bar {
  border-color: rgba(52, 211, 153, 0.38);
  background: rgba(16, 185, 129, 0.12);
}

.view-daily-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.view-daily-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border-radius: 4px;
  background: #047857;
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.45;
}

.dark .view-daily-pill {
  background: #10b981;
  color: #0f172a;
}

.view-daily-status-text {
  color: var(--vp-c-text-1);
  font-size: 12px;
  font-weight: 600;
}

.view-daily-leave-btn {
  min-block-size: 28px;
  padding: 3px 9px;
  border: 1px solid rgba(5, 150, 105, 0.5);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: #047857;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.view-daily-leave-btn:hover {
  border-color: #047857;
  background: #047857;
  color: #fff;
}

.dark .view-daily-leave-btn {
  border-color: rgba(52, 211, 153, 0.45);
  color: #34d399;
}

.dark .view-daily-leave-btn:hover {
  border-color: #10b981;
  background: #10b981;
  color: #0f172a;
}

.view-anticipated-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 8px 10px;
  border: 1px solid rgba(217, 119, 6, 0.45);
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.08);
}

.dark .view-anticipated-bar {
  border-color: rgba(251, 191, 36, 0.38);
  background: rgba(245, 158, 11, 0.12);
}

.view-anticipated-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.view-hype-pill {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 4px;
  background: #d97706;
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.45;
}

.dark .view-hype-pill {
  background: #f59e0b;
  color: #161618;
}

.view-expected-text {
  color: var(--vp-c-text-1);
  font-size: 12px;
  font-weight: 600;
}

.view-prequel-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.view-prequel-link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--vp-c-brand-1);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.view-prequel-link:hover {
  opacity: 0.82;
}

.view-prequel-text {
  color: var(--vp-c-text-2);
  font-size: 12px;
}

.view-graduate-btn {
  min-block-size: 28px;
  padding: 3px 9px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-brand-1);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.view-graduate-btn:hover {
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .view-graduate-btn:hover {
  color: #161618;
}

.view-sequels-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 10px;
  border-top: 1.5px dashed var(--vp-c-border);
}

.view-sequel-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.view-sequel-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  inline-size: 100%;
  min-block-size: 34px;
  padding: 6px 10px;
  border: 1px solid var(--vp-c-border);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.view-sequel-item.is-daily {
  border-color: rgba(5, 150, 105, 0.45);
  background: rgba(16, 185, 129, 0.06);
}

.dark .view-sequel-item.is-daily {
  border-color: rgba(52, 211, 153, 0.38);
  background: rgba(16, 185, 129, 0.11);
}

.view-sequel-item.is-anticipated {
  border-color: rgba(217, 119, 6, 0.45);
  background: rgba(245, 158, 11, 0.06);
}

.view-sequel-item:hover {
  border-color: var(--vp-c-brand-1);
}

.view-sequel-title {
  font-weight: 600;
  text-align: left;
}

.view-sequel-meta {
  color: var(--vp-c-text-2);
  font-size: 12px;
  white-space: nowrap;
}

/* 右侧外挂操作条 */
.view-side-rail {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 0 0 auto;
}

.side-rail-btn {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  inline-size: 54px;
  min-block-size: 50px;
  padding: 6px 4px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.18);
  transition: opacity 0.15s ease, border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}

.side-rail-icon {
  font-size: 15px;
  line-height: 1;
}

.side-rail-edit {
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .side-rail-edit {
  color: #161618;
}

.side-rail-edit:hover {
  opacity: 0.92;
}

.side-rail-close {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
}

.side-rail-close:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

/* 无障碍工具类与焦点样式 */
.visually-hidden:where(:not(:focus-within, :active)) {
  position: absolute !important;
  clip-path: inset(50%) !important;
  overflow: hidden !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  white-space: nowrap !important;
}

.ovo-gallery :is(button, input, textarea):focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

@media (max-width: 640px) {
  .view-layout-shell {
    flex-direction: column-reverse;
    align-items: stretch;
    gap: 8px;
  }

  .view-card {
    inline-size: min(460px, calc(100dvw - 24px));
    max-block-size: calc(100dvh - 86px);
  }

  .view-stage {
    block-size: min(40dvh, 300px);
  }

  .view-side-rail {
    flex-direction: row;
    justify-content: flex-end;
  }

  .side-rail-btn {
    flex-direction: row;
    gap: 5px;
    inline-size: auto;
    min-block-size: 34px;
    padding: 6px 12px;
  }

  .work-form-top {
    grid-template-columns: 1fr;
  }

  .daily-fields-grid,
  .anticipated-fields-grid {
    grid-template-columns: 1fr;
  }

  .status-segment-row {
    grid-template-columns: 1fr;
  }

  .poster-editor-col {
    max-inline-size: 200px;
    margin-inline: auto;
  }

  .ovo-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  .ovo-search-input {
    inline-size: 100%;
    flex: 1 1 140px;
  }

  .sub-group-row {
    flex-direction: column;
    gap: 8px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ovo-card-btn,
  .chevron-icon,
  .tag-rect,
  .expand-rect-btn,
  .meta-filter-toggle,
  .status-segment-btn,
  .daily-option-btn,
  .view-quick-daily-btn,
  .view-daily-leave-btn,
  .ovo-card-hover-hint {
    transition: none;
  }

  .ovo-card-btn:hover {
    transform: none;
  }
}
</style>
