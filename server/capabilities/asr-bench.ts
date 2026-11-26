import fs from 'node:fs'
import path from 'node:path'

/** Character edit distance (Levenshtein) used for CER. */
export function editDistance(a: string, b: string): number {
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

export function characterErrorRate(reference: string, hypothesis: string) {
  const ref = reference.replace(/\s+/g, '')
  const hyp = hypothesis.replace(/\s+/g, '')
  if (!ref.length) return 0
  return editDistance(ref, hyp) / ref.length
}

const TERMS = [
  'AOF', 'RDB', 'Redis', 'MySQL', 'MVCC', 'Kafka', 'CAP', 'fork', 'COW', 'manifest',
  'appendfsync', 'LRU', 'TTL', '线程池', '死信', '对账', '幂等', '双写', '隔离级别', '索引',
  '分片', '限流', '熔断', '降级', '一致性哈希', '本地消息表', '事务', '缓冲区',
]

/** Technical-term recall: terms present in the reference that also appear in the hypothesis. */
export function termAccuracy(reference: string, hypothesis: string) {
  const lowerRef = reference.toLowerCase()
  const lowerHyp = hypothesis.toLowerCase()
  const terms = TERMS.filter((t) => lowerRef.includes(t.toLowerCase()))
  const hits = terms.filter((t) => lowerHyp.includes(t.toLowerCase()))
  return { terms, hits, accuracy: terms.length ? hits.length / terms.length : 1 }
}

export interface BenchRow {
  file: string
  reference: string
  hypothesis: string
  cer: number
  engine: string
  referenceChars: number
  terms: string[]
  termHits: string[]
  termAccuracy: number
  latencyMs: number
  error?: string
}

/** Run the configured ASR engine over a directory of audio + sibling `.txt` references. */
export type Transcriber = (buffer: Buffer, filename: string) => Promise<{ text: string; engine: string }>

/** Run a transcriber over a directory of audio + sibling `.txt` references. */
export async function asrBench(dir: string, transcribe: Transcriber) {
  const audioExt = /\.(wav|mp3|m4a|webm|ogg|flac|aiff)$/i
  const files = fs.readdirSync(dir).filter((f) => audioExt.test(f)).sort()
  const rows: BenchRow[] = []
  for (const name of files) {
    const full = path.join(dir, name)
    const refFile = path.join(dir, `${name.replace(audioExt, '')}.txt`)
    const reference = fs.existsSync(refFile) ? fs.readFileSync(refFile, 'utf8').trim() : ''
    const term = termAccuracy(reference, '')
    try {
      const started = Date.now()
      const out = await transcribe(fs.readFileSync(full), name)
      const latencyMs = Date.now() - started
      const terms = termAccuracy(reference, out.text)
      rows.push({
        file: name,
        reference,
        hypothesis: out.text,
        cer: characterErrorRate(reference, out.text),
        engine: out.engine,
        referenceChars: reference.replace(/\s+/g, '').length,
        terms: terms.terms,
        termHits: terms.hits,
        termAccuracy: terms.accuracy,
        latencyMs,
      })
    } catch (err: any) {
      rows.push({ file: name, reference, hypothesis: '', cer: 1, engine: 'error', referenceChars: reference.length, terms: term.terms, termHits: [], termAccuracy: 0, latencyMs: 0, error: String(err?.message ?? err).slice(0, 200) })
    }
  }
  const scored = rows.filter((r) => r.referenceChars > 0 && !r.error)
  const weight = scored.reduce((a, b) => a + b.referenceChars, 0)
  const cer = weight ? scored.reduce((a, r) => a + r.cer * r.referenceChars, 0) / weight : 0
  const termTotal = scored.reduce((a, r) => a + r.terms.length, 0)
  const termHits = scored.reduce((a, r) => a + r.termHits.length, 0)
  const latencyMs = scored.length ? Math.round(scored.reduce((a, r) => a + r.latencyMs, 0) / scored.length) : 0
  return {
    files: rows.length,
    scored: scored.length,
    cer,
    termAccuracy: termTotal ? termHits / termTotal : 0,
    latencyMs,
    rows,
  }
}
