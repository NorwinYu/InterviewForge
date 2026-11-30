import type { ChatRequest, ChatResult, ModelPort, ToolCall } from '../kernel/types'
import { pickQuestion } from './mock-data'
import { loadRubric } from '../kernel/skills'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function localeOf(req: ChatRequest): string {
  const system = req.messages.find((m) => m.role === 'system')?.content ?? ''
  return /"locale":"en-US"/.test(system) ? 'en-US' : 'zh-CN'
}

function lastTask(req: ChatRequest): any {
  const users = req.messages.filter((m) => m.role === 'user')
  for (let i = users.length - 1; i >= 0; i -= 1) {
    const idx = users[i].content.lastIndexOf('TASK_JSON::')
    if (idx >= 0) {
      const raw = users[i].content.slice(idx + 'TASK_JSON::'.length).trim()
      try {
        return JSON.parse(raw)
      } catch {
        return {}
      }
    }
  }
  return {}
}

function usage(req: ChatRequest, text: string): { input: number; output: number } {
  const inputChars = req.messages.reduce((a, b) => a + b.content.length, 0)
  return { input: Math.max(1, Math.round(inputChars / 2.8)), output: Math.max(1, Math.round(text.length / 2.8)) }
}

export function planFor(config: any) {
  const counts = config?.counts ?? { fundamentals: 3, project: 1, coding: 1 }
  const diff = Math.min(5, Math.max(1, Number(config?.difficulty) || 3))
  const items: any[] = []
  const baseTopics = ['Redis AOF', 'MySQL MVCC', '线程池', 'CAP']
  const jd = String(config?.jd ?? '').toLowerCase()
  const signals: Record<string, string[]> = {
    'Redis AOF': ['redis', '缓存', 'aof', '高并发'],
    'MySQL MVCC': ['mysql', '数据库', '索引', '事务'],
    线程池: ['线程池', '并发', 'java', 'golang'],
    CAP: ['分布式', 'cap', '一致性', '高可用'],
  }
  const sortedTopics = [...baseTopics].sort((a, b) => {
    const score = (t: string) => signals[t].filter((x) => jd.includes(x)).length
    return score(b) - score(a)
  })
  const chosen = Array.isArray(config?.focusKps) && config.focusKps.length ? config.focusKps : config?.focusKp ? [config.focusKp] : []
  const focus = [...new Set([...chosen, ...(config?.jdFocus ?? [])].filter((x: unknown) => typeof x === 'string' && x.trim()))] as string[]
  const fundTopics = [...focus, ...sortedTopics.filter((t) => !focus.includes(t))]
  for (let i = 0; i < (counts.project ?? 0); i += 1) items.push({ type: 'project', topic: '数据迁移', knowledgePointId: '项目经历 · 数据迁移', difficulty: diff })
  for (let i = 0; i < (counts.fundamentals ?? 0); i += 1) {
    const topic = fundTopics[i % fundTopics.length]
    items.push({ type: 'fundamentals', topic, knowledgePointId: QUESTION_KP[topic], difficulty: diff })
  }
  // The built-in bank spans difficulties 2-4; steer the mock plan toward the matching tier.
  const KP: Record<string, string> = { 两数之和: '算法 · 哈希表', 区间求和: '算法 · 前缀和', 'LRU 缓存': '算法 · LRU', 排序输出: '算法 · 排序' }
  const codingPool = diff >= 4 ? ['LRU 缓存', '区间求和'] : diff <= 2 ? ['两数之和', '排序输出'] : ['两数之和', '区间求和', 'LRU 缓存', '排序输出']
  for (let i = 0; i < (counts.coding ?? 0); i += 1) {
    const topic = codingPool[i % codingPool.length]
    items.push({ type: 'coding', topic, knowledgePointId: KP[topic], difficulty: diff })
  }
  if (items.length === 0) items.push({ type: 'fundamentals', topic: 'Redis AOF', knowledgePointId: 'Redis · AOF 重写', difficulty: diff })
  return {
    title: config?.title ?? '综合面试 · 全真模拟',
    role: config?.recruiterRole ?? '后端工程师',
    durationMin: config?.durationMin ?? 45,
    rationale: focus.length ? '按开场配置的题型配比生成；已优先覆盖 JD 中简历缺失的考点。' : jd ? '按开场配置的题型配比生成；已按目标 JD 的关键词调整考点优先级。' : '按开场配置的题型配比生成；优先覆盖高权重且掌握度偏低的考点。',
    items,
  }
}

const QUESTION_KP: Record<string, string> = {
  'Redis AOF': 'Redis · AOF 重写',
  'MySQL MVCC': 'MySQL · MVCC',
  线程池: '并发编程 · 线程池',
  CAP: '分布式系统 · CAP 与权衡',
  LRU: '算法 · LRU',
  数据迁移: '项目经历 · 数据迁移',
}

function analyst(task: any) {
  const answer: string = task.answer ?? ''
  const keyPoints: any[] = task.question?.keyPoints ?? []
  const len = answer.replace(/\s/g, '').length
  const coverage = Math.max(0.08, Math.min(0.95, len / 240 + (answer.includes('对账') ? 0.08 : 0)))
  const hitCount = Math.round(coverage * keyPoints.length)
  const hits = keyPoints.map((kp, i) => {
    if (i < hitCount) return { point: kp.point, verdict: 'hit' as const }
    if (i < hitCount + 1) return { point: kp.point, verdict: 'partial' as const }
    return { point: kp.point, verdict: 'miss' as const }
  })
  const missing = hits.filter((h) => h.verdict !== 'hit').map((h) => h.point)
  const action = coverage >= 0.62 || (task.followUps ?? 0) >= 2 ? 'next' : 'followup'
  return {
    coverage,
    hits,
    action,
    direction: missing[0] ?? '一致性取舍与失败路径',
    confidence: coverage > 0.55 ? 'medium' : 'low',
    summary: `作答 ${len} 字，覆盖约 ${Math.round(coverage * 100)}%；${action === 'next' ? '可以进入下一题' : '建议继续追问'}。`,
  }
}

function judge(task: any) {
  const answer: string = task.answer ?? ''
  const keyPoints: any[] = task.question?.keyPoints ?? []
  const len = answer.replace(/\s/g, '').length
  const ratio = Math.max(0.15, Math.min(0.92, len / 260))
  const scored = keyPoints.map((kp, i) => {
    const threshold = 0.2 + i * 0.16
    const verdict = ratio > threshold + 0.15 ? 'hit' : ratio > threshold ? 'partial' : 'miss'
    const snippet = answer.slice(i * 18, i * 18 + 42) || '（未作答）'
    return {
      point: kp.point,
      verdict,
      evidence: `「${snippet}${answer.length > i * 18 + 42 ? '…' : ''}」`,
      basis: task.question?.sources ?? [],
    }
  })
  let score = Math.round(38 + ratio * 52 + Math.min(6, len / 90))
  if (task.codeRun) {
    const p = task.codeRun.passed ?? 0
    const t = Math.max(1, task.codeRun.total ?? 1)
    score = Math.round(score * 0.6 + (p / t) * 40)
  }
  score = Math.max(35, Math.min(96, score))
  const code = task.codeRun
  const codeReview = code
    ? (() => {
        const p = code.passed ?? 0
        const t = Math.max(1, code.total ?? code.cases?.length ?? 1)
        const verdict = p === t ? '通过' : p > 0 ? '部分通过' : '未通过'
        const style = String(code.code ?? '').includes('def ') ? '命名与结构清晰，函数职责单一' : '建议封装为函数并补充注释'
        return { verdict, style, approach: `用例 ${p}/${t} 通过，思路与复杂度需结合作答说明`, edgeCases: t - p > 0 ? `${t - p} 个用例未通过，注意边界` : '边界覆盖完整', issues: p < t ? ['部分用例未通过'] : [] }
      })()
    : undefined
  return {
    score,
    confidence: ratio > 0.55 ? 'medium' : 'low',
    keyPoints: scored,
    ...(codeReview ? { codeReview, review: `代码${codeReview.verdict}，${codeReview.approach}` } : {}),
    dimensions: [
      { name: '正确性', level: Math.max(2, Math.round(score / 20)), rationale: '按要点命中与证据判断' },
      { name: '技术深度', level: Math.max(2, Math.round(score / 21)), rationale: '是否给出机制与代价' },
      { name: '表达结构', level: Math.max(2, Math.round(score / 20)), rationale: '结论与层次是否清楚' },
      { name: '权衡意识', level: Math.max(2, Math.round(score / 22)), rationale: '是否讨论失败路径与取舍' },
    ],
  }
}

export class MockProvider implements ModelPort {
  id = 'mock'
  protocol = 'mock'

  available() {
    return true
  }

  async stream(
    req: ChatRequest,
    handlers: { onText?: (d: string) => void; onReasoning?: (d: string) => void },
    signal?: AbortSignal,
  ): Promise<ChatResult> {
    const task = lastTask(req)
    let text = ''
    let toolCalls: ToolCall[] = []
    const emit = async (s: string) => {
      text += s
      if (req.meta.streamText) {
        const parts = s.match(/[^。！？；\n]+[。！？；\n]?/g) ?? [s]
        for (const p of parts) {
          if (signal?.aborted) throw new Error('aborted')
          handlers.onText?.(p)
          await sleep(8)
        }
      }
    }

    switch (req.agent) {
      case 'planner': {
        const plan = planFor(task.config)
        text = JSON.stringify(plan)
        break
      }
      case 'question-smith': {
        if (!req.messages.some((m) => m.role === 'tool')) {
          toolCalls = [
            {
              id: `call_${Date.now().toString(36)}_qs`,
              name: 'kb.search',
              args: { query: task.item?.topic ?? 'Redis AOF', topK: 4 },
            },
          ]
          break
        }
        const q = pickQuestion(task.item?.topic ?? task.topic ?? '数据迁移', localeOf(req))
        text = JSON.stringify({
          ...q,
          difficulty: Math.min(5, Math.max(1, task.item?.difficulty ?? q.difficulty)),
          referenceAnswer: typeof q.referenceAnswer === 'string' ? { text: q.referenceAnswer, sources: [] } : q.referenceAnswer,
          sources: [],
          commonMistakes: q.commonMistakes ?? [],
        })
        break
      }
      case 'interviewer': {
        if (!req.messages.some((m) => m.role === 'tool') && task.allowTool !== false) {
          toolCalls = [
            {
              id: `call_${Date.now().toString(36)}`,
              name: 'kb.search',
              args: { query: task.question?.stem?.slice(0, 40) ?? '知识库', topK: 4 },
            },
          ]
          break
        }
        if (task.kind === 'hint') {
          const hints = [
            '先从目标与约束说起，再给失败路径。',
            '可以分三段：重试、死信、对账；每一段都说明时延目标。',
            '一致性等级要和业务绑定：订单、账务必须强一致，资料类可以最终一致。',
          ]
          text = ''
          await emit(hints[Math.min(2, Math.max(0, (task.level ?? 1) - 1))])
          break
        }
        if (task.kind === 'followup') {
          const direction = task.direction ?? '失败路径与对账闭环'
          await emit(`你提到的是方案层面。我想再往下走一层：围绕「${direction}」，具体会怎么设计？请给出可执行的步骤和失败时的收敛方式。`)
          break
        } else if (task.first) {
          const en = localeOf(req) === 'en-US'
          await emit(`${en ? "Let's begin. " : '我们开始。'}${task.question?.stem ?? (en ? 'Please introduce yourself first.' : '请先做一个自我介绍。')}`)
          break
        } else {
          await emit(`${localeOf(req) === 'en-US' ? 'Good. Next question. ' : '好，我们进入下一题。'}${task.question?.stem ?? ''}`)
          break
        }
        break
      }
      case 'turn-analyst': {
        text = JSON.stringify(analyst(task))
        break
      }
      case 'judge': {
        text = JSON.stringify(judge(task))
        break
      }
      case 'coach': {
        const locale = localeOf(req)
        const en = locale === 'en-US'
        const rubric = loadRubric(task.skill ?? 'fundamentals-interview')?.dimensions ?? []
        const questions: any[] = task.scores ?? []
        const avg = questions.length ? Math.round(questions.reduce((a, b) => a + b.score, 0) / questions.length) : 60
        const worst = [...questions].sort((a, b) => a.score - b.score)[0]
        const best = [...questions].sort((a, b) => b.score - a.score)[0]
        text = JSON.stringify({
          score: avg,
          verdict: en
            ? avg >= 80
              ? 'Ready for the next round'
              : avg >= 70
                ? 'Needs more work'
                : 'Practise again'
            : avg >= 80
              ? '建议进入下一轮'
              : avg >= 70
                ? '需要加强'
                : '建议再练一轮',
          summary: en
            ? `Average ${avg}. Structure is clear; the main gap is still the failure path and trade-offs in ${worst?.topic ?? 'the project round'}.`
            : `本场平均 ${avg} 分。整体结构清楚，${worst?.topic ?? '项目题'} 的失败路径与权衡仍然是主要短板。`,
          strengths: en
            ? [
                `Covered the mechanism and its cost in ${best?.topic ?? 'the fundamentals round'}.`,
                'Answers were structured and led with the conclusion.',
                'Responded to follow-ups without dodging.',
              ]
            : [
                `${best?.topic ?? '八股'}部分能主动补充机制与代价。`,
                '回答有结构，能先给结论。',
                '对追问的响应及时，没有回避问题。',
              ],
          improvements: en
            ? [
                `Missing an executable failure path and reconciliation loop for ${worst?.topic ?? 'the project round'}.`,
                'Edge cases and quantified evidence can be stronger.',
                'Replace "eventual consistency is fine" with business metrics and quantified risk.',
              ]
            : [
                `${worst?.topic ?? '项目题'}缺少可执行的失败路径与对账闭环。`,
                '边界条件与量化依据仍可加强。',
                '可以把「最终一致可以接受」换成业务指标与风险量化。',
              ],
          typeScores: [
            { label: en ? 'Fundamentals' : '八股文', value: Math.min(95, avg + 4) },
            { label: en ? 'Project' : '项目', value: Math.max(50, avg - 5) },
            { label: 'Coding', value: Math.max(50, avg - 2) },
          ],
          dimensions: rubric.length
            ? rubric.map((d, i) => ({
                name: en ? d.nameEn ?? d.name : d.name,
                value: i === 0 ? Math.min(95, avg + 3) : Math.max(40, avg - i * 3),
                previous: Math.max(38, avg - i * 3 - 3),
              }))
            : [
                { name: en ? 'Correctness' : '正确性', value: Math.min(95, avg + 3), previous: Math.max(50, avg - 2) },
                { name: en ? 'Technical depth' : '技术深度', value: Math.max(45, avg - 2), previous: Math.max(45, avg - 5) },
                { name: en ? 'Structure' : '表达结构', value: Math.min(95, avg + 2), previous: Math.max(45, avg - 3) },
                { name: en ? 'Trade-offs' : '权衡意识', value: Math.max(40, avg - 8), previous: Math.max(40, avg - 10) },
              ],
        })
        break
      }
      case 'memory-curator': {
        const report = task.report ?? {}
        text = JSON.stringify({
          episode: report.summary ?? '本场面试完成。',
          importance: report.score < 75 ? 0.8 : 0.55,
          facts: [
            {
              text: `本场最薄弱的考点是「${report.questions?.[0]?.topic ?? '项目'}」。`,
              entity: report.questions?.[0]?.topic ?? '项目',
              confidence: 0.8,
            },
          ],
          reflection: '下一次先给结论与失败路径，再补实现细节。',
        })
        break
      }
      default: {
        text = '（mock）'
      }
    }

    const u = usage(req, text)
    return {
      text,
      toolCalls,
      usage: u,
      engine: 'mock',
      model: req.tier === 'strong' ? 'mock-strong' : req.tier === 'fast' ? 'mock-fast' : 'mock-cheap',
      protocol: 'mock',
      finishReason: toolCalls.length ? 'tool_calls' : 'stop',
    }
  }
}
