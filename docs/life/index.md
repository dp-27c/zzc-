---
title: 生活
aside: false
lastUpdated: false
prev: false
next: false
---

<script setup>
import SectionHub from '../.vitepress/components/SectionHub.vue'

const items = [
  {
    title: '待办',
    href: '/life/todo/',
    icon: 'todo',
    tone: 'teal',
    badge: '任务管理',
    brief: '待办清单与进度记录',
    subItems: [
      { label: '进行中' },
      { label: '优先级' },
      { label: '截止日期' },
      { label: '详细说明' }
    ]
  },
  {
    title: 'OVO',
    href: '/life/ovo/',
    icon: 'ovo',
    tone: 'indigo',
    badge: '兴趣馆',
    brief: '追番、观影与游戏收藏',
    subItems: [
      { label: '动漫' },
      { label: '电影' },
      { label: '影视' },
      { label: '游戏' }
    ]
  }
]
</script>

<SectionHub
  eyebrow="LIFE"
  title="生活"
  subtitle="日常计划与个人兴趣档案"
  :columns="2"
  :items="items"
/>
