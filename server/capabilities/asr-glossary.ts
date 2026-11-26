import type { ProfileStore } from '../store/profile-store'

const BUILTIN: [string, string][] = [
  ['Register', 'Redis'],
  ['register', 'Redis'],
  ['重鞋', '重写'],
  ['負置', '复制'],
  ['權量', '全量'],
  ['靠輩', '拷贝'],
  ['字進程', '子进程'],
  ['毛点', '锚点'],
  ['对帐', '对账'],
  ['幂等等', '幂等'],
  ['死信箱', '死信'],
  ['雪崩效应', '缓存雪崩'],
  ['读视图', 'Read View'],
  ['重写缓冲', '重写缓冲区'],
]

function editDistance(a: string, b: string) {
  const s = [...a]
  const t = [...b]
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i)
  for (let i = 1; i <= s.length; i += 1) {
    const cur = [i]
    for (let j = 1; j <= t.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[t.length]
}

/** Collapse spaced-out Latin acronyms such as "A O F" or "M V C C". */
export function collapseAcronyms(text: string) {
  return text.replace(/\b(?:[A-Za-z]\s){1,5}[A-Za-z]\b/g, (m) => {
    const joined = m.replace(/\s+/g, '')
    return joined.length >= 2 && /^[A-Za-z]+$/.test(joined) ? joined.toUpperCase() : m
  })
}

/** Knowledge-base terms used to correct near-miss technical words. */
export function glossaryTerms(store: ProfileStore): string[] {
  const rows = store.db
    .prepare('SELECT DISTINCT name FROM kb_collections')
    .all() as any[]
  const kps = store.db.prepare('SELECT DISTINCT kp_id FROM learner_kp').all() as any[]
  const headings = store.db.prepare('SELECT DISTINCT heading FROM kb_chunks WHERE heading IS NOT NULL').all() as any[]
  const terms = new Set<string>()
  for (const row of headings) {
    for (const part of String(row.heading ?? '').split(/[·:：|/›]/)) {
      const t = part.trim()
      if (t.length >= 3 && t.length <= 24 && /[A-Za-z]/.test(t)) terms.add(t)
    }
  }
  for (const row of kps) {
    for (const part of String(row.kp_id).split('·')) {
      const t = part.trim()
      if (t.length >= 3 && /[A-Za-z]/.test(t)) terms.add(t)
    }
  }
  for (const row of rows) {
    const t = String(row.name ?? '').trim()
    if (t.length >= 3 && t.length <= 12) terms.add(t)
  }
  return [...terms]
}

export function customGlossary(store: ProfileStore): [string, string][] {
  const row = store.db.prepare("SELECT value FROM settings WHERE key = 'asr.glossary'").get() as any
  return String(row?.value ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((pair) => {
      const [from, to] = pair.split('=>').map((s) => s.trim())
      return [from, to] as [string, string]
    })
    .filter(([from, to]) => from && to)
}

export interface CorrectionReport {
  text: string
  applied: { from: string; to: string; kind: 'map' | 'term' | 'acronym' }[]
}

/** Deterministic post-ASR correction: acronyms, curated homophones, then KB fuzzy terms. */
export function correctTranscript(store: ProfileStore, text: string): CorrectionReport {
  const applied: CorrectionReport['applied'] = []
  let out = collapseAcronyms(text)
  if (out !== text) applied.push({ from: text, to: out, kind: 'acronym' })

  for (const [from, to] of [...BUILTIN, ...customGlossary(store)]) {
    if (out.includes(from)) {
      out = out.split(from).join(to)
      applied.push({ from, to, kind: 'map' })
    }
  }

  for (const term of glossaryTerms(store)) {
    const lower = out.toLowerCase()
    const candidates = new Set<string>()
    const re = /[A-Za-z][A-Za-z0-9_.-]{2,}/g
    for (const m of out.match(re) ?? []) candidates.add(m)
    for (const cand of candidates) {
      if (cand === term) continue
      if (cand.toLowerCase() === term.toLowerCase()) {
        out = out.split(cand).join(term)
        applied.push({ from: cand, to: term, kind: 'term' })
        continue
      }
      if (cand.length >= 3 && Math.abs(cand.length - term.length) <= 1 && editDistance(cand.toLowerCase(), term.toLowerCase()) <= 1) {
        out = out.split(cand).join(term)
        applied.push({ from: cand, to: term, kind: 'term' })
      }
    }
    if (!lower.includes(term.toLowerCase())) continue
  }

  return { text: out, applied }
}
