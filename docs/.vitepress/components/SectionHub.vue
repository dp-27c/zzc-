<script setup lang="ts">
import { withBase } from 'vitepress'

export type HubIconName =
  | 'todo'
  | 'ovo'
  | 'topic'
  | 'template'
  | 'problem'
  | 'learn'
  | 'vp'
  | 'vault'
  | 'resume'

export type HubTone = 'indigo' | 'teal' | 'amber' | 'rose'

export interface HubSubItem {
  label: string
  href?: string
}

export interface HubCardItem {
  title: string
  href: string
  badge?: string
  brief?: string
  icon: HubIconName
  tone?: HubTone
  subItems?: HubSubItem[]
}

withDefaults(
  defineProps<{
    eyebrow: string
    title: string
    subtitle?: string
    columns?: 2 | 3
    items: HubCardItem[]
  }>(),
  {
    columns: 2
  }
)
</script>

<template>
  <section
    class="section-hub"
    :class="columns === 3 ? 'cols-3' : 'cols-2'"
    :aria-label="title"
  >
    <header class="hub-header">
      <div class="hub-header-main">
        <slot name="icon" />
        <div class="hub-header-copy">
          <div class="hub-eyebrow">{{ eyebrow }}</div>
          <div class="hub-title-row">
            <h1 class="hub-title">{{ title }}</h1>
            <p v-if="subtitle" class="hub-subtitle">{{ subtitle }}</p>
          </div>
        </div>
      </div>
    </header>

    <div class="hub-grid">
      <article
        v-for="item in items"
        :key="item.href"
        class="hub-card"
        :class="`tone-${item.tone ?? 'indigo'}`"
      >
        <div class="hub-card-top">
          <div class="hub-card-main">
            <div class="hub-icon-box" aria-hidden="true">
              <!-- todo -->
              <svg v-if="item.icon === 'todo'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="3" />
                <path d="m8 12 2.5 2.5L16 9" />
              </svg>
              <!-- ovo -->
              <svg v-else-if="item.icon === 'ovo'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="5" width="20" height="14" rx="3" />
                <path d="m10 9.5 5 2.5-5 2.5z" />
              </svg>
              <!-- topic -->
              <svg v-else-if="item.icon === 'topic'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="5" r="2.5" />
                <circle cx="6" cy="18" r="2.5" />
                <circle cx="18" cy="18" r="2.5" />
                <path d="M10.8 7.2 7.2 15.8M13.2 7.2l3.6 8.6M8.5 18h7" />
              </svg>
              <!-- template -->
              <svg v-else-if="item.icon === 'template'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="16 18 22 12 16 6" />
                <polyline points="8 6 2 12 8 18" />
                <line x1="14" y1="4" x2="10" y2="20" />
              </svg>
              <!-- problem -->
              <svg v-else-if="item.icon === 'problem'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18" />
                <path d="M7 12h10" />
                <path d="M10 18h4" />
              </svg>
              <!-- learn -->
              <svg v-else-if="item.icon === 'learn'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
              </svg>
              <!-- vault -->
              <svg v-else-if="item.icon === 'vault'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="3" />
                <circle cx="12" cy="12" r="3" />
                <path d="M12 9V7.5M12 16.5V15M9 12H7.5M16.5 12H15" />
              </svg>
              <!-- resume -->
              <svg v-else-if="item.icon === 'resume'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
                <path d="M14 3v5h5" />
                <path d="M9 13h6M9 17h4" />
              </svg>
              <!-- vp -->
              <svg v-else viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="13" r="8" />
                <path d="M12 9v4l2.5 2.5" />
                <path d="M9 2h6" />
              </svg>
            </div>

            <div class="hub-card-heading">
              <div class="hub-card-title-row">
                <h2 class="hub-card-title">
                  <a :href="withBase(item.href)" class="hub-card-link">
                    {{ item.title }}
                  </a>
                </h2>
                <span v-if="item.badge" class="hub-card-badge">{{ item.badge }}</span>
              </div>
              <p v-if="item.brief" class="hub-card-brief">{{ item.brief }}</p>
            </div>
          </div>

          <span class="hub-arrow" aria-hidden="true">→</span>
        </div>

        <div v-if="item.subItems?.length" class="hub-chips">
          <template v-for="sub in item.subItems" :key="`${sub.label}-${sub.href ?? ''}`">
            <a
              v-if="sub.href"
              :href="withBase(sub.href)"
              class="hub-chip hub-chip-link"
            >
              {{ sub.label }}
            </a>
            <span v-else class="hub-chip">
              {{ sub.label }}
            </span>
          </template>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.section-hub {
  margin: 8px 0 32px;
}

.section-hub.cols-2 {
  max-width: 820px;
}

.section-hub.cols-3 {
  max-width: 960px;
}

.hub-header {
  margin-bottom: 26px;
}

.hub-header-main {
  display: flex;
  align-items: center;
  gap: 14px;
}

.hub-header-copy {
  min-width: 0;
}

.hub-eyebrow {
  color: var(--vp-c-brand-1);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1.4;
}

.hub-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 14px;
  margin-top: 4px;
}

.hub-title {
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  color: var(--vp-c-text-1);
  font-size: 30px !important;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.25 !important;
}

.hub-subtitle {
  margin: 0 !important;
  color: var(--vp-c-text-2);
  font-size: 14.5px;
  line-height: 1.5;
}

.hub-grid {
  display: grid;
  gap: 16px;
}

.cols-2 .hub-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.cols-3 .hub-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

@media (max-width: 860px) {
  .cols-3 .hub-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 600px) {
  .cols-2 .hub-grid,
  .cols-3 .hub-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.hub-card {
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
  cursor: pointer;
  transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
}

.hub-card:hover {
  transform: translateY(-2px);
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 8px 22px rgba(66, 58, 162, 0.08);
}

.dark .hub-card:hover {
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}

.hub-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.hub-card-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.hub-icon-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 42px;
  height: 42px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
}

.tone-indigo .hub-icon-box {
  color: #5245bd;
}
.dark .tone-indigo .hub-icon-box {
  color: #b3a9ff;
}

.tone-teal .hub-icon-box {
  color: #0f766e;
}
.dark .tone-teal .hub-icon-box {
  color: #5eead4;
}

.tone-amber .hub-icon-box {
  color: #b45309;
}
.dark .tone-amber .hub-icon-box {
  color: #fbbf24;
}

.tone-rose .hub-icon-box {
  color: #be123c;
}
.dark .tone-rose .hub-icon-box {
  color: #fda4af;
}

.hub-card-heading {
  min-width: 0;
}

.hub-card-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.hub-card-title {
  position: static !important;
  margin: 0 !important;
  padding: 0 !important;
  border: none !important;
  font-size: 17px !important;
  font-weight: 700;
  line-height: 1.35 !important;
}

.hub-card-link {
  color: var(--vp-c-text-1) !important;
  text-decoration: none !important;
}

/* Stretched link makes the entire card clickable while keeping sub-chips independently clickable */
.hub-card-link::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: 14px;
}

.hub-card-badge {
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

.hub-card-brief {
  margin: 4px 0 0 !important;
  color: var(--vp-c-text-2);
  font-size: 13px;
  line-height: 1.45;
}

.hub-arrow {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--vp-c-text-3);
  font-size: 16px;
  line-height: 1;
  transition: transform 0.18s ease, color 0.18s ease;
}

.hub-card:hover .hub-arrow {
  transform: translateX(3px);
  color: var(--vp-c-brand-1);
}

.hub-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--vp-c-divider);
}

.hub-chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 7px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.45;
  text-decoration: none !important;
}

.hub-chip-link {
  position: relative;
  z-index: 2;
  color: var(--vp-c-text-1) !important;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.hub-chip-link:hover {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1) !important;
}

.hub-card-link:focus-visible,
.hub-chip-link:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}
</style>
