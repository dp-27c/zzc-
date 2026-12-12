import { shallowRef } from 'vue'
import initialOvoRaw from './life-ovo.json'
import { normalizeOvoData, type OvoData } from './ovo-types'

export const builtOvoDataRef = shallowRef<OvoData>(normalizeOvoData(initialOvoRaw))

if (import.meta.hot) {
  import.meta.hot.accept('./life-ovo.json', newModule => {
    const next = newModule?.default
    if (next && typeof next === 'object') {
      builtOvoDataRef.value = normalizeOvoData(next)
    }
  })
}
