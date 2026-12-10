import { ref, shallowRef } from 'vue'
import initialAlgorithms from './algorithms.json'
import { data as initialProblems, type Problem } from './problems.data'
import type { AlgorithmVocabEntry } from './problem-url'

export type CompletionFilter = 'all' | 'todo' | 'done'

export interface ProblemViewStats {
  total: number
  completed: number
  uncompleted: number
  hiddenTagsCount: number
}

const HIDE_TAGS_STORAGE_KEY = 'zzc_hide_unsolved_tags_v1'
let prefsInitialized = false

export const builtProblemsRef = shallowRef<Problem[]>(initialProblems)
export const algorithmsRef = shallowRef<AlgorithmVocabEntry[]>(
  initialAlgorithms.map(item => ({
    id: item.id,
    name: item.name,
    aliases: [...item.aliases]
  }))
)

// Shared UI preferences between ProblemFilter and right-aside ProblemAsideControls
export const hideUnsolvedTags = ref<boolean>(true)
export const completionFilter = ref<CompletionFilter>('all')
export const problemViewStats = ref<ProblemViewStats>({
  total: initialProblems.length,
  completed: initialProblems.filter(p => p.completed).length,
  uncompleted: initialProblems.filter(p => !p.completed).length,
  hiddenTagsCount: initialProblems.filter(p => !p.completed && p.algorithms.length > 0).length
})

export function initProblemViewPrefs() {
  if (prefsInitialized || typeof window === 'undefined') return
  prefsInitialized = true
  try {
    const raw = window.localStorage.getItem(HIDE_TAGS_STORAGE_KEY)
    if (raw === '0' || raw === 'false') {
      hideUnsolvedTags.value = false
    } else if (raw === '1' || raw === 'true') {
      hideUnsolvedTags.value = true
    }
  } catch {
    // Ignore storage read errors
  }
}

export function setHideUnsolvedTags(value: boolean) {
  hideUnsolvedTags.value = value
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(HIDE_TAGS_STORAGE_KEY, value ? '1' : '0')
    } catch {
      // Ignore storage write errors
    }
  }
}

export function toggleHideUnsolvedTags() {
  setHideUnsolvedTags(!hideUnsolvedTags.value)
}

if (import.meta.hot) {
  import.meta.hot.accept('./problems.data', newModule => {
    if (newModule && Array.isArray(newModule.data)) {
      builtProblemsRef.value = newModule.data
    }
  })

  import.meta.hot.accept('./algorithms.json', newModule => {
    const next = newModule?.default
    if (Array.isArray(next)) {
      algorithmsRef.value = next.map((item: AlgorithmVocabEntry) => ({
        id: item.id,
        name: item.name,
        aliases: [...item.aliases]
      }))
    }
  })
}
