import { createHash } from "node:crypto"
import * as z from "zod"
import { type ACCEPTANCE_REASONS, Decimal, Key, ModelId, QuestionInput, VersionedName, type Acceptance, type DecidedAnswer } from "./contracts.js"
import { ofNumber, ONE, units } from "./decimal.js"
import { canonicalJson } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { wireQuestions } from "./question-wire.js"
export { FieldSet, fieldSetDigest } from "./fields.js"

const canonical = (value: unknown) => canonicalJson(value)

// Acceptance (handoff §7.2, §8.3, §15.3, §16.3). A provider's probability is a reported model statistic, not verified
// correctness; whether an answer is ACCEPTED is decided here, in ordinary deterministic code, by a versioned profile:
//
// - `review-first-v1` (built in, uncalibrated) and any `mode: "review"` profile accept nothing: every answer is
//   returned for review, with the reasons that apply.
// - A `mode: "automatic"` profile accepts an answer only when its thresholds are met, and only if it carries a held-out
//   report for the same profile, model, question set (by digest), adapter wire revision and thresholds, measured on held-out data with an
//   acceptable false-accept rate. The options are refused otherwise. At run time, a different model or question set
//   than the report's turns every answer back to review (CALIBRATION_MISMATCH): changing either invalidates calibration.
// - Thresholds use only the reported probability or distribution, exactly as reported (exact decimals): never
//   renormalised, rounded or completed. Unreported mass is a possible runner-up, never zero, and a tie is never accepted. A missing probability cannot pass a probability threshold. The reported confidence is never used: it is
//   derived from the distribution, so counting it again would double-count the same evidence.
// - A refusal is `refused`: not false, not zero, not review.
// - An accepted outcome is a label. Nothing here, or anywhere in the plugin, treats a label as a permission.

const probability = z.number().finite().min(0).max(1)

export const AcceptanceRules = z
  .strictObject({
    noul: z.strictObject({ accept: probability.min(0.5).describe("Accept true at a probability of at least this, false at most 1 minus this; review between.") }).optional(),
    choice: z
      .strictObject({
        minProbability: probability.describe("The top option's reported probability must reach this."),
        minMargin: probability.optional().describe("And lead the second by at least this."),
      })
      .optional(),
    score: z.strictObject({ minProbability: probability.describe("The most probable level's reported probability must reach this.") }).optional(),
  })
  .describe("Thresholds per question type. A type without a rule is always reviewed.")

/** The minimum held-out sample an automatic profile may rest on. A floor, not a guarantee of adequacy. */
export const MIN_HELD_OUT = 30

export const HeldOutReport = z
  .strictObject({
    schemaVersion: z.literal(1),
    profile: VersionedName,
    model: ModelId,
    questionSet: VersionedName,
    questionSetDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    adapterRevision: z.string().min(1).max(128).describe("The wire revision of the adapter whose answers were measured. A different revision is not the measured system."),
    thresholds: AcceptanceRules,
    dataset: z.strictObject({ revision: z.string().min(1).max(128), sha256: z.string().regex(/^[0-9a-f]{64}$/), tuning: z.number().int().nonnegative(), heldOut: z.number().int().min(1) }),
    heldOut: z.strictObject({
      answers: z.number().int().nonnegative(),
      accepted: z.number().int().nonnegative(),
      falseAccepts: z.number().int().nonnegative(),
      reviewed: z.number().int().nonnegative(),
      refused: z.number().int().nonnegative(),
    }),
    createdAt: z.iso.datetime(),
  })
  .describe("Held-out evidence for an automatic profile, produced by scripts/evaluate-decisions.ts from labelled cases kept apart from tuning.")
export type HeldOutReport = z.infer<typeof HeldOutReport>

export const AcceptanceProfile = z
  .strictObject({
    mode: z.enum(["review", "automatic"]),
    model: ModelId.optional().describe("The model the thresholds were evaluated on. Required for automatic."),
    questionSet: VersionedName.optional().describe("The question set the thresholds were evaluated on. Required for automatic."),
    rules: AcceptanceRules.default({}),
    maxFalseAcceptRate: Decimal.optional().describe("The highest held-out false-accept rate (false accepts / accepts) the task tolerates, such as 0.01. Required for automatic."),
    report: z.union([HeldOutReport, z.string().min(1).max(4096)]).optional().describe("Inline held-out evidence for an automatic profile, or the path to a promoted, digest-bound report file."),
    reportFile: z.string().min(1).max(4096).optional().describe("Path to a promoted, digest-bound held-out report file produced by the calibration mart, instead of an inline report."),
    profileFile: z.string().min(1).max(4096).optional().describe("Alias of reportFile: a promoted, digest-bound profile file."),
    promotedFile: z.string().min(1).max(4096).optional().describe("Alias of reportFile: a promoted, digest-bound profile file."),
  })
  .describe("A versioned acceptance profile. Thresholds belong to the task and its consequences, not to the provider.")
export type AcceptanceProfile = z.infer<typeof AcceptanceProfile>

export const QuestionSet = z.strictObject({ questions: z.record(Key, QuestionInput) }).describe("A versioned question set: its labels and option order are part of its version.")
export type QuestionSet = z.infer<typeof QuestionSet>

/** The digest of a question set's exact questions on the System One wire: labels, prompts, option order and criteria. */
export const questionSetDigest = (set: QuestionSet) => `sha256:${createHash("sha256").update(canonical(wireQuestions(set.questions))).digest("hex")}`

/** Natural logarithm of the gamma function, Lanczos approximation, accurate enough for the binomial tail at 1e-12. */
function logGamma(x: number): number {
  const coefficients = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x)
  const shifted = x - 1
  let sum = 0.99999999999980993
  for (let index = 0; index < coefficients.length; index++) sum += coefficients[index]! / (shifted + index + 1)
  const t = shifted + coefficients.length - 0.5
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(sum)
}

/** P(X <= errors) for X ~ Binomial(trials, p), computed in log space so large samples do not underflow. */
function binomialTail(errors: number, trials: number, p: number): number {
  if (p <= 0) return 1
  if (p >= 1) return errors >= trials ? 1 : 0
  const lp = Math.log(p)
  const lq = Math.log1p(-p)
  const lnN = logGamma(trials + 1)
  let max = Number.NEGATIVE_INFINITY
  const terms: number[] = []
  for (let i = 0; i <= errors; i++) {
    const term = lnN - logGamma(i + 1) - logGamma(trials - i + 1) + i * lp + (trials - i) * lq
    terms.push(term)
    if (term > max) max = term
  }
  let sum = 0
  for (const term of terms) sum += Math.exp(term - max)
  return Math.min(1, Math.exp(max) * sum)
}

/**
 * The exact one-sided Clopper-Pearson upper confidence bound for a binomial error rate with `errors` out of `trials`,
 * at `confidence` (0.95 by default). It solves `P(X <= errors | p) = 1 - confidence` for p, so zero errors in n cases
 * gives `1 - confidence^(1/n)`: 0.01 is certified at n >= 299, and one error in 473 cases. Returns 1 when no bound
 * below certainty exists (no trials, or every trial an error).
 */
export function clopperPearsonUpperBound(errors: number, trials: number, confidence = 0.95): number {
  if (!Number.isInteger(errors) || !Number.isInteger(trials) || errors < 0 || trials < 0 || errors > trials) throw new RangeError("errors must be an integer from 0 to trials")
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) throw new RangeError("confidence must be between 0 and 1")
  const alpha = 1 - confidence
  if (trials === 0 || errors >= trials) return 1
  if (errors === 0) return 1 - alpha ** (1 / trials)
  let low = 0
  let high = 1
  for (let step = 0; step < 100; step++) {
    const middle = (low + high) / 2
    if (binomialTail(errors, trials, middle) > alpha) low = middle
    else high = middle
  }
  return (low + high) / 2
}

/** Why an automatic profile cannot be trusted, or undefined when its report backs it. Used when options load. */
export function automaticProblem(name: string, profile: AcceptanceProfile, sets: Readonly<Record<string, QuestionSet>>): string | undefined {
  if (profile.mode !== "automatic") return undefined
  const report = profile.report
  if (!profile.model || !profile.questionSet || profile.maxFalseAcceptRate === undefined || !report || typeof report === "string") return "an automatic profile needs model, questionSet, maxFalseAcceptRate and a held-out report"
  const set = new Map(Object.entries(sets)).get(profile.questionSet)
  if (!set) return `its question set ${profile.questionSet} is not configured`
  if (report.profile !== name || report.model !== profile.model || report.questionSet !== profile.questionSet) return "its report is for another profile, model or question set"
  if (report.questionSetDigest !== questionSetDigest(set)) return "its question set changed since the report: re-evaluate it"
  if (canonical(report.thresholds) !== canonical(profile.rules)) return "its thresholds are not the ones the report evaluated"
  if (report.dataset.heldOut < MIN_HELD_OUT || report.heldOut.answers < MIN_HELD_OUT) return `its report rests on fewer than ${MIN_HELD_OUT} held-out cases`
  if (report.heldOut.accepted === 0) return "its report accepted nothing on held-out data"
  const counts = report.heldOut
  if (counts.accepted + counts.reviewed + counts.refused !== counts.answers || counts.falseAccepts > counts.accepted) return "its report's counts do not add up"
  // The exact one-sided 95% Clopper-Pearson upper bound, never a point estimate over a small sample: certifying <= 1%
  // needs at least 299 zero-error held-out accepts (and 473 cases at one error).
  const upper = clopperPearsonUpperBound(counts.falseAccepts, counts.accepted, 0.95)
  const allowed = Number(profile.maxFalseAcceptRate)
  if (!Number.isFinite(allowed) || upper > allowed + 1e-12)
    return `its held-out false-accept rate upper bound (exact one-sided 95% Clopper-Pearson ${upper.toFixed(9)}) is above maxFalseAcceptRate ${profile.maxFalseAcceptRate}`
  return undefined
}

/** The profile a call runs under: the built-in review-first one, or a configured one by name. */
export interface ResolvedProfile {
  readonly name: string
  readonly profile: AcceptanceProfile
}
export const REVIEW_PROFILE = "review-first-v1"
export const REVIEW_FIRST: AcceptanceProfile = { mode: "review", rules: {} }

type Answer = z.infer<typeof DecidedAnswer>
/** An answer before acceptance, for each question type (Omit over a union, distributed). */
export type Unaccepted = Answer extends unknown ? (Answer extends infer A ? (A extends unknown ? Omit<A, "acceptance"> : never) : never) : never
type Question = z.infer<typeof QuestionInput>
type Result = z.infer<typeof Acceptance>
type Reason = (typeof ACCEPTANCE_REASONS)[number]

/**
 * The leading label and the strongest possible challenger, in exact 10^-64 units. The mass the provider did not report
 * (1 minus the reported total) may all belong to one unreported label, so the runner-up is at least that: a missing
 * label is never read as zero. `tied` when the leader does not strictly exceed the runner-up: a tie is never accepted.
 */
function top(distribution: Readonly<Record<string, string>>) {
  const ranked = Object.entries(distribution)
    .map(([label, p]) => [label, units(p)] as const)
    .sort(([, a], [, b]) => (a > b ? -1 : a < b ? 1 : 0))
  const total = ranked.reduce((sum, [, p]) => sum + p, 0n)
  const unreported = total < ONE ? ONE - total : 0n
  const second = ranked[1]?.[1] ?? 0n
  const runnerUp = second > unreported ? second : unreported
  const first = ranked[0]?.[1]
  return { label: ranked[0]?.[0], first, runnerUp, tied: first === undefined || first <= runnerUp }
}

/**
 * The thresholds alone: the outcome an answer reaches under `rules`, or the reasons it does not. No calibration check:
 * this is what an evaluation measures, and what an evaluated profile then applies.
 */
export function applyRules(answer: Unaccepted, question: Question, rules: z.infer<typeof AcceptanceRules>): { outcome?: boolean | string; reasons: Reason[] } {
  const reasons = new Set<Reason>()
  let outcome: boolean | string | undefined
  if (question.type !== answer.type) reasons.add("INCONSISTENT")
  switch (answer.type) {
    case "noul": {
      if (answer.probability === undefined) reasons.add("CONFIDENCE_MISSING")
      else if (rules.noul) {
        const threshold = ofNumber(rules.noul.accept)
        const p = units(answer.probability)
        if (p >= threshold) outcome = true
        else if (p <= ONE - threshold) outcome = false
        else reasons.add("LOW_PROBABILITY")
      }
      break
    }
    case "choice": {
      if (answer.distribution === undefined) reasons.add("CONFIDENCE_MISSING")
      else if (rules.choice) {
        const best = top(answer.distribution)
        if (best.label !== answer.choice) reasons.add("INCONSISTENT")
        else if (best.first === undefined || best.first < ofNumber(rules.choice.minProbability)) reasons.add("LOW_PROBABILITY")
        else if (best.tied || (rules.choice.minMargin !== undefined && best.first - best.runnerUp < ofNumber(rules.choice.minMargin))) reasons.add("AMBIGUOUS")
        else outcome = best.label
      }
      break
    }
    case "score": {
      if (answer.distribution === undefined) reasons.add("CONFIDENCE_MISSING")
      else if (rules.score) {
        const best = top(answer.distribution)
        if (best.first === undefined || best.first < ofNumber(rules.score.minProbability)) reasons.add("LOW_PROBABILITY")
        else if (best.tied) reasons.add("AMBIGUOUS")
        else outcome = best.label
      }
      break
    }
  }
  const hasRule = answer.type === "noul" ? !!rules.noul : answer.type === "choice" ? !!rules.choice : !!rules.score
  if (!hasRule) reasons.add("CALIBRATION_UNAVAILABLE")
  return reasons.size > 0 ? { reasons: [...reasons].sort() } : outcome === undefined ? { reasons: ["CALIBRATION_UNAVAILABLE"] } : { outcome, reasons: [] }
}

/**
 * The acceptance of one answer. `context` is what the call actually ran with; an automatic profile whose report was
 * for anything else reviews instead of accepting.
 */
export function accept(
  answer: Unaccepted,
  question: Question,
  resolved: ResolvedProfile,
  context: { readonly model: string; readonly adapterRevision: string; readonly questionSet?: { readonly name: string; readonly digest: string }; readonly truncated: boolean },
): Result {
  if (answer.refusal !== undefined) return { disposition: "refused", reasons: ["REFUSED"] }
  const reasons = new Set<Reason>()
  if (context.truncated) reasons.add("PROVIDER_TRUNCATED")
  const { profile } = resolved
  if (profile.mode !== "automatic") reasons.add("CALIBRATION_UNAVAILABLE")
  else if (
    profile.model !== context.model ||
    !context.questionSet ||
    profile.questionSet !== context.questionSet.name ||
    typeof profile.report === "string" ||
    profile.report?.questionSetDigest !== context.questionSet.digest ||
    profile.report?.adapterRevision !== context.adapterRevision
  )
    reasons.add("CALIBRATION_MISMATCH")
  const applied = applyRules(answer, question, profile.rules)
  // Under a review profile the thresholds still name why an answer is weak (no probability, a split distribution), but
  // nothing is accepted.
  for (const reason of applied.reasons) if (reason !== "CALIBRATION_UNAVAILABLE" || profile.mode === "automatic") reasons.add(reason)
  if (reasons.size > 0 || applied.outcome === undefined) return { disposition: "review", reasons: [...reasons].sort() }
  return { disposition: "accepted", outcome: applied.outcome, reasons: [] }
}
