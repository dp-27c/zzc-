import { useData, type PageData, type Theme } from 'vitepress'
import DefaultTheme, { type DefaultTheme as ThemeConfig } from 'vitepress/theme'
import { computed, h, onMounted, ref } from 'vue'
import ProblemAsideControls from '../components/ProblemAsideControls.vue'
import ProblemSolutionPanel from '../components/ProblemSolutionPanel.vue'
import { tokenizeZh } from '../search-tokenizer'
import SidebarLinks from './SidebarLinks.vue'
import 'katex/dist/katex.min.css'
import './style.css'

const problemListPaths = new Set([
  '/algo/problems/',
  '/algo/problems/atcoder/',
  '/algo/problems/codeforces/',
  '/algo/problems/leetcode/'
])

type SidebarItem = ThemeConfig.SidebarItem
type Heading = PageData['headers'][number]

function headingLinks(headings: Heading[], path: string): SidebarItem[] {
  return headings.map(heading => ({
    text: heading.title,
    link: path + heading.link,
    items: headingLinks(heading.children, path)
  }))
}

function withPageHeadings(items: SidebarItem[], path: string, headings: Heading[]): SidebarItem[] {
  return items.map(item => {
    if (item.link === path) {
      return { ...item, items: headingLinks(headings, path) }
    }
    return item.items ? { ...item, items: withPageHeadings(item.items, path, headings) } : item
  })
}

export default {
  extends: DefaultTheme,
  enhanceApp({ siteData }) {
    // VitePress JSON-serializes themeConfig to the client, dropping function values.
    // Re-attach the shared Intl.Segmenter tokenizer so client queries match build-time tokens.
    const search = siteData.value.themeConfig?.search
    if (search && search.provider === 'local') {
      search.options ??= {}
      search.options.miniSearch ??= {}
      search.options.miniSearch.options ??= {}
      search.options.miniSearch.options.tokenize = tokenizeZh
    }
  },
  Layout: {
    setup() {
      const { page, theme, hash } = useData()
      const currentPath = computed(() => '/' + page.value.relativePath
        .replace(/(^|\/)index\.md$/, '$1')
        .replace(/\.md$/, '.html'))
      const sidebar = computed(() => {
        const items: SidebarItem[] = theme.value.sidebar
        return page.value.frontmatter.sidebarOutline
          ? withPageHeadings(items, currentPath.value, page.value.headers)
          : items
      })

      // URL fragments are available only in the browser.
      const mounted = ref(false)
      onMounted(() => { mounted.value = true })
      const currentHash = computed(() => {
        if (!mounted.value) return ''
        try {
          return decodeURIComponent(hash.value)
        } catch {
          return ''
        }
      })

      const isProblemListPage = computed(() => problemListPaths.has(currentPath.value))
      const isProblemDetailPage = computed(() =>
        currentPath.value.startsWith('/algo/problems/') &&
        !problemListPaths.has(currentPath.value) &&
        Boolean(page.value.frontmatter?.problem_id)
      )

      return () => h(DefaultTheme.Layout, null, {
        'sidebar-nav-before': () => h(SidebarLinks, {
          class: 'route-sidebar',
          items: sidebar.value,
          currentPath: currentPath.value,
          currentHash: currentHash.value
        }),
        'aside-top': () => (isProblemListPage.value ? h(ProblemAsideControls) : null),
        'doc-footer-before': () => (isProblemDetailPage.value ? h(ProblemSolutionPanel) : null)
      })
    }
  }
} satisfies Theme
