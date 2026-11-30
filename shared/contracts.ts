import { z } from 'zod'

/**
 * Wire contracts: the shapes the client actually consumes.
 *
 * Two failure modes are guarded here, and they are different:
 *
 *   1. **Runtime drift** — the route starts sending a different shape than the UI expects.
 *      `server/tests/contracts.test.ts` validates real DTOs against these schemas, so it fails
 *      in CI instead of in front of the user.
 *   2. **Type drift** — `types.ts` (hand-written for the client) and the server DTOs disagree.
 *      `src/api/contract-guard.ts` asserts both directions are assignable, so `tsc` fails.
 *
 * This is deliberately not "every endpoint": contracts earn their place by covering the objects
 * the UI reads field-by-field. Adding one is cheap; a schema nobody validates is decoration.
 */

const sparse = z.record(z.string(), z.unknown())

export const PhaseSchema = z.string().nullable()

export const QuestionSchema = z.object({
  id: z.string(),
  stem: z.string(),
  type: z.string(),
  topic: z.string(),
  difficulty: z.number(),
  keyPoints: z.array(z.object({ point: z.string() }).passthrough()).optional(),
  // Not a string: the server sends { text, sources } so the report can cite the answer.
  referenceAnswer: z.object({ text: z.string(), sources: z.array(sparse) }).nullable().optional(),
  sources: z.array(sparse).optional(),
  coding: sparse.nullable().optional(),
})

export const SessionCountersSchema = z.object({
  steps: z.number(),
  toolCalls: z.number(),
  tokens: z.number(),
  costUsd: z.number(),
})

export const SessionStateSchema = z.object({
  phase: PhaseSchema,
  index: z.number(),
  questions: z.array(QuestionSchema),
  answers: z.array(sparse),
  counters: SessionCountersSchema,
  hints: z.array(sparse),
  config: sparse,
  updatedAt: z.string().optional(),
})

/** One scored question inside a report — the shape the report screen reads field by field. */
export const ReportQuestionSchema = z.object({
  questionId: z.string(),
  stem: z.string(),
  type: z.string(),
  topic: z.string(),
  score: z.number(),
  confidence: z.string(),
  answer: z.string(),
  keyPoints: z.array(z.object({ point: z.string(), verdict: z.string(), evidence: z.string() }).passthrough()),
  referenceAnswer: z.object({ text: z.string(), sources: z.array(sparse) }).nullable(),
  improvements: z.array(z.string()),
  sources: z.array(sparse),
  objective: z
    .object({ testsPassed: z.number(), testsTotal: z.number(), hintsUsed: z.number(), durationSec: z.number() })
    .optional(),
  codeReview: z
    .object({ verdict: z.string().optional(), style: z.string().optional(), approach: z.string().optional(), edgeCases: z.string().optional(), issues: z.array(z.string()).optional() })
    .optional(),
  meta: sparse.optional(),
  dimensions: z.array(z.object({ name: z.string(), level: z.number(), rationale: z.string() })).optional(),
  unavailable: z.object({ reason: z.string() }).optional(),
})

export const ReportSchema = z
  .object({
    score: z.number(),
    verdict: z.string().optional(),
    summary: z.string().optional(),
    strengths: z.array(z.unknown()).optional(),
    improvements: z.array(z.unknown()).optional(),
    dimensions: z.array(z.unknown()).optional(),
    questions: z.array(ReportQuestionSchema).optional(),
    progress: sparse.optional(),
    costUsd: z.number().optional(),
    tokens: z.number().optional(),
  })
  .passthrough()

export const SessionDtoSchema = z.object({
  id: z.string(),
  title: z.string(),
  retryOf: z.string().nullable(),
  role: z.string().nullable(),
  type: z.string().nullable(),
  status: z.string(),
  phase: PhaseSchema,
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  score: z.number().nullable(),
  costUsd: z.number().nullable(),
  tokens: z.number().nullable(),
  config: sparse,
  state: SessionStateSchema,
  durationSec: z.number(),
  report: ReportSchema.nullable(),
  events: z.number(),
  // The DTO carries more for the detail view; unknown keys are allowed so adding one does not
  // fail a contract that does not care about it.
}).passthrough()

/** List shape: if this grows a full `state` or `report` again, the contract test fails. */
export const SessionSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  retryOf: z.string().nullable(),
  role: z.string().nullable(),
  type: z.string().nullable(),
  status: z.string(),
  phase: PhaseSchema,
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  score: z.number().nullable(),
  costUsd: z.number().nullable(),
  tokens: z.number().nullable(),
  config: sparse,
  durationSec: z.number(),
  events: z.number(),
  questionCount: z.number(),
  answeredCount: z.number(),
  verdict: z.string().nullable(),
  prepareDone: z.number(),
  prepareTotal: z.number(),
})

export const StoredTopicSchema = z.object({
  id: z.string(),
  collectionId: z.string(),
  theme: z.string(),
  name: z.string(),
  displayName: z.string(),
  status: z.enum(['active', 'ignored']),
  kind: z.enum(['technical', 'project', 'group']),
  importance: z.number(),
  chunks: z.number(),
  sources: z.array(
    z.object({ heading: z.string(), path: z.string().nullable(), documentId: z.string().nullable(), chunks: z.number() }),
  ),
  mergedFrom: z.array(z.string()),
  parentId: z.string().nullable(),
  note: z.string().nullable(),
  updatedAt: z.string(),
})

export const TopicThemeGroupSchema = z.object({
  theme: z.string(),
  total: z.number(),
  topics: z.array(StoredTopicSchema),
})

export const TopicTreeSchema = z.object({
  themes: z.array(TopicThemeGroupSchema),
  total: z.number(),
  pending: z.number(),
  stored: z.boolean(),
  counts: z.object({ technical: z.number(), project: z.number() }),
  groups: z.array(z.object({ id: z.string(), name: z.string(), theme: z.string(), childCount: z.number() })),
})

export const KbHitSchema = z
  .object({
    id: z.string(),
    documentId: z.string(),
    collectionId: z.string(),
    heading: z.string(),
    text: z.string(),
    bm25: z.number(),
    vector: z.number(),
    score: z.number(),
  })
  .passthrough()

export type SessionDto = z.infer<typeof SessionDtoSchema>
export type SessionSummaryDto = z.infer<typeof SessionSummarySchema>
export type ReportQuestionDto = z.infer<typeof ReportQuestionSchema>
export type StoredTopicDto = z.infer<typeof StoredTopicSchema>
export type TopicTreeDto = z.infer<typeof TopicTreeSchema>
export type KbHitDto = z.infer<typeof KbHitSchema>

/** Parse and return a readable failure, so a contract break names the path that broke. */
export function check<T extends z.ZodTypeAny>(schema: T, value: unknown, label: string): z.infer<T> {
  const out = schema.safeParse(value)
  if (!out.success) {
    const issue = out.error.issues[0]
    const where = issue?.path.join('.') || '(root)'
    throw new Error(`contract ${label} violated at ${where}: ${issue?.message ?? 'unknown'}`)
  }
  return out.data
}
