<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useData, withBase } from 'vitepress'
import { isPlatform, type Platform } from '../problem-platforms'
import { hideUnsolvedTags, initProblemViewPrefs } from '../problems-store'

interface StoredSolutionEntry {
  idea?: string
  code?: string
  lang?: string
}

const STORAGE_KEY = 'zzc_problem_solutions_v1'
const COMPLETED_STORAGE_KEY = 'zzc_problem_completed_v1'
const languageOptions = [
  { value: 'cpp', label: 'C++' },
  { value: 'python', label: 'Python' },
  { value: 'java', label: 'Java' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'text', label: '其他' }
] as const

const { page } = useData()

const localFsMode = ref(import.meta.env.DEV)
const browserOverrides = ref<Record<string, StoredSolutionEntry>>({})
const browserCompletedOverrides = ref<Record<string, boolean>>({})
const spoilerRevealed = ref(false)

// Current problem identity from frontmatter
const problemPlatform = computed<Platform | null>(() => {
  const raw = page.value.frontmatter?.platform
  return isPlatform(raw) ? raw : null
})

const problemId = computed<string>(() => {
  const raw = page.value.frontmatter?.problem_id
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return String(raw)
  return typeof raw === 'string' ? raw.trim() : ''
})

const problemKey = computed<string>(() => {
  if (!problemPlatform.value || !problemId.value) return ''
  return `${problemPlatform.value}/${problemId.value.normalize('NFKC').toLowerCase()}`
})

const isProblemCompleted = computed<boolean>(() => {
  const key = problemKey.value
  if (!localFsMode.value && key && Object.hasOwn(browserCompletedOverrides.value, key)) {
    return Boolean(browserCompletedOverrides.value[key])
  }
  return page.value.frontmatter?.completed === true
})

const shouldMaskSpoiler = computed<boolean>(
  () => hideUnsolvedTags.value && !isProblemCompleted.value && !spoilerRevealed.value
)

// Reactive persisted values (local overrides take precedence immediately after save)
const sessionSaved = ref<Record<string, StoredSolutionEntry>>({})

const frontmatterIdea = computed(() => {
  const raw = page.value.frontmatter?.solution_idea
  return typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim() : ''
})

const frontmatterCode = computed(() => {
  const raw = page.value.frontmatter?.solution_code
  return typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').replace(/\s+$/, '') : ''
})

const frontmatterLang = computed(() => {
  const raw = page.value.frontmatter?.solution_lang
  return typeof raw === 'string' && raw.trim() ? raw.trim() : 'cpp'
})

const idea = computed(() => {
  const key = problemKey.value
  if (key && Object.hasOwn(sessionSaved.value, key) && sessionSaved.value[key].idea !== undefined) {
    return sessionSaved.value[key].idea ?? ''
  }
  if (!localFsMode.value && key && Object.hasOwn(browserOverrides.value, key) && browserOverrides.value[key].idea !== undefined) {
    return browserOverrides.value[key].idea ?? ''
  }
  return frontmatterIdea.value
})

const code = computed(() => {
  const key = problemKey.value
  if (key && Object.hasOwn(sessionSaved.value, key) && sessionSaved.value[key].code !== undefined) {
    return sessionSaved.value[key].code ?? ''
  }
  if (!localFsMode.value && key && Object.hasOwn(browserOverrides.value, key) && browserOverrides.value[key].code !== undefined) {
    return browserOverrides.value[key].code ?? ''
  }
  return frontmatterCode.value
})

const lang = computed(() => {
  const key = problemKey.value
  if (key && Object.hasOwn(sessionSaved.value, key) && sessionSaved.value[key].lang !== undefined) {
    return sessionSaved.value[key].lang || 'cpp'
  }
  if (!localFsMode.value && key && Object.hasOwn(browserOverrides.value, key) && browserOverrides.value[key].lang !== undefined) {
    return browserOverrides.value[key].lang || 'cpp'
  }
  return frontmatterLang.value
})

const langLabel = computed(
  () => languageOptions.find(opt => opt.value === lang.value)?.label ?? lang.value.toUpperCase()
)

const codeLineCount = computed(() => (code.value ? code.value.split('\n').length : 0))

// Box 1: 解题思路 editing state
const editingIdea = ref(false)
const ideaDraft = ref('')
const savingIdea = ref(false)
const ideaSavedNotice = ref(false)
const ideaError = ref('')
const ideaTextareaRef = ref<HTMLTextAreaElement | null>(null)

// Box 2: AC 代码 editing state
const editingCode = ref(false)
const codeDraft = ref('')
const langDraft = ref('cpp')
const savingCode = ref(false)
const codeSavedNotice = ref(false)
const codeError = ref('')
const copiedCode = ref(false)
const codeTextareaRef = ref<HTMLTextAreaElement | null>(null)

function apiUrl(endpoint: string): string {
  return withBase(`/__problem-api/${endpoint}`)
}

function loadBrowserOverrides() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      browserOverrides.value = parsed
    }
  } catch {
    browserOverrides.value = {}
  }
}

function persistBrowserOverrides() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(browserOverrides.value))
  } catch {
    // Ignore storage quota errors
  }
}

onMounted(async () => {
  initProblemViewPrefs()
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
    loadBrowserOverrides()
    try {
      const rawCompleted = window.localStorage.getItem(COMPLETED_STORAGE_KEY)
      if (rawCompleted) {
        const parsed = JSON.parse(rawCompleted)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          browserCompletedOverrides.value = parsed
        }
      }
    } catch {
      browserCompletedOverrides.value = {}
    }
  }
})

// Reset transient edit states when switching to another problem page
watch(problemKey, () => {
  editingIdea.value = false
  ideaDraft.value = ''
  ideaSavedNotice.value = false
  ideaError.value = ''
  editingCode.value = false
  codeDraft.value = ''
  langDraft.value = lang.value
  codeSavedNotice.value = false
  codeError.value = ''
  copiedCode.value = false
  spoilerRevealed.value = false
})

async function startEditIdea() {
  ideaDraft.value = idea.value
  ideaError.value = ''
  ideaSavedNotice.value = false
  editingIdea.value = true
  await nextTick()
  const el = ideaTextareaRef.value
  if (el) {
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }
}

function cancelEditIdea() {
  editingIdea.value = false
  ideaDraft.value = ''
  ideaError.value = ''
}

async function saveIdea() {
  const key = problemKey.value
  const platform = problemPlatform.value
  if (!key || !platform || !problemId.value || savingIdea.value) return

  const normalized = ideaDraft.value.replace(/\r\n/g, '\n').trim()
  ideaError.value = ''

  if (!localFsMode.value) {
    const nextEntry: StoredSolutionEntry = {
      ...(browserOverrides.value[key] ?? {}),
      idea: normalized
    }
    browserOverrides.value = { ...browserOverrides.value, [key]: nextEntry }
    persistBrowserOverrides()
    editingIdea.value = false
    ideaDraft.value = ''
    ideaSavedNotice.value = true
    return
  }

  savingIdea.value = true
  try {
    const res = await fetch(apiUrl('update-solution'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform,
        problemId: problemId.value,
        idea: normalized
      })
    })
    const data = (await res.json()) as { ok?: boolean; idea?: string; error?: string }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '保存解题思路失败。')
    }
    sessionSaved.value = {
      ...sessionSaved.value,
      [key]: {
        ...(sessionSaved.value[key] ?? {}),
        idea: data.idea ?? normalized
      }
    }
    editingIdea.value = false
    ideaDraft.value = ''
    ideaSavedNotice.value = true
  } catch (err) {
    ideaError.value = err instanceof Error ? err.message : '保存解题思路失败。'
  } finally {
    savingIdea.value = false
  }
}

async function startEditCode() {
  codeDraft.value = code.value
  langDraft.value = lang.value
  codeError.value = ''
  codeSavedNotice.value = false
  editingCode.value = true
  await nextTick()
  const el = codeTextareaRef.value
  if (el) {
    el.focus()
  }
}

function cancelEditCode() {
  editingCode.value = false
  codeDraft.value = ''
  codeError.value = ''
}

function handleCodeTab(event: KeyboardEvent) {
  const target = event.target as HTMLTextAreaElement | null
  if (!target) return
  const start = target.selectionStart
  const end = target.selectionEnd
  const value = codeDraft.value
  codeDraft.value = `${value.slice(0, start)}    ${value.slice(end)}`
  nextTick(() => {
    target.selectionStart = target.selectionEnd = start + 4
  })
}

async function saveCode() {
  const key = problemKey.value
  const platform = problemPlatform.value
  if (!key || !platform || !problemId.value || savingCode.value) return

  const normalizedCode = codeDraft.value.replace(/\r\n/g, '\n').replace(/\s+$/, '')
  const normalizedLang = langDraft.value.trim() || 'cpp'
  codeError.value = ''

  if (!localFsMode.value) {
    const nextEntry: StoredSolutionEntry = {
      ...(browserOverrides.value[key] ?? {}),
      code: normalizedCode,
      lang: normalizedLang
    }
    browserOverrides.value = { ...browserOverrides.value, [key]: nextEntry }
    persistBrowserOverrides()
    editingCode.value = false
    codeDraft.value = ''
    codeSavedNotice.value = true
    return
  }

  savingCode.value = true
  try {
    const res = await fetch(apiUrl('update-solution'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform,
        problemId: problemId.value,
        code: normalizedCode,
        lang: normalizedLang
      })
    })
    const data = (await res.json()) as {
      ok?: boolean
      code?: string
      lang?: string
      error?: string
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '保存通过代码失败。')
    }
    sessionSaved.value = {
      ...sessionSaved.value,
      [key]: {
        ...(sessionSaved.value[key] ?? {}),
        code: data.code ?? normalizedCode,
        lang: data.lang ?? normalizedLang
      }
    }
    editingCode.value = false
    codeDraft.value = ''
    codeSavedNotice.value = true
  } catch (err) {
    codeError.value = err instanceof Error ? err.message : '保存通过代码失败。'
  } finally {
    savingCode.value = false
  }
}

async function copyCode() {
  if (!code.value) return
  try {
    await navigator.clipboard.writeText(code.value)
    copiedCode.value = true
    window.setTimeout(() => {
      copiedCode.value = false
    }, 1800)
  } catch {
    // Clipboard fallback
    const ta = document.createElement('textarea')
    ta.value = code.value
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
    copiedCode.value = true
    window.setTimeout(() => {
      copiedCode.value = false
    }, 1800)
  }
}
</script>

<template>
  <section v-if="problemKey" class="solution-workspace" aria-label="解题思路与通过代码">
    <!-- 1. 解题思路框 -->
    <article class="solution-card idea-card">
      <header class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">解题思路</h2>
          <span v-if="ideaSavedNotice && !editingIdea" class="saved-pill">已保存</span>
          <span v-if="!localFsMode" class="mode-pill">浏览器暂存</span>
        </div>
        <div class="card-actions">
          <template v-if="editingIdea">
            <button
              type="button"
              class="action-btn action-btn-primary"
              :disabled="savingIdea"
              @click="saveIdea"
            >
              {{ savingIdea ? '保存中…' : '保存' }}
            </button>
            <button
              type="button"
              class="action-btn action-btn-secondary"
              :disabled="savingIdea"
              @click="cancelEditIdea"
            >
              取消
            </button>
          </template>
          <button
            v-else
            type="button"
            class="action-btn action-btn-secondary"
            @click="startEditIdea"
          >
            {{ idea ? '修改' : '编写思路' }}
          </button>
        </div>
      </header>

      <div class="card-body">
        <template v-if="editingIdea">
          <textarea
            ref="ideaTextareaRef"
            v-model="ideaDraft"
            class="idea-textarea"
            rows="8"
            placeholder="记录这道题的核心思路、推导过程、状态转移方程与时间/空间复杂度…（支持 Ctrl+Enter 快速保存）"
            :disabled="savingIdea"
            @keydown.ctrl.enter.prevent="saveIdea"
            @keydown.meta.enter.prevent="saveIdea"
          />
          <p v-if="ideaError" class="field-error" role="alert">{{ ideaError }}</p>
        </template>
        <div v-else-if="idea && shouldMaskSpoiler" class="spoiler-curtain">
          <p class="spoiler-text">防剧透保护：本题尚未标记完成，解题思路已隐藏。</p>
          <button
            type="button"
            class="action-btn action-btn-secondary"
            @click="spoilerRevealed = true"
          >
            临时展开思路与代码
          </button>
        </div>
        <div v-else-if="idea" class="idea-content">{{ idea }}</div>
        <p v-else class="empty-hint">
          还没有记录解题思路，点击右上角「编写思路」开始记录关键观察、状态转移或复杂度分析。
        </p>
      </div>
    </article>

    <!-- 2. 能过题的代码框 -->
    <article class="solution-card code-card">
      <header class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">通过代码（AC 代码）</h2>
          <span v-if="!editingCode && code" class="lang-pill">{{ langLabel }}</span>
          <span v-if="codeSavedNotice && !editingCode" class="saved-pill">已保存</span>
        </div>
        <div class="card-actions">
          <template v-if="editingCode">
            <select
              v-model="langDraft"
              class="lang-select"
              aria-label="选择编程语言"
              :disabled="savingCode"
            >
              <option v-for="opt in languageOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
            <button
              type="button"
              class="action-btn action-btn-primary"
              :disabled="savingCode"
              @click="saveCode"
            >
              {{ savingCode ? '保存中…' : '保存' }}
            </button>
            <button
              type="button"
              class="action-btn action-btn-secondary"
              :disabled="savingCode"
              @click="cancelEditCode"
            >
              取消
            </button>
          </template>
          <template v-else>
            <button
              v-if="code && !shouldMaskSpoiler"
              type="button"
              class="action-btn action-btn-secondary"
              @click="copyCode"
            >
              {{ copiedCode ? '已复制 ✓' : '复制代码' }}
            </button>
            <button
              type="button"
              class="action-btn action-btn-secondary"
              @click="startEditCode"
            >
              {{ code ? '修改' : '粘贴代码' }}
            </button>
          </template>
        </div>
      </header>

      <div class="card-body">
        <template v-if="editingCode">
          <textarea
            ref="codeTextareaRef"
            v-model="codeDraft"
            class="code-textarea"
            rows="14"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            placeholder="在此粘贴能过题的完整 AC 代码…（支持 Tab 缩进与 Ctrl+Enter 快速保存）"
            :disabled="savingCode"
            @keydown.tab.prevent="handleCodeTab"
            @keydown.ctrl.enter.prevent="saveCode"
            @keydown.meta.enter.prevent="saveCode"
          />
          <p v-if="codeError" class="field-error" role="alert">{{ codeError }}</p>
        </template>
        <div v-else-if="code && shouldMaskSpoiler" class="spoiler-curtain">
          <p class="spoiler-text">防剧透保护：本题尚未标记完成，通过代码已隐藏。</p>
          <button
            type="button"
            class="action-btn action-btn-secondary"
            @click="spoilerRevealed = true"
          >
            临时展开思路与代码
          </button>
        </div>
        <div v-else-if="code" class="code-viewer">
          <div class="code-gutter" aria-hidden="true">
            <span v-for="n in codeLineCount" :key="n">{{ n }}</span>
          </div>
          <pre class="ac-code-pre"><code>{{ code }}</code></pre>
        </div>
        <p v-else class="empty-hint">
          还没有保存通过代码，点击右上角「粘贴代码」放入能过题的完整代码。
        </p>
      </div>
    </article>
  </section>
</template>

<style scoped>
.solution-workspace {
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin: 28px 0 32px;
}

.spoiler-curtain {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px;
  border: 1px dashed var(--vp-c-brand-1);
  border-radius: 8px;
  background: var(--vp-c-brand-soft);
}

.spoiler-text {
  margin: 0 !important;
  color: var(--vp-c-text-1);
  font-size: 13.5px;
  font-weight: 500;
}

.solution-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
}

.card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
}

.card-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.card-title {
  margin: 0;
  padding: 0;
  border: none;
  color: var(--vp-c-text-1);
  font-size: 15px;
  font-weight: 700;
  line-height: 1.4;
}

.lang-pill {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  font-weight: 600;
}

.saved-pill {
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.14);
  color: #059669;
  font-size: 11.5px;
  font-weight: 600;
}

.dark .saved-pill {
  color: #34d399;
}

.mode-pill {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
}

.card-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.lang-select {
  display: inline-block;
  height: 30px;
  padding: 0 26px 0 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background-color: var(--vp-c-bg-soft);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%236b7280' d='M2.5 4.5 6 8l3.5-3.5z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  background-size: 12px 12px;
  color: var(--vp-c-text-1);
  font-size: 12.5px;
  font-weight: 600;
  appearance: none;
  -webkit-appearance: none;
  cursor: pointer;
}

.action-btn {
  padding: 4px 12px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  cursor: pointer;
  transition: opacity 0.15s, border-color 0.15s, background-color 0.15s, color 0.15s;
}

.action-btn-primary {
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: #fff;
}

.dark .action-btn-primary {
  color: #161618;
}

.action-btn-secondary {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
}

.action-btn-secondary:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.action-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.card-body {
  padding: 14px 16px;
}

.idea-content {
  color: var(--vp-c-text-1);
  font-size: 14.5px;
  line-height: 1.75;
  white-space: pre-wrap;
  word-break: break-word;
}

.empty-hint {
  margin: 0;
  color: var(--vp-c-text-3);
  font-size: 13.5px;
  line-height: 1.6;
}

.idea-textarea,
.code-textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  resize: vertical;
}

.idea-textarea {
  font-family: inherit;
  font-size: 14px;
  line-height: 1.65;
}

.code-textarea {
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  line-height: 1.6;
  tab-size: 4;
  white-space: pre;
  overflow-x: auto;
}

.field-error {
  margin: 8px 0 0;
  color: #dc2626;
  font-size: 12.5px;
}

.dark .field-error {
  color: #f87171;
}

.code-viewer {
  display: flex;
  align-items: stretch;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-code-block-bg, var(--vp-c-bg));
  overflow-x: auto;
}

.code-gutter {
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
  padding: 12px 10px 12px 12px;
  border-right: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-3);
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  line-height: 1.6;
  text-align: right;
  user-select: none;
}

.ac-code-pre {
  flex: 1 1 auto;
  margin: 0;
  padding: 12px 14px;
  background: transparent;
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  line-height: 1.6;
  tab-size: 4;
  overflow: visible;
}

.ac-code-pre code {
  display: block;
  padding: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
}
</style>
