let cachedSegmenter: Intl.Segmenter | null | undefined

function getZhSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      cachedSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
      return cachedSegmenter
    } catch {
      cachedSegmenter = null
      return null
    }
  }
  cachedSegmenter = null
  return null
}

/**
 * Shared Chinese + alphanumeric tokenizer for VitePress local MiniSearch.
 * Used identically during Node build indexing and browser query execution.
 */
export function tokenizeZh(text: string): string[] {
  if (!text) return []
  const segmenter = getZhSegmenter()
  if (segmenter) {
    const tokens: string[] = []
    for (const part of segmenter.segment(text)) {
      if (!part.isWordLike) continue
      const word = part.segment.trim()
      if (word) tokens.push(word)
    }
    return tokens
  }
  return text.split(/[\s\p{P}\p{S}]+/u).filter(Boolean)
}
