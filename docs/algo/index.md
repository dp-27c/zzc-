---
title: 算法库
aside: false
lastUpdated: false
prev: false
next: false
---

<script setup>
import SectionHub from '../.vitepress/components/SectionHub.vue'

const items = [
  {
    title: '专题',
    href: '/algo/topics/',
    icon: 'topic',
    tone: 'indigo',
    badge: '4 个方向',
    brief: '按知识板块归档',
    subItems: [
      { label: '数学', href: '/algo/topics/math/' },
      { label: '计算几何', href: '/algo/topics/geometry/' },
      { label: '综合', href: '/algo/topics/mixed/' },
      { label: '总trick', href: '/algo/topics/tricks/' }
    ]
  },
  {
    title: '模板',
    href: '/algo/templates/',
    icon: 'template',
    tone: 'teal',
    badge: '5 个分级',
    brief: 'A–E 级 C++ 代码板',
    subItems: [
      { label: 'A级模板', href: '/algo/templates/a-level.html' },
      { label: 'B级模板', href: '/algo/templates/b-level.html' },
      { label: 'C级公式', href: '/algo/templates/c-level.html' },
      { label: 'D级模板', href: '/algo/templates/d-level.html' },
      { label: 'E级trick', href: '/algo/templates/e-level.html' }
    ]
  },
  {
    title: '筛选题目',
    href: '/algo/problems/',
    icon: 'problem',
    tone: 'amber',
    badge: '3 大 OJ',
    brief: '收题、防剧透与题解',
    subItems: [
      { label: 'AtCoder', href: '/algo/problems/atcoder/' },
      { label: 'Codeforces', href: '/algo/problems/codeforces/' },
      { label: 'LeetCode', href: '/algo/problems/leetcode/' }
    ]
  }
]
</script>

<SectionHub
  eyebrow="ALGORITHMS"
  title="算法库"
  subtitle="专题整理、C++ 模板与个人刷题库"
  :columns="3"
  :items="items"
/>
