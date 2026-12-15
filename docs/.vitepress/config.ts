import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import { algorithmLearningSidebar } from './algorithm-learning'
import { katexMathPlugin } from './katex-math-plugin'
import { ovoDevPlugin } from './ovo-dev-plugin'
import { problemSaverPlugin } from './problem-saver-plugin'
import { resumeDevPlugin } from './resume-dev-plugin'
import { tokenizeZh } from './search-tokenizer'
import { todoDevPlugin } from './todo-dev-plugin'
import { topicSidebar } from './topic-navigation'

export default defineConfig({
  lang: 'zh-CN',
  title: 'zzc 的笔记',
  description: '算法笔记、C++ 模板、题库与生活记录',
  base: '/zzc-/',
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/zzc-/icons/private-space-hand.svg' }]
  ],
  srcExclude: ['resume/private/**', 'private/private/**'],
  vite: {
    plugins: [problemSaverPlugin(), resumeDevPlugin(), todoDevPlugin(), ovoDevPlugin()],
    resolve: {
      alias: [
        {
          // Replace VitePress's hidden default sidebar tree with an empty stub so 190 dead DOM nodes
          // are not SSR-rendered into every page (~17 MB saved across dist).
          find: /^.*\/VPSidebarGroup\.vue$/,
          replacement: fileURLToPath(new URL('./theme/EmptySidebarGroup.vue', import.meta.url))
        }
      ]
    }
  },
  markdown: {
    headers: { level: [2, 3, 4, 5] },
    config(md) {
      md.use(katexMathPlugin)
    }
  },
  lastUpdated: true,
  themeConfig: {
    siteTitle: 'zzc',
    nav: [
      { text: 'GitHub', link: 'https://github.com/dp-27c/zzc-' }
    ],
    sidebar: [
      { text: '首页', link: '/' },
      {
        text: '算法库',
        link: '/algo/',
        items: [
          {
            text: '专题',
            link: '/algo/topics/',
            items: topicSidebar
          },
          {
            text: '模板',
            link: '/algo/templates/',
            items: [
              { text: 'A级模板', link: '/algo/templates/a-level.html' },
              { text: 'B级模板', link: '/algo/templates/b-level.html' },
              { text: 'C级公式', link: '/algo/templates/c-level.html' },
              { text: 'D级模板', link: '/algo/templates/d-level.html' },
              { text: 'E级trick', link: '/algo/templates/e-level.html' }
            ]
          },
          {
            text: '筛选题目',
            link: '/algo/problems/',
            items: [
              { text: 'AtCoder', link: '/algo/problems/atcoder/' },
              { text: 'Codeforces', link: '/algo/problems/codeforces/' },
              { text: 'LeetCode', link: '/algo/problems/leetcode/' }
            ]
          }
        ]
      },
      {
        text: '笔记',
        link: '/notes/',
        items: [
          algorithmLearningSidebar,
          { text: 'VP 复盘', link: '/notes/contests/' }
        ]
      },
      {
        text: '生活',
        link: '/life/',
        items: [
          { text: '待办', link: '/life/todo/' },
          { text: 'OVO', link: '/life/ovo/' }
        ]
      },
      {
        text: '私人空间',
        link: '/private/',
        items: [
          { text: '密码箱', link: '/private/vault/' },
          { text: '个人简历', link: '/private/resume/' }
        ]
      }
    ],
    search: {
      provider: 'local',
      options: {
        miniSearch: {
          options: {
            tokenize: tokenizeZh
          },
          searchOptions: {
            combineWith: 'AND',
            fuzzy: 0.2,
            prefix: true,
            boost: { title: 4, text: 2, titles: 1 }
          }
        },
        _render(src, env, md) {
          const rel = (env.relativePath || '').replace(/\\/g, '/')
          if (rel.startsWith('private/') || rel.startsWith('resume/')) {
            return ''
          }
          const html = md.render(src, env)
          if (env.frontmatter?.search === false) {
            return ''
          }
          // Strip rendered KaTeX markup before MiniSearch tokenization to keep index compact and clean
          return html.replace(/<!--math-->[\s\S]*?<!--\/math-->/g, ' ')
        },
        translations: {
          button: { buttonText: '全站搜索', buttonAriaLabel: '全站搜索' },
          modal: {
            noResultsText: '没有找到相关内容',
            resetButtonTitle: '清除搜索',
            footer: {
              selectText: '打开',
              navigateText: '切换',
              closeText: '关闭'
            }
          }
        }
      }
    },
    outline: { label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    lastUpdated: { text: '更新于' },
    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换浅色模式',
    darkModeSwitchTitle: '切换深色模式',
    sidebarMenuLabel: '菜单',
    returnToTopLabel: '返回顶部'
  }
})
