<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { withBase } from 'vitepress'
import {
  isValidResumeData,
  type ResumeData,
  type ResumeHealthResponse,
  type ResumeUnlockResponse
} from '../resume-types'
import ResumeView from './ResumeView.vue'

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
const statusAnnouncement = ref('')
const submitting = ref(false)

// Active backend connection state
const apiBase = ref('')
const isLocalDev = ref(false)
const localDevStatus = ref<ResumeHealthResponse | null>(null)
const checkingBackend = ref(true)

// Decrypted/unlocked resume state (kept strictly in JS memory, never persisted to localStorage)
const unlockedResume = ref<ResumeData | null>(null)
const hasPdf = ref(false)
const pdfFileName = ref('resume.pdf')
const pdfToken = ref('')
const updatedAt = ref('')
const pdfBlobUrl = ref<string | null>(null)
const pdfLoading = ref(false)
const pdfError = ref('')
const unlockedViaDevBypass = ref(false)

const isConfigured = computed(() => apiBase.value.length > 0)

const describedByIds = computed(() => {
  const ids = [helperTextId]
  if (fieldError.value) ids.push(errorMessageId)
  return ids.join(' ')
})

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

function revokePdfUrl() {
  if (pdfBlobUrl.value) {
    URL.revokeObjectURL(pdfBlobUrl.value)
    pdfBlobUrl.value = null
  }
}

function lockResume() {
  revokePdfUrl()
  unlockedResume.value = null
  hasPdf.value = false
  pdfToken.value = ''
  pdfError.value = ''
  updatedAt.value = ''
  unlockedViaDevBypass.value = false
  passcode.value = ''
  fieldError.value = ''
  statusAnnouncement.value = '简历页面已重新锁定。'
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

async function detectBackend() {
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
      // Fallback to remote API if local middleware is unavailable
    }
  }

  if (configuredRemote) {
    apiBase.value = configuredRemote
    isLocalDev.value = false
  } else {
    apiBase.value = ''
    isLocalDev.value = false
  }
  checkingBackend.value = false
}

async function performUnlock(options: { devBypass?: boolean } = {}) {
  if (!isConfigured.value) {
    fieldError.value = '尚未配置独立的简历鉴权服务地址。'
    return
  }

  const bypass = options.devBypass === true && isLocalDev.value
  const trimmedPassword = passcode.value.trim()

  if (!bypass && !trimmedPassword) {
    hasInteracted.value = true
    fieldError.value = '请输入访问密码。'
    statusAnnouncement.value = fieldError.value
    passcodeInputRef.value?.focus()
    return
  }

  submitting.value = true
  fieldError.value = ''
  pdfError.value = ''
  statusAnnouncement.value = '正在验证访问权限…'

  try {
    const res = await fetch(`${apiBase.value}/unlock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      cache: 'no-store',
      body: JSON.stringify(bypass ? { devBypass: true } : { password: trimmedPassword })
    })

    if (!res.ok) {
      const msg = await parseErrorResponse(
        res,
        res.status === 401
          ? '访问密码不正确，请重试。'
          : res.status === 429
            ? '尝试次数过多，请稍后再试。'
            : `验证失败（HTTP ${res.status}）。`
      )
      fieldError.value = msg
      statusAnnouncement.value = msg
      if (!bypass) {
        passcodeInputRef.value?.focus()
        passcodeInputRef.value?.select()
      }
      return
    }

    const payload = (await res.json()) as ResumeUnlockResponse
    if (!isValidResumeData(payload.resume)) {
      fieldError.value = '返回的简历数据格式无效，请检查简历配置文件。'
      statusAnnouncement.value = fieldError.value
      return
    }

    revokePdfUrl()
    unlockedResume.value = payload.resume
    hasPdf.value = Boolean(payload.hasPdf)
    pdfFileName.value = payload.pdfFileName || payload.resume.pdfFileName || 'resume.pdf'
    pdfToken.value = typeof payload.pdfToken === 'string' ? payload.pdfToken : ''
    updatedAt.value = payload.updatedAt || payload.resume.updatedAt || ''
    unlockedViaDevBypass.value = bypass
    passcode.value = ''
    statusAnnouncement.value = '验证通过，已解锁简历内容。'
  } catch {
    fieldError.value = '无法连接到简历鉴权服务，请检查网络或服务状态后重试。'
    statusAnnouncement.value = fieldError.value
    passcodeInputRef.value?.focus()
  } finally {
    submitting.value = false
  }
}

async function ensurePdfBlobUrl(): Promise<string | null> {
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
          ? 'PDF 临时凭证已过期，请点击「立即锁定」后重新输入密码获取。'
          : `获取 PDF 失败（HTTP ${res.status}）。`
      )
      pdfError.value = msg
      return null
    }

    const blob = await res.blob()
    const pdfBlob = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' })
    pdfBlobUrl.value = URL.createObjectURL(pdfBlob)
    return pdfBlobUrl.value
  } catch {
    pdfError.value = '拉取受保护的 PDF 失败，请稍后重试。'
    return null
  } finally {
    pdfLoading.value = false
  }
}

async function handleDownloadPdf() {
  const url = await ensurePdfBlobUrl()
  if (!url) return

  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = pdfFileName.value || 'resume.pdf'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

async function handlePreviewPdf() {
  await ensurePdfBlobUrl()
}

async function handleRefreshLocal() {
  if (!isLocalDev.value) return
  await detectBackend()
  await performUnlock({ devBypass: true })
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
    fieldError.value = '请输入访问密码。'
  }
}

function handleBeforeUnload() {
  revokePdfUrl()
}

onMounted(() => {
  void detectBackend()
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', handleBeforeUnload)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', handleBeforeUnload)
  }
  revokePdfUrl()
})
</script>

<template>
  <section class="resume-gate-container">
    <div class="sr-only" role="status" aria-live="polite">
      {{ statusAnnouncement }}
    </div>

    <!-- Unlocked state -->
    <ResumeView
      v-if="unlockedResume"
      :resume="unlockedResume"
      :has-pdf="hasPdf"
      :pdf-file-name="pdfFileName"
      :pdf-blob-url="pdfBlobUrl"
      :pdf-loading="pdfLoading"
      :pdf-error="pdfError"
      :updated-at="updatedAt"
      :is-local-dev="isLocalDev"
      @download-pdf="handleDownloadPdf"
      @preview-pdf="handlePreviewPdf"
      @refresh-local="handleRefreshLocal"
      @lock="lockResume"
    />

    <!-- Locked state -->
    <div v-else class="resume-lock-card">
      <div class="resume-lock-header">
        <span class="resume-lock-badge" aria-hidden="true">PRIVATE RESUME</span>
        <h1 :id="gateTitleId" class="resume-lock-title">访问受保护简历</h1>
        <p class="resume-lock-desc">
          简历正文与完整可下载 PDF 均托管在独立私有服务中，不存储于公开 GitHub 仓库。请输入访问密码解锁查看。
        </p>
      </div>

      <!-- Local dev helper banner (ONLY rendered in local vitepress dev) -->
      <div v-if="isLocalDev && localDevStatus" class="resume-dev-banner">
        <div class="resume-dev-banner-text">
          <strong>{{ localDevStatus.devHint }}</strong>
          <span>
            本地数据：{{ localDevStatus.hasData ? '已检测到 resume.json' : '缺少 resume.json' }}
            · PDF：{{ localDevStatus.hasPdf ? '已检测到 resume.pdf' : '未放入 resume.pdf' }}
          </span>
        </div>
        <button
          type="button"
          class="resume-dev-bypass-btn"
          :disabled="submitting || !localDevStatus.hasData"
          @click="performUnlock({ devBypass: true })"
        >
          本地免密预览
        </button>
      </div>

      <div v-if="checkingBackend" class="resume-lock-checking">
        正在检测简历访问服务…
      </div>

      <div v-else-if="!isConfigured" class="resume-unconfigured">
        <p><strong>线上简历访问服务暂未配置</strong></p>
        <p>
          当前公开站点不包含任何简历内容。待独立鉴权服务部署并在构建环境中配置
          <code>VITE_RESUME_API_BASE</code> 后，即可在此输入密码访问。
        </p>
      </div>

      <form
        v-else
        method="post"
        class="resume-lock-form"
        :aria-labelledby="gateTitleId"
        novalidate
        @submit.prevent="performUnlock()"
      >
        <div class="resume-field">
          <label :for="passcodeInputId" class="resume-field-label">
            访问密码 <span aria-hidden="true">*</span>
          </label>

          <div class="resume-password-row">
            <input
              :id="passcodeInputId"
              ref="passcodeInputRef"
              v-model="passcode"
              name="passcode"
              :type="showPassword ? 'text' : 'password'"
              class="resume-input"
              autocomplete="current-password"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="go"
              required
              :aria-invalid="fieldError ? 'true' : 'false'"
              :aria-describedby="describedByIds"
              placeholder="请输入受邀访问密码"
              @input="handlePasscodeInput"
              @blur="handlePasscodeBlur"
            />

            <button
              type="button"
              class="resume-toggle-btn"
              :aria-pressed="showPassword"
              :aria-label="showPassword ? '隐藏访问密码' : '显示访问密码'"
              :aria-describedby="toggleWarningId"
              @click="showPassword = !showPassword"
            >
              {{ showPassword ? '隐藏' : '显示' }}
            </button>
            <span :id="toggleWarningId" class="sr-only">
              提示：显示密码将在屏幕上明文展示你输入的内容。
            </span>
          </div>

          <p :id="helperTextId" class="resume-field-hint">
            验证通过后仅在当前浏览器内存中解密展示，关闭页面后自动清除。
          </p>

          <p v-if="fieldError" :id="errorMessageId" class="resume-field-error">
            {{ fieldError }}
          </p>
        </div>

        <button type="submit" class="resume-submit-btn" :disabled="submitting">
          {{ submitting ? '验证中…' : '解锁查看简历' }}
        </button>
      </form>
    </div>
  </section>
</template>

<style scoped>
.resume-gate-container {
  max-width: 880px;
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

.resume-lock-card {
  max-width: 520px;
  margin: 28px auto 12px;
  padding: 28px 28px 26px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg-soft);
}

.resume-lock-badge {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

.resume-lock-title {
  margin: 12px 0 8px;
  font-size: 24px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--vp-c-text-1);
}

.resume-lock-desc {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.resume-dev-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  margin-top: 18px;
  padding: 12px 14px;
  border: 1px dashed var(--vp-c-warning-2);
  border-radius: 10px;
  background: var(--vp-c-warning-soft);
}

.resume-dev-banner-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--vp-c-text-1);
}

.resume-dev-bypass-btn {
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-brand-1);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.resume-dev-bypass-btn:hover:not(:disabled) {
  background: var(--vp-c-brand-soft);
}

.resume-dev-bypass-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.resume-lock-checking,
.resume-unconfigured {
  margin-top: 20px;
  padding: 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  font-size: 14px;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.resume-unconfigured p {
  margin: 0;
}

.resume-unconfigured p + p {
  margin-top: 6px;
}

.resume-lock-form {
  margin-top: 22px;
}

.resume-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-block-end: 18px;
}

.resume-field-label {
  display: inline-block;
  font-size: 14px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.resume-password-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}

.resume-input {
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

.resume-input:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
  border-color: var(--vp-c-brand-1);
}

.resume-input[aria-invalid='true'] {
  border-color: var(--vp-c-danger-1);
}

.resume-toggle-btn {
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

.resume-toggle-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.resume-toggle-btn:focus-visible,
.resume-submit-btn:focus-visible,
.resume-dev-bypass-btn:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.resume-field-hint {
  margin: 2px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.resume-field-error {
  margin: 4px 0 0;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--vp-c-danger-1);
}

.resume-submit-btn {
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

.resume-submit-btn:hover:not(:disabled) {
  background: var(--vp-c-brand-2);
}

.resume-submit-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}

@media (pointer: coarse) {
  .resume-input,
  .resume-toggle-btn,
  .resume-submit-btn {
    min-height: 52px;
  }
}

@media (max-width: 640px) {
  .resume-lock-card {
    margin-top: 12px;
    padding: 22px 18px;
  }
}
</style>
