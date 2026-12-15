<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, useId } from 'vue'
import { withBase } from 'vitepress'
import { usePrivateSpace } from '../private-space-store'
import {
  VAULT_CATEGORIES,
  getVaultCategoryMeta,
  isSafeVaultUrl,
  type VaultAccountItem,
  type VaultCategoryId
} from '../vault-types'
import PrivateSpaceGate from './PrivateSpaceGate.vue'
import PrivateSpaceIcon from './PrivateSpaceIcon.vue'

type CategoryFilter = 'all' | VaultCategoryId

const {
  isLocalDev,
  vaultData,
  vaultItems,
  vaultWritable,
  vaultLoading,
  vaultSaving,
  vaultError,
  reloadVault,
  createVaultAccount,
  updateVaultAccount,
  deleteVaultAccount,
  togglePinVaultAccount,
  lockPrivateSpace
} = usePrivateSpace()

const activeCategory = ref<CategoryFilter>('all')
const searchQuery = ref('')
const revealedPasswordIds = ref<Set<string>>(new Set())
const revealedNoteIds = ref<Set<string>>(new Set())

// Accessible copy state (never disables copy buttons, dedupes VoiceOver repeat announcements)
const copiedKey = ref('')
const copiedFailedKey = ref('')
const liveStatus = ref('')
let lastLiveMessage = ''
let copyTimer: ReturnType<typeof setTimeout> | null = null

// Native modal dialog refs & unique IDs
const editorDialogRef = ref<HTMLDialogElement | null>(null)
const deleteDialogRef = ref<HTMLDialogElement | null>(null)
const titleInputRef = ref<HTMLInputElement | null>(null)
const cancelDeleteBtnRef = ref<HTMLButtonElement | null>(null)

const searchInputId = useId()
const editorTitleId = useId()
const deleteTitleId = useId()
const fieldTitleId = useId()
const fieldUserId = useId()
const fieldEmailId = useId()
const fieldPassId = useId()
const fieldUrlId = useId()
const fieldTagsId = useId()
const fieldNotesId = useId()
const fieldPinnedId = useId()
const formErrorId = useId()

// Editor modal state
const editingId = ref<string | null>(null)
const showEditorPassword = ref(false)
const formError = ref('')
const draft = reactive({
  category: 'platforms' as VaultCategoryId,
  title: '',
  username: '',
  email: '',
  password: '',
  url: '',
  tagsInput: '',
  notes: '',
  pinned: false
})

// Delete confirmation state
const pendingDeleteItem = ref<VaultAccountItem | null>(null)
const deleteError = ref('')

const selectedCategoryMeta = computed(() => getVaultCategoryMeta(draft.category))

const categoryCounts = computed<Record<VaultCategoryId, number>>(() => {
  const counts: Record<VaultCategoryId, number> = {
    platforms: 0,
    'mail-domain': 0,
    'servers-dev': 0,
    'notes-recovery': 0
  }
  for (const item of vaultItems.value) {
    counts[item.category] = (counts[item.category] ?? 0) + 1
  }
  return counts
})

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

function matchesQuery(item: VaultAccountItem, query: string): boolean {
  if (!query) return true
  const haystack = [
    item.title,
    item.username ?? '',
    item.email ?? '',
    item.url ?? '',
    item.notes ?? '',
    ...(item.tags ?? [])
  ]
    .join('\n')
    .toLowerCase()
  return haystack.includes(query)
}

function sortItems(items: VaultAccountItem[]): VaultAccountItem[] {
  return [...items].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1
    }
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

const visibleSections = computed(() => {
  const query = normalizedQuery.value
  const categories =
    activeCategory.value === 'all'
      ? VAULT_CATEGORIES
      : VAULT_CATEGORIES.filter(cat => cat.id === activeCategory.value)

  return categories.map(cat => {
    const allInCat = vaultItems.value.filter(item => item.category === cat.id)
    const matched = sortItems(allInCat.filter(item => matchesQuery(item, query)))
    return {
      meta: cat,
      totalCount: allInCat.length,
      items: matched
    }
  })
})

const totalMatchedCount = computed(() =>
  visibleSections.value.reduce((sum, sec) => sum + sec.items.length, 0)
)

function announce(message: string) {
  let next = message
  if (next === lastLiveMessage) {
    next += '\u00A0'
  }
  lastLiveMessage = next
  liveStatus.value = next
}

function isPasswordRevealed(id: string): boolean {
  return revealedPasswordIds.value.has(id)
}

function togglePasswordReveal(id: string) {
  const next = new Set(revealedPasswordIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  revealedPasswordIds.value = next
}

function isNoteRevealed(id: string): boolean {
  return revealedNoteIds.value.has(id)
}

function toggleNoteReveal(id: string) {
  const next = new Set(revealedNoteIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  revealedNoteIds.value = next
}

function legacyCopyFallback(text: string): boolean {
  if (typeof document === 'undefined') return false
  const prev = document.activeElement as HTMLElement | null
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0'
  document.body.append(field)
  field.select()
  try {
    return document.execCommand('copy')
  } finally {
    field.remove()
    prev?.focus({ preventScroll: true })
  }
}

async function copyField(key: string, label: string, value: string) {
  if (!value) return
  if (copyTimer) clearTimeout(copyTimer)
  copiedKey.value = ''
  copiedFailedKey.value = ''

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
    } else if (!legacyCopyFallback(value)) {
      throw new Error('Copy failed')
    }
    copiedKey.value = key
    announce(`已复制${label}`)
  } catch {
    if (legacyCopyFallback(value)) {
      copiedKey.value = key
      announce(`已复制${label}`)
    } else {
      copiedFailedKey.value = key
      announce(`复制${label}失败，请手动选中复制`)
    }
  }

  copyTimer = setTimeout(() => {
    copiedKey.value = ''
    copiedFailedKey.value = ''
  }, 2000)
}

function randomIntUnbiased(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive
    const buf = new Uint32Array(1)
    while (true) {
      crypto.getRandomValues(buf)
      if (buf[0] < limit) return buf[0] % maxExclusive
    }
  }
  return Math.floor(Math.random() * maxExclusive)
}

function generateStrongPassword(length = 16): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghijkmnopqrstuvwxyz'
  const digits = '23456789'
  const symbols = '!@#$%^&*-_=+'
  const all = upper + lower + digits + symbols

  const pick = (pool: string) => pool[randomIntUnbiased(pool.length)]
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)]
  for (let i = 4; i < length; i += 1) {
    chars.push(pick(all))
  }

  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIntUnbiased(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

function handleGeneratePassword() {
  draft.password = generateStrongPassword(16)
  showEditorPassword.value = true
  announce('已生成 16 位随机强密码')
}

function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[,，、\s]+/)) {
    const cleaned = part.trim().slice(0, 32)
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= 12) break
  }
  return out
}

function resetDraft(category: VaultCategoryId) {
  editingId.value = null
  draft.category = category
  draft.title = ''
  draft.username = ''
  draft.email = ''
  draft.password = ''
  draft.url = ''
  draft.tagsInput = ''
  draft.notes = ''
  draft.pinned = false
  showEditorPassword.value = false
  formError.value = ''
}

function openCreateDialog(category?: VaultCategoryId) {
  const targetCategory: VaultCategoryId =
    category ?? (activeCategory.value === 'all' ? 'platforms' : activeCategory.value)
  resetDraft(targetCategory)
  const dialog = editorDialogRef.value
  if (dialog && !dialog.open) {
    dialog.showModal()
    void nextTick(() => {
      titleInputRef.value?.focus()
    })
  }
}

function openEditDialog(item: VaultAccountItem) {
  editingId.value = item.id
  draft.category = item.category
  draft.title = item.title
  draft.username = item.username ?? ''
  draft.email = item.email ?? ''
  draft.password = item.password ?? ''
  draft.url = item.url ?? ''
  draft.tagsInput = (item.tags ?? []).join(', ')
  draft.notes = item.notes ?? ''
  draft.pinned = Boolean(item.pinned)
  showEditorPassword.value = false
  formError.value = ''

  const dialog = editorDialogRef.value
  if (dialog && !dialog.open) {
    dialog.showModal()
    void nextTick(() => {
      titleInputRef.value?.focus()
    })
  }
}

function closeEditorDialog() {
  const dialog = editorDialogRef.value
  if (dialog?.open) {
    dialog.close()
    dialog.returnValue = ''
  }
}

async function submitEditor() {
  const title = draft.title.trim()
  if (!title) {
    formError.value = '请输入名称或站点标题。'
    titleInputRef.value?.focus()
    return
  }

  const trimmedUrl = draft.url.trim()
  if (trimmedUrl && !isSafeVaultUrl(trimmedUrl)) {
    formError.value = '登录网址格式无效，请以 http:// 或 https:// 开头。'
    return
  }

  formError.value = ''
  const payload = {
    category: draft.category,
    title,
    username: draft.username,
    email: draft.email,
    password: draft.password,
    url: trimmedUrl,
    tags: parseTagsInput(draft.tagsInput),
    notes: draft.notes,
    pinned: draft.pinned
  }

  const result = editingId.value
    ? await updateVaultAccount(editingId.value, payload)
    : await createVaultAccount(payload)

  if (!result.ok) {
    formError.value = result.error || '保存账号信息失败，请重试。'
    return
  }

  announce(editingId.value ? `已更新账号「${title}」` : `已添加账号「${title}」`)
  closeEditorDialog()
}

function openDeleteDialog(item: VaultAccountItem) {
  pendingDeleteItem.value = item
  deleteError.value = ''
  const dialog = deleteDialogRef.value
  if (dialog && !dialog.open) {
    dialog.showModal()
    void nextTick(() => {
      cancelDeleteBtnRef.value?.focus()
    })
  }
}

function closeDeleteDialog() {
  const dialog = deleteDialogRef.value
  if (dialog?.open) {
    dialog.close()
    dialog.returnValue = ''
  }
  pendingDeleteItem.value = null
  deleteError.value = ''
}

async function confirmDelete() {
  const target = pendingDeleteItem.value
  if (!target) return
  deleteError.value = ''

  const result = await deleteVaultAccount(target.id)
  if (!result.ok) {
    deleteError.value = result.error || '删除失败，请重试。'
    return
  }

  const nextPass = new Set(revealedPasswordIds.value)
  nextPass.delete(target.id)
  revealedPasswordIds.value = nextPass
  const nextNote = new Set(revealedNoteIds.value)
  nextNote.delete(target.id)
  revealedNoteIds.value = nextNote

  announce(`已删除账号「${target.title}」`)
  closeDeleteDialog()
}

async function handleTogglePin(item: VaultAccountItem) {
  const result = await togglePinVaultAccount(item.id)
  if (result.ok) {
    announce(item.pinned ? `已取消置顶「${item.title}」` : `已置顶「${item.title}」`)
  }
}

async function handleReload() {
  const res = await reloadVault()
  if (res.ok) {
    announce('已刷新密码箱数据')
  }
}

function handleLock() {
  revealedPasswordIds.value = new Set()
  revealedNoteIds.value = new Set()
  closeEditorDialog()
  closeDeleteDialog()
  lockPrivateSpace('密码箱已重新锁定，内存中敏感信息已清除。')
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
  revealedPasswordIds.value = new Set()
  revealedNoteIds.value = new Set()
  closeEditorDialog()
  closeDeleteDialog()
})
</script>

<template>
  <PrivateSpaceGate target="vault">
    <div class="vault-workspace">
      <div class="sr-only" role="status" aria-live="polite">
        {{ liveStatus }}
      </div>

      <!-- Top Toolbar -->
      <div class="vault-toolbar" role="region" aria-label="密码箱操作栏">
        <div class="vault-toolbar-meta">
          <PrivateSpaceIcon variant="compact" :size="18" class="vault-toolbar-icon" />
          <span class="vault-pill vault-pill-owner">主密钥已解锁</span>
          <span class="vault-pill" :class="isLocalDev ? 'vault-pill-dev' : 'vault-pill-secure'">
            {{ isLocalDev ? '本地私有存储 (.gitignore)' : '云端 AES-256-GCM 加密存储' }}
          </span>
          <span v-if="vaultData.updatedAt" class="vault-updated">
            更新于 {{ vaultData.updatedAt }}
          </span>
        </div>

        <div class="vault-toolbar-actions">
          <button
            type="button"
            class="vault-btn vault-btn-secondary"
            :disabled="vaultLoading || vaultSaving"
            @click="handleReload"
          >
            {{ vaultLoading ? '刷新中…' : '刷新' }}
          </button>
          <a :href="withBase('/private/')" class="vault-btn vault-btn-secondary">
            返回私人空间
          </a>
          <a :href="withBase('/private/resume/')" class="vault-btn vault-btn-secondary">
            个人简历
          </a>
          <button type="button" class="vault-btn vault-btn-ghost" @click="handleLock">
            立即锁定
          </button>
        </div>
      </div>

      <p v-if="vaultError" class="vault-inline-alert" role="alert">
        {{ vaultError }}
      </p>

      <!-- Main Vault Container -->
      <div class="vault-shell">
        <header class="vault-header">
          <div class="vault-header-left">
            <div class="vault-header-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="3" />
                <circle cx="12" cy="12" r="3" />
                <path d="M12 9V7.5M12 16.5V15M9 12H7.5M16.5 12H15" />
              </svg>
            </div>
            <div class="vault-header-copy">
              <div class="vault-eyebrow">PRIVATE VAULT</div>
              <div class="vault-title-row">
                <h1 class="vault-title">密码箱</h1>
                <span class="vault-count-pill">共 {{ vaultItems.length }} 条</span>
              </div>
              <p class="vault-subtitle">
                {{
                  isLocalDev
                    ? '本地新增与修改将直接写入被 .gitignore 忽略的 docs/private/private/vault.json，不会进入 GitHub；上线前运行 npm run vault:pack 加密打包，或在独立后端在线加密读写。'
                    : '所有条目均仅在主密钥验证后于当前内存解密展示，新增与修改由独立后端以 AES-256-GCM 重新加密保存。'
                }}
              </p>
            </div>
          </div>

          <button
            type="button"
            class="vault-btn vault-btn-primary vault-add-top-btn"
            :disabled="!vaultWritable || vaultSaving"
            @click="openCreateDialog()"
          >
            + 新增账号
          </button>
        </header>

        <!-- Search & Partition Filter Bar -->
        <div class="vault-controls">
          <search class="vault-search-box">
            <label :for="searchInputId" class="sr-only">搜索密码箱账号</label>
            <svg class="vault-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              :id="searchInputId"
              v-model="searchQuery"
              type="search"
              class="vault-search-input"
              placeholder="按名称、账号、邮箱、网址、标签或备注筛选…"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="vault-search-clear"
              aria-label="清除搜索关键词"
              @click="searchQuery = ''"
            >
              ×
            </button>
          </search>

          <nav class="vault-tabs" aria-label="按分区筛选密码箱">
            <button
              type="button"
              class="vault-tab"
              :class="{ 'is-active': activeCategory === 'all' }"
              :aria-pressed="activeCategory === 'all'"
              @click="activeCategory = 'all'"
            >
              <span>全部分区</span>
              <span class="vault-tab-count">{{ vaultItems.length }}</span>
            </button>
            <button
              v-for="cat in VAULT_CATEGORIES"
              :key="cat.id"
              type="button"
              class="vault-tab"
              :class="[`tone-${cat.tone}`, { 'is-active': activeCategory === cat.id }]"
              :aria-pressed="activeCategory === cat.id"
              @click="activeCategory = cat.id"
            >
              <span class="vault-tone-dot" aria-hidden="true" />
              <span>{{ cat.shortTitle }}</span>
              <span class="vault-tab-count">{{ categoryCounts[cat.id] }}</span>
            </button>
          </nav>
        </div>

        <p v-if="normalizedQuery" class="vault-filter-summary">
          搜索「{{ searchQuery.trim() }}」共匹配 <strong>{{ totalMatchedCount }}</strong> 条记录
        </p>

        <!-- Partition Sections -->
        <div class="vault-sections">
          <section
            v-for="section in visibleSections"
            :key="section.meta.id"
            class="vault-section"
            :class="`tone-${section.meta.tone}`"
            :aria-label="section.meta.title"
          >
            <div class="vault-section-head">
              <div class="vault-section-title-group">
                <div class="vault-section-title-row">
                  <span class="vault-tone-dot" aria-hidden="true" />
                  <h2 class="vault-section-title">{{ section.meta.title }}</h2>
                  <span class="vault-section-count">
                    {{
                      normalizedQuery
                        ? `${section.items.length} / ${section.totalCount}`
                        : `${section.totalCount} 条`
                    }}
                  </span>
                </div>
                <p class="vault-section-desc">{{ section.meta.desc }}</p>
              </div>

              <button
                type="button"
                class="vault-btn vault-btn-secondary vault-section-add-btn"
                :disabled="!vaultWritable || vaultSaving"
                @click="openCreateDialog(section.meta.id)"
              >
                + 添加到此分区
              </button>
            </div>

            <!-- Empty state for partition -->
            <div v-if="section.items.length === 0" class="vault-empty-box">
              <template v-if="normalizedQuery">
                <span>该分区暂无匹配「{{ searchQuery.trim() }}」的账号记录。</span>
              </template>
              <template v-else>
                <span>「{{ section.meta.title }}」暂未录入账号信息。</span>
                <button
                  type="button"
                  class="vault-inline-add-btn"
                  :disabled="!vaultWritable || vaultSaving"
                  @click="openCreateDialog(section.meta.id)"
                >
                  添加第一条记录
                </button>
              </template>
            </div>

            <!-- Account Cards Grid -->
            <div v-else class="vault-cards-grid">
              <article
                v-for="item in section.items"
                :key="item.id"
                class="vault-card"
                :class="{ 'is-pinned': item.pinned }"
              >
                <div class="vault-card-head">
                  <div class="vault-card-title-wrap">
                    <div class="vault-card-title-row">
                      <h3 class="vault-card-title">{{ item.title }}</h3>
                      <span v-if="item.pinned" class="vault-pin-badge">置顶</span>
                    </div>
                    <a
                      v-if="item.url && isSafeVaultUrl(item.url)"
                      :href="item.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="vault-card-url"
                    >
                      {{ item.url.replace(/^https?:\/\//, '') }} ↗
                    </a>
                  </div>

                  <div class="vault-card-actions">
                    <button
                      type="button"
                      class="vault-mini-btn"
                      :aria-pressed="Boolean(item.pinned)"
                      :aria-label="item.pinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`"
                      :disabled="!vaultWritable || vaultSaving"
                      @click="handleTogglePin(item)"
                    >
                      {{ item.pinned ? '已置顶' : '置顶' }}
                    </button>
                    <button
                      type="button"
                      class="vault-mini-btn"
                      :aria-label="`编辑 ${item.title}`"
                      :disabled="!vaultWritable || vaultSaving"
                      @click="openEditDialog(item)"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      class="vault-mini-btn vault-mini-btn-danger"
                      :aria-label="`删除 ${item.title}`"
                      :disabled="!vaultWritable || vaultSaving"
                      @click="openDeleteDialog(item)"
                    >
                      删除
                    </button>
                  </div>
                </div>

                <!-- Credential Fields -->
                <dl class="vault-fields">
                  <div v-if="item.username" class="vault-field-row">
                    <dt class="vault-field-label">账号</dt>
                    <dd class="vault-field-val">
                      <code class="vault-field-code">{{ item.username }}</code>
                      <button
                        type="button"
                        class="vault-copy-btn"
                        :data-copied="copiedKey === `${item.id}:user` ? '' : undefined"
                        :data-failed="copiedFailedKey === `${item.id}:user` ? '' : undefined"
                        :aria-label="`复制 ${item.title} 账号`"
                        @click="copyField(`${item.id}:user`, `${item.title} 账号`, item.username!)"
                      >
                        {{
                          copiedKey === `${item.id}:user`
                            ? '✓ 已复制'
                            : copiedFailedKey === `${item.id}:user`
                              ? '失败'
                              : '复制'
                        }}
                      </button>
                    </dd>
                  </div>

                  <div v-if="item.email" class="vault-field-row">
                    <dt class="vault-field-label">邮箱</dt>
                    <dd class="vault-field-val">
                      <code class="vault-field-code">{{ item.email }}</code>
                      <button
                        type="button"
                        class="vault-copy-btn"
                        :data-copied="copiedKey === `${item.id}:email` ? '' : undefined"
                        :data-failed="copiedFailedKey === `${item.id}:email` ? '' : undefined"
                        :aria-label="`复制 ${item.title} 邮箱`"
                        @click="copyField(`${item.id}:email`, `${item.title} 邮箱`, item.email!)"
                      >
                        {{
                          copiedKey === `${item.id}:email`
                            ? '✓ 已复制'
                            : copiedFailedKey === `${item.id}:email`
                              ? '失败'
                              : '复制'
                        }}
                      </button>
                    </dd>
                  </div>

                  <div v-if="item.password" class="vault-field-row">
                    <dt class="vault-field-label">密码</dt>
                    <dd class="vault-field-val">
                      <code
                        class="vault-field-code"
                        :class="{ 'is-masked': !isPasswordRevealed(item.id) }"
                      >
                        {{ isPasswordRevealed(item.id) ? item.password : '••••••••••••' }}
                      </code>
                      <div class="vault-field-btns">
                        <button
                          type="button"
                          class="vault-copy-btn"
                          :aria-pressed="isPasswordRevealed(item.id)"
                          :aria-label="
                            isPasswordRevealed(item.id)
                              ? `隐藏 ${item.title} 密码`
                              : `显示 ${item.title} 密码`
                          "
                          @click="togglePasswordReveal(item.id)"
                        >
                          {{ isPasswordRevealed(item.id) ? '隐藏' : '显示' }}
                        </button>
                        <button
                          type="button"
                          class="vault-copy-btn"
                          :data-copied="copiedKey === `${item.id}:pass` ? '' : undefined"
                          :data-failed="copiedFailedKey === `${item.id}:pass` ? '' : undefined"
                          :aria-label="`复制 ${item.title} 密码`"
                          @click="copyField(`${item.id}:pass`, `${item.title} 密码`, item.password!)"
                        >
                          {{
                            copiedKey === `${item.id}:pass`
                              ? '✓ 已复制'
                              : copiedFailedKey === `${item.id}:pass`
                                ? '失败'
                                : '复制'
                          }}
                        </button>
                      </div>
                    </dd>
                  </div>

                  <div v-if="item.notes" class="vault-field-row vault-field-row-notes">
                    <dt class="vault-field-label">备注</dt>
                    <dd class="vault-field-val vault-field-val-notes">
                      <p
                        v-if="item.category !== 'notes-recovery' || isNoteRevealed(item.id)"
                        class="vault-notes-text"
                      >
                        {{ item.notes }}
                      </p>
                      <code v-else class="vault-field-code is-masked">
                        ••••••••••••••••（敏感备忘已隐藏）
                      </code>
                      <div class="vault-field-btns">
                        <button
                          v-if="item.category === 'notes-recovery'"
                          type="button"
                          class="vault-copy-btn"
                          :aria-pressed="isNoteRevealed(item.id)"
                          :aria-label="
                            isNoteRevealed(item.id)
                              ? `隐藏 ${item.title} 备注`
                              : `显示 ${item.title} 备注`
                          "
                          @click="toggleNoteReveal(item.id)"
                        >
                          {{ isNoteRevealed(item.id) ? '隐藏' : '显示' }}
                        </button>
                        <button
                          type="button"
                          class="vault-copy-btn"
                          :data-copied="copiedKey === `${item.id}:notes` ? '' : undefined"
                          :data-failed="copiedFailedKey === `${item.id}:notes` ? '' : undefined"
                          :aria-label="`复制 ${item.title} 备注`"
                          @click="copyField(`${item.id}:notes`, `${item.title} 备注`, item.notes!)"
                        >
                          {{
                            copiedKey === `${item.id}:notes`
                              ? '✓ 已复制'
                              : copiedFailedKey === `${item.id}:notes`
                                ? '失败'
                                : '复制'
                          }}
                        </button>
                      </div>
                    </dd>
                  </div>
                </dl>

                <footer class="vault-card-foot">
                  <div v-if="item.tags?.length" class="vault-card-tags">
                    <span v-for="tag in item.tags" :key="tag" class="vault-tag">{{ tag }}</span>
                  </div>
                  <span class="vault-card-time">更新于 {{ item.updatedAt }}</span>
                </footer>
              </article>
            </div>
          </section>
        </div>
      </div>

      <!-- Native Modal Dialog: Add / Edit Account -->
      <dialog
        ref="editorDialogRef"
        closedby="closerequest"
        :aria-labelledby="editorTitleId"
        class="vault-dialog"
      >
        <div class="vault-dialog-head">
          <h1 :id="editorTitleId" class="vault-dialog-title">
            {{ editingId ? '编辑账号信息' : '新增账号信息' }}
          </h1>
          <button
            type="button"
            class="vault-dialog-close"
            aria-label="关闭弹窗"
            @click="closeEditorDialog"
          >
            ×
          </button>
        </div>

        <form method="post" class="vault-form" novalidate @submit.prevent="submitEditor">
          <!-- Partition Radio Selection (4 options -> visible radio buttons) -->
          <fieldset class="vault-fieldset">
            <legend class="vault-label">所属分区 <span aria-hidden="true">*</span></legend>
            <div class="vault-cat-radios">
              <label
                v-for="cat in VAULT_CATEGORIES"
                :key="cat.id"
                class="vault-cat-radio"
                :class="[`tone-${cat.tone}`, { 'is-selected': draft.category === cat.id }]"
              >
                <input
                  v-model="draft.category"
                  type="radio"
                  name="category"
                  :value="cat.id"
                  class="sr-only"
                />
                <span class="vault-tone-dot" aria-hidden="true" />
                <span>{{ cat.shortTitle }}</span>
              </label>
            </div>
          </fieldset>

          <div class="vault-form-field">
            <label :for="fieldTitleId" class="vault-label">
              名称 / 站点 <span aria-hidden="true">*</span>
            </label>
            <input
              :id="fieldTitleId"
              ref="titleInputRef"
              v-model="draft.title"
              name="title"
              type="text"
              class="vault-input"
              required
              maxlength="120"
              :placeholder="selectedCategoryMeta.exampleTitle"
              :aria-invalid="formError && !draft.title.trim() ? 'true' : 'false'"
              :aria-describedby="formError ? formErrorId : undefined"
            />
          </div>

          <div class="vault-form-row">
            <div class="vault-form-field">
              <label :for="fieldUserId" class="vault-label">账号 / 用户名</label>
              <input
                :id="fieldUserId"
                v-model="draft.username"
                name="username"
                type="text"
                class="vault-input"
                maxlength="200"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                placeholder="登录名 / Handle / UID"
              />
            </div>

            <div class="vault-form-field">
              <label :for="fieldEmailId" class="vault-label">绑定邮箱 / 手机号</label>
              <input
                :id="fieldEmailId"
                v-model="draft.email"
                name="email"
                type="text"
                class="vault-input"
                maxlength="200"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                placeholder="name@example.com 或手机号"
              />
            </div>
          </div>

          <div class="vault-form-field">
            <div class="vault-label-row">
              <label :for="fieldPassId" class="vault-label">密码 / 密钥 / Token</label>
              <button
                type="button"
                class="vault-gen-btn"
                @click="handleGeneratePassword"
              >
                生成 16 位强密码
              </button>
            </div>
            <div class="vault-pass-input-row">
              <input
                :id="fieldPassId"
                v-model="draft.password"
                name="password"
                :type="showEditorPassword ? 'text' : 'password'"
                class="vault-input"
                maxlength="1000"
                autocomplete="new-password"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                placeholder="可留空，如仅记录账号/恢复提示"
              />
              <button
                type="button"
                class="vault-toggle-btn"
                :aria-pressed="showEditorPassword"
                :aria-label="showEditorPassword ? '隐藏密码' : '显示密码'"
                @click="showEditorPassword = !showEditorPassword"
              >
                {{ showEditorPassword ? '隐藏' : '显示' }}
              </button>
            </div>
          </div>

          <div class="vault-form-row">
            <div class="vault-form-field">
              <label :for="fieldUrlId" class="vault-label">登录网址</label>
              <input
                :id="fieldUrlId"
                v-model="draft.url"
                name="url"
                type="url"
                class="vault-input"
                maxlength="500"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                placeholder="https://..."
              />
            </div>

            <div class="vault-form-field">
              <label :for="fieldTagsId" class="vault-label">标签（逗号或空格分隔）</label>
              <input
                :id="fieldTagsId"
                v-model="draft.tagsInput"
                name="tags"
                type="text"
                class="vault-input"
                maxlength="200"
                placeholder="如：主号, 2FA, 开发"
              />
            </div>
          </div>

          <div class="vault-form-field">
            <label :for="fieldNotesId" class="vault-label">备注 / 恢复码 / 补充说明</label>
            <textarea
              :id="fieldNotesId"
              v-model="draft.notes"
              name="notes"
              rows="3"
              class="vault-textarea"
              maxlength="4000"
              placeholder="可填写安全问题提示、SSH 端口、2FA 恢复码或账号用途"
            />
          </div>

          <div class="vault-checkbox-row">
            <input
              :id="fieldPinnedId"
              v-model="draft.pinned"
              type="checkbox"
              name="pinned"
              class="vault-checkbox"
            />
            <label :for="fieldPinnedId" class="vault-checkbox-label">
              置顶显示在「{{ selectedCategoryMeta.shortTitle }}」分区最前面
            </label>
          </div>

          <p v-if="formError" :id="formErrorId" class="vault-form-error" role="alert">
            <span class="vault-error-mark" aria-hidden="true">!</span>
            <span>{{ formError }}</span>
          </p>

          <div class="vault-dialog-foot">
            <button
              type="button"
              class="vault-btn vault-btn-secondary"
              @click="closeEditorDialog"
            >
              取消
            </button>
            <button
              type="submit"
              class="vault-btn vault-btn-primary"
              :disabled="vaultSaving"
            >
              {{ vaultSaving ? '保存中…' : editingId ? '保存修改' : '保存到对应分区' }}
            </button>
          </div>
        </form>
      </dialog>

      <!-- Native Modal Dialog: Confirm Delete -->
      <dialog
        ref="deleteDialogRef"
        closedby="any"
        :aria-labelledby="deleteTitleId"
        class="vault-dialog vault-dialog-sm"
      >
        <div class="vault-dialog-head">
          <h1 :id="deleteTitleId" class="vault-dialog-title">确认删除账号记录？</h1>
          <button
            type="button"
            class="vault-dialog-close"
            aria-label="关闭确认弹窗"
            @click="closeDeleteDialog"
          >
            ×
          </button>
        </div>

        <p class="vault-delete-desc">
          即将从密码箱中移除
          <strong>「{{ pendingDeleteItem?.title }}」</strong>
          ，删除后将立即同步更新存储文件且不可撤销。
        </p>

        <p v-if="deleteError" class="vault-form-error" role="alert">
          <span class="vault-error-mark" aria-hidden="true">!</span>
          <span>{{ deleteError }}</span>
        </p>

        <div class="vault-dialog-foot">
          <button
            ref="cancelDeleteBtnRef"
            type="button"
            class="vault-btn vault-btn-secondary"
            autofocus
            @click="closeDeleteDialog"
          >
            取消
          </button>
          <button
            type="button"
            class="vault-btn vault-btn-danger"
            :disabled="vaultSaving"
            @click="confirmDelete"
          >
            {{ vaultSaving ? '删除中…' : '确认删除' }}
          </button>
        </div>
      </dialog>
    </div>
  </PrivateSpaceGate>
</template>

<style scoped>
.vault-workspace {
  margin-block: 4px 40px;
}

.sr-only {
  position: absolute;
  clip-path: inset(50%);
  overflow: hidden;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  white-space: nowrap;
}

.vault-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  margin-bottom: 16px;
  padding: 10px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}

.vault-toolbar-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.vault-toolbar-icon {
  color: var(--vp-c-brand-1);
}

.vault-pill {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.vault-pill-owner {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.vault-pill-dev {
  background: var(--vp-c-warning-soft);
  color: var(--vp-c-warning-1);
}

.vault-pill-secure {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--private-space-accent, #146e72);
}

.vault-updated {
  font-size: 12.5px;
  color: var(--vp-c-text-3);
}

.vault-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.vault-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 13px;
  border: 1px solid transparent;
  border-radius: 8px;
  font: inherit;
  font-size: 13.5px;
  font-weight: 600;
  text-decoration: none !important;
  cursor: pointer;
  transition: border-color 0.16s ease, background-color 0.16s ease, color 0.16s ease;
}

.vault-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.vault-btn-primary {
  background: var(--vp-c-brand-3);
  color: #ffffff !important;
}

.vault-btn-primary:hover:not(:disabled) {
  background: var(--vp-c-brand-2);
}

.vault-btn-secondary {
  border-color: var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1) !important;
}

.vault-btn-secondary:hover:not(:disabled) {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1) !important;
}

.vault-btn-ghost {
  background: transparent;
  color: var(--vp-c-text-2);
}

.vault-btn-ghost:hover:not(:disabled) {
  background: var(--vp-c-bg-mute);
  color: var(--vp-c-text-1);
}

.vault-btn-danger {
  background: #b91c1c;
  color: #ffffff !important;
}

.dark .vault-btn-danger {
  background: #dc2626;
}

.vault-btn-danger:hover:not(:disabled) {
  background: #991b1b;
}

.dark .vault-btn-danger:hover:not(:disabled) {
  background: #b91c1c;
}

.vault-btn:focus-visible,
.vault-tab:focus-visible,
.vault-mini-btn:focus-visible,
.vault-copy-btn:focus-visible,
.vault-inline-add-btn:focus-visible,
.vault-dialog-close:focus-visible,
.vault-gen-btn:focus-visible,
.vault-toggle-btn:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.vault-inline-alert {
  margin: 0 0 14px;
  padding: 10px 14px;
  border: 1px solid var(--vp-c-danger-2);
  border-radius: 10px;
  background: var(--vp-c-danger-soft);
  color: var(--vp-c-danger-1);
  font-size: 13.5px;
}

.vault-shell {
  padding: 24px 26px 28px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg);
}

.vault-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--vp-c-divider);
}

.vault-header-left {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  flex: 1;
  min-width: 240px;
}

.vault-header-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 48px;
  height: 48px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
  color: var(--private-space-accent, #146e72);
}

.vault-header-copy {
  min-width: 0;
}

.vault-eyebrow {
  color: var(--private-space-accent, #146e72);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
}

.vault-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  margin-top: 2px;
}

.vault-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 26px !important;
  font-weight: 800;
  line-height: 1.25 !important;
  color: var(--vp-c-text-1);
}

.vault-count-pill {
  padding: 2px 9px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
}

.vault-subtitle {
  margin: 6px 0 0 !important;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--vp-c-text-2);
}

.vault-add-top-btn {
  min-height: 42px;
  padding: 0 18px;
}

/* Search + Tabs */
.vault-controls {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 18px;
}

.vault-search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.vault-search-icon {
  position: absolute;
  inset-inline-start: 13px;
  color: var(--vp-c-text-3);
  pointer-events: none;
}

.vault-search-input {
  width: 100%;
  min-height: 44px;
  padding: 0 38px 0 38px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font: inherit;
  font-size: max(0.95rem, 15px);
  box-sizing: border-box;
}

.vault-search-input:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-bg);
}

.vault-search-clear {
  position: absolute;
  inset-inline-end: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 28px;
  min-block-size: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--vp-c-text-3);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.vault-search-clear:hover {
  background: var(--vp-c-bg-mute);
  color: var(--vp-c-text-1);
}

.vault-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.vault-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.vault-tab:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-text-1);
}

.vault-tab.is-active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.vault-tab-count {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  font-weight: 700;
}

.vault-tab.is-active .vault-tab-count {
  color: var(--vp-c-brand-1);
}

.vault-tone-dot {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--vp-c-brand-1);
}

.tone-indigo .vault-tone-dot { background: #5245bd; }
.dark .tone-indigo .vault-tone-dot { background: #b3a9ff; }
.tone-teal .vault-tone-dot { background: #0f766e; }
.dark .tone-teal .vault-tone-dot { background: #5eead4; }
.tone-amber .vault-tone-dot { background: #b45309; }
.dark .tone-amber .vault-tone-dot { background: #fbbf24; }
.tone-rose .vault-tone-dot { background: #be123c; }
.dark .tone-rose .vault-tone-dot { background: #fda4af; }

.vault-filter-summary {
  margin: 12px 0 0;
  font-size: 13px;
  color: var(--vp-c-text-2);
}

/* Partition Sections */
.vault-sections {
  display: flex;
  flex-direction: column;
  gap: 22px;
  margin-top: 22px;
}

.vault-section {
  padding: 18px 20px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg-soft);
}

.vault-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 14px;
  margin-bottom: 14px;
}

.vault-section-title-group {
  min-width: 0;
}

.vault-section-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.vault-section-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 17px !important;
  font-weight: 700;
  line-height: 1.3 !important;
  color: var(--vp-c-text-1);
}

.vault-section-count {
  padding: 1px 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  font-weight: 600;
}

.vault-section-desc {
  margin: 4px 0 0 !important;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.vault-section-add-btn {
  min-height: 34px;
  padding: 0 12px;
  font-size: 12.5px;
}

.vault-empty-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 16px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  font-size: 13px;
  color: var(--vp-c-text-2);
}

.vault-inline-add-btn {
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 7px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

/* Account Cards */
.vault-cards-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.vault-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  padding: 15px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg);
  transition: border-color 0.16s ease;
}

.vault-card:hover {
  border-color: var(--vp-c-brand-1);
}

.vault-card.is-pinned {
  border-color: var(--vp-c-brand-2);
}

.vault-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.vault-card-title-wrap {
  min-width: 0;
}

.vault-card-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.vault-card-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 15.5px !important;
  font-weight: 700;
  line-height: 1.35 !important;
  color: var(--vp-c-text-1);
  overflow-wrap: anywhere;
}

.vault-pin-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 11px;
  font-weight: 700;
}

.vault-card-url {
  display: inline-block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--vp-c-brand-1) !important;
  text-decoration: none !important;
  word-break: break-all;
}

.vault-card-url:hover {
  text-decoration: underline !important;
}

.vault-card-actions {
  display: flex;
  flex: none;
  gap: 4px;
}

.vault-mini-btn {
  min-inline-size: 28px;
  min-block-size: 28px;
  padding: 0 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.vault-mini-btn:hover:not(:disabled) {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.vault-mini-btn-danger:hover:not(:disabled) {
  border-color: var(--vp-c-danger-1);
  color: var(--vp-c-danger-1);
}

/* Credential Fields inside Card */
.vault-fields {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 0;
}

.vault-field-row {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
}

.vault-field-row-notes {
  align-items: flex-start;
}

.vault-field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--vp-c-text-3);
}

.vault-field-val {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
  min-width: 0;
}

.vault-field-val-notes {
  align-items: flex-start;
}

.vault-field-code {
  flex: 1;
  min-width: 0;
  padding: 0 !important;
  background: transparent !important;
  color: var(--vp-c-text-1) !important;
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.vault-field-code.is-masked {
  letter-spacing: 0.08em;
  color: var(--vp-c-text-3) !important;
}

.vault-notes-text {
  flex: 1;
  min-width: 0;
  margin: 0 !important;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--vp-c-text-1);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.vault-field-btns {
  display: inline-flex;
  flex: none;
  gap: 4px;
}

.vault-copy-btn {
  flex: none;
  min-inline-size: 40px;
  min-block-size: 26px;
  padding: 0 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.vault-copy-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.vault-copy-btn[data-copied] {
  border-color: var(--private-space-accent, #146e72);
  color: var(--private-space-accent, #146e72);
}

.vault-copy-btn[data-failed] {
  border-color: var(--vp-c-danger-1);
  color: var(--vp-c-danger-1);
}

.vault-card-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding-top: 8px;
  border-top: 1px solid var(--vp-c-divider);
}

.vault-card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.vault-tag {
  padding: 1px 7px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
}

.vault-card-time {
  margin-inline-start: auto;
  font-size: 11.5px;
  color: var(--vp-c-text-3);
}

/* Native <dialog> Modals */
.vault-dialog {
  width: min(560px, calc(100vw - 28px));
  max-height: calc(100dvh - 36px);
  margin: auto;
  padding: 22px 24px 20px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.24);
  overflow-y: auto;
}

.vault-dialog-sm {
  width: min(440px, calc(100vw - 28px));
}

.vault-dialog:modal {
  overscroll-behavior: contain;
}

.vault-dialog::backdrop {
  background: rgba(15, 17, 26, 0.56);
  backdrop-filter: blur(2px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.vault-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--vp-c-divider);
}

.vault-dialog-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 19px !important;
  font-weight: 700;
  color: var(--vp-c-text-1);
}

.vault-dialog-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 34px;
  min-block-size: 34px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.vault-dialog-close:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.vault-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 16px;
}

.vault-fieldset {
  margin: 0;
  padding: 0;
  border: 0;
}

.vault-cat-radios {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 6px;
}

.vault-cat-radio {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 12px;
  border: 1.5px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
}

.vault-cat-radio.is-selected {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.vault-cat-radio:has(input:focus-visible) {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.vault-form-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.vault-form-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.vault-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.vault-label {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.vault-gen-btn {
  padding: 2px 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-brand-1);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.vault-gen-btn:hover {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}

.vault-input,
.vault-textarea {
  width: 100%;
  padding: 9px 12px;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 9px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font: inherit;
  font-size: max(0.95rem, 15px);
  box-sizing: border-box;
}

.vault-input {
  min-height: 44px;
}

.vault-textarea {
  min-height: 82px;
  resize: vertical;
  line-height: 1.5;
}

.vault-input:focus-visible,
.vault-textarea:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
  border-color: var(--vp-c-brand-1);
}

.vault-input[aria-invalid='true'] {
  border-color: var(--vp-c-danger-1);
}

.vault-pass-input-row {
  display: flex;
  gap: 8px;
}

.vault-toggle-btn {
  min-width: 60px;
  min-height: 44px;
  padding: 0 12px;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 9px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
}

.vault-toggle-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.vault-checkbox-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.vault-checkbox {
  width: 17px;
  height: 17px;
  accent-color: var(--vp-c-brand-1);
  cursor: pointer;
}

.vault-checkbox-label {
  font-size: 13.5px;
  color: var(--vp-c-text-2);
  cursor: pointer;
}

.vault-form-error {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 0;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--vp-c-danger-1);
}

.vault-error-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border: 1px solid var(--vp-c-danger-1);
  border-radius: 999px;
  background: var(--vp-c-danger-soft);
  font-size: 12px;
  font-weight: 700;
}

.vault-delete-desc {
  margin: 16px 0 18px;
  font-size: 14px;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.vault-delete-desc strong {
  color: var(--vp-c-text-1);
}

.vault-dialog-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
  padding-top: 14px;
  border-top: 1px solid var(--vp-c-divider);
}

@media (max-width: 780px) {
  .vault-cards-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 640px) {
  .vault-shell {
    padding: 18px 16px 22px;
  }

  .vault-section {
    padding: 14px 14px;
  }

  .vault-form-row,
  .vault-cat-radios {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
