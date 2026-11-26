import type { ProfileStore } from '../store/profile-store'
import { json } from '../db'

export interface CoachTurn {
  role: 'user' | 'coach'
  text: string
  at: string
}

/** Deterministic per-question coaching reply grounded in the stored report. */
export function coachQuestionReply(
  store: ProfileStore,
  sessionId: string,
  questionId: string,
  message: string,
): { reply: string; question?: any; missing: string[] } | null {
  const row = store.getSession(sessionId)
  if (!row?.report) return null
  const report = json<any>(row.report, {})
  const question = (report.questions ?? []).find((q: any) => q.questionId === questionId)
  if (!question) return null
  const missing = (question.keyPoints ?? []).filter((k: any) => k.verdict !== 'hit').map((k: any) => k.point)
  const hit = (question.keyPoints ?? []).filter((k: any) => k.verdict === 'hit').map((k: any) => k.point)
  const ask = message.toLowerCase()
  const parts: string[] = []

  if (/分数|score|为什么|why|扣分/.test(ask)) {
    parts.push(`这一题 ${question.score} 分。命中 ${hit.length} 个要点，未命中 ${missing.length} 个。`)
  }
  if (/改进|improve|怎么答|how|提升/.test(ask)) {
    parts.push(
      missing.length
        ? `补强顺序：${missing.slice(0, 3).join(' → ')}。每个要点都要给「机制 + 代价 + 失败路径」。`
        : '要点都命中了，下一步压缩表达：先给结论，再给两条证据。',
    )
  }
  if (/提示|hint|方向/.test(ask)) {
    parts.push(`提示阶梯：① 先讲目标与约束；② 再讲这条链路的关键机制；③ 最后补失败路径与量化指标（${missing[0] ?? '边界条件'}）。`)
  }
  if (/来源|引用|source/.test(ask)) {
    const src = (question.sources ?? []).slice(0, 3).map((s: any) => s.label ?? s.id).join('、')
    parts.push(src ? `可回跳的来源：${src}。` : '本题没有外部来源，参考答案基于知识库要点生成。')
  }
  if (!parts.length) {
    parts.push(`围绕「${question.topic}」：参考答案的核心是「${(question.referenceAnswer ?? '').slice(0, 80)}…」。`)
    if (missing.length) parts.push(`你这次缺的是：${missing.slice(0, 2).join('、')}。`)
    parts.push('可以问我：为什么扣分 / 怎么改 / 给个提示 / 来源在哪。')
  }
  return { reply: parts.join('\n'), question, missing }
}
