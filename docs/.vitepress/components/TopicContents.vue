<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useData, withBase } from 'vitepress'
import { data as content } from '../topic-content.data'
import { data as problems } from '../problems.data'
import { hideUnsolvedTags, initProblemViewPrefs } from '../problems-store'

const { page } = useData()
const revealUnsolvedProblems = ref(false)

onMounted(() => {
  initProblemViewPrefs()
})

watch(
  () => page.value.params?.algorithm,
  () => {
    revealUnsolvedProblems.value = false
  }
)

const sections = computed(() => {
  const algorithm = page.value.params?.algorithm
  const matchingProblems = problems.filter(entry => entry.algorithms.includes(algorithm))
  const maskUnsolved = hideUnsolvedTags.value && !revealUnsolvedProblems.value
  const visibleProblems = maskUnsolved
    ? matchingProblems.filter(entry => entry.completed)
    : matchingProblems
  const hiddenUnsolvedCount = maskUnsolved
    ? matchingProblems.length - visibleProblems.length
    : 0

  return [
    {
      title: '学习笔记',
      entries: content.notes.filter(entry => entry.algorithms.includes(algorithm)),
      hiddenUnsolvedCount: 0
    },
    {
      title: 'C++ 模板',
      entries: content.templates.filter(entry => entry.algorithms.includes(algorithm)),
      hiddenUnsolvedCount: 0
    },
    {
      title: '练习题',
      entries: visibleProblems,
      hiddenUnsolvedCount
    }
  ]
})
</script>

<template>
  <section v-for="{ title, entries, hiddenUnsolvedCount } in sections" :key="title">
    <h2>{{ title }}</h2>
    <ul v-if="entries.length">
      <li v-for="entry in entries" :key="entry.url">
        <a :href="withBase(entry.url)">{{ entry.title }}</a>
      </li>
    </ul>
    <p v-else-if="!hiddenUnsolvedCount">暂无收录。</p>
    <p v-if="hiddenUnsolvedCount > 0" class="topic-spoiler-hint">
      防剧透：已隐藏 {{ hiddenUnsolvedCount }} 道未完成练习题。
      <button
        type="button"
        class="topic-spoiler-btn"
        @click="revealUnsolvedProblems = true"
      >
        临时显示
      </button>
    </p>
  </section>
</template>

<style scoped>
.topic-spoiler-hint {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 13.5px;
}

.topic-spoiler-btn {
  padding: 2px 10px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 6px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
</style>
