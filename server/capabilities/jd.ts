import type { ProfileStore } from '../store/profile-store'
import { getResume } from './resume'

const LEXICON = [
  'redis', 'mysql', 'postgresql', 'mongodb', 'kafka', 'rabbitmq', 'elasticsearch',
  'kubernetes', 'docker', 'linux', 'nginx', 'grpc', 'http', 'tcp', 'udp', 'websocket',
  'java', 'golang', 'go', 'python', 'typescript', 'javascript', 'react', 'vue', 'node',
  'spring', 'django', 'flask', 'fastapi', 'sql', 'nosql', 'raft', 'paxos', '分布式',
  '高并发', '高可用', '微服务', '缓存', '消息队列', '数据库', '性能优化', '可观测',
  '监控', '链路追踪', '容器', '云原生', 'devops', 'ci/cd', '单元测试', '系统设计',
  '数据结构', '算法', '网络', '操作系统', '安全', '权限', '多租户', '机器学习', 'llm',
]

function normalize(text: string) {
  return text.toLowerCase().replace(/\s+/g, ' ')
}

export function extractJdKeywords(jd: string) {
  const lower = normalize(jd)
  const found = new Set<string>()
  for (const word of LEXICON) if (lower.includes(word)) found.add(word)
  for (const m of lower.matchAll(/[a-z][a-z0-9+#./-]{1,24}/g)) {
    const token = m[0]
    if (!['and', 'the', 'with', 'for', 'from', 'have', 'team', 'work', 'years', 'experience'].includes(token)) found.add(token)
  }
  return [...found]
}

export function analyzeJd(store: ProfileStore, jd: string, resumeId?: string) {
  const resume = resumeId ? getResume(store, resumeId) : getResume(store)
  if (!resume) return { score: 0, matched: [], missing: extractJdKeywords(jd), suggestions: ['先导入并激活一份简历'], resumeId: null }
  const resumeText = normalize(
    [
      resume.doc.name,
      resume.doc.headline,
      resume.doc.summary,
      ...(resume.doc.skills ?? []),
      ...(resume.doc.projects ?? []).flatMap((p) => [p.name, p.role, ...(p.bullets ?? [])]),
      ...(resume.doc.experiences ?? []).flatMap((e) => [e.org, e.role, ...(e.bullets ?? [])]),
    ].join(' '),
  )
  const keywords = extractJdKeywords(jd)
  const matched = keywords.filter((k) => resumeText.includes(k))
  const missing = keywords.filter((k) => !resumeText.includes(k))
  const score = keywords.length ? Math.round((matched.length / keywords.length) * 100) : 100
  const suggestions = missing.slice(0, 6).map((k) => `补充与「${k}」相关的项目证据、指标或取舍`)
  if (matched.length && !suggestions.length) suggestions.push('关键词覆盖完整，建议准备每个关键词对应的量化结果与失败复盘')
  return { score, matched, missing, suggestions, resumeId: resume.version?.id ?? resume.doc.id }
}
