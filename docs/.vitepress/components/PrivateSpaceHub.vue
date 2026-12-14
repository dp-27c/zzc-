<script setup lang="ts">
import { computed } from 'vue'
import { withBase } from 'vitepress'
import { usePrivateSpace } from '../private-space-store'
import PrivateSpaceGate from './PrivateSpaceGate.vue'
import PrivateSpaceIcon from './PrivateSpaceIcon.vue'
import SectionHub, { type HubCardItem } from './SectionHub.vue'

const { hasOwnerAccess, isLocalDev, vaultItems, lockPrivateSpace } = usePrivateSpace()

const ownerItems = computed<HubCardItem[]>(() => [
  {
    title: '密码箱',
    href: '/private/vault/',
    icon: 'vault',
    tone: 'teal',
    badge: vaultItems.value.length > 0 ? `${vaultItems.value.length} 条账号` : '主密钥专属',
    brief: '分分区管理个人账号、密码与恢复备忘',
    subItems: [
      { label: '常用平台' },
      { label: '邮箱域名' },
      { label: '服务器开发' },
      { label: '备忘恢复码' }
    ]
  },
  {
    title: '个人简历',
    href: '/private/resume/',
    icon: 'resume',
    tone: 'indigo',
    badge: '支持 PDF 导出',
    brief: '网页版简历、在线预览与 A4 打印',
    subItems: [
      { label: '在线预览 PDF' },
      { label: '下载完整 PDF' },
      { label: '支持访客密钥' }
    ]
  }
])

const guestItems: HubCardItem[] = [
  {
    title: '个人简历',
    href: '/private/resume/',
    icon: 'resume',
    tone: 'indigo',
    badge: '访客可查看',
    brief: '网页版简历、在线预览与 A4 打印',
    subItems: [
      { label: '在线预览 PDF' },
      { label: '下载完整 PDF' },
      { label: 'A4 打印导出' }
    ]
  }
]

const visibleItems = computed(() => (hasOwnerAccess.value ? ownerItems.value : guestItems))
</script>

<template>
  <PrivateSpaceGate target="space">
    <div class="private-hub-workspace">
      <div class="private-hub-toolbar" role="region" aria-label="私人空间会话状态">
        <div class="private-hub-status">
          <PrivateSpaceIcon variant="compact" :size="18" class="private-hub-status-icon" />
          <span class="private-scope-pill" :class="hasOwnerAccess ? 'is-owner' : 'is-guest'">
            {{ hasOwnerAccess ? '主密钥已解锁 · 完整权限' : '简历访客密钥 · 仅限简历' }}
          </span>
          <span v-if="isLocalDev" class="private-dev-pill">本地开发模式</span>
        </div>

        <div class="private-hub-actions">
          <a
            v-if="!hasOwnerAccess"
            :href="withBase('/private/vault/')"
            class="private-toolbar-btn private-toolbar-btn-secondary"
          >
            切换为主密钥
          </a>
          <button
            type="button"
            class="private-toolbar-btn private-toolbar-btn-ghost"
            @click="lockPrivateSpace()"
          >
            立即锁定
          </button>
        </div>
      </div>

      <div v-if="!hasOwnerAccess" class="private-guest-banner" role="note">
        <strong>当前为「简历访客」权限</strong>
        <span>
          已为你开放「个人简历」栏目；「密码箱」仅限私人空间主密钥访问，已自动隐藏并由服务端隔离保护。
        </span>
      </div>

      <SectionHub
        eyebrow="PRIVATE SPACE"
        title="私人空间"
        :subtitle="hasOwnerAccess ? '个人账号密码箱与受控简历中心' : '受邀访客简历查看入口'"
        :columns="2"
        :items="visibleItems"
      >
        <template #icon>
          <span class="private-hub-header-emblem" aria-hidden="true">
            <PrivateSpaceIcon variant="emblem" :size="38" />
          </span>
        </template>
      </SectionHub>
    </div>
  </PrivateSpaceGate>
</template>

<style scoped>
.private-hub-workspace {
  margin-block: 4px 24px;
}

.private-hub-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  max-width: 820px;
  margin-bottom: 18px;
  padding: 10px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}

.private-hub-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.private-hub-status-icon {
  color: var(--vp-c-brand-1);
}

.private-scope-pill {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.private-scope-pill.is-owner {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.private-scope-pill.is-guest {
  background: var(--vp-c-tip-soft, var(--vp-c-brand-soft));
  color: var(--vp-c-text-1);
}

.private-dev-pill {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--vp-c-warning-soft);
  color: var(--vp-c-warning-1);
  font-size: 12px;
  font-weight: 600;
}

.private-hub-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.private-toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 12px;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  text-decoration: none !important;
  cursor: pointer;
  transition: border-color 0.16s ease, background-color 0.16s ease, color 0.16s ease;
}

.private-toolbar-btn-secondary {
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1) !important;
}

.private-toolbar-btn-secondary:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1) !important;
}

.private-toolbar-btn-ghost {
  border: 1px solid transparent;
  background: transparent;
  color: var(--vp-c-text-2);
}

.private-toolbar-btn-ghost:hover {
  background: var(--vp-c-bg-mute);
  color: var(--vp-c-text-1);
}

.private-toolbar-btn:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.private-guest-banner {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 820px;
  margin-bottom: 18px;
  padding: 12px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--vp-c-text-2);
}

.private-guest-banner strong {
  color: var(--vp-c-text-1);
}

.private-hub-header-emblem {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}
</style>
