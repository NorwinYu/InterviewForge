import type { ProviderGateway } from '../providers/gateway'
import type { ProfileStore } from '../store/profile-store'
import { parseModelJson } from '../kernel/json'
import { getResume, updateResume } from './resume'

/**
 * Model-based structuring for résumés that the deterministic parser could not split.
 *
 * `parseResumeText` reads markdown sections (`## 技能`, `## 项目`). A PDF has no such
 * headings — `pdftotext` gives plain lines like "技术能力 SKILLS" — so an imported PDF ends up
 * with every word in `summary` and empty `skills` / `projects` / `experiences`. That quietly
 * degrades every project question, because the planner only sees one blob of text.
 *
 * When a provider is configured we ask the model to split the text, then **merge** the result
 * into the existing doc: the extracted text is never replaced, only annotated, and a failed
 * call leaves the résumé exactly as it was.
 */
export interface StructuredResume {
  skills: string[]
  projects: { name: string; role?: string; bullets?: string[] }[]
  experiences: { org: string; role?: string; period?: string; bullets?: string[] }[]
}

const SYSTEM = `你是简历结构化助手。把用户提供的简历原文拆成 JSON，不要改写、不要补充原文没有的信息。
只输出 JSON，形如：
{"skills":["Java","Kafka"],"projects":[{"name":"项目名","role":"我的角色","bullets":["做了什么，量化结果"]}],"experiences":[{"org":"公司","role":"职位","period":"2021.01 — 2023.03","bullets":["职责与结果"]}]}
规则：
- skills 是技术名词列表，最多 40 个，去重。
- projects 只放"项目"，一条一行要点，要点保留原句关键数据。
- experiences 放工作经历（公司/职位/时间），按时间倒序。
- 原文没有的部分给空数组，不要编造。`

export function mergeStructured(
  store: ProfileStore,
  resumeId: string,
  structured: StructuredResume,
): { skills: number; projects: number; experiences: number } | null {
  const current = getResume(store, resumeId)
  if (!current) return null
  const clean = (list: string[] | undefined, max: number) =>
    [...new Set((list ?? []).map((x) => String(x).trim()).filter((x) => x && x.length <= 60))].slice(0, max)
  const skills = clean(structured.skills, 40)
  const projects = (structured.projects ?? [])
    .map((p) => ({
      name: String(p?.name ?? '').trim().slice(0, 80),
      role: String(p?.role ?? '').trim().slice(0, 60),
      bullets: (p?.bullets ?? []).map((b) => String(b).trim()).filter(Boolean).slice(0, 12),
    }))
    .filter((p) => p.name)
    .slice(0, 20)
  const experiences = (structured.experiences ?? [])
    .map((e) => ({
      org: String(e?.org ?? '').trim().slice(0, 80),
      role: String(e?.role ?? '').trim().slice(0, 60),
      period: String(e?.period ?? '').trim().slice(0, 40),
      bullets: (e?.bullets ?? []).map((b) => String(b).trim()).filter(Boolean).slice(0, 12),
    }))
    .filter((e) => e.org)
    .slice(0, 20)
  // Merge into the existing doc: the extracted text stays, only the structure is added.
  updateResume(store, resumeId, {
    structured: {
      ...current.doc,
      skills: skills.length ? skills : current.doc.skills,
      projects: projects.length ? (projects as any) : current.doc.projects,
      experiences: experiences.length ? (experiences as any) : current.doc.experiences,
    },
  })
  return { skills: skills.length, projects: projects.length, experiences: experiences.length }
}

/**
 * Ask the model to structure `text`. Returns null when no provider is configured, the call
 * fails, or the answer does not parse — callers keep the deterministic doc in that case.
 */
export async function structureResume(
  deps: { gateway: ProviderGateway },
  store: ProfileStore,
  input: { text: string; resumeId: string; profileId: string },
): Promise<{ skills: number; projects: number; experiences: number } | null> {
  if (!input.text.trim()) return null
  // The whole résumé can be long; 12k characters covers any real CV and bounds the cost.
  const body = input.text.slice(0, 12_000)
  try {
    const result = await deps.gateway.stream(
      {
        agent: 'memory-curator',
        tier: 'fast',
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: body },
        ],
        json: true,
        // A full résumé needs a few thousand output tokens; the default budget cut the JSON
        // off mid-array and the parse then had nothing to work with.
        maxTokens: 3000,
        meta: { profileId: input.profileId, sessionId: '', runId: `resume_structure_${Date.now()}`, step: 0, streamText: false },
      },
      {},
      AbortSignal.timeout(60_000),
    )
    const parsed = parseModelJson(String(result.text ?? '')) as StructuredResume | null
    if (!parsed || typeof parsed !== 'object') {
      console.warn('[resume] structuring returned no usable JSON:', String(result.text ?? '').slice(0, 160))
      return null
    }
    const hasAny = (parsed.skills?.length ?? 0) + (parsed.projects?.length ?? 0) + (parsed.experiences?.length ?? 0)
    if (!hasAny) return null
    return mergeStructured(store, input.resumeId, parsed)
  } catch (err: any) {
    // Structuring is an enhancement; a failure must not block the import — but it must be
    // visible, otherwise an empty résumé looks like the model simply found nothing.
    console.warn('[resume] structuring failed:', String(err?.message ?? err).slice(0, 200))
    return null
  }
}
