import type { ReportQuestion, SessionReport } from '../api/types'

/**
 * Pure view logic for the report screen.
 *
 * Extracted from `LiveReport.tsx` so it can be tested without a DOM: the two things that went
 * wrong there were both in this layer (a citation index built from a field the server never
 * sends, and an export that printed `undefined` for a reference answer), and neither is about
 * rendering.
 */

export interface CitationRefView {
  id: string
  kind?: string
  label?: string
}

export type CitationIndex = Record<string, CitationRefView>

/**
 * Id → label map for inline citations.
 *
 * Built from the report's own per-question sources plus anything the caller resolved from the
 * KB. The renderer receives this; when it is empty it prints the text unchanged, which is why a
 * wrong index is invisible rather than loud — hence the tests.
 */
export function buildCitationIndex(report: SessionReport | null, resolved: CitationIndex = {}): CitationIndex {
  const index: CitationIndex = {}
  for (const q of report?.questions ?? []) {
    for (const src of q.sources ?? []) {
      if (src?.id) index[src.id] = { id: src.id, kind: src.kind, label: src.label }
    }
  }
  // Resolved labels win: they may carry a better title than the stored source row.
  for (const [id, ref] of Object.entries(resolved)) {
    if (id && ref?.id) index[id] = ref
  }
  return index
}

/** Source ids cited in the report's prose, so the caller knows what still needs resolving. */
export function citedIdsInProse(report: SessionReport | null): string[] {
  if (!report) return []
  const text = [
    report.summary ?? '',
    ...(report.strengths ?? []),
    ...(report.improvements ?? []),
    ...(report.questions ?? []).flatMap((q) => [q.answer ?? '', q.referenceAnswer?.text ?? '']),
  ].join('\n')
  return [...new Set(text.match(/\b([KSL]\d{1,5}|S[0-9a-f]{8,12})\b/gi) ?? [])]
}

export interface MarkdownContext {
  session?: { title?: string; startedAt?: string | null } | null
  versionHash?: string | null
  versionMeta?: { services?: { chatFast?: string; chatStrong?: string }; difficulty?: number | string } | null
  versionSignature?: string | null
}

/**
 * The Markdown the user exports and shares.
 *
 * Rules that matter: a missing reference answer must read as "（无）" rather than an empty line,
 * a question with no key points must not print a dangling "要点：" header, and every number that
 * can be absent falls back to 0 instead of `undefined`.
 */
export function reportToMarkdown(report: SessionReport, ctx: MarkdownContext = {}): string {
  const lines: string[] = [
    `# ${ctx.session?.title ?? '面试报告'}`,
    '',
    `- 日期：${ctx.session?.startedAt ?? ''}`,
    `- 总分：${report.score ?? 0}`,
    `- 建议：${report.verdict ?? ''}`,
    `- 模型调用：${report.tokens ?? 0} tokens · $${Number(report.costUsd ?? 0).toFixed(4)}`,
  ]
  if (report.citationCoverage != null) lines.push(`- 引用覆盖：${report.citationCoverage}%`)
  if (ctx.versionHash) lines.push(`- 报告指纹：${ctx.versionHash}`)
  if (ctx.versionMeta?.services) {
    lines.push(
      `- 服务档位：${ctx.versionMeta.services.chatFast ?? '—'} / ${ctx.versionMeta.services.chatStrong ?? '—'} · 难度 ${ctx.versionMeta.difficulty ?? '—'}`,
    )
  }
  if (ctx.versionSignature) lines.push(`- 报告签名：${ctx.versionSignature.slice(0, 16)}…`)

  lines.push('', '## 总评', report.summary ?? '', '', '## 亮点')
  for (const x of report.strengths ?? []) lines.push(`- ${x}`)
  lines.push('', '## 改进')
  for (const x of report.improvements ?? []) lines.push(`- ${x}`)
  lines.push('', '## 逐题回顾')

  for (const q of report.questions ?? []) lines.push(...questionMarkdown(q))
  return lines.join('\n')
}

function questionMarkdown(q: ReportQuestion): string[] {
  const out: string[] = ['', `### ${q.topic} · ${q.score} 分`, '', q.stem, '', '作答：', q.answer ?? '']
  const points = q.keyPoints ?? []
  if (points.length) {
    out.push('', '要点：')
    for (const k of points) out.push(`- [${k.verdict}] ${k.point} · ${k.evidence}`)
  }
  out.push('', '参考答案：', q.referenceAnswer?.text || '（无）')
  if (q.codeReview?.verdict) out.push('', `代码评审：${q.codeReview.verdict}`)
  if (q.objective) {
    out.push(`测试：${q.objective.testsPassed}/${q.objective.testsTotal} 通过 · 提示 ${q.objective.hintsUsed} 次`)
  }
  return out
}

/** Human label for how well a question is cited, used by the coverage chips. */
export function citationTone(coverage: number | null | undefined): 'ok' | 'warn' {
  return Number(coverage ?? 0) >= 60 ? 'ok' : 'warn'
}
