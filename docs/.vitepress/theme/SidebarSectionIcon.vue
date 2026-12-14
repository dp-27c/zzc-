<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from 'vue'

export type SidebarSectionIconName = 'algo' | 'notes' | 'life'

const props = withDefaults(
  defineProps<{
    name: SidebarSectionIconName
    active: boolean
    size?: number | string
  }>(),
  {
    size: 19
  }
)

const clipId = `ssi-life-cup-${useId()}`

// Track whether the current state came from an interactive route switch
// rather than initial page load, so refresh/SSR lands quietly in final state.
const animated = ref(false)
let settleTimer: ReturnType<typeof setTimeout> | undefined

watch(
  () => props.active,
  (isActive) => {
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer)
      settleTimer = undefined
    }
    animated.value = true

    // Clear the closing keyframe flag after exit settles so idle hover micro-preview works again.
    if (!isActive) {
      settleTimer = setTimeout(() => {
        animated.value = false
        settleTimer = undefined
      }, 340)
    }
  }
)

onBeforeUnmount(() => {
  if (settleTimer !== undefined) {
    clearTimeout(settleTimer)
  }
})
</script>

<template>
  <span
    class="ssi-root"
    :data-icon="name"
    :data-active="active ? 'true' : 'false'"
    :data-animated="animated ? 'true' : 'false'"
    aria-hidden="true"
  >
    <!-- 算法库: < • > -> < Binary Tree > -->
    <svg
      v-if="name === 'algo'"
      class="ssi-svg"
      :width="size"
      :height="size"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path class="ssi-algo-bracket-l" d="M 8.4 8.2 L 4.6 12 L 8.4 15.8" />
      <path class="ssi-algo-bracket-r" d="M 15.6 8.2 L 19.4 12 L 15.6 15.8" />
      <path class="ssi-algo-edge ssi-algo-edge-l" d="M 11.28 8.33 L 8.85 15.56" pathLength="1" />
      <path class="ssi-algo-edge ssi-algo-edge-r" d="M 12.72 8.33 L 15.15 15.56" pathLength="1" />
      <path class="ssi-algo-pulse ssi-algo-pulse-l" d="M 11.28 8.33 L 8.85 15.56" pathLength="1" stroke-width="2.1" />
      <path class="ssi-algo-pulse ssi-algo-pulse-r" d="M 12.72 8.33 L 15.15 15.56" pathLength="1" stroke-width="2.1" />
      <circle class="ssi-algo-root" cx="12" cy="6.2" r="2.25" />
      <circle class="ssi-algo-leaf-l" cx="8.2" cy="17.5" r="2.05" />
      <circle class="ssi-algo-leaf-r" cx="15.8" cy="17.5" r="2.05" />
    </svg>

    <!-- 笔记: Closed Notebook -> Open Spread + Flowing Note Lines + Bookmark -->
    <svg
      v-else-if="name === 'notes'"
      class="ssi-svg"
      :width="size"
      :height="size"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <g class="ssi-notes-book">
        <path
          class="ssi-notes-right-page"
          d="M 12 5.4 Q 14.5 4.6 19.4 4.8 A 1.4 1.4 0 0 1 20.8 6.2 V 17.8 A 1.4 1.4 0 0 1 19.4 19.2 Q 14.5 19.0 12 19.8 Z"
        />
        <path
          class="ssi-notes-bookmark"
          d="M 15.8 4.8 H 18.3 V 8.1 L 17.05 7.15 L 15.8 8.1 Z"
          fill="currentColor"
          stroke="none"
        />
        <g class="ssi-notes-cover-leaf">
          <path
            class="ssi-notes-cover-bg"
            d="M 12 5.4 Q 14.5 4.6 19.4 4.8 A 1.4 1.4 0 0 1 20.8 6.2 V 17.8 A 1.4 1.4 0 0 1 19.4 19.2 Q 14.5 19.0 12 19.8 Z"
          />
          <line class="ssi-notes-cover-detail" x1="14.2" y1="5.1" x2="14.2" y2="19.3" stroke-width="1.45" opacity="0.72" />
          <line class="ssi-notes-cover-detail" x1="16.1" y1="9.6" x2="18.6" y2="9.6" stroke-width="1.65" />
        </g>
        <line class="ssi-notes-line ssi-notes-line-1" x1="5.6" y1="9.6" x2="9.6" y2="9.6" pathLength="1" stroke-width="1.55" />
        <line class="ssi-notes-line ssi-notes-line-2" x1="5.6" y1="13.0" x2="9.1" y2="13.0" pathLength="1" stroke-width="1.55" />
        <line class="ssi-notes-line ssi-notes-line-3" x1="14.4" y1="10.4" x2="18.4" y2="10.4" pathLength="1" stroke-width="1.55" />
        <line class="ssi-notes-line ssi-notes-line-4" x1="14.4" y1="13.4" x2="17.8" y2="13.4" pathLength="1" stroke-width="1.55" />
        <line class="ssi-notes-line ssi-notes-line-5" x1="14.4" y1="16.2" x2="16.7" y2="16.2" pathLength="1" stroke-width="1.55" />
      </g>
    </svg>

    <!-- 生活: Resting Mug -> Grounded Warm Cup + Rising Steam -->
    <svg
      v-else
      class="ssi-svg"
      :width="size"
      :height="size"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <defs>
        <clipPath :id="clipId">
          <path d="M 4.6 9.4 H 15.8 V 14.8 A 3.4 3.4 0 0 1 12.4 18.2 H 8.0 A 3.4 3.4 0 0 1 4.6 14.8 Z" />
        </clipPath>
      </defs>
      <path class="ssi-life-steam ssi-life-steam-1" d="M 7.2 7.1 C 6.6 5.9 7.8 5.1 7.2 3.8" pathLength="1" stroke-width="1.6" />
      <path class="ssi-life-steam ssi-life-steam-2" d="M 10.2 6.8 C 9.5 5.4 10.9 4.5 10.2 2.9" pathLength="1" stroke-width="1.65" />
      <path class="ssi-life-steam ssi-life-steam-3" d="M 13.2 7.1 C 12.6 5.9 13.8 5.1 13.2 3.8" pathLength="1" stroke-width="1.6" />
      <g class="ssi-life-mug-group">
        <g :clip-path="`url(#${clipId})`">
          <path class="ssi-life-liquid" d="M 3.6 12.2 Q 7.2 11.4 10.2 12.2 T 16.8 12.2 V 19 H 3.6 Z" stroke="none" />
        </g>
        <path d="M 4.6 9.4 H 15.8 V 14.8 A 3.4 3.4 0 0 1 12.4 18.2 H 8.0 A 3.4 3.4 0 0 1 4.6 14.8 Z" />
        <path d="M 15.8 10.8 H 17.6 A 2.1 2.1 0 0 1 19.7 12.9 V 13.1 A 2.1 2.1 0 0 1 17.6 15.2 H 15.8" />
      </g>
      <line class="ssi-life-saucer" x1="4.0" y1="20.8" x2="16.8" y2="20.8" stroke-width="1.75" />
    </svg>
  </span>
</template>

<style>
/* Namespaced (.ssi-*) rules so parent .sidebar-link:hover/:active selectors compile cleanly */
.ssi-root {
  --ssi-ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --ssi-ease-exit: cubic-bezier(0.4, 0, 0.2, 1);
  --ssi-ease-spring: cubic-bezier(0.34, 1.4, 0.64, 1);
  --ssi-ease-spring: linear(
    0, 0.012 1.8%, 0.048 3.8%, 0.185 8%, 0.48 14.5%, 0.78 22%,
    0.965 29.5%, 1.055 36.5%, 1.082 43%, 1.074 49%, 1.045 56%,
    1.012 64%, 0.994 73%, 0.996 84%, 1
  );
  --ssi-fill: transparent;
  --ssi-active-fill: var(--vp-c-brand-soft);
  --ssi-active-fill: color-mix(in srgb, var(--vp-c-brand-1) 18%, transparent);
  --ssi-liquid-fill: var(--vp-c-brand-soft);
  --ssi-liquid-fill: color-mix(in srgb, var(--vp-c-brand-1) 22%, transparent);

  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: currentColor;
  transform-origin: center;
  transition: color 180ms ease;
}

.sidebar-link:hover .ssi-root {
  color: var(--vp-c-brand-1);
}

.ssi-root[data-active='true'] {
  color: var(--vp-c-brand-1);
  --ssi-fill: var(--ssi-active-fill);
}

.ssi-svg {
  display: block;
  overflow: visible;
  transform: translateY(-0.5px);
}

/* ============================================================
   STATIC BASE GEOMETRY (Idle & Active final states)
   Preserves clean final silhouettes even with reduced motion
   ============================================================ */

/* --- 1. 算法库 (algo) --- */
.ssi-algo-bracket-l {
  transform-origin: 4.6px 12px;
  transform: translateX(0) scale(1);
  opacity: 1;
}

.ssi-algo-bracket-r {
  transform-origin: 19.4px 12px;
  transform: translateX(0) scale(1);
  opacity: 1;
}

.ssi-algo-root {
  transform-origin: 12px 6.2px;
  transform: translateY(5.8px) scale(1);
  fill: transparent;
}

.ssi-algo-edge {
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  opacity: 0;
}

.ssi-algo-leaf-l {
  transform-origin: 8.2px 17.5px;
  transform: translate(1.2px, -3.2px) scale(0);
  opacity: 0;
  fill: transparent;
}

.ssi-algo-leaf-r {
  transform-origin: 15.8px 17.5px;
  transform: translate(-1.2px, -3.2px) scale(0);
  opacity: 0;
  fill: transparent;
}

.ssi-algo-pulse {
  stroke-dasharray: 0.36 1.4;
  stroke-dashoffset: 0.4;
  opacity: 0;
}

.ssi-root[data-active='true'] .ssi-algo-bracket-l {
  transform: translateX(-2.2px) scale(0.84);
  opacity: 0.52;
}

.ssi-root[data-active='true'] .ssi-algo-bracket-r {
  transform: translateX(2.2px) scale(0.84);
  opacity: 0.52;
}

.ssi-root[data-active='true'] .ssi-algo-root {
  transform: translateY(0) scale(1);
  fill: var(--ssi-fill);
}

.ssi-root[data-active='true'] .ssi-algo-edge {
  stroke-dashoffset: 0;
  opacity: 1;
}

.ssi-root[data-active='true'] .ssi-algo-leaf-l,
.ssi-root[data-active='true'] .ssi-algo-leaf-r {
  transform: translate(0, 0) scale(1);
  opacity: 1;
  fill: var(--ssi-fill);
}

/* --- 2. 笔记 (notes) --- */
.ssi-notes-book {
  transform: translateX(-4.4px);
}

.ssi-notes-right-page {
  fill: transparent;
  opacity: 0;
}

.ssi-notes-cover-leaf {
  transform-origin: 12px 12px;
  transform: scaleX(1) skewY(0deg);
}

.ssi-notes-cover-bg {
  fill: transparent;
}

.ssi-notes-cover-detail {
  opacity: 1;
}

.ssi-notes-line {
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  opacity: 0;
}

.ssi-notes-bookmark {
  transform-origin: 17.1px 4.8px;
  transform: scaleY(0);
  opacity: 0;
}

.ssi-root[data-active='true'] .ssi-notes-book {
  transform: translateX(0);
}

.ssi-root[data-active='true'] .ssi-notes-right-page {
  fill: var(--ssi-fill);
  opacity: 1;
}

.ssi-root[data-active='true'] .ssi-notes-cover-leaf {
  transform: scaleX(-1) skewY(0deg);
}

.ssi-root[data-active='true'] .ssi-notes-cover-bg {
  fill: var(--ssi-fill);
}

.ssi-root[data-active='true'] .ssi-notes-cover-detail {
  opacity: 0;
}

.ssi-root[data-active='true'] .ssi-notes-line-1,
.ssi-root[data-active='true'] .ssi-notes-line-3 {
  stroke-dashoffset: 0;
  opacity: 0.92;
}

.ssi-root[data-active='true'] .ssi-notes-line-2,
.ssi-root[data-active='true'] .ssi-notes-line-4 {
  stroke-dashoffset: 0;
  opacity: 0.78;
}

.ssi-root[data-active='true'] .ssi-notes-line-5 {
  stroke-dashoffset: 0;
  opacity: 0.65;
}

.ssi-root[data-active='true'] .ssi-notes-bookmark {
  transform: scaleY(1);
  opacity: 1;
}

/* --- 3. 生活 (life) --- */
.ssi-life-mug-group {
  transform-origin: 10.2px 18.2px;
  transform: translateY(-2.0px) rotate(0deg) scale(1, 1);
}

.ssi-life-saucer {
  transform-origin: 10.4px 20.8px;
  transform: scaleX(0);
  opacity: 0;
}

.ssi-life-liquid {
  transform: translateY(8.5px);
  opacity: 0;
  fill: var(--ssi-liquid-fill);
}

.ssi-life-steam {
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  opacity: 0;
  transform: translateY(1.8px);
}

.ssi-root[data-active='true'] .ssi-life-mug-group {
  transform: translateY(0) rotate(0deg) scale(1, 1);
}

.ssi-root[data-active='true'] .ssi-life-saucer {
  transform: scaleX(1);
  opacity: 0.72;
}

.ssi-root[data-active='true'] .ssi-life-liquid {
  transform: translateY(0);
  opacity: 1;
}

.ssi-root[data-active='true'] .ssi-life-steam-1,
.ssi-root[data-active='true'] .ssi-life-steam-3 {
  stroke-dashoffset: 0;
  opacity: 0.85;
  transform: translateY(0);
}

.ssi-root[data-active='true'] .ssi-life-steam-2 {
  stroke-dashoffset: 0;
  opacity: 0.95;
  transform: translateY(0);
}

/* ============================================================
   TOP-LEVEL KEYFRAMES (referenced only under no-preference)
   ============================================================ */
@keyframes ssi-algo-pulse {
  0% {
    stroke-dashoffset: 0.4;
    opacity: 0;
  }
  20% {
    opacity: 0.95;
  }
  80% {
    opacity: 0.85;
  }
  100% {
    stroke-dashoffset: -1.1;
    opacity: 0;
  }
}

@keyframes ssi-notes-flip-open {
  0% {
    transform: scaleX(1) skewY(0deg);
  }
  42% {
    transform: scaleX(0.02) skewY(-14deg);
  }
  78% {
    transform: scaleX(-1.04) skewY(2.8deg);
  }
  100% {
    transform: scaleX(-1) skewY(0deg);
  }
}

@keyframes ssi-notes-flip-close {
  0% {
    transform: scaleX(-1) skewY(0deg);
  }
  45% {
    transform: scaleX(0.02) skewY(-11deg);
  }
  100% {
    transform: scaleX(1) skewY(0deg);
  }
}

@keyframes ssi-life-mug-settle {
  0% {
    transform: translateY(-2.0px) scale(1, 1);
  }
  48% {
    transform: translateY(0.6px) scale(1.04, 0.94);
  }
  78% {
    transform: translateY(-0.35px) scale(0.99, 1.02);
  }
  100% {
    transform: translateY(0) scale(1, 1);
  }
}

/* ============================================================
   MOTION CHOREOGRAPHY (Opt-in for prefers-reduced-motion: no-preference)
   ============================================================ */
@media (prefers-reduced-motion: no-preference) {
  .ssi-root {
    transition: color 220ms ease, transform 95ms ease-out;
  }

  .sidebar-link:active .ssi-root {
    transform: scale(0.91);
  }

  /* --- 算法库 Exit & Enter --- */
  .ssi-algo-bracket-l,
  .ssi-algo-bracket-r {
    transition:
      transform 250ms var(--ssi-ease-exit) 70ms,
      opacity 220ms ease 70ms;
  }

  .ssi-algo-root {
    transition:
      transform 250ms var(--ssi-ease-exit) 60ms,
      fill 200ms ease;
  }

  .ssi-algo-edge {
    transition:
      stroke-dashoffset 170ms var(--ssi-ease-exit) 35ms,
      opacity 120ms ease 40ms;
  }

  .ssi-algo-leaf-l,
  .ssi-algo-leaf-r {
    transition:
      transform 160ms var(--ssi-ease-exit),
      opacity 130ms ease,
      fill 160ms ease;
  }

  .ssi-root[data-active='true'] .ssi-algo-bracket-l,
  .ssi-root[data-active='true'] .ssi-algo-bracket-r {
    transition:
      transform 340ms var(--ssi-ease-out) 0ms,
      opacity 280ms ease 0ms;
  }

  .ssi-root[data-active='true'] .ssi-algo-root {
    transition:
      transform 380ms var(--ssi-ease-spring) 20ms,
      fill 240ms ease 120ms;
  }

  .ssi-root[data-active='true'] .ssi-algo-edge-l {
    transition:
      stroke-dashoffset 210ms var(--ssi-ease-out) 110ms,
      opacity 90ms ease 100ms;
  }

  .ssi-root[data-active='true'] .ssi-algo-edge-r {
    transition:
      stroke-dashoffset 210ms var(--ssi-ease-out) 155ms,
      opacity 90ms ease 145ms;
  }

  .ssi-root[data-active='true'] .ssi-algo-leaf-l {
    transition:
      transform 340ms var(--ssi-ease-spring) 195ms,
      opacity 120ms ease 195ms,
      fill 220ms ease 240ms;
  }

  .ssi-root[data-active='true'] .ssi-algo-leaf-r {
    transition:
      transform 340ms var(--ssi-ease-spring) 245ms,
      opacity 120ms ease 245ms,
      fill 220ms ease 290ms;
  }

  .ssi-root[data-active='true'][data-animated='true'] .ssi-algo-pulse-l {
    animation: ssi-algo-pulse 320ms var(--ssi-ease-out) 240ms forwards;
  }

  .ssi-root[data-active='true'][data-animated='true'] .ssi-algo-pulse-r {
    animation: ssi-algo-pulse 320ms var(--ssi-ease-out) 290ms forwards;
  }

  /* --- 笔记 Exit & Enter --- */
  .ssi-notes-book {
    transition: transform 260ms var(--ssi-ease-exit) 50ms;
  }

  .ssi-notes-right-page {
    transition:
      fill 200ms ease,
      opacity 60ms ease 245ms;
  }

  .ssi-notes-cover-leaf {
    transition: transform 220ms var(--ssi-ease-out);
  }

  .ssi-notes-cover-bg {
    transition: fill 220ms ease;
  }

  .ssi-notes-cover-detail {
    transition: opacity 120ms ease 160ms;
  }

  .ssi-notes-line {
    transition:
      stroke-dashoffset 140ms var(--ssi-ease-exit),
      opacity 100ms ease;
  }

  .ssi-notes-bookmark {
    transition:
      transform 140ms var(--ssi-ease-exit),
      opacity 100ms ease;
  }

  .ssi-root[data-active='true'] .ssi-notes-book {
    transition: transform 340ms var(--ssi-ease-out) 0ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-right-page {
    transition:
      fill 240ms ease 140ms,
      opacity 70ms ease 0ms;
  }

  .ssi-root[data-active='true'][data-animated='true'] .ssi-notes-cover-leaf {
    animation: ssi-notes-flip-open 380ms var(--ssi-ease-out) both;
  }

  .ssi-root[data-active='false'][data-animated='true'] .ssi-notes-cover-leaf {
    animation: ssi-notes-flip-close 250ms var(--ssi-ease-exit) 50ms both;
  }

  .ssi-root[data-active='true'] .ssi-notes-cover-bg {
    transition: fill 220ms ease 160ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-cover-detail {
    transition: opacity 100ms ease 0ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-line-1 {
    transition:
      stroke-dashoffset 170ms var(--ssi-ease-out) 210ms,
      opacity 70ms ease 210ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-line-2 {
    transition:
      stroke-dashoffset 165ms var(--ssi-ease-out) 260ms,
      opacity 70ms ease 260ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-line-3 {
    transition:
      stroke-dashoffset 170ms var(--ssi-ease-out) 245ms,
      opacity 70ms ease 245ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-line-4 {
    transition:
      stroke-dashoffset 160ms var(--ssi-ease-out) 305ms,
      opacity 70ms ease 305ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-line-5 {
    transition:
      stroke-dashoffset 140ms var(--ssi-ease-out) 355ms,
      opacity 70ms ease 355ms;
  }

  .ssi-root[data-active='true'] .ssi-notes-bookmark {
    transition:
      transform 300ms var(--ssi-ease-spring) 270ms,
      opacity 100ms ease 260ms;
  }

  /* --- 生活 Exit & Enter --- */
  .ssi-life-mug-group {
    transition: transform 230ms var(--ssi-ease-exit) 55ms;
  }

  .ssi-life-saucer {
    transition:
      transform 180ms var(--ssi-ease-exit) 40ms,
      opacity 140ms ease 40ms;
  }

  .ssi-life-liquid {
    transition:
      transform 190ms var(--ssi-ease-exit) 25ms,
      opacity 140ms ease 25ms;
  }

  .ssi-life-steam {
    transition:
      stroke-dashoffset 150ms var(--ssi-ease-exit),
      transform 150ms var(--ssi-ease-exit),
      opacity 120ms ease;
  }

  .ssi-root[data-active='true'][data-animated='true'] .ssi-life-mug-group {
    animation: ssi-life-mug-settle 340ms var(--ssi-ease-out) forwards;
  }

  .ssi-root[data-active='true'] .ssi-life-saucer {
    transition:
      transform 260ms var(--ssi-ease-out) 80ms,
      opacity 180ms ease 80ms;
  }

  .ssi-root[data-active='true'] .ssi-life-liquid {
    transition:
      transform 300ms var(--ssi-ease-out) 95ms,
      opacity 180ms ease 95ms;
  }

  .ssi-root[data-active='true'] .ssi-life-steam-1 {
    transition:
      stroke-dashoffset 240ms var(--ssi-ease-out) 195ms,
      transform 260ms var(--ssi-ease-out) 195ms,
      opacity 110ms ease 190ms;
  }

  .ssi-root[data-active='true'] .ssi-life-steam-2 {
    transition:
      stroke-dashoffset 250ms var(--ssi-ease-out) 235ms,
      transform 270ms var(--ssi-ease-out) 235ms,
      opacity 110ms ease 230ms;
  }

  .ssi-root[data-active='true'] .ssi-life-steam-3 {
    transition:
      stroke-dashoffset 240ms var(--ssi-ease-out) 280ms,
      transform 260ms var(--ssi-ease-out) 280ms,
      opacity 110ms ease 275ms;
  }
}

/* --- Idle Hover Micro-Previews (pointer devices only) --- */
@media (prefers-reduced-motion: no-preference) and (hover: hover) {
  .sidebar-link:hover .ssi-root[data-active='false'] .ssi-algo-bracket-l {
    transform: translateX(-0.85px) scale(1);
    transition-delay: 0ms;
  }

  .sidebar-link:hover .ssi-root[data-active='false'] .ssi-algo-bracket-r {
    transform: translateX(0.85px) scale(1);
    transition-delay: 0ms;
  }

  .sidebar-link:hover .ssi-root[data-active='false'] .ssi-algo-root {
    transform: translateY(5.2px) scale(1.06);
    transition-delay: 0ms;
  }

  .sidebar-link:hover .ssi-root[data-active='false'] .ssi-notes-cover-leaf {
    transform: scaleX(0.84) skewY(-3.5deg);
  }

  .sidebar-link:hover .ssi-root[data-active='false'] .ssi-notes-right-page {
    opacity: 0.65;
    transition-delay: 0ms;
  }

  .sidebar-link:hover .ssi-root[data-active='false'] .ssi-life-mug-group {
    transform: translateY(-2.8px) rotate(-4deg);
    transition-delay: 0ms;
  }
}
</style>
