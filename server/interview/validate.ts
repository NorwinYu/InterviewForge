import type { Question } from '../kernel/types'
import { languageAvailability } from '../capabilities/code-multi'

/**
 * Real models emit `sources` as bare ids (`["K7"]`) or as `{id,label}` objects, while the
 * ledger expects SourceRef objects. Without this every claim came out as "invalid" with a
 * null source id, which broke the whole provenance chain for real sessions.
 */
function normalizeRefs(input: any): { id: string; kind: 'kb' | 'llm'; label?: string }[] {
  if (!Array.isArray(input)) return []
  const out: { id: string; kind: 'kb' | 'llm'; label?: string }[] = []
  for (const raw of input) {
    if (typeof raw === 'string' && raw.trim()) {
      const id = raw.trim()
      // Model-knowledge refs are conventionally L01 / llm; anything else is a local id.
      out.push({ id, kind: /^(L\d+|llm|model)$/i.test(id) ? 'llm' : 'kb' })
      continue
    }
    if (raw && typeof raw === 'object') {
      const id = String(raw.id ?? raw.ref ?? raw.sourceId ?? raw.source ?? '').trim()
      if (!id) continue
      const kind = raw.kind === 'llm' || /^(L\d+|llm|model)$/i.test(id) ? 'llm' : 'kb'
      out.push({ id, kind, label: typeof raw.label === 'string' ? raw.label : undefined })
    }
  }
  return out
}

/** Languages that are actually runnable on this host. */
function availableLanguages(): string[] {
  const a = languageAvailability() as Record<string, boolean>
  return Object.keys(a).filter((k) => a[k])
}

/** Map real-model output shapes onto our Question shape before validation. */
export function normalizeQuestion(raw: any, item?: any): any {
  if (!raw || typeof raw !== 'object') return raw
  const stem = raw.stem ?? raw.question ?? raw.questionText ?? raw.prompt ?? raw.text
  const type = raw.type ?? item?.type ?? 'fundamentals'
  const points = raw.keyPoints ?? raw.scoringPoints ?? raw.points ?? raw.rubricPoints
  const keyPoints = Array.isArray(points)
    ? points
        .map((k: any) =>
          typeof k === 'string'
            ? { point: k, weight: undefined }
            : {
                point: k?.point ?? k?.text ?? k?.name ?? k?.keyPoint,
                weight: k?.weight,
                sources: normalizeRefs(k?.sources ?? k?.basis),
              },
        )
        .filter((k: any) => k.point && String(k.point).trim())
    : []
  const ref = raw.referenceAnswer ?? raw.reference ?? raw.answer ?? raw.modelAnswer
  const referenceAnswer =
    typeof ref === 'string'
      ? { text: ref, sources: [] }
      : ref && typeof ref === 'object'
        ? { text: ref.text ?? ref.answer ?? ref.content ?? '', sources: normalizeRefs(ref.sources) }
        : { text: '', sources: [] }
  let coding = raw.coding ?? undefined
  if (type === 'coding' && coding && typeof coding === 'object') {
    const ctests = Array.isArray(coding.tests) ? coding.tests : []
    const sig = typeof coding.signature === 'string' ? coding.signature.trim() : ''
    // Reconcile an inconsistent mode/signature pair (LLMs often say mode=function for a class).
    const declared = coding.mode === 'stdin' ? 'stdin' : coding.mode === 'class' ? 'class' : 'function'
    const mode = declared === 'stdin' ? 'stdin' : /^class\s/.test(sig) ? 'class' : declared
    let lang = ['python', 'javascript', 'cpp', 'java'].includes(coding.language) ? coding.language : 'python'
    // Never hand a candidate a language this host cannot run.
    if (!availableLanguages().includes(lang)) lang = 'python'
    coding = {
      language: lang,
      mode,
      signature: typeof coding.signature === 'string' ? coding.signature : undefined,
      starter: typeof coding.starters?.[lang] === 'string' ? coding.starters[lang] : typeof coding.starter === 'string' ? coding.starter : (coding.signature ? `${coding.signature}\n    pass\n` : ''),
      // Keep every language's skeleton: the candidate may switch language, and the harness
      // shape differs (a free function in C++, a class method in Java). Without this the
      // editor kept Python code while running g++/javac.
      starters:
        coding.starters && typeof coding.starters === 'object'
          ? Object.fromEntries(
              Object.entries(coding.starters).filter(([k, v]) => ['python', 'javascript', 'cpp', 'java'].includes(k) && typeof v === 'string'),
            )
          : undefined,
      tests: ctests.map((t: any) => ({
        id: String(t.id ?? `t${ctests.indexOf(t) + 1}`),
        args: Array.isArray(t.args) ? t.args : undefined,
        ops: Array.isArray(t.ops) ? t.ops : undefined,
        arguments: Array.isArray(t.arguments) ? t.arguments : undefined,
        input: t.input,
        expected: t.expected,
        hidden: Boolean(t.hidden),
        // Keep the semantic checker and the stress-case descriptor: the harness needs both.
        check: t.check === 'two_sum' ? 'two_sum' : undefined,
        perf:
          t.perf && ['range_sum', 'sorted_array', 'lru_ops', 'two_sum'].includes(t.perf.kind) && Number(t.perf.n) > 0
            ? { kind: t.perf.kind, n: Number(t.perf.n), q: t.perf.q === undefined ? undefined : Number(t.perf.q), seed: Number(t.perf.seed ?? 0) }
            : undefined,
      })),
      timeLimitMs: Number(coding.timeLimitMs) > 0 ? Number(coding.timeLimitMs) : undefined,
      memoryLimitMb: Number(coding.memoryLimitMb) > 0 ? Number(coding.memoryLimitMb) : undefined,
    }
  }
  return {
    ...raw,
    coding,
    stem: typeof stem === 'string' ? stem.trim() : stem,
    type,
    // `topic` is a label, not the question: a generator that puts the whole stem here turns
    // the heatmap and the topic list into paragraphs. Keep it short and specific.
    topic: shortenTopic(raw.topic ?? raw.title ?? item?.topic, raw.stem ?? item?.topic),
    difficulty: raw.difficulty ?? item?.difficulty ?? 3,
    keyPoints,
    referenceAnswer,
    commonMistakes: raw.commonMistakes ?? raw.mistakes ?? [],
    sources: normalizeRefs(raw.sources),
    knowledgePointIds: raw.knowledgePointIds ?? (raw.knowledgePointId ? [raw.knowledgePointId] : item?.knowledgePointId ? [item.knowledgePointId] : []),
  }
}

/**
 * A topic label reads well at 4–20 characters ("线程池任务提交"). When the generator returns the
 * whole question instead, cut at a natural boundary so the label still means something.
 */
export function shortenTopic(value: unknown, stem?: unknown): string {
  const text = String(value ?? '').trim()
  if (!text) return String(stem ?? '').trim().slice(0, 24)
  if (text.length <= 24) return text
  // Prefer the part before a colon or the first clause: "A：B，C" → "A".
  const head = text.split(/[：:]/)[0].trim()
  if (head.length >= 4 && head.length <= 24) return head
  const clause = text.split(/[，,；;（(]/)[0].trim()
  if (clause.length >= 4 && clause.length <= 24) return clause
  // Cut at a space when there is one, so "ThreadPoolExecutor 的四级判定…" does not end mid-word.
  const limit = 20
  const cut = text.slice(0, limit)
  const space = cut.lastIndexOf(' ')
  const base = space > 6 ? cut.slice(0, space) : cut
  return `${base.replace(/[\s、：:·]+$/, '')}…`
}

export function validateQuestion(q: any): string[] {
  const issues: string[] = []
  if (!q || typeof q !== 'object') return ['question is not an object']

  if (!q.stem || String(q.stem).trim().length < 8) issues.push('stem too short')
  if (!['fundamentals', 'project', 'coding', 'behavioral'].includes(q.type)) issues.push('invalid type')
  if (!q.topic || String(q.topic).trim().length < 1) issues.push('missing topic')
  if (!Number.isFinite(Number(q.difficulty)) || Number(q.difficulty) < 1 || Number(q.difficulty) > 5) issues.push('invalid difficulty')
  if (!Array.isArray(q.keyPoints) || q.keyPoints.length < 2) issues.push('needs at least 2 key points')
  if (Array.isArray(q.keyPoints)) {
    for (const kp of q.keyPoints) {
      if (!kp?.point || !String(kp.point).trim()) issues.push('key point missing text')

    }
  }
  const refText = typeof q.referenceAnswer === 'string' ? q.referenceAnswer : q.referenceAnswer?.text
  if (!refText || !String(refText).trim()) issues.push('missing reference answer')
  if (q.type === 'coding') {
    if (!q.coding || typeof q.coding !== 'object') issues.push('coding type requires a coding spec')
    else {
      const t = q.coding.tests
      if (!Array.isArray(t) || t.length < 1) issues.push('coding.tests must have at least 1 case')
      else if (t.some((x: any) => !x || (!('expected' in x) && !x.perf))) issues.push('coding test missing expected')
      else if (q.coding.mode === 'class' && t.some((x: any) => !Array.isArray(x.ops) || !x.ops.length)) issues.push('class mode requires test.ops')
      else if (q.coding.mode === 'function' && t.some((x: any) => x.ops)) issues.push('function mode tests should use args, not ops')
      if (!q.coding.starter) issues.push('coding.starter missing')
    }
  }
  return issues
}

export function assertQuestion(q: any): Question {
  const issues = validateQuestion(q)
  if (issues.length) throw new Error(`invalid question: ${issues.join(', ')}`)
  return q as Question
}


export function validatePlan(plan: any): string[] {
  const issues: string[] = []
  if (!plan || typeof plan !== 'object') return ['plan is not an object']
  if (!Array.isArray(plan.items) || plan.items.length === 0) issues.push('plan has no items')
  if (Array.isArray(plan.items)) {
    for (const item of plan.items) {
      if (!['fundamentals', 'project', 'coding', 'behavioral'].includes(item?.type)) issues.push('invalid plan item type')
      if (!item?.topic || !String(item.topic).trim()) issues.push('plan item missing topic')
      if (!item?.knowledgePointId || !String(item.knowledgePointId).trim()) issues.push('plan item missing knowledgePointId')
      const d = Number(item?.difficulty ?? 3)
      if (!Number.isFinite(d) || d < 1 || d > 5) issues.push('plan item invalid difficulty')
    }
  }
  return issues
}

export function assertPlan(plan: any) {
  const issues = validatePlan(plan)
  if (issues.length) throw new Error(`invalid plan: ${issues.slice(0, 3).join(', ')}`)
  return plan
}


/**
 * Judge output problems split by severity.
 *
 * `fatal` means the score itself is unusable, so the engine substitutes a neutral one.
 * `cosmetic` means an optional field has the wrong shape: drop that field and keep the
 * model's actual judgment. Treating cosmetic problems as fatal threw away valid scores —
 * a string `codeReview` on a fundamentals question was enough to replace the whole result
 * with a hardcoded 50.
 */
export function judgeScoreIssues(raw: any): { fatal: string[]; cosmetic: string[] } {
  const fatal: string[] = []
  const cosmetic: string[] = []
  if (!raw || typeof raw !== 'object') return { fatal: ['score is not an object'], cosmetic }
  const score = Number(raw.score)
  if (!Number.isFinite(score) || score < 0 || score > 100) fatal.push('score out of range')
  if (!['high', 'medium', 'low'].includes(raw.confidence)) cosmetic.push('invalid confidence')
  if (!Array.isArray(raw.keyPoints) || raw.keyPoints.length === 0) {
    fatal.push('missing key points')
  } else {
    for (const kp of raw.keyPoints) {
      if (!kp?.point) fatal.push('key point missing point')
      if (!['hit', 'partial', 'miss'].includes(kp?.verdict)) cosmetic.push('invalid key point verdict')
    }
  }
  if (raw.dimensions !== undefined && !Array.isArray(raw.dimensions)) cosmetic.push('dimensions must be an array')
  if (raw.codeReview !== undefined && (!raw.codeReview || typeof raw.codeReview !== 'object')) {
    cosmetic.push('codeReview must be an object')
  } else if (raw.codeReview?.issues !== undefined && !Array.isArray(raw.codeReview.issues)) {
    cosmetic.push('codeReview.issues must be an array')
  }
  return { fatal, cosmetic }
}

export function validateJudgeScore(raw: any): string[] {
  const { fatal, cosmetic } = judgeScoreIssues(raw)
  return [...fatal, ...cosmetic]
}


export function validateCoachReport(raw: any): string[] {
  const issues: string[] = []
  if (!raw || typeof raw !== 'object') return ['report is not an object']
  const score = Number(raw.score)
  if (!Number.isFinite(score) || score < 0 || score > 100) issues.push('score out of range')
  if (!raw.summary || !String(raw.summary).trim()) issues.push('missing summary')
  for (const key of ['strengths', 'improvements', 'typeScores', 'dimensions']) {
    if (!Array.isArray(raw[key])) issues.push(`${key} must be an array`)
  }
  return issues
}

/**
 * A coach reply with one malformed optional field used to be thrown away entirely: the report
 * lost the model's verdict and its (accurate) summary and showed a generic sentence instead.
 * Keep every field that is actually usable and only substitute the broken ones.
 */
export function normalizeCoachReport(raw: any, questions: { score: number; topic?: string }[] = []) {
  const issues = validateCoachReport(raw)
  if (!issues.length) return raw
  const avg = questions.length ? Math.round(questions.reduce((a, b) => a + b.score, 0) / questions.length) : 60
  const score = Number(raw?.score)
  const summary = typeof raw?.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : '本场完成，报告由评分结果自动汇总。'
  const verdict = typeof raw?.verdict === 'string' && raw.verdict.trim() ? raw.verdict.trim() : avg >= 80 ? '建议进入下一轮' : avg >= 70 ? '需要加强' : '建议再练一轮'
  return {
    score: Number.isFinite(score) && score >= 0 && score <= 100 ? Math.round(score) : avg,
    verdict,
    summary,
    strengths: Array.isArray(raw?.strengths) ? raw.strengths : [],
    improvements: Array.isArray(raw?.improvements) ? raw.improvements : [],
    typeScores: Array.isArray(raw?.typeScores) ? raw.typeScores : [],
    dimensions: Array.isArray(raw?.dimensions) ? raw.dimensions : [],
    issues,
  }
}


export function validateAnalystOutput(raw: any): string[] {
  const issues: string[] = []
  if (!raw || typeof raw !== 'object') return ['analysis is not an object']
  const coverage = Number(raw.coverage)
  if (!Number.isFinite(coverage) || coverage < 0 || coverage > 1) issues.push('coverage out of range')
  // 同一件事模型有十几种说法（probe / follow_up / redirect / advance / next_question），
  // 只认两个字面值会把可用的分析整段丢掉。
  if (!coerceAction(raw.action)) issues.push('invalid action')
  if (!Array.isArray(raw.hits)) issues.push('hits must be an array')
  if (raw.summary !== undefined && typeof raw.summary !== 'string') issues.push('summary must be a string')
  return issues
}

/**
 * Models write the action in many shapes (`follow_up`, `FOLLOWUP`, `follow-up`, `advance`).
 * Rejecting the whole analysis over the spelling threw away a valid coverage estimate and
 * forced a follow-up even when the answer was complete.
 */
export function coerceAction(value: unknown): 'next' | 'followup' | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.toLowerCase().replace(/[\s_-]/g, '')
  // Vocabulary observed from the real model, not just the documented two words.
  if (
    ['followup', 'follow', 'deeper', 'deepen', 'probe', 'dig', 'askmore', 'askagain', 'reask', 'redirect', 'steer', 'clarify', '追问', '再问'].includes(v)
  ) {
    return 'followup'
  }
  if (['next', 'nextquestion', 'advance', 'moveon', 'continue', 'done', 'close', 'finish', 'proceed', 'pass', 'ok', '下一题', '继续'].includes(v)) {
    return 'next'
  }
  return undefined
}

/**
 * 覆盖率优先用「逐点命中的比例」算，而不是信任模型自评的那个数：hits 已经按 keyPoint 逐条
 * 判了 verdict，用它算出来的值可复现、可解释，也避免「自评 0.8 但一个点都没答」这种互相矛盾。
 * 只有在没有要点、或 hits 全是未知点时，才退回模型自评。
 */
export function coverageFromHits(
  hits: unknown,
  keyPoints: { point?: string }[] | undefined,
  fallback: number,
): number {
  const total = Array.isArray(keyPoints) ? keyPoints.filter((k) => String(k?.point ?? '').trim()).length : 0
  if (!total || !Array.isArray(hits) || !hits.length) return fallback
  let hit = 0
  for (const h of hits as any[]) {
    const verdict = String(h?.verdict ?? '').toLowerCase()
    if (verdict === 'hit' || verdict === 'partial') hit += verdict === 'hit' ? 1 : 0.5
  }
  const ratio = Math.max(0, Math.min(1, hit / total))
  return ratio
}

export function normalizeAnalystOutput(
  raw: any,
  question: { keyPoints?: { point: string }[] },
  followUps = 0,
  policy: { coverageNext: number; maxFollowUps: number } = { coverageNext: 0.62, maxFollowUps: 2 },
) {
  const issues = validateAnalystOutput(raw)
  const action = coerceAction(raw?.action)
  // 模型经常给百分数（45 表示 45%）。折回 0..1，而不是因为「超范围」把整段判断丢掉。
  const rawCoverage = Number(raw?.coverage)
  const declared = Number.isFinite(rawCoverage) && rawCoverage > 1 && rawCoverage <= 100 ? rawCoverage / 100 : rawCoverage
  const coverage = Number.isFinite(declared) ? (declared as number) : Number.NaN
  // 兜底分支没有可信的自评值：用逐点命中推算，比一律写死 0.3 更接近真实覆盖。
  const derived = coverageFromHits(raw?.hits, question.keyPoints, 0.3)
  // 没有校验问题时只把动作归一化：不返回 raw 会把 'follow_up' 原样透出，下游拿不到规范值。
  if (!issues.length) return action ? { ...raw, action } : raw
  const hitsOk = Array.isArray(raw?.hits)
  // A wrong action word alone is not a reason to discard the analysis.
  if (action && hitsOk && Number.isFinite(coverage) && coverage >= 0 && coverage <= 1) {
    return { ...raw, action, coverage, issues }
  }
  // No usable action word at all. The coverage estimate is still the model's judgement of how
  // much the answer covered, so derive the step from it instead of defaulting to a follow-up:
  // a strong answer used to get two extra "补充失败路径" rounds it did not need.
  if (hitsOk && Number.isFinite(coverage) && coverage >= 0 && coverage <= 1) {
    return { ...raw, coverage, action: coverage >= policy.coverageNext ? 'next' : followUps < policy.maxFollowUps ? 'followup' : 'next', issues }
  }
  return {
    coverage: derived,
    action: followUps < policy.maxFollowUps ? 'followup' : 'next',
    hits: (question.keyPoints ?? []).map((kp) => ({ point: kp.point, verdict: 'miss' })),
    direction: '请补充失败路径、边界条件与对账闭环。',
    summary: '分析输出不完整，已转为结构化追问。',
    issues,
  }
}


/** A stable, comparable key for "is this the same topic": trimmed, lowercased, spaces collapsed. */
export function normaliseSubject(subject: unknown, fallbackText: string): string {
  const raw = typeof subject === 'string' && subject.trim() ? subject : fallbackText
  return String(raw).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60)
}

export function validateCuratorOutput(raw: any): string[] {
  const issues: string[] = []
  if (!raw || typeof raw !== 'object') return ['curator output is not an object']
  if (raw.episode !== undefined && typeof raw.episode !== 'string') issues.push('episode must be a string')
  if (raw.reflection !== undefined && typeof raw.reflection !== 'string') issues.push('reflection must be a string')
  if (raw.facts !== undefined && !Array.isArray(raw.facts)) issues.push('facts must be an array')
  if (Array.isArray(raw.facts)) {
    for (const f of raw.facts) {
      if (!f?.text || typeof f.text !== 'string') issues.push('fact missing text')
      if (f?.confidence !== undefined && (Number(f.confidence) < 0 || Number(f.confidence) > 1)) issues.push('fact confidence out of range')
      if (f?.subject !== undefined && (typeof f.subject !== 'string' || f.subject.trim().length > 60)) issues.push('fact subject must be a short string')
    }
  }
  if (raw.importance !== undefined && (Number(raw.importance) < 0 || Number(raw.importance) > 1)) issues.push('importance out of range')
  return issues
}

/** 0..1 是契约；模型常给 0..100。折算而不是丢弃。 */
export function toUnit(value: unknown, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const scaled = n > 1 && n <= 100 ? n / 100 : n
  return Math.max(0, Math.min(1, scaled))
}

export function normalizeCuratorOutput(raw: any) {
  const issues = validateCuratorOutput(raw)
  if (!issues.length) return raw
  return {
    episode: typeof raw?.episode === 'string' ? raw.episode : undefined,
    importance: toUnit(raw?.importance, 0.6),
    reflection: typeof raw?.reflection === 'string' ? raw.reflection : undefined,
    facts: Array.isArray(raw?.facts)
      ? raw.facts
          .filter((f: any) => f && typeof f.text === 'string')
          .map((f: any) => ({
            ...f,
            confidence: toUnit(f.confidence, 0.7),
            // Without a subject two statements cannot be compared, so a missing one falls back to
            // the normalised text — imperfect, but better than every fact being its own island.
            subject: normaliseSubject(f.subject, f.text),
          }))
      : [],
    issues,
  }
}
