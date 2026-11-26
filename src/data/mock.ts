/* ============================================================
   InterviewForge — UI copy and local bootstrap (NOT demo data)
   All business data (sessions / reports / lineage / knowledge base /
   résumé / cost) comes from the real local Agent Host API. Only two
   things stay here:
     1) the profile-gate bootstrap list (`lin` / `chen` are seed
        profiles; the authoritative list is `GET /api/v1/profiles`);
     2) static copy (interview-type labels, assistant suggestions).
   ============================================================ */

import type { InterviewType, Profile } from './types'

export const profiles: Profile[] = [
  {
    // Placeholder identity used only before the first Profile exists (the gate renders before
    // any API call resolves). Never shown as a real profile: /profiles replaces it immediately.
    id: 'default',
    name: '未设置',
    initials: '—',
    role: '管理员',
    title: '',
    pin: false,
    accent: '#d3a066',
  },
]

export const assistantSuggestions = [
  {
    title: '制定两周冲刺计划',
    desc: '围绕目标岗位的高权重考点，安排 6 场面试与复习节奏',
  },
  {
    title: '针对项目题做专项训练',
    desc: '用你的迁移项目，练习失败路径、对账闭环与量化结果',
  },
  {
    title: '总结最近三场的共同失分点',
    desc: '按考点聚合证据，看看是否属于同一类问题',
  },
]

export const interviewTypes: { key: InterviewType; title: string; desc: string }[] = [
  { key: 'mixed', title: '综合面试', desc: '八股 + 项目 + Coding 组合，接近真实一面' },
  { key: 'fundamentals', title: '八股文', desc: '知识点深挖，追问原理、对比与故障' },
  { key: 'project', title: '项目面试', desc: '沿简历项目追问树深挖，核对事实' },
  { key: 'coding', title: 'Coding', desc: '读题、思路、编码、运行与复杂度分析' },
]