<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { withBase } from 'vitepress'
import { data as homeOverview, type HomeFeedItem } from '../home-overview.data'
import {
  computeDataSignature,
  readVersionedSnapshot,
  writeVersionedSnapshot
} from '../browser-snapshot'
import { builtOvoDataRef } from '../ovo-store'
import {
  normalizeOvoData,
  ovoHypeLabels,
  workMatchesMajor,
  type OvoData,
  type OvoWork
} from '../ovo-types'
import { platformNames, type Platform } from '../problem-platforms'
import { builtProblemsRef, hideUnsolvedTags, initProblemViewPrefs } from '../problems-store'
import { builtTodosRef } from '../todos-store'
import {
  formatTodoTimestamp,
  normalizeTodoList,
  todoPriorityLabels,
  type TodoItem,
  type TodoPriority
} from '../todo-types'

type FeedTabId = 'notes' | 'templates' | 'problems'

const TODO_STORAGE_KEY = 'zzc_life_todos_v1'
const OVO_STORAGE_KEY = 'zzc_life_ovo_v1'
const priorityRank: Record<TodoPriority, number> = { high: 0, medium: 1, low: 2 }

const uid = useId()
const activeFeedTab = ref<FeedTabId>('notes')
const activeOvoFilter = ref<string>('featured')

const runtimeTodos = ref<TodoItem[] | null>(null)
const todoLocalFsMode = ref(false)
const togglingTodoId = ref<string | null>(null)

const runtimeOvoData = ref<OvoData | null>(null)
const brokenPosterIds = ref<Set<string>>(new Set())

const tabRefs = ref<Array<HTMLButtonElement | null>>([])

function todoApiUrl(endpoint: string): string {
  return withBase(`/__todo-api/${endpoint}`)
}

function ovoApiUrl(endpoint: string): string {
  return withBase(`/__ovo-api/${endpoint}`)
}

function loadBrowserTodos(): TodoItem[] | null {
  const baseHash = computeDataSignature(builtTodosRef.value)
  return readVersionedSnapshot(TODO_STORAGE_KEY, baseHash, normalizeTodoList).data
}

function persistBrowserTodos(list: TodoItem[]) {
  const baseHash = computeDataSignature(builtTodosRef.value)
  writeVersionedSnapshot(TODO_STORAGE_KEY, baseHash, list)
}

function loadBrowserOvo(): OvoData | null {
  const baseHash = computeDataSignature(builtOvoDataRef.value)
  return readVersionedSnapshot(OVO_STORAGE_KEY, baseHash, normalizeOvoData).data
}

async function hydrateTodos() {
  if (import.meta.env.DEV) {
    try {
      const healthRes = await fetch(todoApiUrl('health'), { cache: 'no-store' })
      if (healthRes.ok) {
        const health = (await healthRes.json()) as { ok?: boolean; mode?: string }
        todoLocalFsMode.value = health.ok === true && health.mode === 'local-fs'
      }
    } catch {
      todoLocalFsMode.value = false
    }

    if (todoLocalFsMode.value) {
      try {
        const listRes = await fetch(todoApiUrl('list'), { cache: 'no-store' })
        if (listRes.ok) {
          const payload = (await listRes.json()) as { ok?: boolean; todos?: TodoItem[] }
          if (payload.ok && Array.isArray(payload.todos)) {
            runtimeTodos.value = normalizeTodoList(payload.todos)
          }
        }
      } catch {
        // Keep builtTodosRef
      }
      return
    }
  }

  todoLocalFsMode.value = false
  const cachedTodos = loadBrowserTodos()
  if (cachedTodos) {
    runtimeTodos.value = cachedTodos
  }
}

async function hydrateOvo() {
  if (import.meta.env.DEV) {
    let ovoFs = false
    try {
      const healthRes = await fetch(ovoApiUrl('health'), { cache: 'no-store' })
      if (healthRes.ok) {
        const health = (await healthRes.json()) as { ok?: boolean; mode?: string }
        ovoFs = health.ok === true && health.mode === 'local-fs'
      }
    } catch {
      ovoFs = false
    }

    if (ovoFs) {
      try {
        const dataRes = await fetch(ovoApiUrl('data'), { cache: 'no-store' })
        if (dataRes.ok) {
          const payload = (await dataRes.json()) as { ok?: boolean; data?: unknown }
          if (payload.ok && payload.data) {
            runtimeOvoData.value = normalizeOvoData(payload.data)
          }
        }
      } catch {
        // Keep builtOvoDataRef
      }
      return
    }
  }

  const cachedOvo = loadBrowserOvo()
  if (cachedOvo) {
    runtimeOvoData.value = cachedOvo
  }
}

onMounted(async () => {
  initProblemViewPrefs()
  await Promise.all([hydrateTodos(), hydrateOvo()])
})

// ---- Todos Data & Interaction ----
const allTodos = computed<TodoItem[]>(() => runtimeTodos.value ?? builtTodosRef.value)

const todoStats = computed(() => {
  const total = allTodos.value.length
  const completed = allTodos.value.filter(item => item.completed).length
  const active = total - completed
  return { total, completed, active }
})

const displayTodos = computed<TodoItem[]>(() => {
  const sorted = [...allTodos.value].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1
    const pDiff = priorityRank[a.priority] - priorityRank[b.priority]
    if (pDiff !== 0) return pDiff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
  const activeOnly = sorted.filter(item => !item.completed)
  if (activeOnly.length > 0) {
    return activeOnly.slice(0, 4)
  }
  return sorted.slice(0, 3)
})

const remainingActiveTodos = computed(() =>
  Math.max(0, todoStats.value.active - displayTodos.value.filter(t => !t.completed).length)
)

async function toggleTodoCompletion(todo: TodoItem) {
  if (togglingTodoId.value) return
  const nextCompleted = !todo.completed
  togglingTodoId.value = todo.id

  if (todoLocalFsMode.value) {
    try {
      const res = await fetch(todoApiUrl('update'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: todo.id, completed: nextCompleted })
      })
      if (res.ok) {
        const payload = (await res.json()) as { ok?: boolean; todos?: TodoItem[] }
        if (payload.ok && Array.isArray(payload.todos)) {
          runtimeTodos.value = normalizeTodoList(payload.todos)
          togglingTodoId.value = null
          return
        }
      }
    } catch {
      // Fall through to client state update if dev API fails unexpectedly
    }
  }

  const nextList = allTodos.value.map(item =>
    item.id === todo.id
      ? { ...item, completed: nextCompleted, updatedAt: formatTodoTimestamp() }
      : item
  )
  runtimeTodos.value = nextList
  persistBrowserTodos(nextList)
  togglingTodoId.value = null
}

// ---- OVO Data & Curated Selection ----
const ovoData = computed<OvoData>(() => runtimeOvoData.value ?? builtOvoDataRef.value)

const ovoCategoriesWithCounts = computed(() =>
  ovoData.value.categories
    .map(cat => ({
      id: cat.id,
      name: cat.name,
      count: ovoData.value.works.filter(work => workMatchesMajor(work, cat.id)).length
    }))
    .filter(cat => cat.count > 0)
)

const anticipatedWorks = computed<OvoWork[]>(() =>
  ovoData.value.works.filter(work => work.anticipated === true)
)

const primaryAnticipated = computed<OvoWork | null>(() => anticipatedWorks.value[0] ?? null)

function pickCuratedOvoWorks(works: OvoWork[]): OvoWork[] {
  const released = works.filter(work => !work.anticipated)
  const pool = released.length >= 4 ? released : works
  const picked: OvoWork[] = []
  const seen = new Set<string>()

  const pickFromCategory = (categoryId: string, maxCount: number) => {
    const candidates = pool.filter(w => !seen.has(w.id) && workMatchesMajor(w, categoryId))
    // Prefer items with personal notes and poster artwork for a rich homepage showcase
    const ranked = [
      ...candidates.filter(w => Boolean(w.poster) && Boolean(w.note)),
      ...candidates.filter(w => Boolean(w.poster) && !w.note),
      ...candidates.filter(w => !w.poster)
    ]
    for (const work of ranked) {
      if (maxCount <= 0) break
      if (seen.has(work.id)) continue
      seen.add(work.id)
      picked.push(work)
      maxCount -= 1
    }
  }

  // Balanced cross-category mix derived dynamically from actual OVO categories
  const activeCatIds = ovoData.value.categories.map(c => c.id)
  if (activeCatIds.length > 0) {
    const quota = activeCatIds.length <= 2 ? 2 : 1
    // First pass: at least 1 from each category; give extra slot to first non-empty category if < 4
    for (const catId of activeCatIds) {
      if (picked.length >= 4) break
      pickFromCategory(catId, quota)
    }
    if (picked.length < 4) {
      for (const catId of activeCatIds) {
        if (picked.length >= 4) break
        pickFromCategory(catId, 1)
      }
    }
  }

  for (const work of pool) {
    if (picked.length >= 4) break
    if (!seen.has(work.id)) {
      seen.add(work.id)
      picked.push(work)
    }
  }

  return picked.slice(0, 4)
}

const displayedOvoWorks = computed<OvoWork[]>(() => {
  const works = ovoData.value.works
  if (activeOvoFilter.value === 'featured') {
    return pickCuratedOvoWorks(works)
  }
  const matching = works.filter(work => workMatchesMajor(work, activeOvoFilter.value))
  const releasedFirst = [
    ...matching.filter(w => !w.anticipated),
    ...matching.filter(w => w.anticipated)
  ]
  return releasedFirst.slice(0, 4)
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

function getWorkCategoryLabel(work: OvoWork): string {
  const firstTag = work.tags[0]
  if (!firstTag) return '收藏'
  const cat = ovoData.value.categories.find(c => c.id === firstTag.categoryId)
  if (!cat) return '收藏'
  const firstSubId = firstTag.subcategoryIds[0]
  const sub = firstSubId ? cat.subcategories.find(s => s.id === firstSubId) : undefined
  return sub ? `${cat.name} · ${sub.name}` : cat.name
}

function getWorkSummary(work: OvoWork): string {
  if (work.note) return work.note
  if (work.anticipated) {
    if (work.expectedRelease) return `预计 ${work.expectedRelease}`
    if (work.hypeLevel) return ovoHypeLabels[work.hypeLevel]
    return '已加入期待清单'
  }
  const firstTag = work.tags[0]
  if (firstTag) {
    const cat = ovoData.value.categories.find(c => c.id === firstTag.categoryId)
    if (cat) {
      const subNames = firstTag.subcategoryIds
        .map(id => cat.subcategories.find(s => s.id === id)?.name)
        .filter(Boolean)
        .slice(0, 2)
      if (subNames.length > 0) return subNames.join(' · ')
      return `${cat.name}收藏`
    }
  }
  return 'OVO 兴趣档案'
}

// ---- Feed Tabs Data ----
const platformShortLabels: Record<Platform, string> = {
  atcoder: 'AT',
  codeforces: 'CF',
  leetcode: 'LC'
}

const problemFeedRows = computed<HomeFeedItem[]>(() => {
  const sorted = [...builtProblemsRef.value].sort((a, b) => {
    const timeDiff = (b.savedAt ?? '').localeCompare(a.savedAt ?? '')
    if (timeDiff !== 0) return timeDiff
    return a.problemId.localeCompare(b.problemId)
  })

  const items: HomeFeedItem[] = sorted.slice(0, 4).map(problem => {
    const platformShort = platformShortLabels[problem.platform] ?? platformNames[problem.platform]
    const diffLabel = problem.difficulty !== undefined ? `${platformShort} ${problem.difficulty}` : platformShort
    const statusText = problem.solutionStatus === 'written' ? '已写题解' : '已收录'
    const shouldHideTags = hideUnsolvedTags.value && !problem.completed
    const meta = shouldHideTags
      ? `${statusText} · 标签已防剧透`
      : problem.contest
        ? `${problem.contest} · ${statusText}`
        : statusText

    return {
      tag: diffLabel,
      tone: problem.platform === 'codeforces' ? 'amber' : problem.platform === 'atcoder' ? 'indigo' : 'teal',
      title: `${problem.problemId} — ${problem.title}`,
      meta,
      href: problem.url
    }
  })

  if (items.length < 3) {
    items.push({
      tag: '三大 OJ',
      tone: 'teal',
      title: '前往题库按平台、算法标签与难度筛选题目（支持防剧透）',
      meta: 'AtCoder / CF / LeetCode',
      href: '/algo/problems/'
    })
  }

  return items
})

const feedTabs: { id: FeedTabId; label: string; moreHref: string; moreSrText: string }[] = [
  { id: 'notes', label: '精选笔记', moreHref: '/notes/algorithm/', moreSrText: '精选笔记' },
  { id: 'templates', label: '高频模板', moreHref: '/algo/templates/', moreSrText: '高频模板' },
  { id: 'problems', label: '最近收题', moreHref: '/algo/problems/', moreSrText: '题目列表' }
]

const currentFeedMeta = computed(
  () => feedTabs.find(tab => tab.id === activeFeedTab.value) ?? feedTabs[0]
)

function getFeedItems(tabId: FeedTabId): HomeFeedItem[] {
  if (tabId === 'notes') return homeOverview.featuredNotes
  if (tabId === 'templates') return homeOverview.templateRows
  return problemFeedRows.value
}

function selectFeedTab(tabId: FeedTabId, moveFocus = false) {
  activeFeedTab.value = tabId
  if (moveFocus) {
    const idx = feedTabs.findIndex(tab => tab.id === tabId)
    tabRefs.value[idx]?.focus()
  }
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  let nextIndex = -1
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % feedTabs.length
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + feedTabs.length) % feedTabs.length
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = feedTabs.length - 1

  if (nextIndex >= 0) {
    event.preventDefault()
    selectFeedTab(feedTabs[nextIndex].id, true)
  }
}

// ---- Section Navigation Cards (Public 3 Pillars; Private Space stays in Sidebar) ----
const topOvoCategoryChips = computed(() =>
  [...ovoCategoriesWithCounts.value]
    .sort((a, b) => b.count - a.count)
    .slice(0, 2)
    .map(cat => ({
      label: `${cat.name} ${cat.count}`,
      href: '/life/ovo/'
    }))
)

const sectionCards = computed(() => [
  {
    title: '算法库',
    href: '/algo/',
    tone: 'indigo',
    icon: 'algo',
    badge: `${homeOverview.stats.templateLevelCount} 级板子`,
    brief: '专题整理、C++ 模板与 OJ 刷题库',
    chips: [
      { label: '专题整理', href: '/algo/topics/' },
      { label: 'A–E 级模板', href: '/algo/templates/' },
      { label: '筛选题目', href: '/algo/problems/' },
      { label: 'Codeforces', href: '/algo/problems/codeforces/' }
    ]
  },
  {
    title: '笔记',
    href: '/notes/',
    tone: 'teal',
    icon: 'notes',
    badge: `${homeOverview.stats.noteCount} 篇`,
    brief: '系统化原理推导与 VP 赛后复盘',
    chips: [
      { label: '数学', href: '/notes/algorithm/math/' },
      { label: '动态规划', href: '/notes/algorithm/dp/' },
      { label: '数据结构', href: '/notes/algorithm/data-structures/' },
      { label: 'VP 复盘', href: '/notes/contests/' }
    ]
  },
  {
    title: '生活',
    href: '/life/',
    tone: 'amber',
    icon: 'life',
    badge: `${ovoData.value.works.length} 部收藏`,
    brief: '待办进度管理与 OVO 兴趣档案',
    chips: [
      { label: '待办清单', href: '/life/todo/' },
      { label: 'OVO 兴趣馆', href: '/life/ovo/' },
      ...topOvoCategoryChips.value
    ]
  }
])

const hotTopicLinks = [
  { label: '数论', href: '/notes/algorithm/math/number-theory/' },
  { label: '组合数学', href: '/notes/algorithm/math/combinatorics/' },
  { label: '动态规划', href: '/notes/algorithm/dp/' },
  { label: '线段树', href: '/notes/algorithm/data-structures/segment-tree/' },
  { label: '莫队', href: '/notes/algorithm/data-structures/mo/' },
  { label: '计算几何', href: '/algo/topics/geometry/' }
]
</script>

<template>
  <div class="home-dashboard">
    <!-- ===========================================================
         ZONE 1: HERO IDENTITY + QUICK ACTIONS + SITE METRICS
         =========================================================== -->
    <section class="home-section home-hero">
      <div class="home-hero-top">
        <div class="home-hero-copy">
          <div class="home-eyebrow">
            <span class="home-eyebrow-dot" aria-hidden="true" />
            <span>ZZC PERSONAL KNOWLEDGE BASE</span>
          </div>
          <h1 class="home-welcome">欢迎看望ZZC</h1>
          <p class="home-subtitle">
            个人算法笔记、分级 C++ 模板、OJ 刷题记录与日常兴趣档案馆。
          </p>
        </div>

        <div class="home-hero-actions">
          <a :href="withBase('/algo/')" class="home-btn home-btn-primary">
            <span>进入算法库</span>
            <span aria-hidden="true">→</span>
          </a>
          <a :href="withBase('/notes/')" class="home-btn home-btn-secondary">
            <span>查看学习笔记</span>
          </a>
        </div>
      </div>

      <div class="home-kpi-grid">
        <a :href="withBase('/algo/topics/')" class="home-kpi-card">
          <div class="home-kpi-head">
            <span class="home-kpi-label">算法专题与词表</span>
            <span class="home-kpi-dot dot-indigo" aria-hidden="true" />
          </div>
          <div class="home-kpi-metric">
            <strong class="home-kpi-value">{{ homeOverview.stats.topicCount }}</strong>
            <span class="home-kpi-unit">篇专题 · {{ homeOverview.stats.algorithmCount }} 词条</span>
          </div>
        </a>

        <a :href="withBase('/algo/templates/')" class="home-kpi-card">
          <div class="home-kpi-head">
            <span class="home-kpi-label">C++ 模板分级</span>
            <span class="home-kpi-dot dot-teal" aria-hidden="true" />
          </div>
          <div class="home-kpi-metric">
            <strong class="home-kpi-value">A–E</strong>
            <span class="home-kpi-unit">
              {{ homeOverview.stats.templateLevelCount }} 级 · {{ homeOverview.stats.templateSectionCount }} 组板子
            </span>
          </div>
        </a>

        <a :href="withBase('/notes/algorithm/')" class="home-kpi-card">
          <div class="home-kpi-head">
            <span class="home-kpi-label">系统学习笔记</span>
            <span class="home-kpi-dot dot-rose" aria-hidden="true" />
          </div>
          <div class="home-kpi-metric">
            <strong class="home-kpi-value">{{ homeOverview.stats.noteCount }}</strong>
            <span class="home-kpi-unit">篇推导 · {{ homeOverview.stats.learningCategoryCount }} 大板块</span>
          </div>
        </a>

        <a :href="withBase('/life/ovo/')" class="home-kpi-card">
          <div class="home-kpi-head">
            <span class="home-kpi-label">OVO 兴趣收藏</span>
            <span class="home-kpi-dot dot-amber" aria-hidden="true" />
          </div>
          <div class="home-kpi-metric">
            <strong class="home-kpi-value">{{ ovoData.works.length }}</strong>
            <span class="home-kpi-unit">部收藏 · {{ todoStats.active }} 项待办</span>
          </div>
        </a>
      </div>
    </section>

    <!-- ===========================================================
         ZONE 2: 3-COLUMN CORE SECTIONS BENTO (ALGO / NOTES / LIFE)
         =========================================================== -->
    <section class="home-section">
      <div class="home-section-head">
        <div>
          <div class="home-section-eyebrow">SECTIONS</div>
          <h2 class="home-section-title">站内导览</h2>
        </div>
        <p class="home-section-hint">点击卡片或底部快捷标签直达对应分区</p>
      </div>

      <div class="home-bento-grid">
        <article
          v-for="card in sectionCards"
          :key="card.href"
          class="home-nav-card"
          :class="`tone-${card.tone}`"
        >
          <div class="home-nav-top">
            <div class="home-nav-main">
              <div class="home-icon-box" aria-hidden="true">
                <!-- algo -->
                <svg
                  v-if="card.icon === 'algo'"
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <circle cx="12" cy="5" r="2.5" />
                  <circle cx="6" cy="18" r="2.5" />
                  <circle cx="18" cy="18" r="2.5" />
                  <path d="M10.8 7.2 7.2 15.8M13.2 7.2l3.6 8.6M8.5 18h7" />
                </svg>
                <!-- notes -->
                <svg
                  v-else-if="card.icon === 'notes'"
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
                </svg>
                <!-- life -->
                <svg
                  v-else
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <rect x="2" y="5" width="20" height="14" rx="3" />
                  <path d="m10 9.5 5 2.5-5 2.5z" />
                </svg>
              </div>

              <div class="home-nav-heading">
                <div class="home-nav-title-row">
                  <h3 class="home-nav-title">
                    <a :href="withBase(card.href)" class="home-nav-link">{{ card.title }}</a>
                  </h3>
                  <span class="home-nav-badge">{{ card.badge }}</span>
                </div>
                <p class="home-nav-brief">{{ card.brief }}</p>
              </div>
            </div>
            <span class="home-arrow" aria-hidden="true">→</span>
          </div>

          <div class="home-chips">
            <a
              v-for="chip in card.chips"
              :key="`${card.href}-${chip.label}`"
              :href="withBase(chip.href)"
              class="home-chip"
            >
              {{ chip.label }}
            </a>
          </div>
        </article>
      </div>
    </section>

    <!-- ===========================================================
         ZONE 3: DYNAMIC CONTENT PREVIEW (7:5 ASYMMETRIC SPLIT)
         =========================================================== -->
    <section class="home-section">
      <div class="home-section-head">
        <div>
          <div class="home-section-eyebrow">HIGHLIGHTS &amp; FOCUS</div>
          <h2 class="home-section-title">内容精选与近期聚焦</h2>
        </div>
        <p class="home-section-hint">精选笔记、模板收题与近期待办进度</p>
      </div>

      <div class="home-split-grid">
        <!-- Left Panel: Accessible Tabbed Feed -->
        <div class="home-panel home-feed-panel">
          <div class="home-panel-bar">
            <div class="home-tablist" role="tablist" aria-label="站内内容切换">
              <button
                v-for="(tab, idx) in feedTabs"
                :key="tab.id"
                :id="`${uid}-tab-${tab.id}`"
                :ref="el => { tabRefs[idx] = el as HTMLButtonElement | null }"
                type="button"
                role="tab"
                class="home-tab-btn"
                :aria-selected="activeFeedTab === tab.id ? 'true' : 'false'"
                :tabindex="activeFeedTab === tab.id ? 0 : -1"
                @click="selectFeedTab(tab.id)"
                @keydown="handleTabKeydown($event, idx)"
              >
                {{ tab.label }}
              </button>
            </div>

            <a :href="withBase(currentFeedMeta.moreHref)" class="home-inline-link">
              查看全部<span class="visually-hidden">{{ currentFeedMeta.moreSrText }}</span>
              <span aria-hidden="true"> →</span>
            </a>
          </div>

          <div class="home-tabpanels">
            <div
              v-for="tab in feedTabs"
              :key="tab.id"
              role="tabpanel"
              :aria-labelledby="`${uid}-tab-${tab.id}`"
              :hidden="activeFeedTab === tab.id ? undefined : 'until-found'"
              class="home-tabpanel"
              @beforematch="selectFeedTab(tab.id)"
            >
              <ul class="home-feed-list" role="list">
                <li
                  v-for="item in getFeedItems(tab.id)"
                  :key="`${tab.id}-${item.href}-${item.title}`"
                  class="home-feed-item"
                >
                  <a :href="withBase(item.href)" class="home-feed-row">
                    <span class="home-feed-left">
                      <span class="home-pill" :class="`pill-${item.tone}`">{{ item.tag }}</span>
                      <span class="home-feed-title">{{ item.title }}</span>
                    </span>
                    <span class="home-feed-meta">{{ item.meta }}</span>
                  </a>
                </li>
              </ul>
            </div>
          </div>

          <div class="home-hot-topics">
            <span class="home-hot-label">常用专题：</span>
            <a
              v-for="topic in hotTopicLinks"
              :key="topic.href"
              :href="withBase(topic.href)"
              class="home-chip"
            >
              {{ topic.label }}
            </a>
          </div>
        </div>

        <!-- Right Panel: Active Todos + Anticipated OVO Work -->
        <div class="home-right-col">
          <div class="home-panel home-todo-panel">
            <div class="home-panel-bar">
              <div class="home-todo-head">
                <h3 class="home-panel-title">近期待办</h3>
                <span class="home-pill pill-teal">
                  {{ todoStats.active > 0 ? `${todoStats.active} 项进行中` : '全部已完成' }}
                </span>
              </div>
              <a :href="withBase('/life/todo/')" class="home-inline-link">
                全部<span class="visually-hidden">待办事项</span>
                <span aria-hidden="true"> →</span>
              </a>
            </div>

            <ul v-if="displayTodos.length > 0" class="home-todo-list" role="list">
              <li
                v-for="todo in displayTodos"
                :key="todo.id"
                class="home-todo-item"
                :class="{ 'is-done': todo.completed }"
              >
                <button
                  type="button"
                  class="home-todo-check"
                  :class="`priority-${todo.priority}`"
                  :aria-pressed="todo.completed ? 'true' : 'false'"
                  :aria-label="`${todo.completed ? '取消完成' : '标记完成'}：${todo.title}（${todoPriorityLabels[todo.priority]}优先级）`"
                  :disabled="togglingTodoId === todo.id"
                  @click="toggleTodoCompletion(todo)"
                >
                  <span class="home-todo-ring" aria-hidden="true">
                    <svg
                      v-if="todo.completed"
                      viewBox="0 0 24 24"
                      width="11"
                      height="11"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="3.2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </span>
                </button>

                <a :href="withBase('/life/todo/')" class="home-todo-body">
                  <span class="home-todo-title">{{ todo.title }}</span>
                  <span v-if="todo.description || todo.dueDate" class="home-todo-desc">
                    {{ todo.description || `截止 ${todo.dueDate}` }}
                  </span>
                </a>

                <span v-if="todo.tag" class="home-todo-tag">#{{ todo.tag }}</span>
              </li>
            </ul>

            <p v-else class="home-todo-empty">
              暂无待办事项，去待办板记录下一步计划吧。
            </p>

            <div class="home-todo-foot">
              <span v-if="remainingActiveTodos > 0">
                另有 {{ remainingActiveTodos }} 项进行中待办
              </span>
              <span v-else>
                总进度：已完成 {{ todoStats.completed }} / {{ todoStats.total }} 项
              </span>
              <a :href="withBase('/life/todo/')" class="home-inline-link">管理待办 →</a>
            </div>
          </div>

          <!-- Anticipated OVO Highlight Card -->
          <a
            v-if="primaryAnticipated"
            :href="withBase('/life/ovo/')"
            class="home-anticipated-card"
          >
            <div class="home-anticipated-thumb" aria-hidden="true">
              <img
                v-if="primaryAnticipated.poster && !brokenPosterIds.has(`ant-${primaryAnticipated.id}`)"
                :src="resolvePosterSrc(primaryAnticipated.poster)"
                alt=""
                loading="lazy"
                decoding="async"
                class="home-anticipated-img"
                @error="markPosterBroken(`ant-${primaryAnticipated.id}`)"
              />
              <span v-else class="home-anticipated-fallback">期待</span>
            </div>

            <div class="home-anticipated-copy">
              <div class="home-anticipated-tags">
                <span class="home-pill pill-amber">期待清单</span>
                <span class="home-anticipated-meta">
                  {{ getWorkCategoryLabel(primaryAnticipated) }}
                  <template v-if="anticipatedWorks.length > 1">
                    · 共 {{ anticipatedWorks.length }} 部
                  </template>
                </span>
              </div>
              <div class="home-anticipated-title">{{ primaryAnticipated.title }}</div>
            </div>

            <span class="home-arrow" aria-hidden="true">→</span>
          </a>
        </div>
      </div>
    </section>

    <!-- ===========================================================
         ZONE 4: OVO INTEREST GALLERY PREVIEW STRIP
         =========================================================== -->
    <section v-if="ovoData.works.length > 0" class="home-section">
      <div class="home-section-head home-ovo-head">
        <div>
          <div class="home-section-eyebrow">OVO GALLERY</div>
          <h2 class="home-section-title">OVO 兴趣馆 · 精选收藏</h2>
        </div>

        <div class="home-ovo-controls">
          <div class="home-ovo-filters" role="group" aria-label="OVO 分类筛选">
            <button
              type="button"
              class="home-filter-btn"
              :aria-pressed="activeOvoFilter === 'featured' ? 'true' : 'false'"
              @click="activeOvoFilter = 'featured'"
            >
              精选
            </button>
            <button
              v-for="cat in ovoCategoriesWithCounts"
              :key="cat.id"
              type="button"
              class="home-filter-btn"
              :aria-pressed="activeOvoFilter === cat.id ? 'true' : 'false'"
              @click="activeOvoFilter = cat.id"
            >
              {{ cat.name }} {{ cat.count }}
            </button>
          </div>

          <a :href="withBase('/life/ovo/')" class="home-inline-link">
            进入兴趣馆<span aria-hidden="true"> →</span>
          </a>
        </div>
      </div>

      <div class="home-ovo-grid">
        <a
          v-for="work in displayedOvoWorks"
          :key="work.id"
          :href="withBase('/life/ovo/')"
          class="home-ovo-link"
        >
          <article class="home-ovo-card">
            <div class="home-ovo-poster">
              <img
                v-if="work.poster && !brokenPosterIds.has(work.id)"
                :src="resolvePosterSrc(work.poster)"
                :alt="`${work.title} 封面`"
                loading="lazy"
                decoding="async"
                class="home-ovo-img"
                @error="markPosterBroken(work.id)"
              />
              <div v-else class="home-ovo-poster-fallback" aria-hidden="true">
                <span>{{ work.title.slice(0, 2) }}</span>
              </div>

              <span class="home-ovo-cat-badge">{{ getWorkCategoryLabel(work) }}</span>
              <span v-if="work.anticipated" class="home-ovo-ant-badge">期待</span>
            </div>

            <div class="home-ovo-body">
              <h3 class="home-ovo-title">{{ work.title }}</h3>
              <p class="home-ovo-note">{{ getWorkSummary(work) }}</p>
            </div>
          </article>
        </a>
      </div>
    </section>

    <footer class="home-footer">
      <span>zzc 的笔记 · 算法笔记、C++ 模板、题库与生活记录</span>
      <span>按 <kbd>Ctrl K</kbd> 可随时全站搜索</span>
    </footer>
  </div>
</template>

<style scoped>
.home-dashboard {
  display: flex;
  flex-direction: column;
  gap: 38px;
  padding-bottom: 24px;
}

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

/* ============================================================
   ZONE 1: HERO & KPI STRIP
   ============================================================ */
.home-hero {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.home-hero-top {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px 24px;
}

.home-hero-copy {
  min-width: 0;
  max-width: 580px;
}

.home-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--vp-c-brand-1);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1.4;
}

.home-eyebrow-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--private-space-accent, #146e72);
  flex: none;
}

.home-hero :deep(h1.home-welcome),
h1.home-welcome {
  margin: 6px 0 0 !important;
  padding: 4px 0 !important;
  border: none !important;
}

.home-subtitle {
  margin: 10px 0 0 !important;
  color: var(--vp-c-text-2);
  font-size: 15px;
  line-height: 1.6;
}

.home-hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  flex: none;
}

.home-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 18px;
  border-radius: 11px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
  text-decoration: none !important;
  transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease, opacity 0.16s ease;
}

.home-btn-primary {
  border: 1px solid transparent;
  background: linear-gradient(120deg, #4d3eb8 0%, #146e72 100%);
  color: #ffffff !important;
  box-shadow: 0 4px 14px rgba(66, 58, 162, 0.2);
}

.home-btn-primary:hover {
  transform: translateY(-1px);
  opacity: 0.94;
}

.home-btn-secondary {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1) !important;
}

.home-btn-secondary:hover {
  transform: translateY(-1px);
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1) !important;
}

.home-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.home-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 15px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 13px;
  background: var(--vp-c-bg-soft);
  text-decoration: none !important;
  transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
}

.home-kpi-card:hover {
  transform: translateY(-2px);
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 8px 22px rgba(66, 58, 162, 0.08);
}

.dark .home-kpi-card:hover {
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}

.home-kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.home-kpi-label {
  color: var(--vp-c-text-2);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.4;
}

.home-kpi-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex: none;
}

.dot-indigo {
  background: #5245bd;
}
.dark .dot-indigo {
  background: #b3a9ff;
}
.dot-teal {
  background: #0f766e;
}
.dark .dot-teal {
  background: #5eead4;
}
.dot-rose {
  background: #be123c;
}
.dark .dot-rose {
  background: #fda4af;
}
.dot-amber {
  background: #b45309;
}
.dark .dot-amber {
  background: #fbbf24;
}

.home-kpi-metric {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 7px;
}

.home-kpi-value {
  color: var(--vp-c-text-1);
  font-size: 24px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  line-height: 1.15;
}

.home-kpi-unit {
  color: var(--vp-c-text-3);
  font-size: 12px;
  line-height: 1.4;
}

/* ============================================================
   SHARED SECTION HEADERS
   ============================================================ */
.home-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.home-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px 16px;
}

.home-section-eyebrow {
  color: var(--vp-c-brand-1);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1.35;
}

.home-section-title {
  margin: 3px 0 0 !important;
  padding: 0 !important;
  border: none !important;
  color: var(--vp-c-text-1);
  font-size: 21px !important;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.3 !important;
}

.home-section-hint {
  margin: 0 !important;
  color: var(--vp-c-text-3);
  font-size: 12.5px;
  line-height: 1.5;
}

/* ============================================================
   ZONE 2: 3-COLUMN SECTION BENTO (SectionHub Design Language)
   ============================================================ */
.home-bento-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.home-nav-card {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
  padding: 20px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg-soft);
  transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
}

.home-nav-card:hover {
  transform: translateY(-2px);
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 8px 22px rgba(66, 58, 162, 0.08);
}

.dark .home-nav-card:hover {
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}

.home-nav-card:has(a.home-nav-link:focus-visible) {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.home-nav-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.home-nav-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.home-icon-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 42px;
  height: 42px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
}

.tone-indigo .home-icon-box {
  color: #5245bd;
}
.dark .tone-indigo .home-icon-box {
  color: #b3a9ff;
}

.tone-teal .home-icon-box {
  color: #0f766e;
}
.dark .tone-teal .home-icon-box {
  color: #5eead4;
}

.tone-amber .home-icon-box {
  color: #b45309;
}
.dark .tone-amber .home-icon-box {
  color: #fbbf24;
}

.home-nav-heading {
  min-width: 0;
}

.home-nav-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.home-nav-title {
  position: static !important;
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 17px !important;
  font-weight: 700;
  line-height: 1.35 !important;
}

.home-nav-link {
  color: var(--vp-c-text-1) !important;
  text-decoration: none !important;
}

.home-nav-link::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 0;
  border-radius: 14px;
}

.home-nav-link:focus-visible {
  outline: none;
}

.home-nav-badge {
  display: inline-block;
  padding: 1px 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}

.home-nav-brief {
  margin: 5px 0 0 !important;
  color: var(--vp-c-text-2);
  font-size: 13px;
  line-height: 1.5;
}

.home-arrow {
  flex: none;
  margin-top: 2px;
  color: var(--vp-c-text-3);
  font-size: 15px;
  line-height: 1;
  transition: transform 0.18s ease, color 0.18s ease;
}

.home-nav-card:hover .home-arrow,
.home-anticipated-card:hover .home-arrow {
  transform: translateX(3px);
  color: var(--vp-c-brand-1);
}

.home-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--vp-c-divider);
}

.home-chip {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 2px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 7px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1) !important;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  text-decoration: none !important;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.home-chip:hover {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1) !important;
}

/* ============================================================
   ZONE 3: ASYMMETRIC 7:5 SPLIT (FEED + TODOS / ANTICIPATED)
   ============================================================ */
.home-split-grid {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: 16px;
  align-items: stretch;
}

.home-panel {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg-soft);
}

.home-panel-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--vp-c-divider);
}

.home-panel-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  color: var(--vp-c-text-1);
  font-size: 15.5px !important;
  font-weight: 700;
  line-height: 1.35 !important;
}

.home-inline-link {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  color: var(--vp-c-brand-1) !important;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none !important;
  white-space: nowrap;
}

.home-inline-link:hover {
  text-decoration: underline !important;
  text-underline-offset: 3px;
}

/* Accessible Tablist */
.home-tablist {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  max-width: 100%;
  padding: 3px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
}

.home-tab-btn {
  position: relative;
  flex: none;
  min-height: 30px;
  padding: 4px 11px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.home-tab-btn:hover {
  color: var(--vp-c-text-1);
}

.home-tab-btn[aria-selected='true'] {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

/* Non-color active indicator (WCAG 1.4.1 & Forced Colors safe) */
.home-tab-btn[aria-selected='true']::after {
  content: '';
  position: absolute;
  inset: auto 8px 2px;
  border-block-end: 2px solid var(--vp-c-brand-1);
}

.home-tabpanels {
  display: grid;
  flex: 1;
}

.home-tabpanel {
  grid-area: 1 / 1;
}

.home-feed-list {
  margin: 0 !important;
  padding: 0 !important;
  list-style: none !important;
}

.home-feed-item {
  margin: 0 !important;
}

.home-feed-item + .home-feed-item {
  border-top: 1px solid var(--vp-c-divider);
}

.home-feed-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 9px 4px;
  border-radius: 8px;
  text-decoration: none !important;
  transition: background-color 0.14s ease;
}

.home-feed-row:hover {
  background: var(--vp-c-bg);
}

.home-feed-row:hover .home-feed-title {
  color: var(--vp-c-brand-1);
}

.home-feed-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.home-feed-title {
  color: var(--vp-c-text-1);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.45;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color 0.14s ease;
}

.home-feed-meta {
  flex: none;
  color: var(--vp-c-text-3);
  font-size: 12px;
  white-space: nowrap;
}

.home-pill {
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.pill-indigo {
  background: rgba(82, 69, 189, 0.11);
  color: #423aa2;
}
.dark .pill-indigo {
  background: rgba(179, 169, 255, 0.16);
  color: #b3a9ff;
}

.pill-teal {
  background: rgba(15, 118, 110, 0.11);
  color: #0f766e;
}
.dark .pill-teal {
  background: rgba(94, 234, 212, 0.15);
  color: #5eead4;
}

.pill-amber {
  background: rgba(180, 83, 9, 0.11);
  color: #b45309;
}
.dark .pill-amber {
  background: rgba(251, 191, 36, 0.16);
  color: #fbbf24;
}

.pill-rose {
  background: rgba(190, 18, 60, 0.11);
  color: #be123c;
}
.dark .pill-rose {
  background: rgba(253, 164, 175, 0.16);
  color: #fda4af;
}

.home-hot-topics {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--vp-c-divider);
}

.home-hot-label {
  color: var(--vp-c-text-3);
  font-size: 12px;
  font-weight: 500;
  margin-right: 2px;
}

/* Right Column: Todo Board + Anticipated Card */
.home-right-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.home-todo-panel {
  flex: 1;
}

.home-todo-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.home-todo-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 !important;
  padding: 0 !important;
  list-style: none !important;
}

.home-todo-item {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 !important;
  padding: 8px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  transition: border-color 0.15s ease, opacity 0.15s ease;
}

.home-todo-item:hover {
  border-color: var(--vp-c-brand-1);
}

.home-todo-item.is-done {
  opacity: 0.62;
}

.home-todo-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  min-width: 26px;
  min-height: 26px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  cursor: pointer;
}

.home-todo-ring {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  border: 2px solid currentColor;
  border-radius: 999px;
  color: #ffffff;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.priority-high .home-todo-ring {
  border-color: #dc2626;
}
.dark .priority-high .home-todo-ring {
  border-color: #f87171;
}
.priority-medium .home-todo-ring {
  border-color: #d97706;
}
.dark .priority-medium .home-todo-ring {
  border-color: #fbbf24;
}
.priority-low .home-todo-ring {
  border-color: #16a34a;
}
.dark .priority-low .home-todo-ring {
  border-color: #4ade80;
}

.home-todo-item.is-done .home-todo-ring {
  border-color: #0f766e;
  background: #0f766e;
}
.dark .home-todo-item.is-done .home-todo-ring {
  border-color: #5eead4;
  background: #5eead4;
  color: #111827;
}

.home-todo-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
  text-decoration: none !important;
}

.home-todo-title {
  color: var(--vp-c-text-1);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-todo-item.is-done .home-todo-title {
  text-decoration: line-through;
}

.home-todo-desc {
  color: var(--vp-c-text-3);
  font-size: 12px;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-todo-tag {
  flex: none;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 500;
}

.home-todo-empty {
  margin: 8px 0 !important;
  color: var(--vp-c-text-3);
  font-size: 13px;
}

.home-todo-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-3);
  font-size: 12px;
}

/* Anticipated OVO Compact Banner */
.home-anticipated-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 15px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg-soft);
  text-decoration: none !important;
  transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
}

.home-anticipated-card:hover {
  transform: translateY(-2px);
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 8px 22px rgba(66, 58, 162, 0.08);
}

.home-anticipated-thumb {
  width: 44px;
  height: 44px;
  border-radius: 10px;
  overflow: hidden;
  flex: none;
  border: 1px solid var(--vp-c-divider);
  background: linear-gradient(135deg, #1b2845 0%, #274060 55%, #146e72 100%);
  display: flex;
  align-items: center;
  justify-content: center;
}

.home-anticipated-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.home-anticipated-fallback {
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
}

.home-anticipated-copy {
  flex: 1;
  min-width: 0;
}

.home-anticipated-tags {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.home-anticipated-meta {
  color: var(--vp-c-text-3);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-anticipated-title {
  margin-top: 3px;
  color: var(--vp-c-text-1);
  font-size: 14px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ============================================================
   ZONE 4: OVO INTEREST GALLERY STRIP
   ============================================================ */
.home-ovo-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.home-ovo-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.home-filter-btn {
  min-height: 30px;
  padding: 3px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.home-filter-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-text-1);
}

.home-filter-btn[aria-pressed='true'] {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.home-ovo-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.home-ovo-link {
  display: block;
  min-width: 0;
  text-decoration: none !important;
  border-radius: 14px;
}

.home-ovo-card {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg-soft);
  transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
}

.home-ovo-link:hover .home-ovo-card {
  transform: translateY(-2px);
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 8px 22px rgba(66, 58, 162, 0.09);
}

.dark .home-ovo-link:hover .home-ovo-card {
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
}

.home-ovo-poster {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  background: linear-gradient(145deg, #27323b 0%, #3b4475 52%, #146e72 100%);
}

.home-ovo-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center top;
  transition: transform 0.25s ease;
}

.home-ovo-link:hover .home-ovo-img {
  transform: scale(1.03);
}

.home-ovo-poster-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.85);
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.06em;
}

.home-ovo-cat-badge,
.home-ovo-ant-badge {
  position: absolute;
  top: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.4;
  color: #ffffff;
  backdrop-filter: blur(6px);
}

.home-ovo-cat-badge {
  left: 8px;
  background: rgba(15, 23, 42, 0.62);
}

.home-ovo-ant-badge {
  right: 8px;
  background: rgba(180, 83, 9, 0.86);
}

.home-ovo-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 11px 12px 12px;
  background: var(--vp-c-bg);
  flex: 1;
}

.home-ovo-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  color: var(--vp-c-text-1);
  font-size: 14px !important;
  font-weight: 700;
  line-height: 1.35 !important;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-ovo-note {
  margin: 0 !important;
  color: var(--vp-c-text-2);
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ============================================================
   FOOTER
   ============================================================ */
.home-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding-top: 18px;
  border-top: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-3);
  font-size: 12.5px;
}

.home-footer kbd {
  padding: 1px 6px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 5px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  font-family: var(--vp-font-family-mono);
}

/* ============================================================
   FOCUS, MOTION & RESPONSIVE BREAKPOINTS
   ============================================================ */
.home-btn:focus-visible,
.home-kpi-card:focus-visible,
.home-chip:focus-visible,
.home-tab-btn:focus-visible,
.home-inline-link:focus-visible,
.home-feed-row:focus-visible,
.home-todo-check:focus-visible,
.home-todo-body:focus-visible,
.home-anticipated-card:focus-visible,
.home-filter-btn:focus-visible,
.home-ovo-link:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

@media (max-width: 960px) {
  .home-bento-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .home-split-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 768px) {
  .home-kpi-grid,
  .home-ovo-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .home-feed-meta {
    display: none;
  }
}

@media (max-width: 560px) {
  .home-bento-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .home-dashboard {
    gap: 30px;
  }
}

@media (pointer: coarse) {
  .home-tab-btn,
  .home-filter-btn,
  .home-chip {
    min-height: 36px;
  }

  .home-todo-check {
    min-width: 34px;
    min-height: 34px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .home-btn,
  .home-kpi-card,
  .home-nav-card,
  .home-arrow,
  .home-anticipated-card,
  .home-ovo-card,
  .home-ovo-img {
    transition: none;
  }

  .home-btn:hover,
  .home-kpi-card:hover,
  .home-nav-card:hover,
  .home-anticipated-card:hover,
  .home-ovo-link:hover .home-ovo-card,
  .home-ovo-link:hover .home-ovo-img,
  .home-nav-card:hover .home-arrow,
  .home-anticipated-card:hover .home-arrow {
    transform: none;
  }
}
</style>
