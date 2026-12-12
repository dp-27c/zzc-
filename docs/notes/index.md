---
title: 笔记
aside: false
lastUpdated: false
prev: false
next: false
---

<script setup>
import SectionHub from '../.vitepress/components/SectionHub.vue'

const items = [
  {
    title: '算法学习',
    href: '/notes/algorithm/',
    icon: 'learn',
    tone: 'indigo',
    badge: '5 大板块',
    brief: '原理推导与章节目录',
    subItems: [
      { label: '字符串', href: '/notes/algorithm/strings/' },
      { label: '数学', href: '/notes/algorithm/math/' },
      { label: '计算几何', href: '/notes/algorithm/geometry/' },
      { label: '动态规划', href: '/notes/algorithm/dp/' },
      { label: '数据结构', href: '/notes/algorithm/data-structures/' }
    ]
  },
  {
    title: 'VP 复盘',
    href: '/notes/contests/',
    icon: 'vp',
    tone: 'rose',
    badge: '赛后总结',
    brief: '时间分配与补题记录',
    subItems: [
      { label: '整场回顾' },
      { label: '补题清单' },
      { label: 'ABC177 示例', href: '/notes/contests/abc177-demo.html' }
    ]
  }
]
</script>

<SectionHub
  eyebrow="NOTES"
  title="笔记"
  subtitle="系统化推导笔记与比赛复盘"
  :columns="2"
  :items="items"
/>
