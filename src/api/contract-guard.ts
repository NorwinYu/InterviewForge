/**
 * Compile-time contract guard.
 *
 * `shared/contracts.ts` describes the wire; `src/api/types.ts` describes what the client code
 * uses. They are hand-written in different files, which is how they drifted before: the report
 * screen typed a question as `any`, `referenceAnswer` was a `string` while the server sent an
 * object, and `objective`/`codeReview` were read on a card the server never populated.
 *
 * Whole-object equality is the wrong test here — zod's `.passthrough()` gives the inferred type
 * an index signature, so "exactly equal" never holds even when both sides agree. Instead this
 * asserts the *fields that would crash the UI*: each one must be identically typed on both
 * sides. Adding a field to the contract does not fail; changing a field's type does.
 *
 * No runtime cost: the file emits nothing, it only has to typecheck.
 */
import type { ReportQuestionDto } from '../../shared/contracts'
import type { ReportQuestion } from './types'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Assert<T extends true> = T

// Each of these once disagreed with the wire and produced a silently empty screen.
// `referenceAnswer` is compared by its payload type: the original bug was the whole field being
// a string, and the object's `sources` array is validated at runtime instead of structurally
// here (zod's passthrough index signature makes exact equality meaningless).
export type _ReferenceAnswerText = Assert<
  Equal<NonNullable<ReportQuestion['referenceAnswer']>['text'], NonNullable<ReportQuestionDto['referenceAnswer']>['text']>
>
export type _Objective = Assert<Equal<ReportQuestion['objective'], ReportQuestionDto['objective']>>
export type _CodeReview = Assert<Equal<ReportQuestion['codeReview'], ReportQuestionDto['codeReview']>>
export type _Score = Assert<Equal<ReportQuestion['score'], ReportQuestionDto['score']>>
export type _Stem = Assert<Equal<ReportQuestion['stem'], ReportQuestionDto['stem']>>
export type _Improvements = Assert<Equal<ReportQuestion['improvements'], ReportQuestionDto['improvements']>>
export type _Unavailable = Assert<Equal<ReportQuestion['unavailable'], ReportQuestionDto['unavailable']>>

