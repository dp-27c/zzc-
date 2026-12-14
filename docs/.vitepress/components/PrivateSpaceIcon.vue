<script setup lang="ts">
withDefaults(
  defineProps<{
    variant?: 'compact' | 'emblem'
    size?: number | string
    decorative?: boolean
    label?: string
  }>(),
  {
    variant: 'compact',
    size: 20,
    decorative: true,
    label: '私人空间（轰炸空间削空手印）'
  }
)
</script>

<template>
  <!-- Compact 24x24 single-color stroke icon for sidebar & inline badges -->
  <svg
    v-if="variant === 'compact'"
    class="private-space-icon private-space-icon--compact"
    viewBox="0 0 24 24"
    :width="size"
    :height="size"
    fill="none"
    stroke="currentColor"
    stroke-width="1.85"
    stroke-linecap="round"
    stroke-linejoin="round"
    :aria-hidden="decorative ? 'true' : undefined"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
  >
    <path d="M3.5 16.5 C1.8 12.2 2.4 7 6.2 3.8" opacity="0.85" />
    <path d="M8.5 18.8 V21.2 H15.5 V18.8" />
    <path
      d="M8.5 18.8 C7.1 17.2 6.5 15.2 6.5 13 L5.6 8.8 C5.5 7.8 7.3 7.5 7.5 8.6 L8.1 11.4 L8.1 5.8 C8.1 4.8 10.1 4.8 10.1 5.8 L10.3 10.8 L10.7 4.2 C10.7 3.2 12.8 3.2 12.8 4.2 L12.9 10.8 L13.4 5.8 C13.5 4.8 15.4 5 15.3 6 L14.8 12.2 L17.7 9.7 C18.6 8.9 19.9 10.1 19 11.1 L16.6 14.1 C15.9 15.5 15.6 17.2 15.5 18.8 Z"
    />
    <circle cx="10.2" cy="14.4" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="13.2" cy="14.4" r="0.9" fill="currentColor" stroke="none" />
  </svg>

  <!-- Detailed 64x64 emblem for gate cards & section hub header (Option A · 削空手印) -->
  <svg
    v-else
    class="private-space-icon private-space-icon--emblem"
    viewBox="0 0 64 64"
    :width="size"
    :height="size"
    fill="none"
    stroke-linecap="round"
    stroke-linejoin="round"
    :aria-hidden="decorative ? 'true' : undefined"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : label"
  >
    <!-- Spatial erasure arcs -->
    <path d="M11 45 C6 33.5 7 18.5 17 9.5" stroke="var(--private-space-accent, #146e72)" stroke-width="2.1" />
    <path
      d="M7.5 36.5 C4.8 29 5.8 19.5 11.5 13"
      stroke="var(--private-space-accent, #146e72)"
      stroke-width="1.35"
      opacity="0.55"
    />
    <!-- Spatial diamond spark -->
    <path
      d="M12.5 6 L13.6 8.4 L16 9.5 L13.6 10.6 L12.5 13 L11.4 10.6 L9 9.5 L11.4 8.4 Z"
      fill="var(--private-space-accent, #146e72)"
      stroke="none"
      opacity="0.85"
    />
    <!-- Armored wrist cuff -->
    <path
      d="M22.2 49.5 L21.2 57 C21.1 58.3 22.1 59.5 23.5 59.5 L38.5 59.5 C39.9 59.5 40.9 58.3 40.8 57 L39.8 49.5 Z"
      fill="var(--vp-c-brand-soft)"
      stroke="var(--vp-c-brand-1)"
      stroke-width="2"
    />
    <line x1="21.7" y1="54.6" x2="40.3" y2="54.6" stroke="var(--vp-c-brand-1)" stroke-width="1.6" />
    <circle cx="31" cy="57" r="1.15" fill="var(--vp-c-brand-1)" />
    <!-- Right hand palm & fingers (pinky left -> index -> thumb right) -->
    <path
      d="M22.2 49.5 C19 45.8 17.5 41.2 17.2 35.8 L15.2 23.2 C14.9 21.4 16.1 19.8 17.8 19.8 C19.4 19.8 20.5 21 20.7 22.6 L21.7 31.2 L21.9 15.2 C21.9 13.4 23.2 12 24.9 12 C26.6 12 27.9 13.4 27.9 15.2 L28.2 29.5 L28.7 11.8 C28.7 9.9 30.1 8.5 31.9 8.5 C33.7 8.5 35.1 9.9 35.1 11.8 L35 29.5 L36.1 15.2 C36.2 13.4 37.6 12.1 39.3 12.2 C41 12.4 42.1 13.8 41.9 15.6 L40.5 33.2 C42.4 31.3 45.2 28.5 48 26.2 C49.6 24.8 52 25.1 53.1 26.8 C54.2 28.4 53.8 30.7 52.1 32.1 L45.3 38.4 C43.1 40.7 41.6 45 39.8 49.5 Z"
      fill="var(--vp-c-bg)"
      stroke="var(--vp-c-brand-1)"
      stroke-width="2.1"
    />
    <!-- Segmented mechanical finger joints -->
    <line x1="16.7" y1="25.8" x2="19.8" y2="25.3" stroke="var(--vp-c-brand-1)" stroke-width="1.4" opacity="0.7" />
    <line x1="23.1" y1="20.6" x2="26.7" y2="20.6" stroke="var(--vp-c-brand-1)" stroke-width="1.4" opacity="0.7" />
    <line x1="30.0" y1="18.2" x2="33.8" y2="18.2" stroke="var(--vp-c-brand-1)" stroke-width="1.4" opacity="0.7" />
    <line x1="36.8" y1="20.9" x2="40.3" y2="21.3" stroke="var(--vp-c-brand-1)" stroke-width="1.4" opacity="0.7" />
    <line x1="45.2" y1="30.8" x2="47.7" y2="33.4" stroke="var(--vp-c-brand-1)" stroke-width="1.4" opacity="0.7" />
    <!-- Spiderweb spatial lines etched on right palm -->
    <path
      d="M24.2 33.4 L28 36.2 M31.2 32 L31.2 36 M37.5 33.8 L34.2 36.2 M22.5 42.6 Q31 45.8 38.8 42.6 M25.2 46 L28.2 41.2 M36.2 46 L33.8 41.2"
      stroke="var(--vp-c-brand-1)"
      stroke-width="1.15"
      opacity="0.48"
    />
    <!-- Iconic twin hemispherical palm bumps -->
    <circle cx="27.2" cy="38.2" r="2.6" fill="var(--vp-c-brand-soft)" stroke="var(--vp-c-brand-1)" stroke-width="1.8" />
    <circle cx="34.8" cy="38.2" r="2.6" fill="var(--vp-c-brand-soft)" stroke="var(--vp-c-brand-1)" stroke-width="1.8" />
  </svg>
</template>

<style scoped>
.private-space-icon {
  display: inline-block;
  flex: none;
  pointer-events: none;
  vertical-align: middle;
}
</style>
