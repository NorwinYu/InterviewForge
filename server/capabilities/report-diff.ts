/* Cross-report diff used by session and version comparison. */

export function buildReportDiff(ra: any, rb: any) {
  const labels = new Set<string>([...(ra.typeScores ?? []).map((x: any) => x.label), ...(rb.typeScores ?? []).map((x: any) => x.label)])
  const typeScores = [...labels].map((label) => {
    const av = Number((ra.typeScores ?? []).find((x: any) => x.label === label)?.value ?? 0)
    const bv = Number((rb.typeScores ?? []).find((x: any) => x.label === label)?.value ?? 0)
    return { label, from: av, to: bv, delta: bv - av }
  })
  const dimNames = new Set<string>([...(ra.dimensions ?? []).map((x: any) => x.name), ...(rb.dimensions ?? []).map((x: any) => x.name)])
  const dimensions = [...dimNames].map((name) => {
    const av = Number((ra.dimensions ?? []).find((x: any) => x.name === name)?.value ?? 0)
    const bv = Number((rb.dimensions ?? []).find((x: any) => x.name === name)?.value ?? 0)
    return { name, from: av, to: bv, delta: bv - av }
  })
  // Match by question id first, then by topic: a retry with freshly generated questions has
  // different ids, and treating every row as "0 in the new session" reads like a wipeout.
  const used = new Set<string>()
  const questions = (ra.questions ?? []).map((qa: any) => {
    let qb = (rb.questions ?? []).find((x: any) => x.questionId === qa.questionId)
    if (!qb && qa.topic) qb = (rb.questions ?? []).find((x: any) => !used.has(x.questionId) && x.topic === qa.topic)
    if (qb) used.add(qb.questionId)
    const comparable = Boolean(qb)
    const keyPoints = (qa.keyPoints ?? []).map((ka: any) => {
      const kb = (qb?.keyPoints ?? []).find((x: any) => x.point === ka.point)
      return {
        point: ka.point,
        fromVerdict: ka.verdict,
        toVerdict: kb?.verdict ?? '（缺失）',
        fromEvidence: ka.evidence,
        toEvidence: kb?.evidence,
        changed: ka.verdict !== kb?.verdict,
      }
    })
    return {
      questionId: qa.questionId,
      topic: qa.topic,
      fromScore: qa.score,
      toScore: comparable ? Number(qb!.score ?? 0) : null,
      delta: comparable ? Number(qb!.score ?? 0) - Number(qa.score ?? 0) : null,
      comparable,
      keyPoints,
    }
  })
  const deltaScore = Number(rb.score ?? 0) - Number(ra.score ?? 0)
  const changedQuestions = questions.filter((q: any) => q.delta !== 0).length
  const changedKeyPoints = questions.reduce((n: number, q: any) => n + q.keyPoints.filter((k: any) => k.changed).length, 0)
  const improved = dimensions.filter((d: any) => d.delta > 0).length
  const declined = dimensions.filter((d: any) => d.delta < 0).length
  const summary =
    deltaScore === 0 && changedQuestions === 0 && changedKeyPoints === 0
      ? '两场在总分、维度与逐题证据上完全一致。'
      : `总分 ${Number(ra.score ?? 0)} → ${Number(rb.score ?? 0)}（${deltaScore > 0 ? '+' : ''}${deltaScore}）；${improved} 个维度提升、${declined} 个维度下降；${changedQuestions} 道题分数变化，${changedKeyPoints} 个要点判定变化。`
  return { deltaScore, summary, typeScores, dimensions, questions }
}
