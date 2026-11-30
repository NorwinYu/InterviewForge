import type { ProfileStore } from '../store/profile-store'
import { json } from '../db'
import { getResume } from './resume'

export interface AssistantReply {
  paragraphs: string[]
  bullets: string[]
  cites: string[]
}

/**
 * A provider token cap cuts the stream mid-line, and the dangling fragment (e.g. `| **Day 1（`)
 * reaches the UI as broken markdown. When the model did not finish, or the last line is an
 * unclosed table row, drop the incomplete tail so only whole lines are returned.
 */
export function trimIncompleteReply(text: string, finishReason?: string): string {
  let lines = text.trimEnd().split('\n')
  const last = (lines[lines.length - 1] ?? '').trim()
  const unclosedRow = last.startsWith('|') && !last.endsWith('|')
  if (unclosedRow || (finishReason && finishReason !== 'stop')) lines = lines.slice(0, -1)
  return lines.join('\n').trim()
}

/** Data-grounded assistant: deterministic, no external model required. */
export function assistantReply(store: ProfileStore, message: string): AssistantReply {
  const sessions = store.listSessions(100) as any[]
  const completed = sessions.filter((s) => s.status === 'completed' && s.score != null)
  const latest = completed[0]
  const report = latest?.report ? json<any>(latest.report, {}) : null
  const weak = store.db.prepare('SELECT theme,name,mastery FROM learner_kp ORDER BY mastery ASC LIMIT 4').all() as any[]
  const due = store.db.prepare('SELECT kp_id,reason FROM review_queue WHERE due_at <= ? ORDER BY due_at LIMIT 4').all(new Date().toISOString()) as any[]
  const resume = getResume(store)
  // A question about a company that is not in the local data must say so, instead of
  // reciting unrelated statistics — that answers a different question.
  const knownCompanies = new Set(
    sessions
      .map((x) => String(x.title ?? '').split('·')[0].trim())
      .filter(Boolean)
      .concat(
        (store.db.prepare('SELECT DISTINCT entity FROM facts WHERE entity IS NOT NULL').all() as any[]).map((r) => String(r.entity).trim()),
      ),
  )
  const mentioned = message
    .match(/(?:在|关于)?\s*([\u4e00-\u9fa5A-Za-z]{2,12})\s*的?\s*(?:面试|表现|offer|面经)/i)?.[1]
    // The optional prefix let "我在字节跳动" through as one token; strip leading pronouns.
    ?.replace(/^(?:我|你|他|她|它|我们|你们|在|和|跟|与|对)+/, '')
    .replace(/的?(?:面试|表现|offer|面经)$/i, '')
    .trim()
  const unknownCompany = mentioned && ![...knownCompanies].some((c) => c && (mentioned.includes(c) || c.includes(mentioned))) ? mentioned : null

  const asksPlan = /计划|安排|两周|复习|准备|规划|plan|schedule/i.test(message)
  const asksScore = /为什么|评分|分数|失分|短板|为什么低|score|why/i.test(message)
  const paragraphs: string[] = []
  const bullets: string[] = []
  const cites: string[] = []

  if (unknownCompany) {
    paragraphs.push(`本地没有「${unknownCompany}」相关的面试记录，我不能替它编一段表现。`)
    paragraphs.push(
      completed.length
        ? `目前能查到的是 ${completed.length} 场本地面试（最近一场 ${latest?.score ?? '—'} 分）。如果你想对比某家公司，可以新建一场并把公司名填进去，之后我就能按那场的报告复盘。`
        : '目前还没有已完成的本地面试。完成一场后我才能基于逐题证据回答。',
    )
    bullets.push('你可以问我：怎么安排两周计划、最近为什么失分、某道题怎么答。')
    cites.push('本地会话记录')
    return { paragraphs, bullets, cites }
  }

  if (asksPlan) {
    paragraphs.push(`基于最近 ${completed.length} 场面试与当前掌握度，建议把下一阶段拆成「薄弱考点」与「表达闭环」两条线。`)
    for (const w of weak.slice(0, 3)) bullets.push(`${w.theme} · ${w.name}：当前掌握度 ${Math.round(Number(w.mastery) * 100)}%，安排 1 次专项练习 + 1 次同题重答。`)
    if (due.length) bullets.push(`今天有 ${due.length} 个到期复习：${due.map((d) => d.kp_id).join('、')}，优先在 20 分钟内完成。`)
    else bullets.push('今天没有到期复习，可以安排一场 15 分钟专项。')
    bullets.push('每场结束后用 3 句话写反思：目标与约束、失败路径、下次改什么。')
    cites.push('能力热点图', '复习队列', latest ? `最近报告 · ${latest.id}` : '会话记录')
  } else if (asksScore) {
    if (report) {
      paragraphs.push(`最近一场得分 ${report.score}，主要短板是：${(report.improvements ?? []).slice(0, 2).join('；') || '证据与失败路径不足'}。`)
      bullets.push(`强项：${(report.strengths ?? []).slice(0, 2).join(' / ') || '暂无明显强项记录'}`)
      bullets.push(`下次优先改进：${(report.improvements ?? []).slice(0, 3).join('；') || '补充量化证据与取舍'}`)
      cites.push(`最近报告 · ${report.score} 分（${latest.id}）`, '逐题证据')
    } else {
      paragraphs.push('目前还没有完整报告，完成一场面试后我可以基于逐题证据做复盘。')
    }
  } else {
    paragraphs.push(`当前 Profile 共有 ${completed.length} 场已完成面试${latest ? `，最近一场 ${latest.score} 分` : ''}。`)
    if (weak.length) paragraphs.push(`掌握度最低的考点是：${weak.slice(0, 3).map((w) => `${w.name} ${Math.round(Number(w.mastery) * 100)}%`).join('、')}。`)
    if (resume) bullets.push(`当前简历：${resume.doc.name} · ${resume.doc.headline ?? ''}`)
    if (due.length) bullets.push(`到期复习：${due.map((d) => d.kp_id).join('、')}`)
    bullets.push('你可以问我：怎么安排两周计划、最近为什么失分、某道题怎么答。')
    cites.push('Profile 数据', '能力热点图')
  }
  return { paragraphs, bullets, cites }
}
