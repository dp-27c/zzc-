<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import {
  clearVersionedSnapshot,
  computeDataSignature,
  readVersionedSnapshot,
  writeVersionedSnapshot
} from '../browser-snapshot'
import { builtTodosRef } from '../todos-store'
import {
  formatTodoTimestamp,
  normalizeTodoList,
  todoPriorityLabels,
  type TodoItem,
  type TodoPriority
} from '../todo-types'

type StatusFilter = 'all' | 'active' | 'done'
type PriorityFilter = 'all' | TodoPriority
type SortMode = 'default' | 'priority' | 'due'

const STORAGE_KEY = 'zzc_life_todos_v1'
const priorityRank: Record<TodoPriority, number> = { high: 0, medium: 1, low: 2 }

const localFsMode = ref(import.meta.env.DEV)
const runtimeTodos = ref<TodoItem[] | null>(null)
const hasBrowserOverride = ref(false)
const loadingList = ref(false)
const boardError = ref('')

// Create form state
const newTitle = ref('')
const newPriority = ref<TodoPriority>('medium')
const newTag = ref('')
const newDueDate = ref('')
const newDescription = ref('')
const showNewDescInput = ref(false)
const creating = ref(false)

// Search / filter / sort state
const searchQuery = ref('')
const statusFilter = ref<StatusFilter>('all')
const priorityFilter = ref<PriorityFilter>('all')
const sortMode = ref<SortMode>('default')

// Expand / edit / delete state
const expandedIds = ref<string[]>([])
const editingId = ref<string | null>(null)
const editTitle = ref('')
const editPriority = ref<TodoPriority>('medium')
const editTag = ref('')
const editDueDate = ref('')
const editDescription = ref('')
const savingEditId = ref<string | null>(null)
const editError = ref('')
const savedNoticeId = ref<string | null>(null)
const togglingId = ref<string | null>(null)
const confirmDeleteId = ref<string | null>(null)
const deletingId = ref<string | null>(null)

function apiUrl(endpoint: string): string {
  return withBase(`/__todo-api/${endpoint}`)
}

const allTodos = computed<TodoItem[]>(() => runtimeTodos.value ?? builtTodosRef.value)

const stats = computed(() => {
  const total = allTodos.value.length
  const completed = allTodos.value.filter(t => t.completed).length
  const active = total - completed
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0
  return { total, completed, active, percent }
})

function todayDateString(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function isOverdue(todo: TodoItem): boolean {
  if (todo.completed || !todo.dueDate) return false
  return todo.dueDate < todayDateString()
}

function loadBrowserTodos(): TodoItem[] | null {
  const baseHash = computeDataSignature(builtTodosRef.value)
  const result = readVersionedSnapshot(STORAGE_KEY, baseHash, normalizeTodoList)
  hasBrowserOverride.value = result.hasOverride
  return result.data
}

function persistBrowserTodos(list: TodoItem[]) {
  const baseHash = computeDataSignature(builtTodosRef.value)
  if (writeVersionedSnapshot(STORAGE_KEY, baseHash, list)) {
    hasBrowserOverride.value = true
  }
}

function resetBrowserTodosToDefault() {
  clearVersionedSnapshot(STORAGE_KEY)
  runtimeTodos.value = null
  hasBrowserOverride.value = false
  boardError.value = ''
}

onMounted(async () => {
  loadingList.value = true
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

  if (localFsMode.value) {
    try {
      const listRes = await fetch(apiUrl('list'), { cache: 'no-store' })
      if (listRes.ok) {
        const payload = (await listRes.json()) as { ok?: boolean; todos?: TodoItem[] }
        if (payload.ok && Array.isArray(payload.todos)) {
          runtimeTodos.value = normalizeTodoList(payload.todos)
        }
      }
    } catch {
      // Fallback to builtTodosRef
    }
  } else {
    const cached = loadBrowserTodos()
    if (cached) {
      runtimeTodos.value = cached
    }
  }
  loadingList.value = false
})

const filteredTodos = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const filtered = allTodos.value.filter(todo => {
    if (statusFilter.value === 'active' && todo.completed) return false
    if (statusFilter.value === 'done' && !todo.completed) return false
    if (priorityFilter.value !== 'all' && todo.priority !== priorityFilter.value) return false
    if (q) {
      const haystack = `${todo.title}\n${todo.description}\n${todo.tag ?? ''}`.toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })

  return [...filtered].sort((a, b) => {
    // Keep uncompleted items ahead of completed items in default & due views
    if (a.completed !== b.completed) {
      return a.completed ? 1 : -1
    }
    if (sortMode.value === 'priority') {
      const diff = priorityRank[a.priority] - priorityRank[b.priority]
      if (diff !== 0) return diff
    } else if (sortMode.value === 'due') {
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
        return a.dueDate.localeCompare(b.dueDate)
      }
      if (a.dueDate && !b.dueDate) return -1
      if (!a.dueDate && b.dueDate) return 1
    }
    return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt)
  })
})

const hasActiveFilters = computed(
  () =>
    Boolean(searchQuery.value.trim()) ||
    statusFilter.value !== 'all' ||
    priorityFilter.value !== 'all'
)

function clearFilters() {
  searchQuery.value = ''
  statusFilter.value = 'all'
  priorityFilter.value = 'all'
}

function isExpanded(id: string): boolean {
  return expandedIds.value.includes(id)
}

function toggleExpand(todo: TodoItem) {
  if (isExpanded(todo.id)) {
    expandedIds.value = expandedIds.value.filter(item => item !== todo.id)
    if (editingId.value === todo.id) {
      cancelEdit()
    }
  } else {
    expandedIds.value = [...expandedIds.value, todo.id]
  }
}

async function createTodo() {
  boardError.value = ''
  const title = newTitle.value.trim()
  if (!title) {
    boardError.value = '请先输入待办事项标题。'
    return
  }

  const description = newDescription.value.replace(/\r\n/g, '\n').trim()
  const tag = newTag.value.trim()
  const dueDate = newDueDate.value.trim()

  if (!localFsMode.value) {
    const now = formatTodoTimestamp()
    const created: TodoItem = {
      id: `todo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      description,
      completed: false,
      priority: newPriority.value,
      ...(tag ? { tag } : {}),
      ...(dueDate ? { dueDate } : {}),
      createdAt: now,
      updatedAt: now
    }
    const nextList = [created, ...allTodos.value]
    runtimeTodos.value = nextList
    persistBrowserTodos(nextList)
    newTitle.value = ''
    newTag.value = ''
    newDueDate.value = ''
    newDescription.value = ''
    showNewDescInput.value = false
    if (description && !isExpanded(created.id)) {
      expandedIds.value = [...expandedIds.value, created.id]
    }
    return
  }

  creating.value = true
  try {
    const res = await fetch(apiUrl('create'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        priority: newPriority.value,
        tag,
        dueDate
      })
    })
    const data = (await res.json()) as {
      ok?: boolean
      todo?: TodoItem
      todos?: TodoItem[]
      error?: string
    }
    if (!res.ok || !data.ok || !data.todo) {
      throw new Error(data.error || '新增待办失败。')
    }
    if (Array.isArray(data.todos)) {
      runtimeTodos.value = normalizeTodoList(data.todos)
    } else {
      runtimeTodos.value = [data.todo, ...allTodos.value]
    }
    newTitle.value = ''
    newTag.value = ''
    newDueDate.value = ''
    newDescription.value = ''
    showNewDescInput.value = false
    if (description && !isExpanded(data.todo.id)) {
      expandedIds.value = [...expandedIds.value, data.todo.id]
    }
  } catch (err) {
    boardError.value = err instanceof Error ? err.message : '新增待办失败。'
  } finally {
    creating.value = false
  }
}

async function toggleCompleted(todo: TodoItem) {
  if (togglingId.value === todo.id) return
  boardError.value = ''
  const nextCompleted = !todo.completed

  if (!localFsMode.value) {
    const now = formatTodoTimestamp()
    const nextList = allTodos.value.map(item =>
      item.id === todo.id ? { ...item, completed: nextCompleted, updatedAt: now } : item
    )
    runtimeTodos.value = nextList
    persistBrowserTodos(nextList)
    return
  }

  togglingId.value = todo.id
  try {
    const res = await fetch(apiUrl('update'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: todo.id, completed: nextCompleted })
    })
    const data = (await res.json()) as { ok?: boolean; todos?: TodoItem[]; error?: string }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '更新状态失败。')
    }
    if (Array.isArray(data.todos)) {
      runtimeTodos.value = normalizeTodoList(data.todos)
    }
  } catch (err) {
    boardError.value = err instanceof Error ? err.message : '更新状态失败。'
  } finally {
    togglingId.value = null
  }
}

async function startEdit(todo: TodoItem, focusField: 'title' | 'description' = 'description') {
  if (!isExpanded(todo.id)) {
    expandedIds.value = [...expandedIds.value, todo.id]
  }
  editingId.value = todo.id
  editTitle.value = todo.title
  editPriority.value = todo.priority
  editTag.value = todo.tag ?? ''
  editDueDate.value = todo.dueDate ?? ''
  editDescription.value = todo.description
  editError.value = ''
  savedNoticeId.value = null
  confirmDeleteId.value = null

  await nextTick()
  const selector =
    focusField === 'title'
      ? `input[data-edit-title="${CSS.escape(todo.id)}"]`
      : `textarea[data-edit-desc="${CSS.escape(todo.id)}"]`
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  if (el) {
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }
}

function cancelEdit() {
  editingId.value = null
  editTitle.value = ''
  editTag.value = ''
  editDueDate.value = ''
  editDescription.value = ''
  editError.value = ''
}

async function saveEdit(todo: TodoItem) {
  if (savingEditId.value === todo.id) return
  editError.value = ''

  const title = editTitle.value.trim()
  if (!title) {
    editError.value = '待办标题不能为空。'
    return
  }
  const description = editDescription.value.replace(/\r\n/g, '\n').trim()
  const tag = editTag.value.trim()
  const dueDate = editDueDate.value.trim()

  if (!localFsMode.value) {
    const now = formatTodoTimestamp()
    const nextList = allTodos.value.map(item =>
      item.id === todo.id
        ? {
            ...item,
            title,
            description,
            priority: editPriority.value,
            tag: tag || undefined,
            dueDate: dueDate || undefined,
            updatedAt: now
          }
        : item
    )
    runtimeTodos.value = nextList
    persistBrowserTodos(nextList)
    editingId.value = null
    savedNoticeId.value = todo.id
    return
  }

  savingEditId.value = todo.id
  try {
    const res = await fetch(apiUrl('update'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: todo.id,
        title,
        description,
        priority: editPriority.value,
        tag,
        dueDate
      })
    })
    const data = (await res.json()) as { ok?: boolean; todos?: TodoItem[]; error?: string }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '保存修改失败。')
    }
    if (Array.isArray(data.todos)) {
      runtimeTodos.value = normalizeTodoList(data.todos)
    }
    editingId.value = null
    savedNoticeId.value = todo.id
  } catch (err) {
    editError.value = err instanceof Error ? err.message : '保存修改失败。'
  } finally {
    savingEditId.value = null
  }
}

function requestDelete(id: string) {
  boardError.value = ''
  confirmDeleteId.value = id
}

function cancelDelete() {
  confirmDeleteId.value = null
}

async function confirmDelete(todo: TodoItem) {
  if (deletingId.value === todo.id) return
  boardError.value = ''

  if (!localFsMode.value) {
    const nextList = allTodos.value.filter(item => item.id !== todo.id)
    runtimeTodos.value = nextList
    persistBrowserTodos(nextList)
    confirmDeleteId.value = null
    expandedIds.value = expandedIds.value.filter(id => id !== todo.id)
    if (editingId.value === todo.id) cancelEdit()
    return
  }

  deletingId.value = todo.id
  try {
    const res = await fetch(apiUrl('delete'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: todo.id })
    })
    const data = (await res.json()) as { ok?: boolean; todos?: TodoItem[]; error?: string }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '删除待办失败。')
    }
    if (Array.isArray(data.todos)) {
      runtimeTodos.value = normalizeTodoList(data.todos)
    } else {
      runtimeTodos.value = allTodos.value.filter(item => item.id !== todo.id)
    }
    confirmDeleteId.value = null
    expandedIds.value = expandedIds.value.filter(id => id !== todo.id)
    if (editingId.value === todo.id) cancelEdit()
  } catch (err) {
    boardError.value = err instanceof Error ? err.message : '删除待办失败。'
  } finally {
    deletingId.value = null
  }
}

function exportTodosJson() {
  const blob = new Blob([`${JSON.stringify(allTodos.value, null, 2)}\n`], {
    type: 'application/json;charset=utf-8'
  })
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = 'life-todos.json'
  a.click()
  URL.revokeObjectURL(href)
}
</script>

<template>
  <section class="todo-board" aria-label="生活待办清单">
    <!-- 顶部概览 -->
    <div class="board-summary">
      <div class="summary-top">
        <div class="summary-title-wrap">
          <h2 class="summary-heading">待办清单</h2>
          <span class="mode-badge" :class="localFsMode ? 'mode-local' : 'mode-browser'">
            <span class="mode-dot" aria-hidden="true" />
            {{ localFsMode ? '本地文件直写' : '浏览器本地保存' }}
          </span>
        </div>
        <div class="summary-right">
          <span class="stats-text">
            进行中 <strong>{{ stats.active }}</strong> · 已完成 <strong>{{ stats.completed }}</strong> · 共 {{ stats.total }} 项
          </span>
          <button
            v-if="!localFsMode && hasBrowserOverride"
            type="button"
            class="ghost-btn"
            title="清除浏览器本地草稿并恢复为站点最新发布的数据"
            @click="resetBrowserTodosToDefault"
          >
            恢复站点最新
          </button>
          <button
            v-if="!localFsMode && stats.total > 0"
            type="button"
            class="ghost-btn"
            @click="exportTodosJson"
          >
            导出 JSON
          </button>
        </div>
      </div>
      <div class="progress-track" aria-hidden="true">
        <div
          v-if="stats.percent > 0"
          class="progress-fill"
          :style="{ width: `${stats.percent}%` }"
        />
      </div>
    </div>

    <!-- 新增待办表单 -->
    <form class="todo-creator" @submit.prevent="createTodo">
      <div class="creator-main-row">
        <input
          id="todo-title-input"
          v-model="newTitle"
          type="text"
          class="creator-title-input"
          placeholder="输入待办事项标题，例如：整理动态规划专题笔记、买耳机…"
          :disabled="creating"
        />
        <button type="submit" class="btn-primary" :disabled="creating">
          {{ creating ? '添加中…' : '添加待办' }}
        </button>
      </div>

      <div class="creator-meta-row">
        <div class="meta-group">
          <span class="meta-label">优先级</span>
          <div class="pill-group" role="group" aria-label="选择优先级">
            <button
              v-for="p in (['high', 'medium', 'low'] as const)"
              :key="p"
              type="button"
              class="pill-btn"
              :class="[`priority-opt-${p}`, { active: newPriority === p }]"
              @click="newPriority = p"
            >
              {{ todoPriorityLabels[p] }}
            </button>
          </div>
        </div>

        <label class="meta-inline-field">
          <span class="meta-label">分类</span>
          <input
            v-model="newTag"
            type="text"
            class="meta-input"
            placeholder="如 学习 / 生活"
            maxlength="20"
            :disabled="creating"
          />
        </label>

        <label class="meta-inline-field">
          <span class="meta-label">截止</span>
          <input
            v-model="newDueDate"
            type="date"
            class="meta-input meta-date"
            :disabled="creating"
          />
        </label>

        <button
          type="button"
          class="ghost-btn desc-toggle-btn"
          @click="showNewDescInput = !showNewDescInput"
        >
          {{ showNewDescInput ? '收起说明' : '+ 添加说明' }}
        </button>
      </div>

      <textarea
        v-if="showNewDescInput"
        v-model="newDescription"
        class="creator-desc-textarea"
        rows="3"
        placeholder="可选：写下具体步骤、相关链接或注意事项（创建后也可以随时点开补充修改）"
        :disabled="creating"
        @keydown.ctrl.enter.prevent="createTodo"
        @keydown.meta.enter.prevent="createTodo"
      />

      <p v-if="boardError" class="board-alert" role="alert">{{ boardError }}</p>
    </form>

    <!-- 搜索与筛选栏 -->
    <div class="todo-toolbar">
      <input
        id="todo-search-input"
        v-model="searchQuery"
        type="search"
        class="toolbar-search"
        placeholder="搜索待办标题、说明或分类…"
      />

      <div class="toolbar-pills">
        <div class="pill-group" role="group" aria-label="按完成状态筛选">
          <button
            type="button"
            class="pill-btn"
            :class="{ active: statusFilter === 'all' }"
            @click="statusFilter = 'all'"
          >
            全部
          </button>
          <button
            type="button"
            class="pill-btn"
            :class="{ active: statusFilter === 'active' }"
            @click="statusFilter = 'active'"
          >
            进行中
          </button>
          <button
            type="button"
            class="pill-btn"
            :class="{ active: statusFilter === 'done' }"
            @click="statusFilter = 'done'"
          >
            已完成
          </button>
        </div>

        <div class="pill-group" role="group" aria-label="按优先级筛选">
          <button
            type="button"
            class="pill-btn"
            :class="{ active: priorityFilter === 'all' }"
            @click="priorityFilter = 'all'"
          >
            全部优先级
          </button>
          <button
            v-for="p in (['high', 'medium', 'low'] as const)"
            :key="p"
            type="button"
            class="pill-btn"
            :class="{ active: priorityFilter === p }"
            @click="priorityFilter = p"
          >
            {{ todoPriorityLabels[p] }}
          </button>
        </div>

        <div class="pill-group" role="group" aria-label="排序方式">
          <button
            type="button"
            class="pill-btn"
            :class="{ active: sortMode === 'default' }"
            @click="sortMode = 'default'"
          >
            默认排序
          </button>
          <button
            type="button"
            class="pill-btn"
            :class="{ active: sortMode === 'priority' }"
            @click="sortMode = 'priority'"
          >
            优先级
          </button>
          <button
            type="button"
            class="pill-btn"
            :class="{ active: sortMode === 'due' }"
            @click="sortMode = 'due'"
          >
            截止日期
          </button>
        </div>
      </div>
    </div>

    <!-- 待办列表 -->
    <div v-if="loadingList && !allTodos.length" class="empty-box">
      正在加载待办列表…
    </div>

    <ul v-else-if="filteredTodos.length" class="todo-list">
      <li
        v-for="todo in filteredTodos"
        :key="todo.id"
        class="todo-card"
        :class="{ 'is-done': todo.completed, 'is-expanded': isExpanded(todo.id) }"
      >
        <div class="todo-row">
          <button
            type="button"
            class="check-btn"
            :class="{ checked: todo.completed }"
            :disabled="togglingId === todo.id"
            :aria-label="todo.completed ? `取消完成：${todo.title}` : `标记完成：${todo.title}`"
            @click="toggleCompleted(todo)"
          >
            <span v-if="todo.completed" aria-hidden="true">✓</span>
          </button>

          <div
            class="todo-main"
            role="button"
            tabindex="0"
            :aria-expanded="isExpanded(todo.id)"
            @click="toggleExpand(todo)"
            @keydown.enter.prevent="toggleExpand(todo)"
            @keydown.space.prevent="toggleExpand(todo)"
          >
            <div class="todo-title-line">
              <span class="todo-title">{{ todo.title }}</span>
            </div>
            <div class="todo-badges">
              <span class="priority-badge" :class="`priority-${todo.priority}`">
                {{ todoPriorityLabels[todo.priority] }}优先
              </span>
              <span v-if="todo.tag" class="tag-badge">{{ todo.tag }}</span>
              <span
                v-if="todo.dueDate"
                class="due-badge"
                :class="{ overdue: isOverdue(todo) }"
              >
                截止 {{ todo.dueDate }}
              </span>
              <span v-if="todo.description" class="has-desc-badge">有说明</span>
            </div>
          </div>

          <div class="todo-row-actions">
            <button
              type="button"
              class="row-btn expand-btn"
              :class="{ 'is-open': isExpanded(todo.id) }"
              :aria-expanded="isExpanded(todo.id)"
              :title="isExpanded(todo.id) ? '收起说明' : '展开说明'"
              @click="toggleExpand(todo)"
            >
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
              <span>{{ isExpanded(todo.id) ? '收起' : '说明' }}</span>
            </button>

            <button
              type="button"
              class="row-btn"
              @click="startEdit(todo, 'title')"
            >
              编辑
            </button>

            <div v-if="confirmDeleteId === todo.id" class="delete-confirm-group">
              <button
                type="button"
                class="row-btn row-btn-danger-solid"
                :disabled="deletingId === todo.id"
                @click="confirmDelete(todo)"
              >
                {{ deletingId === todo.id ? '…' : '确认' }}
              </button>
              <button
                type="button"
                class="row-btn"
                :disabled="deletingId === todo.id"
                @click="cancelDelete"
              >
                取消
              </button>
            </div>
            <button
              v-else
              type="button"
              class="row-btn row-btn-danger"
              @click="requestDelete(todo.id)"
            >
              删除
            </button>
          </div>
        </div>

        <!-- 展开的说明与编辑区域 -->
        <div v-if="isExpanded(todo.id)" class="todo-detail">
          <template v-if="editingId === todo.id">
            <div class="detail-head">
              <span class="detail-title">编辑待办与说明</span>
              <div class="detail-actions">
                <button
                  type="button"
                  class="btn-primary btn-sm"
                  :disabled="savingEditId === todo.id"
                  @click="saveEdit(todo)"
                >
                  {{ savingEditId === todo.id ? '保存中…' : '保存修改' }}
                </button>
                <button
                  type="button"
                  class="btn-secondary btn-sm"
                  :disabled="savingEditId === todo.id"
                  @click="cancelEdit"
                >
                  取消
                </button>
              </div>
            </div>

            <div class="edit-form-grid">
              <label class="edit-field edit-field-full">
                <span>待办标题</span>
                <input
                  v-model="editTitle"
                  :data-edit-title="todo.id"
                  type="text"
                  placeholder="待办事项标题"
                  :disabled="savingEditId === todo.id"
                />
              </label>

              <div class="edit-field">
                <span>优先级</span>
                <div class="pill-group" role="group" aria-label="修改优先级">
                  <button
                    v-for="p in (['high', 'medium', 'low'] as const)"
                    :key="p"
                    type="button"
                    class="pill-btn"
                    :class="[`priority-opt-${p}`, { active: editPriority === p }]"
                    @click="editPriority = p"
                  >
                    {{ todoPriorityLabels[p] }}
                  </button>
                </div>
              </div>

              <label class="edit-field">
                <span>分类标签</span>
                <input
                  v-model="editTag"
                  type="text"
                  placeholder="如 学习 / 生活"
                  maxlength="20"
                  :disabled="savingEditId === todo.id"
                />
              </label>

              <label class="edit-field">
                <span>截止日期</span>
                <input
                  v-model="editDueDate"
                  type="date"
                  :disabled="savingEditId === todo.id"
                />
              </label>

              <label class="edit-field edit-field-full">
                <span>详细说明</span>
                <textarea
                  v-model="editDescription"
                  :data-edit-desc="todo.id"
                  rows="5"
                  placeholder="写下具体步骤、相关链接、补充说明或进展记录…（支持 Ctrl+Enter 快速保存）"
                  :disabled="savingEditId === todo.id"
                  @keydown.ctrl.enter.prevent="saveEdit(todo)"
                  @keydown.meta.enter.prevent="saveEdit(todo)"
                />
              </label>
            </div>

            <p v-if="editError" class="board-alert" role="alert">{{ editError }}</p>
          </template>

          <template v-else>
            <div class="detail-head">
              <div class="detail-title-group">
                <span class="detail-title">详细说明</span>
                <span v-if="savedNoticeId === todo.id" class="saved-pill">已保存</span>
                <span class="detail-time">
                  创建于 {{ todo.createdAt }}
                  <template v-if="todo.updatedAt !== todo.createdAt">
                    · 更新于 {{ todo.updatedAt }}
                  </template>
                </span>
              </div>
              <button
                type="button"
                class="btn-secondary btn-sm"
                @click="startEdit(todo, 'description')"
              >
                {{ todo.description ? '修改说明' : '添加说明' }}
              </button>
            </div>

            <div v-if="todo.description" class="detail-desc">{{ todo.description }}</div>
            <p v-else class="detail-empty">
              暂无说明，点击右上角「添加说明」记录具体步骤、链接或备注。
            </p>
          </template>
        </div>
      </li>
    </ul>

    <div v-else class="empty-box">
      <template v-if="hasActiveFilters">
        <p>没有符合当前筛选条件的待办事项。</p>
        <button type="button" class="btn-secondary btn-sm" @click="clearFilters">
          清空筛选条件
        </button>
      </template>
      <p v-else>还没有待办事项，在上方输入标题即可添加第一条待办。</p>
    </div>
  </section>
</template>

<style scoped>
.todo-board {
  margin: 20px 0 36px;
}

.board-summary {
  padding: 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  margin-bottom: 18px;
}

.summary-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.summary-title-wrap,
.summary-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.summary-heading {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 16px !important;
  font-weight: 700;
}

.mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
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

.stats-text {
  color: var(--vp-c-text-2);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.stats-text strong {
  color: var(--vp-c-text-1);
}

.progress-track {
  height: 6px;
  border-radius: 999px;
  background: var(--vp-c-divider);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: #10b981;
  transition: width 0.2s ease;
}

/* 创建面板 */
.todo-creator {
  padding: 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  margin-bottom: 18px;
}

.creator-main-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.creator-title-input {
  flex: 1 1 260px;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 14px;
}

.creator-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.meta-group,
.meta-inline-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
}

.meta-label {
  color: var(--vp-c-text-2);
  font-weight: 600;
  white-space: nowrap;
}

.meta-input {
  width: 118px;
  padding: 4px 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12.5px;
}

.meta-date {
  width: 136px;
}

.desc-toggle-btn {
  margin-left: auto;
}

.creator-desc-textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  resize: vertical;
}

.board-alert {
  margin: 10px 0 0 !important;
  padding: 8px 10px;
  border: 1px solid rgba(239, 68, 68, 0.35);
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
  font-size: 12.5px;
}

.dark .board-alert {
  color: #f87171;
}

/* 按钮体系 */
.btn-primary,
.btn-secondary,
.ghost-btn {
  border-radius: 6px;
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 0.15s, border-color 0.15s, background-color 0.15s, color 0.15s;
}

.btn-primary {
  padding: 8px 16px;
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .btn-primary {
  color: #161618;
}

.btn-secondary {
  padding: 8px 14px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}

.btn-secondary:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.btn-sm {
  padding: 4px 10px;
  font-size: 12.5px;
}

.ghost-btn {
  padding: 4px 9px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
}

.ghost-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.btn-primary:disabled,
.btn-secondary:disabled,
.row-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* 工具栏 */
.todo-toolbar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 16px;
}

.toolbar-search {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 14px;
}

.toolbar-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.pill-group {
  display: inline-flex;
  border: 1px solid var(--vp-c-divider);
  border-radius: 7px;
  overflow: hidden;
  background: var(--vp-c-bg);
}

.pill-btn {
  padding: 4px 10px;
  border: none;
  border-right: 1px solid var(--vp-c-divider);
  background: transparent;
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}

.pill-btn:last-child {
  border-right: none;
}

.pill-btn.active {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.pill-btn.priority-opt-high.active {
  background: rgba(239, 68, 68, 0.14);
  color: #dc2626;
}
.dark .pill-btn.priority-opt-high.active {
  color: #f87171;
}

.pill-btn.priority-opt-medium.active {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}
.dark .pill-btn.priority-opt-medium.active {
  color: #fbbf24;
}

.pill-btn.priority-opt-low.active {
  background: rgba(59, 130, 246, 0.14);
  color: #2563eb;
}
.dark .pill-btn.priority-opt-low.active {
  color: #60a5fa;
}

/* 待办列表 */
.todo-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0 !important;
  padding: 0 !important;
  list-style: none !important;
}

.todo-card {
  margin: 0 !important;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  transition: border-color 0.15s;
}

.todo-card.is-expanded {
  border-color: var(--vp-c-brand-1);
}

.todo-card.is-done {
  background: var(--vp-c-bg-soft);
}

.todo-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
}

.check-btn {
  position: relative;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin-top: 1px;
  border: 2px solid var(--vp-c-divider);
  border-radius: 50%;
  background: var(--vp-c-bg);
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}

.check-btn::after {
  content: '';
  position: absolute;
  inset: -6px;
}

.check-btn:hover {
  border-color: #10b981;
}

.check-btn.checked {
  border-color: #10b981;
  background: #10b981;
}

.todo-main {
  flex: 1 1 auto;
  min-width: 0;
  cursor: pointer;
}

.todo-title {
  display: inline-block;
  color: var(--vp-c-text-1);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.45;
  word-break: break-word;
}

.todo-card.is-done .todo-title {
  color: var(--vp-c-text-3);
  text-decoration: line-through;
}

.todo-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 5px;
}

.priority-badge,
.tag-badge,
.due-badge,
.has-desc-badge {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.45;
}

.priority-high {
  background: rgba(239, 68, 68, 0.14);
  color: #dc2626;
}
.dark .priority-high {
  color: #f87171;
}

.priority-medium {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}
.dark .priority-medium {
  color: #fbbf24;
}

.priority-low {
  background: rgba(59, 130, 246, 0.14);
  color: #2563eb;
}
.dark .priority-low {
  color: #60a5fa;
}

.tag-badge {
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-1);
}

.due-badge {
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
  font-variant-numeric: tabular-nums;
}

.due-badge.overdue {
  background: rgba(239, 68, 68, 0.14);
  color: #dc2626;
}
.dark .due-badge.overdue {
  color: #f87171;
}

.has-desc-badge {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.todo-row-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.row-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 9px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s, color 0.15s, background-color 0.15s;
}

.row-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.expand-btn.is-open {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.chevron-icon {
  transition: transform 0.18s ease;
}

.expand-btn.is-open .chevron-icon {
  transform: rotate(180deg);
}

.row-btn-danger {
  border-color: rgba(239, 68, 68, 0.35);
  color: #dc2626;
}
.row-btn-danger:hover {
  border-color: #dc2626;
  background: rgba(239, 68, 68, 0.1);
  color: #dc2626;
}
.dark .row-btn-danger {
  color: #f87171;
}

.row-btn-danger-solid {
  border-color: #dc2626;
  background: #dc2626;
  color: #fff;
}
.row-btn-danger-solid:hover {
  background: #b91c1c;
  color: #fff;
}

.delete-confirm-group {
  display: inline-flex;
  gap: 4px;
}

/* 展开详情与编辑面板 */
.todo-detail {
  padding: 12px 14px 14px;
  border-top: 1px dashed var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
  border-radius: 0 0 10px 10px;
}

.detail-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.detail-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.detail-title {
  color: var(--vp-c-text-1);
  font-size: 13px;
  font-weight: 700;
}

.detail-time {
  color: var(--vp-c-text-3);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.saved-pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
  font-size: 11.5px;
  font-weight: 600;
}
.dark .saved-pill {
  color: #34d399;
}

.detail-actions {
  display: inline-flex;
  gap: 6px;
}

.detail-desc {
  padding: 10px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 13.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.detail-empty {
  margin: 0 !important;
  color: var(--vp-c-text-3);
  font-size: 13px;
}

.edit-form-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 640px) {
  .edit-form-grid {
    grid-template-columns: 1fr;
  }

  .todo-row {
    flex-wrap: wrap;
  }

  .todo-row-actions {
    width: 100%;
    padding-left: 34px;
  }
}

.edit-field {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--vp-c-text-2);
}

.edit-field-full {
  grid-column: 1 / -1;
}

.edit-field input,
.edit-field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 400;
}

.edit-field textarea {
  line-height: 1.6;
  resize: vertical;
}

.todo-board :is(input, textarea, button):focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.empty-box {
  padding: 28px 16px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 10px;
  text-align: center;
  color: var(--vp-c-text-2);
  font-size: 14px;
}

.empty-box p {
  margin: 0 0 10px;
}

.empty-box p:last-child {
  margin-bottom: 0;
}
</style>
