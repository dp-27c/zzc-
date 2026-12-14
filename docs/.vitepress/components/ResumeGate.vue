<script setup lang="ts">
import { withBase } from 'vitepress'
import { usePrivateSpace } from '../private-space-store'
import PrivateSpaceGate from './PrivateSpaceGate.vue'
import ResumeView from './ResumeView.vue'

const {
  accessScope,
  hasOwnerAccess,
  unlockedResume,
  resumeLoadError,
  hasPdf,
  pdfFileName,
  pdfBlobUrl,
  pdfLoading,
  pdfError,
  updatedAt,
  isLocalDev,
  ensurePdfBlobUrl,
  downloadResumePdf,
  refreshLocalSession,
  lockPrivateSpace
} = usePrivateSpace()

async function handlePreviewPdf() {
  await ensurePdfBlobUrl()
}

async function handleDownloadPdf() {
  await downloadResumePdf()
}

async function handleRefreshLocal() {
  await refreshLocalSession('resume')
}

function handleLock() {
  lockPrivateSpace('私人空间与简历页面已重新锁定。')
}
</script>

<template>
  <PrivateSpaceGate target="resume">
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
      :access-scope="accessScope ?? 'resume'"
      :show-space-link="hasOwnerAccess"
      @download-pdf="handleDownloadPdf"
      @preview-pdf="handlePreviewPdf"
      @refresh-local="handleRefreshLocal"
      @lock="handleLock"
    />

    <div v-else class="resume-missing-card">
      <h1 class="resume-missing-title">暂未加载到简历数据</h1>
      <p class="resume-missing-desc">
        {{ resumeLoadError || '当前尚未配置或读取到简历数据文件，请检查本地 docs/resume/private/resume.json 或服务端加密包配置。' }}
      </p>
      <div class="resume-missing-actions">
        <a v-if="hasOwnerAccess" :href="withBase('/private/')" class="resume-missing-btn primary">
          返回私人空间
        </a>
        <button
          v-if="isLocalDev"
          type="button"
          class="resume-missing-btn"
          @click="handleRefreshLocal"
        >
          刷新本地数据
        </button>
        <button type="button" class="resume-missing-btn" @click="handleLock">
          立即锁定
        </button>
      </div>
    </div>
  </PrivateSpaceGate>
</template>

<style scoped>
.resume-missing-card {
  max-width: 560px;
  margin: 24px auto;
  padding: 24px 26px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-c-bg-soft);
}

.resume-missing-title {
  margin: 0 0 8px !important;
  padding: 0 !important;
  border: none !important;
  font-size: 20px !important;
  font-weight: 700;
  color: var(--vp-c-text-1);
}

.resume-missing-desc {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.resume-missing-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
}

.resume-missing-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  padding: 0 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1) !important;
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  text-decoration: none !important;
  cursor: pointer;
}

.resume-missing-btn.primary {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1) !important;
}
</style>
