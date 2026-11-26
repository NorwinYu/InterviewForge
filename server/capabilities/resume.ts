import type { ProfileStore } from '../store/profile-store'
import { json } from '../db'
import { nowIso, shortId } from '../config'
import type { SourceRef } from '../kernel/types'

export interface ResumeDoc {
  id: string
  name: string
  headline: string
  summary: string
  skills: string[]
  projects: { id: string; name: string; role: string; bullets: string[] }[]
  experiences: { org: string; role: string; period: string; bullets: string[] }[]
}

export function getResume(store: ProfileStore, id?: string): { version: any; doc: ResumeDoc } | undefined {
  const row = id
    ? (store.db.prepare('SELECT * FROM resumes WHERE id = ?').get(id) as any)
    : ((store.db.prepare('SELECT * FROM resumes WHERE active = 1 ORDER BY created_at DESC LIMIT 1').get() as any) ??
       (store.db.prepare('SELECT * FROM resumes ORDER BY created_at DESC LIMIT 1').get() as any))
  if (!row) return undefined
  return { version: row, doc: json<ResumeDoc>(row.structured, {} as ResumeDoc) }
}

export function resumeContext(store: ProfileStore, projectName?: string): { text: string; refs: SourceRef[] } {
  const res = getResume(store)
  if (!res) return { text: '（未导入简历）', refs: [] }
  const doc = res.doc
  const refs: SourceRef[] = [{ id: doc.id, kind: 'resume', label: `简历 · ${doc.name}`, detail: doc.headline }]
  const parts = [`# ${doc.name}`, doc.headline, doc.summary, `技能：${doc.skills.join('、')}`]
  for (const p of doc.projects) {
    if (projectName && !`${p.name}${p.bullets.join('')}`.includes(projectName)) continue
    parts.push(`## 项目 ${p.name}（${p.role}）`, ...p.bullets.map((b) => `- ${b}`))
    refs.push({ id: p.id, kind: 'resume', label: `简历 · ${p.name}`, detail: p.role })
  }
  for (const e of doc.experiences) {
    parts.push(`## ${e.org} · ${e.role}（${e.period}）`, ...e.bullets.map((b) => `- ${b}`))
  }
  return { text: parts.join('\n'), refs }
}


export interface ResumeVersionRow {
  id: string
  version: string
  track: string
  source_name: string | null
  confirmed: number
  active: number
  created_at: string
}

/** Deterministic Markdown resume parser. It is intentionally conservative; manual edits remain possible. */
export function parseResumeText(text: string, nameHint?: string): ResumeDoc {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let name = nameHint?.trim() ?? ''
  let headline = ''
  const preamble: string[] = []
  const sections: { heading: string; body: string[] }[] = []
  let current: { heading: string; body: string[] } | null = null

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    const h1 = line.match(/^#\s+(.+)$/)
    if (h1 && !name) {
      name = h1[1].trim()
      continue
    }
    const h2 = line.match(/^##\s+(.+)$/)
    if (h2) {
      if (current) sections.push(current)
      current = { heading: h2[1].trim(), body: [] }
      continue
    }
    if (current) current.body.push(line)
    else if (!name && !/^[-*]/.test(line)) name = line
    else if (!headline && !/^[-*]/.test(line)) headline = line
    else preamble.push(line)
  }
  if (current) sections.push(current)
  if (!name) name = preamble.shift() ?? '未命名'

  const find = (keys: string[]) => sections.find((s) => keys.some((k) => s.heading.toLowerCase().includes(k)))
  const summarySection = find(['简介', 'summary', '个人介绍', '概述'])
  const summary = (summarySection?.body ?? preamble).filter((l) => l.trim() && !l.trim().startsWith('-')).join('\n').trim() || headline

  const skillSection = find(['技能', 'skills', '技术栈'])
  const skills = (skillSection?.body ?? [])
    .filter((l) => l.trim())
    .join(' ')
    .replace(/^[-*]\s*/, '')
    .split(/[、,，/|]+/)
    .map((x) => x.trim())
    .filter(Boolean)

  const projectSection = find(['项目', 'project'])
  const projects: ResumeDoc['projects'] = []
  if (projectSection) {
    let item: ResumeDoc['projects'][number] | null = null
    for (const raw of projectSection.body) {
      const line = raw.trim()
      if (!line) continue
      const heading = line.match(/^#{1,4}\s+(.+)$/)?.[1]
      if (heading || /^项目[:：]/.test(line)) {
        if (item) projects.push(item)
        item = { id: shortId('RP'), name: (heading ?? line.replace(/^项目[:：]/, '')).trim(), role: '', bullets: [] }
      } else if (item) {
        const role = line.match(/^(?:角色|职责|role)[:：]\s*(.+)$/i)?.[1]
        if (role) item.role = role.trim()
        else if (/^[-*]/.test(line)) item.bullets.push(line.replace(/^[-*]\s*/, ''))
        else if (!item.role) item.role = line
      }
    }
    if (item) projects.push(item)
  }

  const expSection = find(['经历', 'experience', '工作经历'])
  const experiences: ResumeDoc['experiences'] = []
  if (expSection) {
    let item: ResumeDoc['experiences'][number] | null = null
    for (const raw of expSection.body) {
      const line = raw.trim()
      if (!line) continue
      const heading = line.match(/^#{1,4}\s+(.+)$/)?.[1]
      if (heading || /^公司[:：]/.test(line)) {
        if (item) experiences.push(item)
        item = { org: (heading ?? line.replace(/^公司[:：]/, '')).trim(), role: '', period: '', bullets: [] }
      } else if (item) {
        const role = line.match(/^(?:职位|角色|role)[:：]\s*(.+)$/i)?.[1]
        const period = line.match(/(\d{4}[./-]\d{1,2}\s*[—–-]\s*(?:至今|\d{4}[./-]\d{1,2}))/)?.[1]
        if (period) item.period = period
        if (role) item.role = role.trim()
        else if (/^[-*]/.test(line)) item.bullets.push(line.replace(/^[-*]\s*/, ''))
        else if (!item.role) item.role = line
      }
    }
    if (item) experiences.push(item)
  }

  return { id: '', name, headline, summary, skills, projects, experiences }
}

export function listResumes(store: ProfileStore): ResumeVersionRow[] {
  return store.db.prepare('SELECT * FROM resumes ORDER BY created_at DESC').all() as any[]
}

export function createResumeVersion(store: ProfileStore, input: { text: string; name?: string; track?: string; sourceName?: string }): ResumeDoc {
  const rows = listResumes(store)
  const doc = parseResumeText(input.text, input.name)
  const maxNum = rows.reduce((max, r) => Math.max(max, Number(String(r.id).replace(/\D/g, '')) || 0), 0)
  const nextNum = maxNum + 1
  const id = `R${nextNum}`
  doc.id = id
  doc.projects = doc.projects.map((p, i) => ({ ...p, id: `${id}-P${i + 1}` }))
  const version = `v${nextNum}`
  const tx = store.db.transaction(() => {
    store.db.prepare('UPDATE resumes SET active = 0').run()
    store.db
      .prepare('INSERT INTO resumes(id,version,track,source_name,structured,confirmed,active,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, version, input.track ?? 'backend', input.sourceName ?? 'pasted resume', JSON.stringify(doc), 0, 1, nowIso())
  })
  tx()
  return doc
}


export function validateResumeDoc(doc: ResumeDoc) {
  if (!doc || typeof doc !== 'object') throw Object.assign(new Error('resume must be an object'), { status: 400 })
  if (!doc.name || !String(doc.name).trim()) throw Object.assign(new Error('resume name is required'), { status: 400 })
  if (!Array.isArray(doc.skills)) throw Object.assign(new Error('skills must be an array'), { status: 400 })
  if (!Array.isArray(doc.projects) || !Array.isArray(doc.experiences)) throw Object.assign(new Error('projects and experiences must be arrays'), { status: 400 })
  for (const p of doc.projects) {
    if (!p?.name || !String(p.name).trim()) throw Object.assign(new Error('project name is required'), { status: 400 })
    if (!Array.isArray(p.bullets)) throw Object.assign(new Error('project bullets must be an array'), { status: 400 })
  }
  for (const e of doc.experiences) {
    if (!e?.org || !String(e.org).trim()) throw Object.assign(new Error('experience org is required'), { status: 400 })
    if (!Array.isArray(e.bullets)) throw Object.assign(new Error('experience bullets must be an array'), { status: 400 })
  }
}

export function forkResumeVersion(store: ProfileStore, id: string, structured: ResumeDoc) {
  const source = store.db.prepare('SELECT * FROM resumes WHERE id = ?').get(id) as any
  if (!source) return undefined
  validateResumeDoc(structured)
  const rows = listResumes(store)
  const maxNum = rows.reduce((max, r) => Math.max(max, Number(String(r.id).replace(/\D/g, '')) || 0), 0)
  const nextNum = maxNum + 1
  const newId = `R${nextNum}`
  const doc: ResumeDoc = {
    ...structured,
    id: newId,
    name: String(structured.name).trim(),
    skills: Array.isArray(structured.skills) ? structured.skills : [],
    projects: (structured.projects ?? []).map((p, i) => ({ ...p, id: `${newId}-P${i + 1}` })),
    experiences: structured.experiences ?? [],
  }
  const tx = store.db.transaction(() => {
    store.db.prepare('UPDATE resumes SET active = 0').run()
    store.db
      .prepare('INSERT INTO resumes(id,version,track,source_name,structured,confirmed,active,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(newId, `v${nextNum}`, source.track ?? 'backend', `${source.source_name ?? source.id} · edit`, JSON.stringify(doc), 0, 1, nowIso())
  })
  tx()
  return { id: newId, doc }
}

export function updateResume(store: ProfileStore, id: string, patch: { structured?: ResumeDoc; confirmed?: boolean }) {
  const row = store.db.prepare('SELECT * FROM resumes WHERE id = ?').get(id) as any
  if (!row) return undefined
  if (patch.structured) {
    validateResumeDoc(patch.structured)
    store.db.prepare('UPDATE resumes SET structured = ? WHERE id = ?').run(JSON.stringify(patch.structured), id)
  }
  if (patch.confirmed !== undefined) store.db.prepare('UPDATE resumes SET confirmed = ? WHERE id = ?').run(patch.confirmed ? 1 : 0, id)
  return store.db.prepare('SELECT * FROM resumes WHERE id = ?').get(id)
}

export function activateResume(store: ProfileStore, id: string) {
  const row = store.db.prepare('SELECT * FROM resumes WHERE id = ?').get(id)
  if (!row) return false
  const tx = store.db.transaction(() => {
    store.db.prepare('UPDATE resumes SET active = 0').run()
    store.db.prepare('UPDATE resumes SET active = 1 WHERE id = ?').run(id)
  })
  tx()
  return true
}
