<script setup lang="ts">
import { withBase } from 'vitepress'
import type { DefaultTheme } from 'vitepress/theme'
import { computed } from 'vue'
import PrivateSpaceIcon from '../components/PrivateSpaceIcon.vue'
import { usePrivateSpace } from '../private-space-store'
import SidebarSectionIcon, { type SidebarSectionIconName } from './SidebarSectionIcon.vue'

const props = defineProps<{
  items: DefaultTheme.SidebarItem[]
  currentPath: string
  currentHash: string
}>()

const sectionIconMap: Record<string, SidebarSectionIconName> = {
  '/algo/': 'algo',
  '/notes/': 'notes',
  '/life/': 'life'
}

const { hasOwnerAccess, hasResumeAccess } = usePrivateSpace()

function handleLinkClick(link: string) {
  if (typeof document === 'undefined') return
  if (link.includes('#') || link === props.currentPath) {
    const openSidebar = document.querySelector('.VPSidebar.open')
    const backdrop = document.querySelector<HTMLElement>('.VPBackdrop')
    if (openSidebar && backdrop) {
      backdrop.click()
    }
  }
}

function isOnPath({ link, items }: DefaultTheme.SidebarItem): boolean {
  if (link?.includes('#')) {
    return link === props.currentPath + props.currentHash || !!items?.some(isOnPath)
  }
  if (link === '/private/' && props.currentPath === '/resume/') {
    return true
  }
  if (link === '/private/resume/' && props.currentPath === '/resume/') {
    return true
  }
  return (
    link === props.currentPath ||
    !!(link && link !== '/' && link.endsWith('/') && props.currentPath.startsWith(link))
  )
}

function filterPrivateChildren(
  item: DefaultTheme.SidebarItem
): DefaultTheme.SidebarItem[] | undefined {
  if (item.link !== '/private/') return item.items
  if (!hasResumeAccess.value) return undefined
  if (hasOwnerAccess.value) return item.items
  // Resume-only visitor sees only 个人简历, never 密码箱
  return item.items?.filter(child => child.link !== '/private/vault/')
}

const links = computed(() =>
  props.items.map(item => {
    const onPath = isOnPath(item)
    const allowedItems = filterPrivateChildren(item)
    const children = onPath ? allowedItems : undefined
    const isExactMatch =
      item.link === props.currentPath ||
      (item.link === '/private/resume/' && props.currentPath === '/resume/')
    const current =
      onPath && !children?.some(isOnPath) ? (isExactMatch ? 'page' : 'location') : undefined

    const sectionIcon = item.link ? sectionIconMap[item.link] : undefined

    return {
      ...item,
      onPath,
      children,
      current,
      sectionIcon,
      isPrivateRoot: item.link === '/private/'
    }
  })
)
</script>

<template>
  <ul class="sidebar-links">
    <li v-for="item in links" :key="item.link">
      <a
        v-if="item.link"
        :href="withBase(item.link)"
        :aria-current="item.current"
        class="sidebar-link"
        :class="{
          'sidebar-home': item.link === '/',
          'sidebar-with-icon': Boolean(item.sectionIcon) || item.isPrivateRoot,
          'sidebar-private': item.isPrivateRoot
        }"
        @click="handleLinkClick(item.link)"
      >
        <SidebarSectionIcon
          v-if="item.sectionIcon"
          :name="item.sectionIcon"
          :active="item.onPath"
          :size="19"
        />
        <PrivateSpaceIcon
          v-else-if="item.isPrivateRoot"
          variant="compact"
          :size="19"
          class="sidebar-private-icon"
        />
        <span>{{ item.text }}</span>
      </a>
      <SidebarLinks
        v-if="item.children?.length"
        :items="item.children"
        :current-path="currentPath"
        :current-hash="currentHash"
      />
    </li>
  </ul>
</template>

<style scoped>
.sidebar-link {
  display: block;
  padding: 5px 10px;
  border-radius: 6px;
  color: var(--sidebar-link-color, var(--vp-c-text-2));
  font-size: 14px;
  line-height: 24px;
  overflow-wrap: anywhere;
}

.sidebar-with-icon,
.sidebar-private {
  display: flex;
  align-items: center;
  gap: 7px;
}

.sidebar-private-icon {
  color: currentColor;
  transform: translateY(-0.5px);
}

.sidebar-links .sidebar-links {
  margin-inline-start: 4px;
  padding-inline-start: 7px;
  border-inline-start: 1px solid var(--vp-c-divider);
}

.route-sidebar > li + li {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--vp-c-divider);
}

.route-sidebar > li > .sidebar-link {
  --sidebar-link-color: var(--vp-c-text-1);
  font-size: 17px;
  font-weight: 700;
}

.route-sidebar .sidebar-home {
  border: 1px solid var(--vp-c-divider);
  font-size: 14px;
}

.sidebar-link:hover,
.sidebar-link[aria-current] {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}
</style>
