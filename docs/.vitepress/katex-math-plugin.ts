import katex, { type KatexOptions } from 'katex'

interface DelimResult {
  can_open: boolean
  can_close: boolean
}

// Identical delimiter rules to markdown-it-mathjax3 so existing 190+ docs parse 100% consistently
function isValidDelim(state: any, pos: number): DelimResult {
  const max = state.posMax
  let can_open = true
  let can_close = true
  const prevChar = pos > 0 ? state.src.charCodeAt(pos - 1) : -1
  const nextChar = pos + 1 <= max ? state.src.charCodeAt(pos + 1) : -1

  if (
    prevChar === 0x20 /* space */ ||
    prevChar === 0x09 /* tab */ ||
    (nextChar >= 0x30 /* 0 */ && nextChar <= 0x39 /* 9 */)
  ) {
    can_close = false
  }
  if (nextChar === 0x20 /* space */ || nextChar === 0x09 /* tab */) {
    can_open = false
  }
  return { can_open, can_close }
}

function mathInlineRule(state: any, silent: boolean): boolean {
  if (state.src[state.pos] !== '$') return false

  let res = isValidDelim(state, state.pos)
  if (!res.can_open) {
    if (!silent) state.pending += '$'
    state.pos += 1
    return true
  }

  const start = state.pos + 1
  let match = start
  while ((match = state.src.indexOf('$', match)) !== -1) {
    let pos = match - 1
    while (state.src[pos] === '\\') pos -= 1
    if ((match - pos) % 2 === 1) break
    match += 1
  }

  if (match === -1) {
    if (!silent) state.pending += '$'
    state.pos = start
    return true
  }

  if (match - start === 0) {
    if (!silent) state.pending += '$$'
    state.pos = start + 1
    return true
  }

  res = isValidDelim(state, match)
  if (!res.can_close) {
    if (!silent) state.pending += '$'
    state.pos = start
    return true
  }

  if (!silent) {
    const token = state.push('math_inline', 'math', 0)
    token.markup = '$'
    token.content = state.src.slice(start, match)
  }
  state.pos = match + 1
  return true
}

function mathBlockRule(state: any, start: number, end: number, silent: boolean): boolean {
  let next: number
  let lastPos: number
  let found = false
  let pos = state.bMarks[start] + state.tShift[start]
  let max = state.eMarks[start]
  let lastLine = ''

  if (pos + 2 > max) return false
  if (state.src.slice(pos, pos + 2) !== '$$') return false

  pos += 2
  let firstLine = state.src.slice(pos, max)
  if (silent) return true

  if (firstLine.trim().slice(-2) === '$$') {
    firstLine = firstLine.trim().slice(0, -2)
    found = true
  }

  for (next = start; !found; ) {
    next += 1
    if (next >= end) break
    pos = state.bMarks[next] + state.tShift[next]
    max = state.eMarks[next]
    if (pos < max && state.tShift[next] < state.blkIndent) break
    if (state.src.slice(pos, max).trim().slice(-2) === '$$') {
      lastPos = state.src.slice(0, max).lastIndexOf('$$')
      lastLine = state.src.slice(pos, lastPos)
      found = true
    }
  }

  state.line = next + 1
  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.content =
    (firstLine && firstLine.trim() ? `${firstLine}\n` : '') +
    state.getLines(start + 1, next, state.tShift[start], true) +
    (lastLine && lastLine.trim() ? lastLine : '')
  token.map = [start, state.line]
  token.markup = '$$'
  return true
}

const DEFAULT_KATEX_MACROS: Record<string, string> = {
  '\\bm': '\\boldsymbol{#1}',
  '\\lcm': '\\operatorname{lcm}',
  '\\gcd': '\\operatorname{gcd}',
  '\\sgn': '\\operatorname{sgn}',
  '\\eps': '\\varepsilon'
}

export function katexMathPlugin(md: any, userOptions: KatexOptions = {}) {
  const baseOptions: KatexOptions = {
    strict: false,
    throwOnError: false,
    trust: false,
    output: 'htmlAndMathml',
    macros: { ...DEFAULT_KATEX_MACROS, ...(userOptions.macros ?? {}) },
    ...userOptions
  }

  md.inline.ruler.after('escape', 'math_inline', mathInlineRule)
  md.block.ruler.after('blockquote', 'math_block', mathBlockRule, {
    alt: ['paragraph', 'reference', 'blockquote', 'list']
  })

  md.renderer.rules.math_inline = (tokens: any[], idx: number) => {
    const tex = tokens[idx].content
    const html = katex.renderToString(tex, { ...baseOptions, displayMode: false })
    return `<!--math--><span class="vp-math-inline" v-pre>${html}</span><!--/math-->`
  }

  md.renderer.rules.math_block = (tokens: any[], idx: number) => {
    const tex = tokens[idx].content
    const html = katex.renderToString(tex, { ...baseOptions, displayMode: true })
    return `<!--math--><div class="vp-math-block" tabindex="0" v-pre>${html}</div><!--/math-->\n`
  }
}
