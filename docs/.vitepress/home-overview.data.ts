import { createContentLoader } from 'vitepress'
import { algorithmLearningCards } from './algorithm-learning'
import algorithms from './algorithms.json'
import { templateSelection } from './template-selection'

export type HomeFeedTone = 'indigo' | 'teal' | 'amber' | 'rose'

export interface HomeFeedItem {
  tag: string
  tone: HomeFeedTone
  title: string
  meta: string
  href: string
}

export interface HomeOverviewData {
  stats: {
    topicCount: number
    algorithmCount: number
    templateLevelCount: number
    templateSectionCount: number
    noteCount: number
    learningCategoryCount: number
    contestCount: number
  }
  featuredNotes: HomeFeedItem[]
  templateRows: HomeFeedItem[]
  contestLatestHref: string
}

declare const data: HomeOverviewData
export { data }

function stripFrontmatter(src: string): string {
  return src.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
}

function countH2Headings(src: string): number {
  const body = stripFrontmatter(src)
  const matches = body.match(/^##\s+/gm)
  return matches ? matches.length : 0
}

function extractFirstH1(src: string): string {
  const body = stripFrontmatter(src)
  const match = body.match(/^#\s+(.+)$/m)
  return match ? match[1].trim() : ''
}

const templateToneMap: Record<string, HomeFeedTone> = {
  A: 'teal',
  B: 'indigo',
  C: 'amber',
  D: 'indigo',
  E: 'rose'
}

const templateSubtitleMap: Record<string, string> = {
  A: '高频基础板子',
  B: '进阶数据结构与图论数学',
  C: '数论与组合恒等式速查',
  D: '常见构造与区间技巧',
  E: '竞赛高频思维 Trick'
}

function summarizeTemplateSelection(letter: string): string {
  const selection = templateSelection[letter]
  if (!selection) return templateSubtitleMap[letter] ?? 'C++ 模板整理'
  if ('topics' in selection) {
    const names = selection.topics
      .flatMap(topic => topic.entries.map(entry => entry.label ?? entry.id))
      .slice(0, 4)
    return names.join(' / ')
  }
  const names = selection.highlights
    .map(item => item.label ?? item.id)
    .slice(0, 3)
  return names.join(' / ')
}

export default createContentLoader(
  [
    'algo/topics/**/*.md',
    'algo/templates/[a-e]-level.md',
    'notes/algorithm/**/*.md',
    'notes/contests/**/*.md'
  ],
  {
    includeSrc: true,
    transform(pages): HomeOverviewData {
      const existingUrls = new Set(pages.map(page => page.url))
      let topicCount = 0
      let noteCount = 0
      const templatePages: {
        letter: string
        title: string
        url: string
        sections: number
      }[] = []
      const contestPages: { title: string; url: string; date: string; isDemo: boolean }[] = []

      for (const page of pages) {
        const { url, frontmatter, src } = page

        if (url.startsWith('/algo/topics/')) {
          if (!url.endsWith('/') && !url.includes('[algorithm]')) {
            topicCount += 1
          }
          continue
        }

        if (url.startsWith('/algo/templates/')) {
          const match = url.match(/\/([a-e])-level(?:\.html)?$/i)
          if (match) {
            const letter = match[1].toUpperCase()
            const title =
              typeof frontmatter.title === 'string' && frontmatter.title.trim()
                ? frontmatter.title.trim()
                : `${letter}级模板`
            templatePages.push({
              letter,
              title,
              url,
              sections: src ? countH2Headings(src) : 0
            })
          }
          continue
        }

        if (url.startsWith('/notes/algorithm/')) {
          if (!url.endsWith('/')) {
            noteCount += 1
          }
          continue
        }

        if (url.startsWith('/notes/contests/')) {
          if (!url.endsWith('/')) {
            const fmTitle =
              typeof frontmatter.title === 'string' && frontmatter.title.trim()
                ? frontmatter.title.trim()
                : ''
            const h1Title = src ? extractFirstH1(src) : ''
            const dateVal =
              typeof frontmatter.date === 'string'
                ? frontmatter.date.trim()
                : frontmatter.date instanceof Date
                  ? frontmatter.date.toISOString().slice(0, 10)
                  : ''
            const isDemo =
              frontmatter.sample === true ||
              frontmatter.demo === true ||
              /demo/i.test(url)
            contestPages.push({
              title: fmTitle || h1Title || '比赛复盘记录',
              url,
              date: dateVal,
              isDemo
            })
          }
        }
      }

      templatePages.sort((a, b) => a.letter.localeCompare(b.letter))
      const templateSectionCount = templatePages.reduce((sum, item) => sum + item.sections, 0)

      // Pick balanced curated notes from real algorithmLearningCards entries
      const preferredCategories: {
        categoryTitle: string
        tone: HomeFeedTone
        metaPrefix: string
      }[] = [
        { categoryTitle: '数学', tone: 'indigo', metaPrefix: '学习笔记 · 数学' },
        { categoryTitle: '数据结构', tone: 'teal', metaPrefix: '学习笔记 · 数据结构' },
        { categoryTitle: '动态规划', tone: 'amber', metaPrefix: '学习笔记 · 动态规划' },
        { categoryTitle: '字符串', tone: 'indigo', metaPrefix: '学习笔记 · 字符串' }
      ]

      const featuredNotes: HomeFeedItem[] = []
      for (const pref of preferredCategories) {
        if (featuredNotes.length >= 3) break
        const card = algorithmLearningCards.find(c => c.title === pref.categoryTitle)
        const picked = card?.featured.find(entry => {
          const basePath = entry.href.split('#')[0]
          return existingUrls.has(basePath)
        })
        if (picked) {
          featuredNotes.push({
            tag: pref.categoryTitle,
            tone: pref.tone,
            title: picked.title,
            meta: pref.metaPrefix,
            href: picked.href
          })
        }
      }

      // Prefer real non-demo VP recaps sorted newest-first, falling back to demo if none exist yet
      contestPages.sort((a, b) => {
        if (a.isDemo !== b.isDemo) return a.isDemo ? 1 : -1
        if (a.date !== b.date) return b.date.localeCompare(a.date)
        return b.url.localeCompare(a.url)
      })
      const latestContest = contestPages[0]
      if (latestContest) {
        featuredNotes.push({
          tag: 'VP 复盘',
          tone: 'rose',
          title: latestContest.title,
          meta: latestContest.isDemo ? '赛后总结 · 示例模板' : '赛后总结 · 补题清单',
          href: latestContest.url
        })
      }

      // Include all available template levels (A-E) cleanly in order
      const templateRows: HomeFeedItem[] = templatePages.map(item => ({
        tag: item.title,
        tone: templateToneMap[item.letter] ?? 'indigo',
        title: `${templateSubtitleMap[item.letter] ?? item.title} · ${summarizeTemplateSelection(item.letter)}`,
        meta: item.sections > 0 ? `C++ 模板 · ${item.sections} 组` : 'C++ 模板',
        href: item.url
      }))

      return {
        stats: {
          topicCount,
          algorithmCount: algorithms.length,
          templateLevelCount: templatePages.length,
          templateSectionCount,
          noteCount,
          learningCategoryCount: algorithmLearningCards.length,
          contestCount: contestPages.length
        },
        featuredNotes,
        templateRows,
        contestLatestHref: latestContest?.url ?? '/notes/contests/'
      }
    }
  }
)
