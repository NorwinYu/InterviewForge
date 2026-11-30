import { describe, expect, it } from 'vitest'
import type { ReportQuestion, SessionReport } from '../api/types'
import { buildCitationIndex, citedIdsInProse, citationTone, reportToMarkdown } from './report-view'

/**
 * These cover the layer where the report screen actually broke. Both defects were invisible in
 * the UI (chips quietly falling back to raw ids, an empty reference answer) because nothing
 * asserted on the values — only on "the page rendered".
 */

function question(over: Partial<ReportQuestion> = {}): ReportQuestion {
  return {
    questionId: 'q1',
    stem: '线程池的核心参数有哪些？',
    type: 'fundamentals',
    topic: '线程池',
    score: 7,
    confidence: 'high',
    answer: '核心线程数、最大线程数…（K12）',
    keyPoints: [{ point: '核心线程数', verdict: 'hit', evidence: '答出来了' }],
    referenceAnswer: { text: '核心线程数、最大线程数、队列、拒绝策略。', sources: [{ id: 'K12', kind: 'kb', label: '线程池' }] },
    improvements: [],
    sources: [{ id: 'K12', kind: 'kb', label: '线程池' }],
    ...over,
  }
}

function report(over: Partial<SessionReport> = {}): SessionReport {
  return { score: 7, verdict: '需要加强', summary: '整体一般（K12）', strengths: ['线程池参数'], improvements: ['补充证据'], questions: [question()], ...over }
}

describe('buildCitationIndex', () => {
  it('maps every source the report carries', () => {
    const index = buildCitationIndex(report())
    expect(index.K12).toEqual({ id: 'K12', kind: 'kb', label: '线程池' })
  })

  it('lets a resolved label improve on the stored one', () => {
    const index = buildCitationIndex(report(), { K12: { id: 'K12', kind: 'kb', label: '并发 · 线程池参数' } })
    expect(index.K12.label).toBe('并发 · 线程池参数')
  })

  it('skips entries without an id and tolerates a missing report', () => {
    const broken = report({ questions: [question({ sources: [{ id: '' } as any] })] })
    expect(buildCitationIndex(broken)).toEqual({})
    expect(buildCitationIndex(null)).toEqual({})
  })

  it('collects ids cited in prose so the caller knows what to resolve', () => {
    const ids = citedIdsInProse(report())
    // K12 appears in the summary and in the answer; it must be reported once.
    expect(ids).toEqual(['K12'])
    expect(citedIdsInProse(null)).toEqual([])
  })
})

describe('reportToMarkdown', () => {
  it('writes the reference answer, key points and code outcome', () => {
    const md = reportToMarkdown(
      report({
        questions: [
          question({
            codeReview: { verdict: '部分通过', issues: ['边界没处理'] },
            objective: { testsPassed: 2, testsTotal: 3, hintsUsed: 0, durationSec: 12 },
          }),
        ],
      }),
      { session: { title: '后端模拟面试', startedAt: '2026-11-30T00:00:00Z' } },
    )
    expect(md).toContain('# 后端模拟面试')
    expect(md).toContain('### 线程池 · 7 分')
    expect(md).toContain('- [hit] 核心线程数 · 答出来了')
    expect(md).toContain('核心线程数、最大线程数、队列、拒绝策略。')
    expect(md).toContain('代码评审：部分通过')
    expect(md).toContain('测试：2/3 通过')
    expect(md).not.toContain('undefined')
  })

  it('says "（无）" for a missing reference answer instead of printing a blank line', () => {
    const md = reportToMarkdown(report({ questions: [question({ referenceAnswer: null })] }))
    expect(md).toContain('参考答案：\n（无）')
  })

  it('does not leave a dangling key-points header when there are none', () => {
    const md = reportToMarkdown(report({ questions: [question({ keyPoints: [] })] }))
    expect(md).not.toContain('要点：')
  })

  it('falls back to zeros for the numbers a report may omit', () => {
    const md = reportToMarkdown({ score: 0, questions: [] } as SessionReport)
    expect(md).toContain('- 总分：0')
    expect(md).toContain('- 模型调用：0 tokens · $0.0000')
    expect(md).not.toContain('undefined')
    // Optional header lines are absent rather than empty placeholders.
    expect(md).not.toContain('报告指纹')
    expect(md).not.toContain('服务档位')
  })

  it('includes version fingerprint and service tiers when present', () => {
    const md = reportToMarkdown(report(), {
      versionHash: 'abc123',
      versionSignature: 'deadbeefdeadbeefdeadbeef',
      versionMeta: { services: { chatFast: 'deepseek-chat', chatStrong: 'deepseek-reasoner' }, difficulty: 3 },
    })
    expect(md).toContain('- 报告指纹：abc123')
    expect(md).toContain('deepseek-chat / deepseek-reasoner')
    expect(md).toContain('- 报告签名：deadbeefdeadbeef…')
  })
})

describe('citationTone', () => {
  it('marks 60% and above as ok, everything else as a warning', () => {
    expect(citationTone(60)).toBe('ok')
    expect(citationTone(59)).toBe('warn')
    expect(citationTone(null)).toBe('warn')
    expect(citationTone(undefined)).toBe('warn')
  })
})
