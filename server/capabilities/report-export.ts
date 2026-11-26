import type { ProfileStore } from '../store/profile-store'

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function markdownInline(s: string): string {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
}

/** Render a session report into a self-contained, print-ready HTML document. */
export function reportToHtml(report: Record<string, unknown>, session: Record<string, unknown>): string {
  const questions = (report.questions ?? []) as any[]
  const qs = questions
    .map((q) => {
      const kp = (q.keyPoints ?? []).map((k: any) => `<li>${markdownInline(esc(k.point))}<span class="dim">${esc(k.weight ?? '')}</span></li>`).join('')
      return `<section class="q">
        <h3>${esc(q.topic ?? '')} · ${esc(q.type ?? '')} · ${esc(q.score ?? '—')} 分</h3>
        <p class="stem">${markdownInline(esc(q.stem ?? ''))}</p>
        <div class="answer">${markdownInline(esc(q.answer ?? '')).replace(/\n/g, '<br>')}</div>
        ${kp ? `<h4>评分要点</h4><ul>${kp}</ul>` : ''}
        ${q.referenceAnswer ? `<h4>参考</h4><p class="dim">${markdownInline(esc(q.referenceAnswer))}</p>` : ''}
      </section>`
    })
    .join('')

  const strengths = ((report.strengths ?? []) as any[]).map((s) => `<li>${markdownInline(esc(s))}</li>`).join('')
  const improvements = ((report.improvements ?? []) as any[]).map((s) => `<li>${markdownInline(esc(s))}</li>`).join('')
  const dims = ((report.dimensions ?? []) as any[]).map((d) => {
    const w = Math.max(2, Math.min(100, Number(d.value) || 0))
    return `<div class="dim"><span>${esc(d.name)}</span><div class="bar"><i style="width:${w}%"></i></div><b>${esc(d.value)}</b></div>`
  }).join('')

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>面试报告 · ${esc(session.title ?? '')}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; color: #1a1a2e; margin: 40px; font-size: 13px; line-height: 1.6; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; border-bottom: 1px solid #ddd; padding-bottom: 6px; margin: 24px 0 10px; }
  h3 { font-size: 14px; margin: 12px 0 4px; }
  .meta { color: #666; font-size: 12px; }
  .head { display: flex; justify-content: space-between; align-items: flex-end; }
  .score { font-size: 40px; font-weight: 700; }
  .verdict { color: #555; }
  .row { display: flex; justify-content: space-between; padding: 3px 0; border-bottom: 1px dotted #eee; }
  .row .k { color: #888; }
  .q { border: 1px solid #e6e6e6; border-radius: 8px; padding: 12px 14px; margin: 10px 0; }
  .stem { font-weight: 600; }
  .answer { background: #f7f8fa; border-left: 3px solid #7a86b8; padding: 8px 12px; margin: 8px 0; border-radius: 0 6px 6px 0; }
  .dim { color: #999; font-size: 11px; margin-left: 6px; }
  .bar { display: inline-block; width: 160px; height: 8px; background: #eee; border-radius: 4px; vertical-align: middle; margin: 0 8px; }
  .bar i { display: block; height: 8px; background: #d3a066; border-radius: 4px; }
  .dim b { margin-left: 4px; }
  .dim { display: flex; align-items: center; margin: 4px 0; }
  ul { margin: 6px 0; padding-left: 20px; }
  code { background: #f0f0f3; padding: 1px 4px; border-radius: 3px; font-family: ui-monospace, Menlo, monospace; }
  .foot { margin-top: 32px; color: #aaa; font-size: 11px; }
  .kv { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-top: 10px; }
  .kv .cell { background: #f7f8fa; border-radius: 6px; padding: 8px; }
  .kv .cell b { display: block; font-size: 16px; }
</style></head><body>
  <div class="head"><div><h1>面试报告</h1><div class="meta">${esc(session.title ?? '')} · ${esc(session.startedAt ?? '')}</div></div><div class="score">${esc(report.score ?? '—')}</div></div>
  <div class="verdict">${esc(report.verdict ?? '')}</div>
  <div class="kv">
    <div class="cell"><b>${esc(report.costUsd ?? '0')}</b>成本 USD</div>
    <div class="cell"><b>${esc(report.tokens ?? '0')}</b>Tokens</div>
    <div class="cell"><b>${questions.length}</b>题目</div>
  </div>
  <h2>总评</h2><p>${markdownInline(esc(report.summary ?? ''))}</p>
  ${dims ? `<h2>维度</h2>${dims}` : ''}
  ${strengths ? `<h2>亮点</h2><ul>${strengths}</ul>` : ''}
  ${improvements ? `<h2>待提升</h2><ul>${improvements}</ul>` : ''}
  <h2>题目复盘</h2>${qs}
  <div class="foot">由 InterviewForge 生成 · 报告内容经过哈希与 HMAC 签名校验 · 仅供个人复盘</div>
</body></html>`
}

/** Render HTML to a PDF buffer via headless Chromium (playwright-core). Returns null when unavailable. */
export async function renderHtmlToPdf(html: string): Promise<Buffer | null> {
  try {
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({ channel: 'chrome', headless: true })
    try {
      const page = await browser.newPage()
      await page.setContent(html, { waitUntil: 'networkidle' })
      const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '24px', bottom: '24px', left: '24px', right: '24px' } })
      return pdf
    } finally {
      await browser.close()
    }
  } catch {
    return null
  }
}

/** Build the HTML for a session report (throws if no report). */
export function sessionReportHtml(store: ProfileStore, sessionId: string): { html: string; title: string } {
  const row = store.getSession(sessionId)
  if (!row) throw Object.assign(new Error('session not found'), { status: 404 })
  let report: Record<string, unknown> = {}
  try {
    report = row.report ? JSON.parse(row.report) : {}
  } catch {
    report = {}
  }
  if (!report || Object.keys(report).length === 0) throw Object.assign(new Error('本场尚未生成报告'), { status: 400 })
  const session = { title: row.title, startedAt: row.started_at, endedAt: row.ended_at }
  return { html: reportToHtml(report, session as any), title: row.title ?? 'report' }
}