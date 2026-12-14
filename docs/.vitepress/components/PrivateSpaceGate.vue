<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { withBase } from 'vitepress'
import { usePrivateSpace } from '../private-space-store'
import type { PrivateAccessScope, PrivateAccessTarget } from '../resume-types'
import PrivateSpaceIcon from './PrivateSpaceIcon.vue'

const props = withDefaults(
  defineProps<{
    target?: PrivateAccessTarget
  }>(),
  {
    target: 'space'
  }
)

const {
  isLocalDev,
  localDevStatus,
  checkingBackend,
  isConfigured,
  accessScope,
  statusAnnouncement,
  canAccessTarget,
  detectPrivateBackend,
  unlockPrivateSpace,
  lockPrivateSpace
} = usePrivateSpace()

const passcodeInputId = useId()
const errorMessageId = useId()
const helperTextId = useId()
const toggleWarningId = useId()
const gateTitleId = useId()

const passcodeInputRef = ref<HTMLInputElement | null>(null)
const passcode = ref('')
const showPassword = ref(false)
const hasInteracted = ref(false)
const fieldError = ref('')
const submitting = ref(false)

const isAuthorized = computed(() => canAccessTarget(props.target))
const isGuestBlockedFromVault = computed(
  () => props.target === 'vault' && accessScope.value === 'resume'
)

const gateMeta = computed(() => {
  if (props.target === 'vault') {
    return {
      badge: 'PRIVATE VAULT · 主密钥专属',
      title: isGuestBlockedFromVault.value ? '升级主密钥以进入密码箱' : '访问私人空间 · 密码箱',
      desc: isGuestBlockedFromVault.value
        ? '当前会话仅通过「简历访客密钥」解锁，无权查看个人账号信息。请输入私人空间主密钥升级访问权限。'
        : '密码箱用于存放个人账号与私密信息，仅支持使用「私人空间主密钥」解锁，与简历访客密钥严格隔离。',
      label: '私人空间主密钥',
      placeholder: '请输入私人空间主密钥',
      submitText: '验证主密钥并进入密码箱',
      hint: '主密钥仅在当前浏览器内存中保持会话，关闭页面或点击「立即锁定」后立即清除。'
    }
  }

  if (props.target === 'resume') {
    return {
      badge: 'PRIVATE SPACE · 个人简历',
      title: '访问受保护简历',
      desc: '简历正文与完整可下载 PDF 托管在独立私有服务中，不存储于公开 GitHub 仓库。输入私人空间主密钥或受邀简历访客密钥即可解锁。',
      label: '访问密钥',
      placeholder: '请输入主密钥或简历访客密钥',
      submitText: '解锁查看简历',
      hint: '验证通过后仅在当前浏览器内存中解密展示，关闭页面后自动清除。'
    }
  }

  return {
    badge: 'PRIVATE SPACE · 分级密钥门禁',
    title: '进入私人空间',
    desc: '私人空间包含「密码箱」与「个人简历」两个受保护栏目。输入私人空间主密钥可进入完整空间；若仅持有简历访客密钥，验证后将只开放个人简历。',
    label: '私人空间密钥',
    placeholder: '请输入主密钥（或简历访客密钥）',
    submitText: '解锁进入私人空间',
    hint: '分级鉴权由独立后端校验，会话仅保存在当前页面内存中，绝不写入本地缓存。'
  }
})

const describedByIds = computed(() => {
  const ids = [helperTextId]
  if (fieldError.value) ids.push(errorMessageId)
  return ids.join(' ')
})

async function handleUnlock(options: { devBypass?: boolean; devScope?: PrivateAccessScope } = {}) {
  const bypass = options.devBypass === true && isLocalDev.value
  const trimmed = passcode.value.trim()

  if (!bypass && !trimmed) {
    hasInteracted.value = true
    fieldError.value = props.target === 'vault' ? '请输入私人空间主密钥。' : '请输入访问密钥。'
    passcodeInputRef.value?.focus()
    return
  }

  submitting.value = true
  fieldError.value = ''

  try {
    const result = await unlockPrivateSpace({
      password: trimmed,
      target: props.target,
      devBypass: bypass,
      devScope: options.devScope
    })

    if (!result.ok) {
      fieldError.value = result.error || '密钥验证失败，请重试。'
      if (!bypass) {
        passcodeInputRef.value?.focus()
        passcodeInputRef.value?.select()
      }
      return
    }

    passcode.value = ''
    showPassword.value = false
    hasInteracted.value = false
    fieldError.value = ''
  } finally {
    submitting.value = false
  }
}

function handlePasscodeInput() {
  if (fieldError.value) {
    fieldError.value = ''
  }
}

function handlePasscodeBlur() {
  if (!hasInteracted.value && passcode.value.length === 0) return
  hasInteracted.value = true
  if (!passcode.value.trim()) {
    fieldError.value = props.target === 'vault' ? '请输入私人空间主密钥。' : '请输入访问密钥。'
  }
}

onMounted(() => {
  void detectPrivateBackend()
})
</script>

<template>
  <section class="private-gate-container">
    <div class="sr-only" role="status" aria-live="polite">
      {{ statusAnnouncement }}
    </div>

    <slot v-if="isAuthorized" />

    <div v-else class="private-lock-card">
      <div class="private-lock-header">
        <div class="private-lock-brand-row">
          <div class="private-lock-emblem" aria-hidden="true">
            <PrivateSpaceIcon variant="emblem" :size="48" />
          </div>
          <div class="private-lock-meta">
            <span class="private-lock-badge">{{ gateMeta.badge }}</span>
            <h1 :id="gateTitleId" class="private-lock-title">{{ gateMeta.title }}</h1>
          </div>
        </div>
        <p class="private-lock-desc">{{ gateMeta.desc }}</p>
      </div>

      <!-- Notice when a resume-only visitor hits /private/vault/ -->
      <div v-if="isGuestBlockedFromVault" class="private-tier-notice" role="note">
        <div class="private-tier-notice-text">
          <strong>当前权限：简历访客（仅限简历）</strong>
          <span>密码箱与简历密钥相互隔离，访客密钥无法查看个人账号信息。</span>
        </div>
        <div class="private-tier-notice-actions">
          <a :href="withBase('/private/resume/')" class="private-secondary-link">返回个人简历</a>
          <button
            type="button"
            class="private-ghost-btn"
            @click="lockPrivateSpace('已退出访客会话。')"
          >
            退出访客会话
          </button>
        </div>
      </div>

      <!-- Local dev helper banner (ONLY rendered in local vitepress dev) -->
      <div v-if="isLocalDev && localDevStatus" class="private-dev-banner">
        <div class="private-dev-banner-text">
          <strong>本地开发模式（分层密钥可测）</strong>
          <span>
            主密钥：{{ localDevStatus.ownerDevHint || 'zzc-owner-2026' }}
            · 访客：{{ localDevStatus.resumeDevHint || 'zzc-local-2026' }}
          </span>
          <span>
            简历：{{ localDevStatus.hasData ? '已检测到 resume.json' : '缺少 resume.json' }}
            · PDF：{{ localDevStatus.hasPdf ? '已检测到 resume.pdf' : '未放入 resume.pdf' }}
            · 密码箱：{{ localDevStatus.hasVaultData ? '已检测到 vault.json' : '添加首条后自动创建' }}
          </span>
        </div>
        <div class="private-dev-actions">
          <button
            type="button"
            class="private-dev-bypass-btn"
            :disabled="submitting"
            @click="handleUnlock({ devBypass: true, devScope: 'owner' })"
          >
            主密钥免密预览
          </button>
          <button
            v-if="target !== 'vault'"
            type="button"
            class="private-dev-guest-btn"
            :disabled="submitting || !localDevStatus.hasData"
            @click="handleUnlock({ devBypass: true, devScope: 'resume' })"
          >
            访客简历预览
          </button>
        </div>
      </div>

      <div v-if="checkingBackend" class="private-lock-checking">
        正在检测私人空间鉴权服务…
      </div>

      <div v-else-if="!isConfigured" class="private-unconfigured">
        <p><strong>线上私人空间鉴权服务暂未配置</strong></p>
        <p>
          当前公开站点不包含任何私密数据或简历内容。待独立鉴权服务部署并在构建环境中配置
          <code>VITE_RESUME_API_BASE</code> 后，即可在此输入密钥访问。
        </p>
      </div>

      <form
        v-else
        method="post"
        class="private-lock-form"
        :aria-labelledby="gateTitleId"
        novalidate
        @submit.prevent="handleUnlock()"
      >
        <div class="private-field">
          <label :for="passcodeInputId" class="private-field-label">
            {{ gateMeta.label }} <span aria-hidden="true">*</span>
          </label>

          <p :id="helperTextId" class="private-field-hint">
            {{ gateMeta.hint }}
          </p>

          <div class="private-password-row">
            <input
              :id="passcodeInputId"
              ref="passcodeInputRef"
              v-model="passcode"
              name="passcode"
              :type="showPassword ? 'text' : 'password'"
              class="private-input"
              autocomplete="current-password"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="go"
              required
              :aria-invalid="fieldError ? 'true' : 'false'"
              :aria-describedby="describedByIds"
              :placeholder="gateMeta.placeholder"
              @input="handlePasscodeInput"
              @blur="handlePasscodeBlur"
            />

            <button
              type="button"
              class="private-toggle-btn"
              :aria-pressed="showPassword"
              :aria-label="showPassword ? '隐藏密钥' : '显示密钥'"
              :aria-describedby="toggleWarningId"
              @click="showPassword = !showPassword"
            >
              {{ showPassword ? '隐藏' : '显示' }}
            </button>
            <span :id="toggleWarningId" class="sr-only">
              提示：显示密钥将在屏幕上明文展示你输入的内容。
            </span>
          </div>

          <p v-if="fieldError" :id="errorMessageId" class="private-field-error">
            <span class="private-error-mark" aria-hidden="true">!</span>
            <span>{{ fieldError }}</span>
          </p>
        </div>

        <button type="submit" class="private-submit-btn" :disabled="submitting">
          {{ submitting ? '验证中…' : gateMeta.submitText }}
        </button>
      </form>
    </div>
  </section>
</template>

<style scoped>
.private-gate-container {
  max-width: 920px;
  margin-inline: auto;
  padding-block: 12px 24px;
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

.private-lock-card {
  max-width: 560px;
  margin: 24px auto 12px;
  padding: 28px 28px 26px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg-soft);
}

.private-lock-brand-row {
  display: flex;
  align-items: center;
  gap: 16px;
}

.private-lock-emblem {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 64px;
  height: 64px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg);
  box-shadow: 0 2px 10px rgba(66, 58, 162, 0.08);
}

.private-lock-meta {
  min-width: 0;
}

.private-lock-badge {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
}

.private-lock-title {
  margin: 8px 0 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 23px !important;
  font-weight: 700;
  line-height: 1.3 !important;
  color: var(--vp-c-text-1);
}

.private-lock-desc {
  margin: 14px 0 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.private-tier-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  margin-top: 16px;
  padding: 12px 14px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 10px;
  background: var(--vp-c-brand-soft);
}

.private-tier-notice-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--vp-c-text-1);
}

.private-tier-notice-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.private-secondary-link,
.private-ghost-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 12px;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  text-decoration: none !important;
  cursor: pointer;
}

.private-secondary-link {
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-bg);
  color: var(--vp-c-brand-1) !important;
}

.private-ghost-btn {
  border: 1px solid var(--vp-c-divider);
  background: transparent;
  color: var(--vp-c-text-2);
}

.private-dev-banner {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 18px;
  padding: 12px 14px;
  border: 1px dashed var(--vp-c-warning-2);
  border-radius: 10px;
  background: var(--vp-c-warning-soft);
}

.private-dev-banner-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--vp-c-text-1);
}

.private-dev-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.private-dev-bypass-btn,
.private-dev-guest-btn {
  min-height: 38px;
  padding: 0 14px;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.private-dev-bypass-btn {
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-bg);
  color: var(--vp-c-brand-1);
}

.private-dev-bypass-btn:hover:not(:disabled) {
  background: var(--vp-c-brand-soft);
}

.private-dev-guest-btn {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
}

.private-dev-guest-btn:hover:not(:disabled) {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.private-dev-bypass-btn:disabled,
.private-dev-guest-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.private-lock-checking,
.private-unconfigured {
  margin-top: 20px;
  padding: 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  font-size: 14px;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.private-unconfigured p {
  margin: 0;
}

.private-unconfigured p + p {
  margin-top: 6px;
}

.private-lock-form {
  margin-top: 20px;
}

.private-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-block-end: 18px;
}

.private-field-label {
  display: inline-block;
  font-size: 14px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.private-field-hint {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.private-password-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
  margin-top: 2px;
}

.private-input {
  flex: 1;
  min-width: 0;
  min-height: 48px;
  padding: 0 14px;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 10px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font: inherit;
  font-size: max(1rem, 1em);
  box-sizing: border-box;
}

.private-input:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
  border-color: var(--vp-c-brand-1);
}

.private-input[aria-invalid='true'] {
  border-color: var(--vp-c-danger-1);
}

.private-toggle-btn {
  min-width: 64px;
  min-height: 48px;
  padding: 0 12px;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 10px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}

.private-toggle-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.private-toggle-btn:focus-visible,
.private-submit-btn:focus-visible,
.private-dev-bypass-btn:focus-visible,
.private-dev-guest-btn:focus-visible,
.private-secondary-link:focus-visible,
.private-ghost-btn:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.private-field-error {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 4px 0 0;
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--vp-c-danger-1);
}

.private-error-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: 999px;
  background: var(--vp-c-danger-soft);
  border: 1px solid var(--vp-c-danger-1);
  color: var(--vp-c-danger-1);
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}

.private-submit-btn {
  width: 100%;
  min-height: 48px;
  padding: 0 18px;
  border: 0;
  border-radius: 10px;
  background: var(--vp-c-brand-3);
  color: #ffffff;
  font: inherit;
  font-size: max(1rem, 1em);
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.16s ease;
}

.private-submit-btn:hover:not(:disabled) {
  background: var(--vp-c-brand-2);
}

.private-submit-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}

@media (pointer: coarse) {
  .private-input,
  .private-toggle-btn,
  .private-submit-btn {
    min-height: 52px;
  }
}

@media (max-width: 640px) {
  .private-lock-card {
    margin-top: 12px;
    padding: 22px 18px;
  }

  .private-lock-brand-row {
    gap: 12px;
  }

  .private-lock-emblem {
    width: 56px;
    height: 56px;
  }
}
</style>
