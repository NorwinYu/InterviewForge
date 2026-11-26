import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { ROOT } from '../config'

export interface SkillMeta {
  name: string
  description: string
  locales: string[]
  tools: string[]
  rubric?: string
  runtimes?: string[]
  dir: string
}

const SKILLS_DIR = path.join(ROOT, 'server', 'skills')

export function listSkills(): SkillMeta[] {
  if (!fs.existsSync(SKILLS_DIR)) return []
  const out: SkillMeta[] = []
  for (const entry of fs.readdirSync(SKILLS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = path.join(SKILLS_DIR, entry.name, 'SKILL.md')
    if (!fs.existsSync(file)) continue
    const raw = fs.readFileSync(file, 'utf8')
    const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw)
    const meta = match ? (YAML.parse(match[1]) as any) : {}
    out.push({
      name: meta.name ?? entry.name,
      description: meta.description ?? '',
      locales: meta.locales ?? ['zh-CN'],
      tools: meta.tools ?? [],
      rubric: meta.rubric,
      runtimes: meta.runtimes,
      dir: path.join(SKILLS_DIR, entry.name),
    })
  }
  return out
}

export function loadSkill(name: string, locale = 'zh-CN'): { meta: SkillMeta; body: string } | undefined {
  const meta = listSkills().find((s) => s.name === name || path.basename(s.dir) === name)
  if (!meta) return undefined
  const i18n = path.join(meta.dir, 'i18n', `${locale}.md`)
  const file = fs.existsSync(i18n) ? i18n : path.join(meta.dir, 'SKILL.md')
  const raw = fs.readFileSync(file, 'utf8')
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw)
  return { meta, body: (match ? match[2] : raw).trim() }
}

export interface RubricDimension {
  key: string
  name: string
  nameEn?: string
  weight: number
}

/** Minimal parser for the rubric.yaml shape used by skills (name/version/dimensions). */
export function loadRubric(name: string): { name: string; version: string; dimensions: RubricDimension[] } | undefined {
  const meta = listSkills().find((s) => s.name === name || path.basename(s.dir) === name)
  if (!meta?.rubric) return undefined
  const file = path.join(meta.dir, meta.rubric)
  if (!fs.existsSync(file)) return undefined
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  let rubricName = name
  let version = '0'
  const dimensions: RubricDimension[] = []
  let current: Partial<RubricDimension> | null = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('name:') && !line.startsWith(' ')) rubricName = trimmed.slice(5).trim()
    else if (trimmed.startsWith('version:')) version = trimmed.slice(8).trim().replace(/"/g, '')
    else if (trimmed.startsWith('- key:')) {
      if (current?.key) dimensions.push(current as RubricDimension)
      current = { key: trimmed.slice(6).trim(), weight: 0 }
    } else if (current && trimmed.startsWith('name_en:')) current.nameEn = trimmed.slice(8).trim()
    else if (current && trimmed.startsWith('name:')) current.name = trimmed.slice(5).trim()
    else if (current && trimmed.startsWith('weight:')) current.weight = Number(trimmed.slice(7).trim())
  }
  if (current?.key) dimensions.push(current as RubricDimension)
  return { name: rubricName, version, dimensions }
}

/** Rubric prompt block, with dimension labels in the session locale. */
export function rubricPrompt(name: string, locale = 'zh-CN'): string {
  const rubric = loadRubric(name)
  if (!rubric?.dimensions.length) return ''
  const rows = rubric.dimensions.map((d) => `${d.key} | ${locale === 'en-US' ? d.nameEn ?? d.name : d.name} | ${d.weight}`)
  return `<rubric version="${rubric.version}" name="${rubric.name}">\nkey | label | weight\n${rows.join('\n')}\n评分必须覆盖以上维度，权重用于加权总分。\n</rubric>`
}

export function skillForType(type: string): string {
  if (type === 'coding') return 'coding-interview'
  if (type === 'project') return 'project-deep-dive'
  return 'fundamentals-interview'
}
