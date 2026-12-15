export interface VersionedBrowserSnapshot<T> {
  __zzcSnapshot: 2
  baseHash: string
  savedAt: string
  data: T
}

export interface SnapshotReadResult<T> {
  data: T | null
  hasOverride: boolean
  staleCleared: boolean
}

/**
 * Deterministic 32-bit FNV-1a hex signature for built-in static JSON datasets.
 * Used to detect when a new GitHub Pages deployment ships updated built-in data
 * so stale browser-local snapshots never permanently shadow fresh site content.
 */
export function computeDataSignature(value: unknown): string {
  const input = JSON.stringify(value) ?? ''
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function readVersionedSnapshot<T>(
  storageKey: string,
  currentBaseHash: string,
  normalizer: (raw: unknown) => T
): SnapshotReadResult<T> {
  if (typeof window === 'undefined') {
    return { data: null, hasOverride: false, staleCleared: false }
  }
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return { data: null, hasOverride: false, staleCleared: false }

    const parsed: unknown = JSON.parse(raw)
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).__zzcSnapshot === 2 &&
      typeof (parsed as Record<string, unknown>).baseHash === 'string'
    ) {
      const env = parsed as VersionedBrowserSnapshot<unknown>
      if (env.baseHash !== currentBaseHash) {
        window.localStorage.removeItem(storageKey)
        return { data: null, hasOverride: false, staleCleared: true }
      }
      return {
        data: normalizer(env.data),
        hasOverride: true,
        staleCleared: false
      }
    }

    // Legacy unversioned snapshot: drop so newly deployed built-in data is never shadowed
    window.localStorage.removeItem(storageKey)
    return { data: null, hasOverride: false, staleCleared: true }
  } catch {
    return { data: null, hasOverride: false, staleCleared: false }
  }
}

export function writeVersionedSnapshot<T>(
  storageKey: string,
  currentBaseHash: string,
  data: T
): boolean {
  if (typeof window === 'undefined') return false
  try {
    const envelope: VersionedBrowserSnapshot<T> = {
      __zzcSnapshot: 2,
      baseHash: currentBaseHash,
      savedAt: new Date().toISOString(),
      data
    }
    window.localStorage.setItem(storageKey, JSON.stringify(envelope))
    return true
  } catch {
    return false
  }
}

export function clearVersionedSnapshot(storageKey: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(storageKey)
  } catch {
    // Ignore storage access errors
  }
}
