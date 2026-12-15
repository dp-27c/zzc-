<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch, watchEffect } from 'vue'
import { withBase } from 'vitepress'
import { platformNames, type Platform } from '../problem-platforms'
import { sampleNotice } from '../problem-sample'
import type { Problem } from '../problems.data'
import {
  algorithmsRef,
  builtProblemsRef,
  completionFilter,
  hideUnsolvedTags,
  initProblemViewPrefs,
  problemViewStats,
  toggleHideUnsolvedTags
} from '../problems-store'
import {
  buildProblemMarkdown,
  difficultyTierClass,
  formatDifficultyLabel,
  formatSavedAt,
  mapExternalTagsToAlgorithmIds,
  parseProblemUrl,
  type AlgorithmVocabEntry,
  type ResolvedProblemDraft
} from '../problem-url'
import SampleBadge from './SampleBadge.vue'

interface LocalCachedProblem extends Problem {
  localOnly?: boolean
  markdown?: string
}

interface ExistingProblemInfo {
  relativePath: string
  url: string
}

interface SaveSuccessInfo {
  problem: LocalCachedProblem
  updated: boolean
  filePath?: string
  localOnly?: boolean
}

const STORAGE_KEY = 'zzc_saved_problems_v1'
const COMPLETED_STORAGE_KEY = 'zzc_problem_completed_v1'
const NOTES_STORAGE_KEY = 'zzc_problem_notes_v1'
const props = defineProps<{ initialPlatform?: Platform }>()

// Filter & sort state
const problemSearch = ref('')
const algorithmSearch = ref('')
const platform = ref<Platform | ''>(props.initialPlatform ?? '')
const selectedAlgorithms = ref<string[]>([])
const minDifficulty = ref('')
const maxDifficulty = ref('')
const sortBy = ref<'default' | 'saved-desc' | 'diff-asc' | 'diff-desc'>('default')
const showAllFilterAlgorithms = ref(false)

// Live vocabulary & runtime problem lists (HMR-safe via problems-store)
const vocabList = algorithmsRef
const sessionSavedProblems = ref<LocalCachedProblem[]>([])
const sessionDeletedKeys = ref<string[]>([])
const browserCachedProblems = ref<LocalCachedProblem[]>([])

// Quick delete, completion toggle & expandable note state
const confirmDeleteKey = ref<string | null>(null)
const deletingKey = ref<string | null>(null)
const deleteFeedback = ref<{ type: 'success' | 'error'; message: string } | null>(null)
const sessionCompletedOverrides = ref<Record<string, boolean>>({})
const togglingKey = ref<string | null>(null)
const sessionNoteOverrides = ref<Record<string, string>>({})
const expandedNoteKeys = ref<string[]>([])
const editingNoteKey = ref<string | null>(null)
const editingNoteDraft = ref('')
const savingNoteKey = ref<string | null>(null)
const noteError = ref<Record<string, string>>({})
const noteSavedNoticeKey = ref<string | null>(null)

// Saver state
const localFsMode = ref(import.meta.env.DEV)
const urlInput = ref('')
const resolving = ref(false)
const saving = ref(false)
const saverError = ref('')
const saveSuccess = ref<SaveSuccessInfo | null>(null)
const draft = ref<ResolvedProblemDraft | null>(null)
const draftDifficultyInput = ref('')
const draftNote = ref('')
const draftTagSearch = ref('')
const customTagInput = ref('')
const pendingNewTags = ref<Array<{ name: string; aliases: string[] }>>([])
const existingMatch = ref<ExistingProblemInfo | null>(null)

const statusNames = { collected: '已收录', written: '已有题解' }

const algorithmNames = computed(() => {
  const map = new Map<string, string>()
  for (const item of vocabList.value) {
    map.set(item.id, item.name)
  }
  return map
})

watch(() => props.initialPlatform, value => {
  platform.value = value ?? ''
})

function searchKey(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '')
}

function problemKey(p: Pick<Problem, 'platform' | 'problemId'>): string {
  return `${p.platform}/${p.problemId.normalize('NFKC').toLowerCase()}`
}

function apiUrl(endpoint: string): string {
  return withBase(`/__problem-api/${endpoint}`)
}

function loadBrowserCache() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      browserCachedProblems.value = parsed
    }
  } catch {
    browserCachedProblems.value = []
  }
}

function persistBrowserCache() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(browserCachedProblems.value))
  } catch {
    // Ignore quota errors
  }
}

function loadBrowserCompletedMap() {
  try {
    const raw = window.localStorage.getItem(COMPLETED_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      sessionCompletedOverrides.value = { ...parsed }
    }
  } catch {
    // Ignore parse errors
  }
}

function persistBrowserCompletedMap() {
  try {
    window.localStorage.setItem(
      COMPLETED_STORAGE_KEY,
      JSON.stringify(sessionCompletedOverrides.value)
    )
  } catch {
    // Ignore quota errors
  }
}

function loadBrowserNotesMap() {
  try {
    const raw = window.localStorage.getItem(NOTES_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      sessionNoteOverrides.value = { ...parsed }
    }
  } catch {
    // Ignore parse errors
  }
}

function persistBrowserNotesMap() {
  try {
    window.localStorage.setItem(
      NOTES_STORAGE_KEY,
      JSON.stringify(sessionNoteOverrides.value)
    )
  } catch {
    // Ignore quota errors
  }
}

onMounted(async () => {
  initProblemViewPrefs()
  loadBrowserCache()
  if (import.meta.env.DEV) {
    try {
      const res = await fetch(apiUrl('health'), { cache: 'no-store' })
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; mode?: string }
        localFsMode.value = data.ok === true && data.mode === 'local-fs'
      } else {
        localFsMode.value = false
      }
    } catch {
      localFsMode.value = false
    }
  } else {
    localFsMode.value = false
  }
  if (!localFsMode.value) {
    loadBrowserCompletedMap()
    loadBrowserNotesMap()
  }
})

const allProblems = computed<LocalCachedProblem[]>(() => {
  const deleted = new Set(sessionDeletedKeys.value)
  const completedOverrides = sessionCompletedOverrides.value
  const noteOverrides = sessionNoteOverrides.value
  const map = new Map<string, LocalCachedProblem>()
  const withOverrides = (p: LocalCachedProblem): LocalCachedProblem => {
    const key = problemKey(p)
    const completed = Object.hasOwn(completedOverrides, key)
      ? completedOverrides[key]
      : Boolean(p.completed)
    const note = Object.hasOwn(noteOverrides, key)
      ? noteOverrides[key] || undefined
      : p.note
    if (completed === p.completed && note === p.note) return p
    return { ...p, completed, note }
  }

  for (const p of builtProblemsRef.value) {
    const key = problemKey(p)
    if (!deleted.has(key)) map.set(key, withOverrides(p))
  }
  for (const p of browserCachedProblems.value) {
    const key = problemKey(p)
    if (!deleted.has(key) && !map.has(key)) {
      map.set(key, withOverrides({ ...p, localOnly: true }))
    }
  }
  // Session-saved local-fs items take priority until HMR refreshes builtProblemsRef
  for (const p of sessionSavedProblems.value) {
    const key = problemKey(p)
    if (!deleted.has(key)) map.set(key, withOverrides(p))
  }
  return Array.from(map.values())
})

watchEffect(() => {
  const scoped = allProblems.value.filter(
    problem => !platform.value || problem.platform === platform.value
  )
  const completed = scoped.filter(p => p.completed).length
  const uncompleted = scoped.length - completed
  const hiddenTagsCount = scoped.filter(p => !p.completed && p.algorithms.length > 0).length
  problemViewStats.value = {
    total: scoped.length,
    completed,
    uncompleted,
    hiddenTagsCount
  }
})

const showDeleteColumn = computed(
  () => localFsMode.value || browserCachedProblems.value.length > 0
)

const tableColumnCount = computed(() => (showDeleteColumn.value ? 8 : 7))

const usedAlgorithmIds = computed(() => {
  const used = new Set<string>()
  for (const p of allProblems.value) {
    if (hideUnsolvedTags.value && !p.completed) continue
    for (const id of p.algorithms) used.add(id)
  }
  return used
})

const matchingAlgorithms = computed(() => {
  const query = searchKey(algorithmSearch.value)
  return vocabList.value.filter(({ id, name, aliases }) =>
    [id, name, ...aliases].some(value => searchKey(value).includes(query))
  )
})

const filterAlgorithmOptions = computed(() => {
  const query = searchKey(algorithmSearch.value)
  if (query || showAllFilterAlgorithms.value) {
    return vocabList.value.filter(algorithm =>
      matchingAlgorithms.value.includes(algorithm) || selectedAlgorithms.value.includes(algorithm.id)
    )
  }
  const visible = vocabList.value.filter(algorithm =>
    usedAlgorithmIds.value.has(algorithm.id) || selectedAlgorithms.value.includes(algorithm.id)
  )
  return visible.length ? visible : vocabList.value.slice(0, 12)
})

const draftAlgorithmOptions = computed(() => {
  const query = searchKey(draftTagSearch.value)
  if (!query) return vocabList.value
  return vocabList.value.filter(({ id, name, aliases }) =>
    [id, name, ...aliases].some(value => searchKey(value).includes(query))
  )
})

function numericDifficulty(value?: number | string): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
  return null
}

function savedAtTimestamp(value?: string): number {
  if (!value) return 0
  const normalized = value.includes('T') ? value : value.replace(' ', 'T')
  const parsed = Date.parse(normalized)
  return Number.isNaN(parsed) ? 0 : parsed
}

function splitSavedAt(value?: string): { date: string; time: string } {
  if (!value) return { date: '', time: '' }
  const parts = value.trim().split(/[\sT]+/)
  return {
    date: parts[0] ?? value,
    time: parts[1] ? parts[1].slice(0, 5) : ''
  }
}

const results = computed(() => {
  const query = searchKey(problemSearch.value)
  const minDiff = minDifficulty.value.trim() !== '' ? Number(minDifficulty.value) : null
  const maxDiff = maxDifficulty.value.trim() !== '' ? Number(maxDifficulty.value) : null

  const filtered = allProblems.value.filter(problem => {
    if (platform.value && problem.platform !== platform.value) return false
    if (completionFilter.value === 'done' && !problem.completed) return false
    if (completionFilter.value === 'todo' && problem.completed) return false
    if (
      query &&
      ![problem.title, problem.problemId, problem.contest ?? ''].some(value =>
        searchKey(value).includes(query)
      )
    ) {
      return false
    }
    if (selectedAlgorithms.value.length > 0) {
      if (hideUnsolvedTags.value && !problem.completed) return false
      if (!selectedAlgorithms.value.every(id => problem.algorithms.includes(id))) {
        return false
      }
    }
    if (minDiff !== null && Number.isFinite(minDiff)) {
      const diff = numericDifficulty(problem.difficulty)
      if (diff === null || diff < minDiff) return false
    }
    if (maxDiff !== null && Number.isFinite(maxDiff)) {
      const diff = numericDifficulty(problem.difficulty)
      if (diff === null || diff > maxDiff) return false
    }
    return true
  })

  const collator = new Intl.Collator('en', { numeric: true })
  return filtered.sort((a, b) => {
    if (sortBy.value === 'saved-desc') {
      const diff = savedAtTimestamp(b.savedAt) - savedAtTimestamp(a.savedAt)
      if (diff !== 0) return diff
    } else if (sortBy.value === 'diff-asc' || sortBy.value === 'diff-desc') {
      const da = numericDifficulty(a.difficulty)
      const db = numericDifficulty(b.difficulty)
      if (da !== null && db !== null && da !== db) {
        return sortBy.value === 'diff-asc' ? da - db : db - da
      }
      if (da !== null && db === null) return -1
      if (da === null && db !== null) return 1
    }
    return collator.compare(a.platform, b.platform) || collator.compare(a.problemId, b.problemId)
  })
})

const showsSampleProblems = computed(() => results.value.some(problem => problem.sample))

const revealDraftTags = ref(false)

function resetDraft() {
  draft.value = null
  draftDifficultyInput.value = ''
  draftNote.value = ''
  draftTagSearch.value = ''
  customTagInput.value = ''
  pendingNewTags.value = []
  existingMatch.value = null
  revealDraftTags.value = false
}

function applyDraft(resolved: ResolvedProblemDraft, existing: ExistingProblemInfo | null) {
  draft.value = {
    ...resolved,
    algorithms: [...resolved.algorithms],
    rawTags: [...resolved.rawTags],
    unmappedTags: [...resolved.unmappedTags],
    warnings: [...resolved.warnings]
  }
  draftDifficultyInput.value =
    resolved.difficulty !== undefined && resolved.difficulty !== null
      ? String(resolved.difficulty)
      : ''
  draftNote.value = ''
  draftTagSearch.value = ''
  customTagInput.value = ''
  pendingNewTags.value = []
  existingMatch.value = existing
  // Blind-save default: keep auto-fetched tags hidden when anti-spoiler mode is active
  revealDraftTags.value = !hideUnsolvedTags.value
}

async function resolveInBrowserFallback(rawUrl: string): Promise<{
  draft: ResolvedProblemDraft
  existing: ExistingProblemInfo | null
}> {
  const parsed = parseProblemUrl(rawUrl)
  const warnings: string[] = []
  let title = parsed.problemId
  let difficulty: number | string | undefined
  let rawTags: string[] = []

  if (parsed.platform === 'codeforces' && !parsed.isGym) {
    try {
      const res = await fetch('https://codeforces.com/api/problemset.problems')
      if (res.ok) {
        const data = (await res.json()) as {
          status?: string
          result?: {
            problems?: Array<{
              contestId?: number
              index?: string
              name?: string
              rating?: number
              tags?: string[]
            }>
          }
        }
        const hit = data.result?.problems?.find(
          item =>
            String(item.contestId) === parsed.contestId &&
            item.index?.toUpperCase() === parsed.problemIndex
        )
        if (hit) {
          title = hit.name || title
          difficulty = hit.rating
          rawTags = hit.tags ?? []
        }
      }
    } catch {
      warnings.push('浏览器直接拉取 Codeforces API 失败，可手动填写难度与标签。')
    }
  } else if (parsed.platform === 'atcoder') {
    warnings.push('静态页面受浏览器跨域限制无法直接拉取 Kenkoooo 难度分，请在本地 npm run dev 模式下自动获取，或在此手动填写。')
  } else if (parsed.platform === 'leetcode') {
    warnings.push('静态页面受浏览器跨域限制无法直接拉取 LeetCode 题目信息，可手动填写后暂存或导出 Markdown。')
  }

  const { matched, unmapped } = mapExternalTagsToAlgorithmIds(rawTags, vocabList.value)
  const existingProblem = allProblems.value.find(
    item => problemKey(item) === problemKey(parsed)
  )

  return {
    draft: {
      platform: parsed.platform,
      problemId: parsed.problemId,
      slug: parsed.slug,
      problemUrl: parsed.problemUrl,
      title,
      contest: parsed.contest,
      difficulty,
      algorithms: matched,
      rawTags,
      unmappedTags: unmapped,
      savedAt: formatSavedAt(),
      warnings
    },
    existing: existingProblem
      ? {
          relativePath: `docs/algo/problems/${existingProblem.platform}/${parsed.slug}.md`,
          url: existingProblem.url
        }
      : null
  }
}

async function resolveProblem(autoSave = false) {
  saverError.value = ''
  saveSuccess.value = null
  const trimmedUrl = urlInput.value.trim()
  if (!trimmedUrl) {
    saverError.value = '请先粘贴一个题目链接（支持 Codeforces、AtCoder、LeetCode）。'
    return
  }

  resolving.value = true
  try {
    let resolvedDraft: ResolvedProblemDraft
    let existing: ExistingProblemInfo | null = null

    if (localFsMode.value) {
      const res = await fetch(apiUrl('resolve'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmedUrl })
      })
      const data = (await res.json()) as {
        draft?: ResolvedProblemDraft
        existing?: ExistingProblemInfo | null
        error?: string
      }
      if (!res.ok || !data.draft) {
        throw new Error(data.error || '解析题目链接失败。')
      }
      resolvedDraft = data.draft
      existing = data.existing ?? null
    } else {
      const fallback = await resolveInBrowserFallback(trimmedUrl)
      resolvedDraft = fallback.draft
      existing = fallback.existing
    }

    applyDraft(resolvedDraft, existing)

    if (autoSave && !existing) {
      await commitSave(false)
    }
  } catch (err) {
    saverError.value = err instanceof Error ? err.message : '解析题目链接失败。'
  } finally {
    resolving.value = false
  }
}

function toggleDraftAlgorithm(id: string) {
  if (!draft.value) return
  const idx = draft.value.algorithms.indexOf(id)
  if (idx >= 0) {
    draft.value.algorithms.splice(idx, 1)
  } else {
    draft.value.algorithms.push(id)
  }
}

function addCustomTag(tagName?: string) {
  const name = (tagName ?? customTagInput.value).trim()
  if (!name || !draft.value) return

  const matched = vocabList.value.find(entry =>
    [entry.id, entry.name, ...entry.aliases].some(v => searchKey(v) === searchKey(name))
  )
  if (matched) {
    if (!draft.value.algorithms.includes(matched.id)) {
      draft.value.algorithms.push(matched.id)
    }
  } else if (!pendingNewTags.value.some(t => searchKey(t.name) === searchKey(name))) {
    pendingNewTags.value.push({ name, aliases: [name] })
  }

  if (draft.value.unmappedTags.includes(name)) {
    draft.value.unmappedTags = draft.value.unmappedTags.filter(t => t !== name)
  }
  if (!tagName) customTagInput.value = ''
}

function removePendingTag(name: string) {
  pendingNewTags.value = pendingNewTags.value.filter(t => t.name !== name)
}

function parseDraftDifficulty(): number | string | undefined {
  const raw = draftDifficultyInput.value.trim()
  if (!raw) return undefined
  if (/^\d+$/.test(raw)) return Number(raw)
  return raw
}

const previewDifficultyValue = computed(() => parseDraftDifficulty())

async function commitSave(overwrite: boolean) {
  if (!draft.value) return
  saverError.value = ''
  saveSuccess.value = null

  const title = draft.value.title.trim()
  if (!title) {
    saverError.value = '请填写题目标题。'
    return
  }

  const parsedDifficulty = parseDraftDifficulty()
  const savedAt = draft.value.savedAt.trim() || formatSavedAt()

  saving.value = true
  try {
    if (localFsMode.value) {
      const res = await fetch(apiUrl('save'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: draft.value.problemUrl,
          platform: draft.value.platform,
          problemId: draft.value.problemId,
          slug: draft.value.slug,
          title,
          contest: draft.value.contest?.trim() || undefined,
          difficulty: parsedDifficulty ?? null,
          algorithms: draft.value.algorithms,
          newAlgorithms: pendingNewTags.value,
          savedAt,
          note: draftNote.value.trim() || undefined,
          overwrite
        })
      })

      const data = (await res.json()) as {
        ok?: boolean
        updated?: boolean
        filePath?: string
        saved?: Problem
        vocabulary?: AlgorithmVocabEntry[]
        existing?: ExistingProblemInfo
        error?: string
      }

      if (res.status === 409 && data.existing) {
        existingMatch.value = data.existing
        saverError.value = data.error || '该题目已存在于题库中，可点击「更新已有题目」覆盖元信息。'
        return
      }
      if (!res.ok || !data.ok || !data.saved) {
        throw new Error(data.error || '保存题目失败。')
      }

      if (Array.isArray(data.vocabulary)) {
        vocabList.value = data.vocabulary
      }

      const savedKey = problemKey(data.saved)
      sessionDeletedKeys.value = sessionDeletedKeys.value.filter(k => k !== savedKey)
      sessionSavedProblems.value = [
        ...sessionSavedProblems.value.filter(item => problemKey(item) !== savedKey),
        data.saved
      ]

      saveSuccess.value = {
        problem: data.saved,
        updated: data.updated === true,
        filePath: data.filePath,
        localOnly: false
      }
      urlInput.value = ''
      resetDraft()
    } else {
      const markdown = buildProblemMarkdown({
        title,
        platform: draft.value.platform,
        problemId: draft.value.problemId,
        problemUrl: draft.value.problemUrl,
        contest: draft.value.contest?.trim() || undefined,
        difficulty: parsedDifficulty ?? null,
        algorithms: draft.value.algorithms,
        savedAt,
        solutionStatus: 'collected',
        note: draftNote.value.trim() || undefined
      })

      const cachedProblem: LocalCachedProblem = {
        title,
        url: draft.value.problemUrl,
        platform: draft.value.platform,
        problemId: draft.value.problemId,
        problemUrl: draft.value.problemUrl,
        algorithms: [...draft.value.algorithms],
        contest: draft.value.contest?.trim() || undefined,
        difficulty: parsedDifficulty,
        savedAt,
        note: draftNote.value.trim() || undefined,
        completed: false,
        solutionStatus: 'collected',
        sample: false,
        localOnly: true,
        markdown
      }

      const key = problemKey(cachedProblem)
      browserCachedProblems.value = [
        ...browserCachedProblems.value.filter(item => problemKey(item) !== key),
        cachedProblem
      ]
      persistBrowserCache()

      saveSuccess.value = {
        problem: cachedProblem,
        updated: overwrite,
        localOnly: true
      }
      urlInput.value = ''
      resetDraft()
    }
  } catch (err) {
    saverError.value = err instanceof Error ? err.message : '保存题目失败。'
  } finally {
    saving.value = false
  }
}

function downloadMarkdown(problem: LocalCachedProblem) {
  const md =
    problem.markdown ||
    buildProblemMarkdown({
      title: problem.title,
      platform: problem.platform,
      problemId: problem.problemId,
      problemUrl: problem.problemUrl,
      contest: problem.contest,
      difficulty: problem.difficulty,
      algorithms: problem.algorithms,
      savedAt: problem.savedAt,
      note: problem.note,
      completed: problem.completed,
      solutionStatus: problem.solutionStatus
    })
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = `${problem.problemId.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`
  a.click()
  URL.revokeObjectURL(href)
}

function removeBrowserCached(problem: LocalCachedProblem) {
  const key = problemKey(problem)
  browserCachedProblems.value = browserCachedProblems.value.filter(item => problemKey(item) !== key)
  persistBrowserCache()
}

function requestDelete(problem: LocalCachedProblem) {
  deleteFeedback.value = null
  confirmDeleteKey.value = problemKey(problem)
}

function cancelDelete() {
  confirmDeleteKey.value = null
}

async function confirmDelete(problem: LocalCachedProblem) {
  const key = problemKey(problem)
  deleteFeedback.value = null

  if (problem.localOnly) {
    removeBrowserCached(problem)
    confirmDeleteKey.value = null
    deleteFeedback.value = {
      type: 'success',
      message: `已从浏览器暂存移除：${problem.problemId} — ${problem.title}`
    }
    return
  }

  if (!localFsMode.value) {
    deleteFeedback.value = {
      type: 'error',
      message: '当前为静态浏览模式，请在本地 npm run dev 环境下删除仓库题目文件。'
    }
    confirmDeleteKey.value = null
    return
  }

  deletingKey.value = key
  try {
    const res = await fetch(apiUrl('delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: problem.platform,
        problemId: problem.problemId
      })
    })
    const data = (await res.json()) as {
      ok?: boolean
      deleted?: { filePath?: string }
      error?: string
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '删除题目失败。')
    }

    if (!sessionDeletedKeys.value.includes(key)) {
      sessionDeletedKeys.value = [...sessionDeletedKeys.value, key]
    }
    sessionSavedProblems.value = sessionSavedProblems.value.filter(
      item => problemKey(item) !== key
    )
    if (saveSuccess.value && problemKey(saveSuccess.value.problem) === key) {
      saveSuccess.value = null
    }
    confirmDeleteKey.value = null
    const pathText = data.deleted?.filePath ? `（已删除 ${data.deleted.filePath}）` : ''
    deleteFeedback.value = {
      type: 'success',
      message: `已删除题目：${problem.problemId} — ${problem.title}${pathText}`
    }
  } catch (err) {
    deleteFeedback.value = {
      type: 'error',
      message: err instanceof Error ? err.message : '删除题目失败。'
    }
  } finally {
    deletingKey.value = null
  }
}

async function toggleCompleted(problem: LocalCachedProblem) {
  const key = problemKey(problem)
  if (togglingKey.value === key) return

  const prev = Boolean(problem.completed)
  const next = !prev
  deleteFeedback.value = null
  sessionCompletedOverrides.value = {
    ...sessionCompletedOverrides.value,
    [key]: next
  }

  if (problem.localOnly || !localFsMode.value) {
    if (problem.localOnly) {
      browserCachedProblems.value = browserCachedProblems.value.map(item =>
        problemKey(item) === key ? { ...item, completed: next } : item
      )
      persistBrowserCache()
    } else {
      persistBrowserCompletedMap()
    }
    return
  }

  togglingKey.value = key
  try {
    const res = await fetch(apiUrl('toggle-complete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: problem.platform,
        problemId: problem.problemId,
        completed: next
      })
    })
    const data = (await res.json()) as { ok?: boolean; error?: string }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '更新题目状态失败。')
    }
  } catch (err) {
    sessionCompletedOverrides.value = {
      ...sessionCompletedOverrides.value,
      [key]: prev
    }
    deleteFeedback.value = {
      type: 'error',
      message: err instanceof Error ? err.message : '更新题目状态失败。'
    }
  } finally {
    togglingKey.value = null
  }
}

function isNoteExpanded(problem: LocalCachedProblem): boolean {
  return expandedNoteKeys.value.includes(problemKey(problem))
}

function toggleNoteExpanded(problem: LocalCachedProblem) {
  const key = problemKey(problem)
  if (expandedNoteKeys.value.includes(key)) {
    expandedNoteKeys.value = expandedNoteKeys.value.filter(k => k !== key)
    if (editingNoteKey.value === key) {
      cancelEditNote()
    }
  } else {
    expandedNoteKeys.value = [...expandedNoteKeys.value, key]
  }
}

async function startEditNote(problem: LocalCachedProblem) {
  const key = problemKey(problem)
  if (!expandedNoteKeys.value.includes(key)) {
    expandedNoteKeys.value = [...expandedNoteKeys.value, key]
  }
  editingNoteKey.value = key
  editingNoteDraft.value = problem.note ?? ''
  noteError.value = { ...noteError.value, [key]: '' }
  noteSavedNoticeKey.value = null
  await nextTick()
  const el = document.querySelector<HTMLTextAreaElement>(`textarea[data-note-key="${CSS.escape(key)}"]`)
  if (el) {
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }
}

function cancelEditNote() {
  if (editingNoteKey.value) {
    noteError.value = { ...noteError.value, [editingNoteKey.value]: '' }
  }
  editingNoteKey.value = null
  editingNoteDraft.value = ''
}

async function saveNote(problem: LocalCachedProblem) {
  const key = problemKey(problem)
  if (savingNoteKey.value === key) return

  const normalized = editingNoteDraft.value.replace(/\r\n/g, '\n').trim()
  noteError.value = { ...noteError.value, [key]: '' }

  if (problem.localOnly || !localFsMode.value) {
    sessionNoteOverrides.value = {
      ...sessionNoteOverrides.value,
      [key]: normalized
    }
    if (problem.localOnly) {
      browserCachedProblems.value = browserCachedProblems.value.map(item =>
        problemKey(item) === key
          ? {
              ...item,
              note: normalized || undefined,
              markdown: buildProblemMarkdown({
                title: item.title,
                platform: item.platform,
                problemId: item.problemId,
                problemUrl: item.problemUrl,
                contest: item.contest,
                difficulty: item.difficulty,
                algorithms: item.algorithms,
                savedAt: item.savedAt,
                note: normalized || undefined,
                completed: item.completed,
                solutionStatus: item.solutionStatus
              })
            }
          : item
      )
      persistBrowserCache()
    } else {
      persistBrowserNotesMap()
    }
    editingNoteKey.value = null
    editingNoteDraft.value = ''
    noteSavedNoticeKey.value = key
    return
  }

  savingNoteKey.value = key
  try {
    const res = await fetch(apiUrl('update-note'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: problem.platform,
        problemId: problem.problemId,
        note: normalized
      })
    })
    const data = (await res.json()) as { ok?: boolean; note?: string; error?: string }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '保存备注失败。')
    }

    sessionNoteOverrides.value = {
      ...sessionNoteOverrides.value,
      [key]: data.note ?? normalized
    }
    editingNoteKey.value = null
    editingNoteDraft.value = ''
    noteSavedNoticeKey.value = key
  } catch (err) {
    noteError.value = {
      ...noteError.value,
      [key]: err instanceof Error ? err.message : '保存备注失败。'
    }
  } finally {
    savingNoteKey.value = null
  }
}

function problemHref(problem: LocalCachedProblem): string {
  return problem.localOnly ? problem.problemUrl : withBase(problem.url)
}
</script>

<template>
  <section class="problem-filter" aria-label="题库筛选与保存">
    <!-- 保存题目模块 -->
    <div class="problem-saver">
      <div class="saver-header">
        <h2 class="saver-title">保存题目</h2>
        <span class="saver-mode" :class="localFsMode ? 'mode-local' : 'mode-browser'">
          <span class="mode-dot" aria-hidden="true" />
          {{ localFsMode ? '本地题库直写模式' : '静态浏览暂存模式' }}
        </span>
      </div>
      <p class="saver-desc">
        粘贴 Codeforces、AtCoder（ABC / ARC / AGC）或 LeetCode 题目链接，自动归入对应平台题库并标注难度分、算法标签与保存时间。
      </p>

      <div class="saver-input-row">
        <input
          id="problem-url-input"
          v-model="urlInput"
          type="url"
          placeholder="例如 https://codeforces.com/problemset/problem/1352/A 或 https://atcoder.jp/contests/abc350/tasks/abc350_d"
          :disabled="resolving || saving"
          @keydown.enter.prevent="resolveProblem(false)"
        />
        <button
          type="button"
          class="btn-secondary"
          :disabled="resolving || saving"
          @click="resolveProblem(false)"
        >
          {{ resolving ? '解析中…' : '解析题目' }}
        </button>
        <button
          type="button"
          class="btn-primary"
          :disabled="resolving || saving"
          @click="resolveProblem(true)"
        >
          {{ saving ? '保存中…' : '一键保存' }}
        </button>
      </div>

      <p v-if="saverError" class="saver-alert saver-alert-error" role="alert">
        {{ saverError }}
      </p>

      <div v-if="saveSuccess" class="saver-alert saver-alert-success" role="status">
        <div class="success-top">
          <div class="success-main">
            <strong>
              {{ saveSuccess.updated ? '已更新' : '已保存到' }}
              {{ platformNames[saveSuccess.problem.platform] }} 题库：
            </strong>
            <span>{{ saveSuccess.problem.problemId }} — {{ saveSuccess.problem.title }}</span>
          </div>
          <button
            type="button"
            class="alert-close"
            aria-label="关闭提示"
            @click="saveSuccess = null"
          >
            ×
          </button>
        </div>
        <div class="success-meta">
          <span>
            难度：
            <strong
              class="diff-badge"
              :class="difficultyTierClass(saveSuccess.problem.platform, saveSuccess.problem.difficulty)"
            >
              {{ formatDifficultyLabel(saveSuccess.problem.platform, saveSuccess.problem.difficulty) }}
            </strong>
          </span>
          <span>
            标签：
            <template v-if="hideUnsolvedTags && !saveSuccess.problem.completed">
              {{ saveSuccess.problem.algorithms.length ? `已隐藏（防剧透，共 ${saveSuccess.problem.algorithms.length} 个）` : '待标注' }}
            </template>
            <template v-else>
              {{ saveSuccess.problem.algorithms.map(id => algorithmNames.get(id) ?? id).join('、') || '待标注' }}
            </template>
          </span>
          <span v-if="saveSuccess.problem.savedAt">
            保存时间：{{ saveSuccess.problem.savedAt }}
          </span>
        </div>
        <div class="success-links">
          <a
            v-if="!saveSuccess.localOnly"
            :href="withBase(saveSuccess.problem.url)"
          >
            打开题目页
          </a>
          <a
            v-if="platform && platform !== saveSuccess.problem.platform"
            :href="withBase(`/algo/problems/${saveSuccess.problem.platform}/`)"
          >
            前往 {{ platformNames[saveSuccess.problem.platform] }} 题库查看
          </a>
          <span v-if="saveSuccess.filePath" class="file-path-hint">
            已写入 <code>{{ saveSuccess.filePath }}</code>
          </span>
          <button
            v-if="saveSuccess.localOnly"
            type="button"
            class="link-btn"
            @click="downloadMarkdown(saveSuccess.problem)"
          >
            下载 Markdown 文件
          </button>
        </div>
      </div>

      <!-- 解析预览与编辑表单 -->
      <div v-if="draft" class="saver-preview">
        <div class="preview-top">
          <span class="platform-pill">目标题库：{{ platformNames[draft.platform] }}</span>
          <span class="preview-id">题号：{{ draft.problemId }}</span>
          <span
            v-if="previewDifficultyValue !== undefined"
            class="diff-badge"
            :class="difficultyTierClass(draft.platform, previewDifficultyValue)"
          >
            {{ formatDifficultyLabel(draft.platform, previewDifficultyValue) }}
            <template v-if="draft.difficultyExperimental">（实验值）</template>
          </span>
          <a :href="draft.problemUrl" target="_blank" rel="noopener noreferrer" class="preview-ext">
            查看原题 ↗
          </a>
        </div>

        <p v-if="existingMatch" class="saver-alert saver-alert-warn">
          题库中已存在该题（<code>{{ existingMatch.relativePath }}</code>）。点击「更新已有题目」将仅更新元信息并保留原有题解正文。
        </p>

        <ul v-if="draft.warnings.length" class="preview-warnings">
          <li v-for="warning in draft.warnings" :key="warning">{{ warning }}</li>
        </ul>

        <div class="preview-grid">
          <label>
            题目标题
            <input v-model="draft.title" type="text" placeholder="题目标题" />
          </label>
          <label>
            难度分数（CF / ABC）
            <input
              v-model="draftDifficultyInput"
              type="text"
              placeholder="例如 1400（CF）或 773（ABC）"
            />
          </label>
          <label>
            所属比赛（可选）
            <input v-model="draft.contest" type="text" placeholder="例如 ABC350 或 CF 1352" />
          </label>
          <label>
            保存时间
            <input v-model="draft.savedAt" type="text" placeholder="YYYY-MM-DD HH:mm" />
          </label>
        </div>

        <div class="preview-tags">
          <div class="preview-tags-header">
            <span class="field-label">算法标签</span>
            <div class="preview-tags-meta">
              <span class="tag-count">
                已选 {{ draft.algorithms.length + pendingNewTags.length }} 个
              </span>
              <button
                v-if="hideUnsolvedTags"
                type="button"
                class="link-btn"
                @click="revealDraftTags = !revealDraftTags"
              >
                {{ revealDraftTags ? '盲收隐藏标签' : '显示并编辑标签' }}
              </button>
            </div>
          </div>

          <div
            v-if="hideUnsolvedTags && !revealDraftTags"
            class="blind-save-notice"
            role="status"
          >
            防剧透盲收已开启：已自动匹配 {{ draft.algorithms.length + pendingNewTags.length }} 个标签（暂不展示，保存时仍会完整写入题目文件）。
          </div>

          <template v-else>
          <div v-if="draft.algorithms.length || pendingNewTags.length" class="selected-tag-chips">
            <button
              v-for="id in draft.algorithms"
              :key="id"
              type="button"
              class="tag-chip tag-chip-active"
              @click="toggleDraftAlgorithm(id)"
            >
              {{ algorithmNames.get(id) ?? id }} ×
            </button>
            <button
              v-for="item in pendingNewTags"
              :key="item.name"
              type="button"
              class="tag-chip tag-chip-new"
              @click="removePendingTag(item.name)"
            >
              {{ item.name }}（新） ×
            </button>
          </div>
          <p v-else class="tag-empty-hint">暂未选择标签（保存后将显示为「待标注」）。</p>

          <div v-if="draft.unmappedTags.length" class="unmapped-tags">
            <span>未映射的外部标签（点击快速添加）：</span>
            <button
              v-for="rawTag in draft.unmappedTags"
              :key="rawTag"
              type="button"
              class="tag-chip"
              @click="addCustomTag(rawTag)"
            >
              + {{ rawTag }}
            </button>
          </div>

          <div class="tag-picker-controls">
            <input
              v-model="draftTagSearch"
              type="search"
              placeholder="筛选内置算法标签，如 dp、二分、dsu"
            />
            <div class="custom-tag-row">
              <input
                v-model="customTagInput"
                type="text"
                placeholder="输入自定义标签名"
                @keydown.enter.prevent="addCustomTag()"
              />
              <button type="button" class="btn-secondary btn-sm" @click="addCustomTag()">
                + 添加标签
              </button>
            </div>
          </div>

          <div class="draft-tag-pool">
            <button
              v-for="algo in draftAlgorithmOptions"
              :key="algo.id"
              type="button"
              class="tag-chip"
              :class="{ 'tag-chip-active': draft.algorithms.includes(algo.id) }"
              @click="toggleDraftAlgorithm(algo.id)"
            >
              {{ algo.name }}
            </button>
          </div>
          </template>
        </div>

        <label class="preview-note-label">
          收录备注（可选）
          <input
            v-model="draftNote"
            type="text"
            placeholder="例如：利用并查集维护连通分量大小"
          />
        </label>

        <div class="preview-actions">
          <button
            type="button"
            class="btn-primary"
            :disabled="saving"
            @click="commitSave(Boolean(existingMatch))"
          >
            {{ saving ? '保存中…' : existingMatch ? '更新已有题目' : '确认保存到题库' }}
          </button>
          <button type="button" class="btn-secondary" :disabled="saving" @click="resetDraft">
            取消
          </button>
        </div>
      </div>
    </div>

    <!-- 题库筛选区域 -->
    <div class="filters">
      <label>
        题名、题号或比赛
        <input id="problem-search" v-model="problemSearch" type="search" placeholder="例如 ABC177 D 或 1352A" />
      </label>
      <label>
        来源
        <select id="problem-platform" v-model="platform">
          <option value="">全部来源</option>
          <option v-for="(name, id) in platformNames" :key="id" :value="id">{{ name }}</option>
        </select>
      </label>
      <label>
        排序
        <select id="problem-sort" v-model="sortBy">
          <option value="default">默认排序</option>
          <option value="saved-desc">最新保存优先</option>
          <option value="diff-asc">难度从低到高</option>
          <option value="diff-desc">难度从高到低</option>
        </select>
      </label>
    </div>

    <div class="difficulty-filters">
      <label>
        最低难度分
        <input v-model="minDifficulty" type="number" min="0" step="100" placeholder="例如 800" />
      </label>
      <label>
        最高难度分
        <input v-model="maxDifficulty" type="number" min="0" step="100" placeholder="例如 2000" />
      </label>
    </div>

    <fieldset class="algorithm-filter">
      <legend>算法</legend>
      <div class="algorithm-filter-head">
        <label for="algorithm-search">按名称或别名查找标签</label>
        <button
          v-if="!algorithmSearch.trim()"
          type="button"
          class="link-btn"
          @click="showAllFilterAlgorithms = !showAllFilterAlgorithms"
        >
          {{ showAllFilterAlgorithms ? '仅显示题库已有标签' : `展开全部 ${vocabList.length} 个标签` }}
        </button>
      </div>
      <input id="algorithm-search" v-model="algorithmSearch" type="search" placeholder="例如 DSU、DP 或 二分" />
      <div class="algorithm-options">
        <label v-for="algorithm in filterAlgorithmOptions" :key="algorithm.id" class="algorithm-option">
          <input v-model="selectedAlgorithms" type="checkbox" :value="algorithm.id" />
          {{ algorithm.name }}
        </label>
      </div>
      <p v-if="!matchingAlgorithms.length" class="algorithm-hint">没有匹配的算法名称。</p>
      <p class="algorithm-hint">
        题目须包含所有选中的算法标签{{ hideUnsolvedTags ? '（防剧透开启时，标签筛选仅匹配已完成题目）' : '' }}。
      </p>
    </fieldset>

    <p v-if="showsSampleProblems" class="problem-sample-notice">{{ sampleNotice }}</p>
    <div
      v-if="deleteFeedback"
      class="saver-alert delete-feedback"
      :class="deleteFeedback.type === 'success' ? 'saver-alert-success' : 'saver-alert-error'"
      role="status"
    >
      <span>{{ deleteFeedback.message }}</span>
      <button
        type="button"
        class="alert-close"
        aria-label="关闭提示"
        @click="deleteFeedback = null"
      >
        ×
      </button>
    </div>
    <div class="result-bar">
      <p class="result-count" role="status">共 {{ results.length }} 道题</p>
      <div class="mobile-aside-controls">
        <span class="mobile-progress-pill" aria-label="刷题进度">
          已完成 {{ problemViewStats.completed }}/{{ problemViewStats.total }}
        </span>
        <div class="mobile-status-group" role="group" aria-label="按完成状态筛选">
          <button
            type="button"
            class="mobile-status-btn"
            :class="{ 'is-active': completionFilter === 'all' }"
            :aria-pressed="completionFilter === 'all'"
            @click="completionFilter = 'all'"
          >
            全部
          </button>
          <button
            type="button"
            class="mobile-status-btn"
            :class="{ 'is-active': completionFilter === 'todo' }"
            :aria-pressed="completionFilter === 'todo'"
            @click="completionFilter = 'todo'"
          >
            未完成 ({{ problemViewStats.uncompleted }})
          </button>
          <button
            type="button"
            class="mobile-status-btn"
            :class="{ 'is-active': completionFilter === 'done' }"
            :aria-pressed="completionFilter === 'done'"
            @click="completionFilter = 'done'"
          >
            已完成 ({{ problemViewStats.completed }})
          </button>
        </div>
        <button
          type="button"
          class="mobile-spoiler-btn"
          :class="{ 'is-active': hideUnsolvedTags }"
          :aria-pressed="hideUnsolvedTags"
          @click="toggleHideUnsolvedTags"
        >
          {{ hideUnsolvedTags ? '未完成标签：已隐藏' : '未完成标签：已显示' }}
        </button>
      </div>
    </div>

    <div v-if="results.length" class="table-wrap">
      <table class="problem-results">
        <thead>
          <tr>
            <th scope="col">题目</th>
            <th scope="col">来源</th>
            <th scope="col">难度</th>
            <th scope="col">算法</th>
            <th scope="col">保存时间</th>
            <th scope="col">状态</th>
            <th scope="col">原题</th>
            <th v-if="showDeleteColumn" scope="col">删除</th>
          </tr>
        </thead>
        <tbody>
          <template
            v-for="problem in results"
            :key="`${problem.platform}-${problem.problemId}`"
          >
            <tr :class="{ 'row-completed': problem.completed, 'row-note-open': isNoteExpanded(problem) }">
              <td class="title-cell">
                <a
                  :href="problemHref(problem)"
                  :target="problem.localOnly ? '_blank' : undefined"
                  :rel="problem.localOnly ? 'noopener noreferrer' : undefined"
                >
                  {{ problem.title }}
                </a>
                <SampleBadge v-if="problem.sample" class="problem-title-badge" />
                <span v-if="problem.localOnly" class="local-only-badge">浏览器暂存</span>
                <span class="problem-id">{{ problem.problemId }}</span>
                <button
                  type="button"
                  class="note-toggle-btn"
                  :class="{ 'is-open': isNoteExpanded(problem), 'has-note': Boolean(problem.note) }"
                  :aria-expanded="isNoteExpanded(problem)"
                  :aria-label="isNoteExpanded(problem) ? `收起 ${problem.title} 的备注` : `展开 ${problem.title} 的备注`"
                  :title="isNoteExpanded(problem) ? '收起备注' : '展开备注'"
                  @click="toggleNoteExpanded(problem)"
                >
                  <svg class="note-chevron" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                    <path
                      d="M2.25 4.25 6 8l3.75-3.75"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.6"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span>备注</span>
                  <span v-if="problem.note" class="note-dot" aria-hidden="true" />
                </button>
              </td>
              <td class="platform-cell">
                {{ platformNames[problem.platform] }}
                <small v-if="problem.contest">{{ problem.contest }}</small>
              </td>
              <td class="diff-cell">
                <span
                  v-if="problem.difficulty !== undefined && problem.difficulty !== ''"
                  class="diff-badge"
                  :class="difficultyTierClass(problem.platform, problem.difficulty)"
                >
                  {{ formatDifficultyLabel(problem.platform, problem.difficulty) }}
                </span>
                <span v-else class="muted-text">—</span>
              </td>
              <td class="tags-cell">
                <template v-if="!problem.completed && hideUnsolvedTags">
                  <span
                    class="tag-hidden-badge"
                    title="标记「已完成」后自动显示算法标签，或在右侧栏关闭隐藏"
                  >
                    已隐藏
                  </span>
                </template>
                <div v-else-if="problem.algorithms.length" class="table-tags">
                  <span v-for="id in problem.algorithms" :key="id" class="table-tag">
                    {{ algorithmNames.get(id) ?? id }}
                  </span>
                </div>
                <span v-else class="muted-text">待标注</span>
              </td>
              <td class="saved-at-cell" :title="problem.savedAt || undefined">
                <template v-if="problem.savedAt">
                  <span class="saved-date">{{ splitSavedAt(problem.savedAt).date }}</span>
                  <small v-if="splitSavedAt(problem.savedAt).time" class="saved-time">
                    {{ splitSavedAt(problem.savedAt).time }}
                  </small>
                </template>
                <span v-else class="muted-text">—</span>
              </td>
              <td class="status-cell">
                <button
                  type="button"
                  class="complete-btn"
                  :class="{ 'is-done': problem.completed }"
                  :disabled="togglingKey === problemKey(problem)"
                  :title="problem.completed ? '点击取消已完成标记' : '点击标记为已完成以显示算法标签'"
                  @click="toggleCompleted(problem)"
                >
                  {{ problem.completed ? '✓ 已完成' : '○ 未完成' }}
                </button>
                <small v-if="problem.solutionStatus === 'written'" class="written-hint">
                  {{ statusNames.written }}
                </small>
              </td>
              <td class="action-cell">
                <a
                  :href="problem.problemUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  :aria-label="`${problem.title}的原题`"
                >
                  原题
                </a>
                <button
                  v-if="problem.localOnly"
                  type="button"
                  class="mini-action-btn"
                  title="下载 Markdown"
                  @click="downloadMarkdown(problem)"
                >
                  导出
                </button>
              </td>
              <td v-if="showDeleteColumn" class="delete-cell">
                <template v-if="localFsMode || problem.localOnly">
                  <div v-if="confirmDeleteKey === problemKey(problem)" class="delete-confirm-group">
                    <button
                      type="button"
                      class="delete-btn delete-btn-confirm"
                      :disabled="deletingKey === problemKey(problem)"
                      @click="confirmDelete(problem)"
                    >
                      {{ deletingKey === problemKey(problem) ? '…' : '确认' }}
                    </button>
                    <button
                      type="button"
                      class="delete-btn delete-btn-cancel"
                      :disabled="deletingKey === problemKey(problem)"
                      @click="cancelDelete"
                    >
                      取消
                    </button>
                  </div>
                  <button
                    v-else
                    type="button"
                    class="delete-btn"
                    :aria-label="`删除 ${problem.title}`"
                    @click="requestDelete(problem)"
                  >
                    删除
                  </button>
                </template>
                <span v-else class="muted-text">—</span>
              </td>
            </tr>

            <tr v-if="isNoteExpanded(problem)" class="note-drawer-row">
              <td :colspan="tableColumnCount" class="note-drawer-cell">
                <div class="note-drawer">
                  <div class="note-drawer-head">
                    <div class="note-drawer-title-group">
                      <span class="note-drawer-title">题目备注</span>
                      <span
                        v-if="noteSavedNoticeKey === problemKey(problem) && editingNoteKey !== problemKey(problem)"
                        class="note-saved-badge"
                      >
                        已保存
                      </span>
                      <span v-if="!localFsMode || problem.localOnly" class="note-mode-hint">
                        （保存在当前浏览器）
                      </span>
                    </div>
                    <div class="note-drawer-actions">
                      <template v-if="editingNoteKey === problemKey(problem)">
                        <button
                          type="button"
                          class="note-action-btn note-save-btn"
                          :disabled="savingNoteKey === problemKey(problem)"
                          @click="saveNote(problem)"
                        >
                          {{ savingNoteKey === problemKey(problem) ? '保存中…' : '保存' }}
                        </button>
                        <button
                          type="button"
                          class="note-action-btn note-cancel-btn"
                          :disabled="savingNoteKey === problemKey(problem)"
                          @click="cancelEditNote"
                        >
                          取消
                        </button>
                      </template>
                      <button
                        v-else
                        type="button"
                        class="note-action-btn note-edit-btn"
                        @click="startEditNote(problem)"
                      >
                        修改
                      </button>
                    </div>
                  </div>

                  <div v-if="editingNoteKey === problemKey(problem)" class="note-editor">
                    <textarea
                      v-model="editingNoteDraft"
                      :data-note-key="problemKey(problem)"
                      class="note-textarea"
                      rows="3"
                      placeholder="输入这道题的思路、关键结论、易错点或复盘记录…（支持 Ctrl+Enter 快速保存）"
                      :disabled="savingNoteKey === problemKey(problem)"
                      @keydown.ctrl.enter.prevent="saveNote(problem)"
                      @keydown.meta.enter.prevent="saveNote(problem)"
                    />
                    <p v-if="noteError[problemKey(problem)]" class="note-error" role="alert">
                      {{ noteError[problemKey(problem)] }}
                    </p>
                  </div>
                  <div v-else-if="problem.note" class="note-content">{{ problem.note }}</div>
                  <p v-else class="note-empty">暂无备注，点击右上角「修改」直接添加备注。</p>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
    <p v-else>没有符合当前条件的题目。</p>
  </section>
</template>

<style scoped>
.problem-filter {
  margin: 24px 0;
}

.problem-saver {
  margin-bottom: 24px;
  padding: 16px 18px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
}

.saver-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.saver-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 16px !important;
  font-weight: 700;
}

.saver-mode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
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
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.saver-desc {
  margin: 6px 0 12px;
  color: var(--vp-c-text-2);
  font-size: 13px;
  line-height: 1.5;
}

.saver-input-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.saver-input-row input {
  flex: 1 1 280px;
  min-width: 0;
  padding: 8px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 14px;
}

.btn-primary,
.btn-secondary {
  padding: 8px 14px;
  border-radius: 6px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 0.15s, border-color 0.15s, background-color 0.15s;
}

.btn-primary {
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .btn-primary {
  color: #161618;
}

.btn-secondary {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}

.btn-sm {
  padding: 6px 10px;
  font-size: 13px;
}

.btn-primary:disabled,
.btn-secondary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.saver-alert {
  margin: 12px 0 0;
  padding: 10px 12px;
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.5;
}

.saver-alert-error {
  border: 1px solid rgba(239, 68, 68, 0.35);
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
}

.dark .saver-alert-error {
  color: #f87171;
}

.saver-alert-warn {
  border: 1px solid rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.1);
  color: #b45309;
}

.dark .saver-alert-warn {
  color: #fbbf24;
}

.saver-alert-success {
  border: 1px solid rgba(16, 185, 129, 0.35);
  background: rgba(16, 185, 129, 0.09);
  color: var(--vp-c-text-1);
}

.success-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.alert-close {
  padding: 0 4px;
  border: none;
  background: none;
  color: var(--vp-c-text-2);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.success-meta,
.success-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
  font-size: 12.5px;
}

.file-path-hint {
  color: var(--vp-c-text-2);
}

.saver-preview {
  margin-top: 14px;
  padding: 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
}

.preview-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  font-size: 13px;
}

.platform-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}

.preview-id {
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
}

.preview-ext {
  margin-left: auto;
  font-size: 13px;
}

.preview-warnings {
  margin: 8px 0 12px;
  padding: 8px 12px 8px 26px;
  border-radius: 6px;
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
  font-size: 12.5px;
}

.preview-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 10px;
}

@media (max-width: 640px) {
  .preview-grid {
    grid-template-columns: 1fr;
  }
}

.preview-grid label,
.preview-note-label,
.field-label {
  display: block;
  font-size: 13px;
  font-weight: 600;
}

.preview-grid input,
.preview-note-label input,
.tag-picker-controls input {
  display: block;
  width: 100%;
  margin-top: 4px;
  padding: 7px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 13.5px;
}

.preview-tags {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--vp-c-divider);
}

.preview-tags-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.tag-count,
.tag-empty-hint {
  margin: 4px 0;
  color: var(--vp-c-text-2);
  font-size: 12.5px;
}

.selected-tag-chips,
.unmapped-tags,
.draft-tag-pool {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.unmapped-tags {
  align-items: center;
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--vp-c-text-2);
}

.tag-picker-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
  margin: 10px 0 8px;
}

@media (max-width: 640px) {
  .tag-picker-controls {
    grid-template-columns: 1fr;
  }
}

.custom-tag-row {
  display: flex;
  gap: 6px;
  align-items: flex-end;
}

.custom-tag-row input {
  flex: 1 1 auto;
}

.draft-tag-pool {
  max-height: 136px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
}

.tag-chip {
  padding: 3px 9px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12.5px;
  cursor: pointer;
}

.tag-chip-active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}

.tag-chip-new {
  border-color: #10b981;
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
  font-weight: 600;
}

.dark .tag-chip-new {
  color: #34d399;
}

.preview-note-label {
  margin-top: 12px;
}

.preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

/* 筛选区域 */
.filters {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 14px;
}

.difficulty-filters {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  margin-top: 12px;
}

@media (max-width: 640px) {
  .filters,
  .difficulty-filters {
    grid-template-columns: 1fr;
  }
}

.filters label,
.difficulty-filters label,
.algorithm-filter-head label {
  display: block;
  font-size: 14px;
  font-weight: 600;
}

.filters input,
.filters select,
.difficulty-filters input,
.algorithm-filter input[type='search'] {
  display: block;
  width: 100%;
  height: 40px;
  box-sizing: border-box;
  margin-top: 4px;
  padding: 6px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 14px;
  line-height: 1.4;
}

.filters select {
  display: inline-block;
  appearance: none;
  -webkit-appearance: none;
  padding-right: 30px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%236b7280' d='M2.5 4.5 6 8l3.5-3.5z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  background-size: 12px 12px;
}

.problem-filter :is(input, select, button):focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.algorithm-filter {
  margin: 18px 0;
  padding: 12px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
}

.algorithm-filter legend {
  padding: 0 6px;
  font-weight: 600;
}

.algorithm-filter-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.link-btn {
  padding: 0;
  border: none;
  background: none;
  color: var(--vp-c-brand-1);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.link-btn:hover {
  text-decoration: underline;
}

.algorithm-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.algorithm-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  cursor: pointer;
  font-size: 13.5px;
}

.algorithm-option input {
  appearance: auto;
  accent-color: var(--vp-c-brand-1);
}

.problem-filter .algorithm-hint,
.problem-filter .result-count {
  margin: 8px 0;
  color: var(--vp-c-text-2);
  font-size: 13px;
}

.problem-filter .problem-sample-notice {
  margin: 16px 0 8px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--vp-c-default-soft);
  font-size: 14px;
}

.problem-title-badge {
  margin-inline-start: 6px;
}

.local-only-badge {
  display: inline-block;
  margin-inline-start: 6px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(59, 130, 246, 0.14);
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
}

.dark .local-only-badge {
  color: #60a5fa;
}

.table-wrap {
  overflow-x: auto;
}

.problem-results {
  display: table;
  width: 100%;
  margin-top: 8px;
  font-size: 13px;
  border-collapse: collapse;
}

.problem-results :is(th, td) {
  padding: 8px 7px;
  vertical-align: middle;
}

.title-cell {
  min-width: 8rem;
}

.platform-cell,
.diff-cell,
.saved-at-cell,
.status-cell,
.action-cell,
.delete-cell {
  white-space: nowrap;
}

.delete-feedback {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.delete-confirm-group {
  display: inline-flex;
  gap: 4px;
}

.delete-btn {
  padding: 2px 8px;
  border: 1px solid rgba(239, 68, 68, 0.35);
  border-radius: 5px;
  background: transparent;
  color: #dc2626;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s, border-color 0.15s, color 0.15s;
}

.delete-btn:hover {
  background: rgba(239, 68, 68, 0.1);
}

.dark .delete-btn {
  border-color: rgba(248, 113, 113, 0.4);
  color: #f87171;
}

.delete-btn-confirm {
  border-color: #dc2626;
  background: #dc2626;
  color: #fff;
}

.delete-btn-confirm:hover {
  background: #b91c1c;
}

.dark .delete-btn-confirm {
  border-color: #ef4444;
  background: #ef4444;
  color: #fff;
}

.delete-btn-cancel {
  border-color: var(--vp-c-divider);
  color: var(--vp-c-text-2);
}

.delete-btn-cancel:hover {
  background: var(--vp-c-default-soft);
}

.delete-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.saved-at-cell {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--vp-c-text-2);
}

.saved-date {
  display: block;
}

.problem-id,
.problem-results small {
  display: block;
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  line-height: 1.3;
}

.muted-text {
  color: var(--vp-c-text-3);
}

.tags-cell {
  min-width: 5.5rem;
}

.table-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.table-tag {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-1);
  font-size: 11.5px;
  white-space: nowrap;
}

/* CF / AtCoder 难度分级色标 */
.diff-badge {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.diff-gray {
  background: rgba(128, 128, 128, 0.16);
  color: #666;
}
.dark .diff-gray {
  color: #b8b8b8;
}

.diff-brown {
  background: rgba(128, 64, 0, 0.15);
  color: #804000;
}
.dark .diff-brown {
  color: #d9935a;
}

.diff-green {
  background: rgba(0, 128, 0, 0.14);
  color: #008000;
}
.dark .diff-green {
  color: #4ade80;
}

.diff-cyan {
  background: rgba(3, 168, 158, 0.16);
  color: #028a82;
}
.dark .diff-cyan {
  color: #2dd4bf;
}

.diff-blue {
  background: rgba(37, 99, 235, 0.15);
  color: #1d4ed8;
}
.dark .diff-blue {
  color: #60a5fa;
}

.diff-violet {
  background: rgba(170, 0, 170, 0.15);
  color: #9333ea;
}
.dark .diff-violet {
  color: #c084fc;
}

.diff-yellow {
  background: rgba(192, 192, 0, 0.2);
  color: #997a00;
}
.dark .diff-yellow {
  color: #facc15;
}

.diff-orange {
  background: rgba(255, 140, 0, 0.18);
  color: #c25e00;
}
.dark .diff-orange {
  color: #fb923c;
}

.diff-red {
  background: rgba(239, 68, 68, 0.16);
  color: #dc2626;
}
.dark .diff-red {
  color: #f87171;
}

.mini-action-btn {
  margin-left: 6px;
  padding: 1px 6px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  cursor: pointer;
}

.mini-action-danger {
  color: #dc2626;
}

.dark .mini-action-danger {
  color: #f87171;
}

.result-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mobile-aside-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.mobile-progress-pill {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
}

.mobile-status-group {
  display: inline-flex;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  overflow: hidden;
  background: var(--vp-c-bg-soft);
}

.mobile-status-btn {
  padding: 3px 9px;
  border: 0;
  background: transparent;
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.mobile-status-btn + .mobile-status-btn {
  border-left: 1px solid var(--vp-c-divider);
}

.mobile-status-btn.is-active {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.mobile-spoiler-btn {
  padding: 4px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.mobile-spoiler-btn.is-active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.preview-tags-meta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.blind-save-notice {
  padding: 10px 12px;
  border: 1px dashed var(--vp-c-brand-1);
  border-radius: 8px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-text-1);
  font-size: 12.5px;
  line-height: 1.5;
}

@media (min-width: 1280px) {
  .mobile-aside-controls {
    display: none;
  }
}

.row-completed {
  background: rgba(16, 185, 129, 0.045);
}

.tag-hidden-badge {
  display: inline-block;
  padding: 2px 8px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-3);
  font-size: 11.5px;
  user-select: none;
}

.complete-btn {
  padding: 2px 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s, color 0.15s;
}

.complete-btn:hover {
  border-color: #10b981;
  color: #059669;
}

.dark .complete-btn:hover {
  color: #34d399;
}

.complete-btn.is-done {
  border-color: rgba(16, 185, 129, 0.45);
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
}

.dark .complete-btn.is-done {
  color: #34d399;
}

.complete-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.written-hint {
  margin-top: 2px;
  text-align: center;
}

/* 可伸展备注按钮与展开面板 */
.note-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-top: 5px;
  padding: 1px 7px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 11px;
  line-height: 1.5;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background-color 0.15s;
}

.note-toggle-btn:hover,
.note-toggle-btn.is-open {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.note-toggle-btn.has-note {
  color: var(--vp-c-text-1);
}

.note-chevron {
  transition: transform 0.18s ease;
}

.note-toggle-btn.is-open .note-chevron {
  transform: rotate(180deg);
}

.note-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--vp-c-brand-1);
}

.row-note-open td {
  border-bottom-color: transparent;
}

.note-drawer-row {
  background: var(--vp-c-bg-soft) !important;
}

.note-drawer-cell {
  padding: 0 10px 10px !important;
  border-top: none !important;
}

.note-drawer {
  padding: 10px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
}

.note-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.note-drawer-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.note-drawer-title {
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 700;
}

.note-saved-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
  font-size: 11px;
  font-weight: 600;
}

.dark .note-saved-badge {
  color: #34d399;
}

.note-mode-hint {
  color: var(--vp-c-text-3);
  font-size: 11.5px;
}

.note-drawer-actions {
  display: inline-flex;
  gap: 6px;
}

.note-action-btn {
  padding: 2px 10px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s, border-color 0.15s, background-color 0.15s;
}

.note-edit-btn,
.note-cancel-btn {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
}

.note-edit-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.note-save-btn {
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .note-save-btn {
  color: #161618;
}

.note-action-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.note-content {
  color: var(--vp-c-text-1);
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.note-empty {
  margin: 0 !important;
  color: var(--vp-c-text-3);
  font-size: 12.5px;
}

.note-textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.55;
  resize: vertical;
}

.note-error {
  margin: 6px 0 0 !important;
  color: #dc2626;
  font-size: 12px;
}

.dark .note-error {
  color: #f87171;
}
</style>
