<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { withBase } from 'vitepress'
import {
  isSafeResumeHref,
  type PrivateAccessScope,
  type ResumeData,
  type ResumeLink
} from '../resume-types'

const props = defineProps<{
  resume: ResumeData
  hasPdf: boolean
  pdfFileName: string
  pdfBlobUrl: string | null
  pdfLoading: boolean
  pdfError: string
  updatedAt?: string
  isLocalDev?: boolean
  accessScope?: PrivateAccessScope
  showSpaceLink?: boolean
}>()

const emit = defineEmits<{
  (e: 'download-pdf'): void
  (e: 'preview-pdf'): void
  (e: 'refresh-local'): void
  (e: 'lock'): void
}>()

const pdfDialogRef = ref<HTMLDialogElement | null>(null)
const pdfDialogTitleId = useId()
const copyStatus = ref('')
let copyTimer: ReturnType<typeof setTimeout> | null = null
let removeDialogFallback: (() => void) | null = null

const safeProfileLinks = computed(() =>
  (props.resume.profile.links ?? []).filter(link => isSafeResumeHref(link.url, link.internal))
)

const safeContestSiteLinks = computed(() =>
  (props.resume.contests?.siteLinks ?? []).filter(link => isSafeResumeHref(link.url, link.internal))
)

const displayUpdatedAt = computed(() => props.updatedAt || props.resume.updatedAt || '')

function resolveHref(link: ResumeLink): string {
  if (link.internal || link.url.startsWith('/')) {
    return withBase(link.url)
  }
  return link.url
}

function isExternalLink(link: ResumeLink): boolean {
  return !(link.internal || link.url.startsWith('/'))
}

function safeLinks(links?: ResumeLink[]): ResumeLink[] {
  return (links ?? []).filter(link => isSafeResumeHref(link.url, link.internal))
}

async function copyText(label: string, value: string) {
  if (typeof navigator === 'undefined' || !navigator.clipboard) return
  try {
    await navigator.clipboard.writeText(value)
    copyStatus.value = `已复制${label}`
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copyStatus.value = ''
    }, 2400)
  } catch {
    copyStatus.value = `复制${label}失败，请手动选中复制`
  }
}

function handlePrint() {
  if (typeof window !== 'undefined') {
    window.print()
  }
}

function openPreviewDialog() {
  emit('preview-pdf')
  const dialog = pdfDialogRef.value
  if (dialog && !dialog.open) {
    dialog.showModal()
  }
}

function closePreviewDialog() {
  const dialog = pdfDialogRef.value
  if (dialog?.open) {
    dialog.close()
  }
}

function openPdfInNewTab() {
  if (!props.pdfBlobUrl || typeof window === 'undefined') return
  window.open(props.pdfBlobUrl, '_blank', 'noopener,noreferrer')
}

onMounted(() => {
  const dialog = pdfDialogRef.value
  if (!dialog || typeof HTMLDialogElement === 'undefined') return

  // Light-dismiss fallback for browsers without native <dialog closedby="any"> (e.g. Safari)
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect()
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      )
    }

    let pressedOutside = false
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e)
    }
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close()
      }
      pressedOutside = false
    }

    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    removeDialogFallback = () => {
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
    }
  }
})

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
  removeDialogFallback?.()
  const dialog = pdfDialogRef.value
  if (dialog?.open) dialog.close()
})
</script>

<template>
  <div class="resume-workspace">
    <!-- Top action bar (excluded from print) -->
    <div class="resume-toolbar resume-no-print" role="region" aria-label="简历操作栏">
      <div class="resume-toolbar-meta">
        <span class="resume-lock-pill">
          {{ accessScope === 'owner' ? '主密钥已解锁' : '简历访客已解锁' }}
        </span>
        <span v-if="isLocalDev" class="resume-dev-pill">本地私有草稿</span>
        <span v-if="displayUpdatedAt" class="resume-updated">更新于 {{ displayUpdatedAt }}</span>
      </div>

      <div class="resume-toolbar-actions">
        <a
          v-if="showSpaceLink"
          :href="withBase('/private/')"
          class="resume-btn resume-btn-secondary resume-btn-link"
        >
          返回私人空间
        </a>

        <button
          v-if="hasPdf"
          type="button"
          class="resume-btn resume-btn-primary"
          :disabled="pdfLoading"
          @click="emit('download-pdf')"
        >
          {{ pdfLoading ? '准备 PDF 中…' : '下载完整 PDF' }}
        </button>

        <button
          v-if="hasPdf"
          type="button"
          class="resume-btn resume-btn-secondary"
          :disabled="pdfLoading"
          @click="openPreviewDialog"
        >
          在线预览 PDF
        </button>

        <button
          type="button"
          class="resume-btn resume-btn-secondary"
          @click="handlePrint"
        >
          打印 / 导出 A4
        </button>

        <button
          v-if="isLocalDev"
          type="button"
          class="resume-btn resume-btn-ghost"
          @click="emit('refresh-local')"
        >
          刷新本地数据
        </button>

        <button
          type="button"
          class="resume-btn resume-btn-ghost"
          @click="emit('lock')"
        >
          立即锁定
        </button>
      </div>
    </div>

    <p v-if="pdfError" class="resume-inline-alert resume-no-print" role="alert">
      {{ pdfError }}
    </p>

    <p v-if="!hasPdf" class="resume-inline-hint resume-no-print">
      当前未附带精排 PDF 文件，你可以直接使用「打印 / 导出 A4」保存网页版简历，或在本地放入
      <code>docs/resume/private/resume.pdf</code>。
    </p>

    <div class="sr-only" role="status" aria-live="polite">
      {{ copyStatus }}
    </div>

    <!-- Main printable resume sheet -->
    <article class="resume-sheet" aria-label="个人简历正文">
      <!-- Profile Header -->
      <header class="resume-header">
        <div class="resume-identity">
          <div class="resume-name-row">
            <h1 class="resume-name">{{ resume.profile.name }}</h1>
            <span v-if="resume.profile.alias" class="resume-alias">({{ resume.profile.alias }})</span>
            <span v-if="resume.profile.statusBadge" class="resume-status-badge">
              {{ resume.profile.statusBadge }}
            </span>
          </div>
          <p class="resume-headline">{{ resume.profile.headline }}</p>
        </div>

        <ul class="resume-contacts" aria-label="联系方式与个人链接">
          <li v-if="resume.profile.location" class="resume-contact-item">
            <span class="resume-contact-label">地点</span>
            <span>{{ resume.profile.location }}</span>
          </li>

          <li v-if="resume.profile.email" class="resume-contact-item">
            <span class="resume-contact-label">邮箱</span>
            <a :href="`mailto:${resume.profile.email}`">{{ resume.profile.email }}</a>
            <button
              type="button"
              class="resume-copy-btn resume-no-print"
              @click="copyText('邮箱', resume.profile.email!)"
            >
              复制
            </button>
          </li>

          <li v-if="resume.profile.phone" class="resume-contact-item">
            <span class="resume-contact-label">电话</span>
            <span>{{ resume.profile.phone }}</span>
            <button
              type="button"
              class="resume-copy-btn resume-no-print"
              @click="copyText('电话', resume.profile.phone!)"
            >
              复制
            </button>
          </li>

          <li v-if="resume.profile.wechat" class="resume-contact-item">
            <span class="resume-contact-label">微信</span>
            <span>{{ resume.profile.wechat }}</span>
            <button
              type="button"
              class="resume-copy-btn resume-no-print"
              @click="copyText('微信号', resume.profile.wechat!)"
            >
              复制
            </button>
          </li>

          <li v-for="link in safeProfileLinks" :key="link.label + link.url" class="resume-contact-item">
            <a
              :href="resolveHref(link)"
              :target="isExternalLink(link) ? '_blank' : undefined"
              :rel="isExternalLink(link) ? 'noopener noreferrer' : undefined"
            >
              {{ link.label }}
            </a>
          </li>
        </ul>

        <p v-if="copyStatus" class="resume-copy-toast resume-no-print" aria-hidden="true">
          {{ copyStatus }}
        </p>

        <p v-if="resume.profile.summary" class="resume-summary">
          {{ resume.profile.summary }}
        </p>
      </header>

      <!-- Education -->
      <section v-if="resume.education?.length" class="resume-section">
        <h2 class="resume-section-title">教育背景</h2>
        <div class="resume-list">
          <div v-for="(edu, idx) in resume.education" :key="`${edu.school}-${idx}`" class="resume-entry">
            <div class="resume-entry-head">
              <div>
                <h3 class="resume-entry-title">
                  {{ edu.school }}
                  <span class="resume-entry-sub">· {{ edu.major }}（{{ edu.degree }}）</span>
                </h3>
              </div>
              <div class="resume-entry-meta">
                <span>{{ edu.period }}</span>
                <span v-if="edu.location">· {{ edu.location }}</span>
              </div>
            </div>
            <p v-if="edu.gpa" class="resume-entry-badge-line">{{ edu.gpa }}</p>
            <ul v-if="edu.highlights?.length" class="resume-bullets">
              <li v-for="(item, i) in edu.highlights" :key="i">{{ item }}</li>
            </ul>
          </div>
        </div>
      </section>

      <!-- Experience -->
      <section v-if="resume.experience?.length" class="resume-section">
        <h2 class="resume-section-title">实习与工作经历</h2>
        <div class="resume-list">
          <div
            v-for="(exp, idx) in resume.experience"
            :key="`${exp.organization}-${idx}`"
            class="resume-entry"
          >
            <div class="resume-entry-head">
              <div>
                <h3 class="resume-entry-title">
                  {{ exp.organization }}
                  <span class="resume-entry-sub">· {{ exp.role }}</span>
                </h3>
              </div>
              <div class="resume-entry-meta">
                <span>{{ exp.period }}</span>
                <span v-if="exp.location">· {{ exp.location }}</span>
              </div>
            </div>
            <div v-if="exp.tags?.length" class="resume-tags">
              <span v-for="tag in exp.tags" :key="tag" class="resume-tag">{{ tag }}</span>
            </div>
            <ul class="resume-bullets">
              <li v-for="(item, i) in exp.highlights" :key="i">{{ item }}</li>
            </ul>
          </div>
        </div>
      </section>

      <!-- Projects -->
      <section v-if="resume.projects?.length" class="resume-section">
        <h2 class="resume-section-title">项目经历</h2>
        <div class="resume-list">
          <div
            v-for="(proj, idx) in resume.projects"
            :key="`${proj.name}-${idx}`"
            class="resume-entry"
          >
            <div class="resume-entry-head">
              <div>
                <h3 class="resume-entry-title">
                  {{ proj.name }}
                  <span v-if="proj.role" class="resume-entry-sub">· {{ proj.role }}</span>
                </h3>
              </div>
              <div class="resume-entry-meta">
                <span>{{ proj.period }}</span>
              </div>
            </div>

            <div v-if="proj.tags?.length || safeLinks(proj.links).length" class="resume-tags-links-row">
              <div v-if="proj.tags?.length" class="resume-tags">
                <span v-for="tag in proj.tags" :key="tag" class="resume-tag">{{ tag }}</span>
              </div>
              <div v-if="safeLinks(proj.links).length" class="resume-entry-links">
                <a
                  v-for="link in safeLinks(proj.links)"
                  :key="link.label + link.url"
                  :href="resolveHref(link)"
                  :target="isExternalLink(link) ? '_blank' : undefined"
                  :rel="isExternalLink(link) ? 'noopener noreferrer' : undefined"
                  class="resume-inline-link"
                >
                  {{ link.label }} ↗
                </a>
              </div>
            </div>

            <p v-if="proj.summary" class="resume-entry-summary">{{ proj.summary }}</p>

            <ul class="resume-bullets">
              <li v-for="(item, i) in proj.highlights" :key="i">{{ item }}</li>
            </ul>

            <details v-if="proj.webDetails?.length" class="resume-details resume-no-print">
              <summary>展开技术细节与网页补充说明</summary>
              <ul class="resume-bullets">
                <li v-for="(detail, i) in proj.webDetails" :key="i">{{ detail }}</li>
              </ul>
            </details>
          </div>
        </div>
      </section>

      <!-- Contests & Competitive Programming -->
      <section
        v-if="
          resume.contests &&
          (resume.contests.ratings?.length ||
            resume.contests.awards?.length ||
            safeContestSiteLinks.length)
        "
        class="resume-section"
      >
        <h2 class="resume-section-title">算法与竞赛亮点</h2>

        <div v-if="resume.contests.ratings?.length" class="resume-rating-grid">
          <div
            v-for="(item, idx) in resume.contests.ratings"
            :key="`${item.platform}-${idx}`"
            class="resume-rating-card"
          >
            <div class="resume-rating-platform">
              <a
                v-if="item.url && isSafeResumeHref(item.url)"
                :href="item.url"
                target="_blank"
                rel="noopener noreferrer"
              >
                {{ item.platform }}
              </a>
              <span v-else>{{ item.platform }}</span>
              <span v-if="item.handle" class="resume-rating-handle">@{{ item.handle }}</span>
            </div>
            <div class="resume-rating-value">{{ item.rating }}</div>
          </div>
        </div>

        <ul v-if="resume.contests.awards?.length" class="resume-award-list">
          <li
            v-for="(award, idx) in resume.contests.awards"
            :key="`${award.title}-${idx}`"
            class="resume-award-item"
          >
            <div class="resume-award-main">
              <strong>{{ award.title }}</strong>
              <span class="resume-award-result">{{ award.result }}</span>
              <span v-if="award.note" class="resume-award-note">（{{ award.note }}）</span>
            </div>
            <span v-if="award.date" class="resume-entry-meta">{{ award.date }}</span>
          </li>
        </ul>

        <div v-if="safeContestSiteLinks.length" class="resume-site-links resume-no-print">
          <span class="resume-site-links-label">站内实证：</span>
          <a
            v-for="link in safeContestSiteLinks"
            :key="link.label + link.url"
            :href="resolveHref(link)"
            class="resume-site-link-chip"
          >
            {{ link.label }} →
          </a>
        </div>
      </section>

      <!-- Skills -->
      <section v-if="resume.skills?.length" class="resume-section">
        <h2 class="resume-section-title">专业技能</h2>
        <div class="resume-skills-list">
          <div
            v-for="(group, idx) in resume.skills"
            :key="`${group.category}-${idx}`"
            class="resume-skill-row"
          >
            <span class="resume-skill-category">{{ group.category }}</span>
            <div class="resume-tags">
              <span v-for="item in group.items" :key="item" class="resume-tag resume-tag-neutral">
                {{ item }}
              </span>
            </div>
          </div>
        </div>
      </section>

      <!-- Honors -->
      <section v-if="resume.honors?.length" class="resume-section">
        <h2 class="resume-section-title">荣誉奖项</h2>
        <ul class="resume-award-list">
          <li
            v-for="(honor, idx) in resume.honors"
            :key="`${honor.title}-${idx}`"
            class="resume-award-item"
          >
            <div class="resume-award-main">
              <strong>{{ honor.title }}</strong>
              <span v-if="honor.issuer" class="resume-award-note">· {{ honor.issuer }}</span>
            </div>
            <span v-if="honor.date" class="resume-entry-meta">{{ honor.date }}</span>
          </li>
        </ul>
      </section>
    </article>

    <!-- Native Modal Dialog for Online PDF Preview -->
    <dialog
      ref="pdfDialogRef"
      closedby="any"
      :aria-labelledby="pdfDialogTitleId"
      class="resume-pdf-dialog resume-no-print"
    >
      <div class="resume-pdf-dialog-header">
        <h1 :id="pdfDialogTitleId" class="resume-pdf-dialog-title">
          PDF 简历预览 · {{ pdfFileName }}
        </h1>
        <div class="resume-pdf-dialog-actions">
          <button
            type="button"
            class="resume-btn resume-btn-primary resume-btn-sm"
            :disabled="!pdfBlobUrl"
            @click="emit('download-pdf')"
          >
            下载 PDF
          </button>
          <button
            type="button"
            class="resume-btn resume-btn-secondary resume-btn-sm"
            :disabled="!pdfBlobUrl"
            @click="openPdfInNewTab"
          >
            新标签打开
          </button>
          <button
            type="button"
            class="resume-btn resume-btn-ghost resume-btn-sm"
            autofocus
            @click="closePreviewDialog"
          >
            关闭
          </button>
        </div>
      </div>

      <div class="resume-pdf-dialog-body">
        <div v-if="pdfLoading" class="resume-pdf-dialog-state">
          正在加载受保护的 PDF 文件…
        </div>
        <div v-else-if="pdfError" class="resume-pdf-dialog-state resume-pdf-dialog-error">
          {{ pdfError }}
        </div>
        <template v-else-if="pdfBlobUrl">
          <iframe
            :src="pdfBlobUrl"
            :title="`PDF 简历预览：${pdfFileName}`"
            class="resume-pdf-frame"
          />
          <p class="resume-pdf-mobile-tip">
            若当前移动端浏览器未直接渲染内嵌 PDF，可点击上方「新标签打开」或「下载 PDF」查看。
          </p>
        </template>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.resume-workspace {
  margin-block: 8px 36px;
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

.resume-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  margin-bottom: 18px;
  padding: 12px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}

.resume-toolbar-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--vp-c-text-2);
}

.resume-lock-pill {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-weight: 600;
  font-size: 12px;
}

.resume-dev-pill {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--vp-c-warning-soft);
  color: var(--vp-c-warning-1);
  font-weight: 600;
  font-size: 12px;
}

.resume-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.resume-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 8px;
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.resume-btn-sm {
  min-height: 36px;
  padding: 0 12px;
  font-size: 13px;
}

.resume-btn:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.resume-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.resume-btn-primary {
  background: var(--vp-c-brand-3);
  color: #ffffff;
}

.resume-btn-primary:hover:not(:disabled) {
  background: var(--vp-c-brand-2);
}

.resume-btn-secondary {
  border-color: var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}

.resume-btn-link {
  color: var(--vp-c-text-1) !important;
  text-decoration: none !important;
}

.resume-btn-link:hover {
  color: var(--vp-c-brand-1) !important;
}

.resume-btn-secondary:hover:not(:disabled) {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.resume-btn-ghost {
  border-color: transparent;
  background: transparent;
  color: var(--vp-c-text-2);
}

.resume-btn-ghost:hover:not(:disabled) {
  background: var(--vp-c-bg-mute);
  color: var(--vp-c-text-1);
}

.resume-inline-alert {
  margin: 0 0 14px;
  padding: 10px 14px;
  border: 1px solid var(--vp-c-danger-2);
  border-radius: 8px;
  background: var(--vp-c-danger-soft);
  color: var(--vp-c-danger-1);
  font-size: 14px;
}

.resume-inline-hint {
  margin: 0 0 14px;
  padding: 10px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 13px;
}

.resume-sheet {
  padding: 32px 36px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg);
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.04);
}

.resume-header {
  padding-bottom: 20px;
  border-bottom: 1px solid var(--vp-c-divider);
}

.resume-name-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px 12px;
}

.resume-name {
  margin: 0;
  font-size: 30px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.02em;
  color: var(--vp-c-text-1);
}

.resume-alias {
  font-size: 16px;
  color: var(--vp-c-text-2);
}

.resume-status-badge {
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 12px;
  font-weight: 600;
}

.resume-headline {
  margin: 8px 0 0;
  font-size: 16px;
  font-weight: 500;
  color: var(--vp-c-text-2);
}

.resume-contacts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  margin: 14px 0 0;
  padding: 0;
  list-style: none;
  font-size: 14px;
  color: var(--vp-c-text-2);
}

.resume-contacts .resume-contact-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
}

.resume-contact-label {
  color: var(--vp-c-text-3);
  font-size: 12px;
}

.resume-contact-item a {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.resume-contact-item a:hover {
  text-decoration: underline;
}

.resume-copy-btn {
  padding: 1px 7px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 5px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.resume-copy-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.resume-copy-toast {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--vp-c-brand-1);
}

.resume-summary {
  margin: 14px 0 0;
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--vp-c-text-1);
}

.resume-section {
  margin-top: 24px;
}

.resume-section-title {
  margin: 0 0 14px;
  padding: 0 0 6px;
  border: 0;
  border-bottom: 2px solid var(--vp-c-brand-soft);
  font-size: 18px;
  font-weight: 700;
  color: var(--vp-c-text-1);
}

.resume-list {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.resume-entry {
  break-inside: avoid;
}

.resume-entry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 16px;
}

.resume-entry-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--vp-c-text-1);
}

.resume-entry-sub {
  font-weight: 500;
  color: var(--vp-c-text-2);
}

.resume-entry-meta {
  font-size: 13.5px;
  color: var(--vp-c-text-2);
  white-space: nowrap;
}

.resume-entry-badge-line {
  margin: 4px 0 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--vp-c-brand-1);
}

.resume-entry-summary {
  margin: 6px 0 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.resume-tags-links-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  margin-top: 6px;
}

.resume-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.resume-tags-links-row .resume-tags {
  margin-top: 0;
}

.resume-tag {
  padding: 2px 8px;
  border-radius: 5px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 12.5px;
  line-height: 1.5;
}

.resume-tag-neutral {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
}

.resume-entry-links {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.resume-inline-link {
  font-size: 13px;
  font-weight: 500;
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.resume-inline-link:hover {
  text-decoration: underline;
}

.resume-bullets {
  margin: 8px 0 0;
  padding-inline-start: 20px;
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--vp-c-text-1);
}

.resume-bullets > li {
  margin: 3px 0;
}

.resume-details {
  margin-top: 8px;
  padding: 8px 12px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  font-size: 13.5px;
}

.resume-details summary {
  cursor: pointer;
  color: var(--vp-c-brand-1);
  font-weight: 500;
}

.resume-rating-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}

.resume-rating-card {
  padding: 10px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  break-inside: avoid;
}

.resume-rating-platform {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.resume-rating-platform a {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.resume-rating-platform a:hover {
  text-decoration: underline;
}

.resume-rating-handle {
  font-size: 12px;
  font-weight: 400;
  color: var(--vp-c-text-3);
}

.resume-rating-value {
  margin-top: 4px;
  font-size: 15px;
  font-weight: 600;
  color: var(--vp-c-brand-1);
}

.resume-award-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.resume-award-list .resume-award-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 12px;
  margin: 0;
  font-size: 14.5px;
  line-height: 1.6;
  break-inside: avoid;
}

.resume-award-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.resume-award-result {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 12.5px;
  font-weight: 600;
}

.resume-award-note {
  font-size: 13.5px;
  color: var(--vp-c-text-2);
}

.resume-site-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--vp-c-divider);
  font-size: 13px;
}

.resume-site-links-label {
  color: var(--vp-c-text-2);
  font-weight: 500;
}

.resume-site-link-chip {
  padding: 3px 10px;
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.resume-site-link-chip:hover {
  border-color: var(--vp-c-brand-1);
}

.resume-skills-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.resume-skill-row {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  align-items: start;
  gap: 8px 14px;
  break-inside: avoid;
}

.resume-skill-row .resume-tags {
  margin-top: 0;
}

.resume-skill-category {
  padding-top: 3px;
  font-size: 14px;
  font-weight: 600;
  color: var(--vp-c-text-2);
}

/* Native PDF Preview Modal Dialog */
.resume-pdf-dialog {
  width: min(980px, calc(100vw - 32px));
  height: min(86vh, 920px);
  max-width: none;
  max-height: none;
  margin: auto;
  padding: 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28);
}

.resume-pdf-dialog[open] {
  display: flex;
  flex-direction: column;
}

.resume-pdf-dialog:modal {
  overscroll-behavior: contain;
}

.resume-pdf-dialog::backdrop {
  overflow: hidden;
  overscroll-behavior: contain;
  background: rgba(12, 15, 24, 0.62);
  backdrop-filter: blur(3px);
}

.resume-pdf-dialog-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}

.resume-pdf-dialog-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.resume-pdf-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.resume-pdf-dialog-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  background: var(--vp-c-bg-alt);
}

.resume-pdf-frame {
  flex: 1;
  width: 100%;
  min-height: 0;
  border: 0;
  background: #ffffff;
}

.resume-pdf-dialog-state {
  display: grid;
  place-items: center;
  flex: 1;
  padding: 24px;
  font-size: 14px;
  color: var(--vp-c-text-2);
}

.resume-pdf-dialog-error {
  color: var(--vp-c-danger-1);
}

.resume-pdf-mobile-tip {
  margin: 0;
  padding: 8px 16px;
  border-top: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
  font-size: 12.5px;
  color: var(--vp-c-text-2);
}

@media (max-width: 640px) {
  .resume-sheet {
    padding: 20px 18px;
  }

  .resume-name {
    font-size: 24px;
  }

  .resume-skill-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .resume-toolbar-actions {
    width: 100%;
  }

  .resume-toolbar-actions .resume-btn {
    flex: 1 1 auto;
  }
}

@media print {
  .resume-no-print {
    display: none !important;
  }

  .resume-workspace {
    margin: 0 !important;
  }

  .resume-sheet {
    padding: 0 !important;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: #ffffff !important;
    color: #111827 !important;
  }

  .resume-name,
  .resume-section-title,
  .resume-entry-title,
  .resume-summary,
  .resume-bullets,
  .resume-rating-platform,
  .resume-rating-value,
  .resume-entry-badge-line,
  .resume-skill-category {
    color: #111827 !important;
  }

  .resume-contact-item a,
  .resume-inline-link,
  .resume-rating-platform a {
    color: #1d4ed8 !important;
  }

  .resume-headline,
  .resume-contacts,
  .resume-entry-sub,
  .resume-entry-meta,
  .resume-entry-summary,
  .resume-award-note {
    color: #374151 !important;
  }

  .resume-section-title {
    border-bottom-color: #d1d5db !important;
  }

  .resume-tag,
  .resume-status-badge,
  .resume-award-result {
    border: 1px solid #d1d5db !important;
    background: #f3f4f6 !important;
    color: #111827 !important;
  }

  .resume-rating-card {
    border-color: #d1d5db !important;
    background: #f9fafb !important;
  }
}
</style>
