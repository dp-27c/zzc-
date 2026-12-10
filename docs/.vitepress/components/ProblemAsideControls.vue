<script setup lang="ts">
import { computed, onMounted } from 'vue'
import {
  completionFilter,
  hideUnsolvedTags,
  initProblemViewPrefs,
  problemViewStats,
  toggleHideUnsolvedTags,
  type CompletionFilter
} from '../problems-store'

onMounted(() => {
  initProblemViewPrefs()
})

const progressPercent = computed(() => {
  const { total, completed } = problemViewStats.value
  if (total <= 0) return 0
  return Math.round((completed / total) * 100)
})

const filterOptions: Array<{ value: CompletionFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'todo', label: '未完成' },
  { value: 'done', label: '已完成' }
]
</script>

<template>
  <aside class="problem-aside-card" aria-label="刷题显示控制">
    <div class="aside-card-title">刷题控制</div>

    <button
      type="button"
      class="spoiler-toggle-btn"
      :class="{ 'is-active': hideUnsolvedTags }"
      role="switch"
      :aria-checked="hideUnsolvedTags"
      @click="toggleHideUnsolvedTags"
    >
      <span class="toggle-text">
        <strong>{{ hideUnsolvedTags ? '隐藏未完成标签' : '显示全部标签' }}</strong>
        <small>{{ hideUnsolvedTags ? '防剧透已开启' : '防剧透已关闭' }}</small>
      </span>
      <span class="switch-track" aria-hidden="true">
        <span class="switch-thumb" />
      </span>
    </button>

    <p class="aside-hint">
      <template v-if="hideUnsolvedTags">
        未完成题目的算法标签已隐藏，在表格中标记「已完成」后自动显示。
      </template>
      <template v-else>
        当前展示所有题目的算法标签，点击上方开关可隐藏未完成题目的标签。
      </template>
    </p>

    <div class="aside-divider" />

    <div class="progress-block">
      <div class="progress-head">
        <span>完成进度</span>
        <strong class="progress-num">
          {{ problemViewStats.completed }} / {{ problemViewStats.total }}
        </strong>
      </div>
      <div class="progress-bar" aria-hidden="true">
        <div class="progress-fill" :style="{ width: `${progressPercent}%` }" />
      </div>
    </div>

    <div class="status-filter-group" role="group" aria-label="按完成状态筛选">
      <button
        v-for="opt in filterOptions"
        :key="opt.value"
        type="button"
        class="status-filter-btn"
        :class="{ active: completionFilter === opt.value }"
        @click="completionFilter = opt.value"
      >
        {{ opt.label }}
      </button>
    </div>
  </aside>
</template>

<style scoped>
.problem-aside-card {
  padding: 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  font-size: 13px;
}

.aside-card-title {
  margin-bottom: 10px;
  color: var(--vp-c-text-1);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.2px;
}

.spoiler-toggle-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}

.spoiler-toggle-btn:hover {
  border-color: var(--vp-c-brand-1);
}

.spoiler-toggle-btn.is-active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}

.toggle-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.toggle-text strong {
  font-size: 12.5px;
  line-height: 1.3;
  color: var(--vp-c-text-1);
}

.toggle-text small {
  font-size: 11px;
  line-height: 1.2;
  color: var(--vp-c-text-2);
}

.switch-track {
  position: relative;
  flex: 0 0 auto;
  width: 34px;
  height: 20px;
  border-radius: 999px;
  background: var(--vp-c-divider);
  transition: background-color 0.18s;
}

.spoiler-toggle-btn.is-active .switch-track {
  background: var(--vp-c-brand-1);
}

.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: transform 0.18s;
}

.spoiler-toggle-btn.is-active .switch-thumb {
  transform: translateX(14px);
}

.aside-hint {
  margin: 8px 0 0;
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  line-height: 1.5;
}

.aside-divider {
  height: 1px;
  margin: 12px 0;
  background: var(--vp-c-divider);
}

.progress-block {
  margin-bottom: 10px;
}

.progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--vp-c-text-2);
}

.progress-num {
  color: var(--vp-c-text-1);
  font-variant-numeric: tabular-nums;
}

.progress-bar {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--vp-c-divider);
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: #10b981;
  transition: width 0.2s ease;
}

.status-filter-group {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.status-filter-btn {
  padding: 4px 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s, color 0.15s;
}

.status-filter-btn.active {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}
</style>
