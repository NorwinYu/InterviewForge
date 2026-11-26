import fs from 'node:fs'
import type { ProfileStore } from '../store/profile-store'
import { json } from '../db'

export interface JudgeLabel {
  sessionId: string
  questionId: string
  score: number
  note?: string
}

export function parseLabels(file: string): JudgeLabel[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, i) => {
      const row = JSON.parse(line)
      if (!row.sessionId || !row.questionId || typeof row.score !== 'number') {
        throw new Error(`line ${i + 1}: expected {"sessionId","questionId","score"}`)
      }
      return { sessionId: String(row.sessionId), questionId: String(row.questionId), score: Number(row.score), note: row.note }
    })
}

function ranks(values: number[]) {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v)
  const out = new Array<number>(values.length)
  order.forEach((entry, idx) => {
    out[entry.i] = idx + 1
  })
  return out
}

function spearman(a: number[], b: number[]) {
  if (a.length < 2) return 0
  const ra = ranks(a)
  const rb = ranks(b)
  const n = a.length
  const mean = (n + 1) / 2
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < n; i += 1) {
    num += (ra[i] - mean) * (rb[i] - mean)
    da += (ra[i] - mean) ** 2
    db += (rb[i] - mean) ** 2
  }
  return da && db ? num / Math.sqrt(da * db) : 0
}

/** Compare stored question scores against human labels. */
export function calibrateJudge(store: ProfileStore, labels: JudgeLabel[]) {
  const rows: { sessionId: string; questionId: string; human: number; model: number; delta: number }[] = []
  let missing = 0
  for (const label of labels) {
    const session = store.getSession(label.sessionId)
    if (!session?.report) {
      missing += 1
      continue
    }
    const report = json<any>(session.report, {})
    const q = (report.questions ?? []).find((x: any) => x.questionId === label.questionId)
    if (!q) {
      missing += 1
      continue
    }
    rows.push({ sessionId: label.sessionId, questionId: label.questionId, human: label.score, model: Number(q.score), delta: Number(q.score) - label.score })
  }
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
  const mae = mean(rows.map((r) => Math.abs(r.delta)))
  const bias = mean(rows.map((r) => r.delta))
  return {
    labels: labels.length,
    matched: rows.length,
    missing,
    mae,
    bias,
    maxError: rows.length ? Math.max(...rows.map((r) => Math.abs(r.delta))) : 0,
    correlation: spearman(rows.map((r) => r.human), rows.map((r) => r.model)),
    rows,
  }
}
