import type * as z from "zod"
import { accept, questionSetDigest, REVIEW_FIRST, type ResolvedProfile, type Unaccepted } from "../domain/acceptance.js"
import { wireQuestions } from "../domain/question-wire.js"
import { createHash } from "node:crypto"
import { canonicalJson } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { acceptanceProfileOf, questionSetOf, type Config } from "../domain/config.js"
import type { DecidedAnswer, DecideInput, QuestionInput } from "../domain/contracts.js"
import { InferenceError } from "../domain/errors.js"
import { JsonNumber, parseJson, type Json } from "../domain/json.js"
import { IMPLEMENTED_QUESTION_TYPES } from "../domain/question-wire.js"
import { REVIEW_PROFILE } from "../domain/acceptance.js"
import type { Adapter, AdapterResult } from "../runtime/operation.js"
import type { Snapshot } from "../runtime/sources.js"
import type { RouteCapability } from "./capabilities.js"
import type { TransportResponse } from "./http.js"
import { serializedRequest } from "../domain/accounting.js"
import { decimal, isPlain, ONE, units } from "../domain/decimal.js"
import { decimalOf } from "../domain/json.js"
import { answeredBy, entries, exactProbabilityOf, isObject, quoteOf, REQUEST_ID, usageOf } from "./wire.js"

// The Models System One decisions adapter (POST /v1/systemone, ADR 0064).
//
// The request carries `model`, the text as `state` and named `questions`; each question has its `type` and
// `instructions` (the prompt), a choice its `criteria` as a map of option id to description, and a score its `criteria`
// as the ordered list of level descriptions. Models passes the answers through untouched and annotates usage with its
// charge and trace. The answer is `answers`, one per question key: `{ type: "noul", noul }`; `{ type: "choice", choice,
// probabilities? }` keyed by option id; `{ type: "score", score, probabilities?, legend? }`; each with an optional
// `confidence`; or `{ type: "refusal" }` when the model declines. Probabilities are read as exact decimal strings from
// the JSON literal. The canonical SHA-256 digest of the exact `questions` map is preserved as `question_set_digest`.
// Every route stays disabled until the opt-in canary (scripts/canary-decisions.ts) passes.
//
// Probability semantics are kept exactly: a distribution is checked (known labels, 0..1, a total of at most 1) and
// stored as reported, never renormalised, rounded or completed; a label the provider did not report stays absent. A
// refusal is its own outcome. Box is refused locally: there is no reviewed region representation yet. The endpoint's
// effective context is enforced by refusing, never by truncating: the state and questions must fit in its reviewed
// token limit, net of a documented template allowance, counted as UTF-8 bytes (no tokenizer emits more tokens than
// bytes); an unreviewed limit or an undocumented allowance refuses.

export const DECISIONS_PATH = "/v1/systemone"
export const WIRE_REVISION = "models-systemone-2026-12-18.1"

type Input = z.infer<typeof DecideInput>
type Question = z.infer<typeof QuestionInput>
type Answer = z.infer<typeof DecidedAnswer>

/** The input with its question set resolved and its acceptance profile chosen. */
export interface PreparedDecision extends Input {
  readonly resolvedQuestions: Readonly<Record<string, Question>>
  readonly resolvedSet?: { readonly name: string; readonly digest: string }
  readonly resolvedProfile: ResolvedProfile
}

const changed = (what: string) => new InferenceError("PROVIDER_CONTRACT_CHANGED", `Models' decision answer does not match the reviewed contract (${WIRE_REVISION}): ${what}.`)
const unsupported = (what: string) => new InferenceError("CAPABILITY_UNSUPPORTED", what)
/** A distribution's total may exceed 1 by a provider's float serialisation only (10^-9); anything more is refused. */
const SUM_TOLERANCE = ONE / 1_000_000_000n
/** How far a reported expected index may sit from its own complete distribution's mean (10^-6), in exact arithmetic. */
const MEAN_TOLERANCE = ONE / 1_000_000n
const probabilityOf = (value: Json | undefined, what: string) => exactProbabilityOf(value, what, changed)

function prepare(raw: unknown, config: Config): PreparedDecision {
  const input = raw as Input
  let questions = input.questions
  let resolvedSet: PreparedDecision["resolvedSet"]
  if (input.questionSet !== undefined) {
    const set = questionSetOf(config, input.questionSet)
    if (!set) throw unsupported(`There is no question set named ${input.questionSet} in the trusted options.`)
    questions = set.questions
    resolvedSet = { name: input.questionSet, digest: questionSetDigest(set) }
  }
  const name = input.acceptanceProfile ?? REVIEW_PROFILE
  const profile = name === REVIEW_PROFILE ? REVIEW_FIRST : acceptanceProfileOf(config, name)
  if (!profile) throw unsupported(`There is no acceptance profile named ${name} in the trusted options.`)
  return { ...input, resolvedQuestions: questions ?? {}, ...(resolvedSet ? { resolvedSet } : {}), resolvedProfile: { name, profile } }
}


function request(raw: unknown, source: Snapshot, route: RouteCapability) {
  const input = raw as PreparedDecision
  if (source.modality !== "text") throw unsupported(`Decisions in this version take text only, not ${source.mimeType}.`)
  for (const question of Object.values(input.resolvedQuestions))
    if (!route.questionTypes.includes(question.type) || !IMPLEMENTED_QUESTION_TYPES.includes(question.type)) throw unsupported(`${route.model} does not take ${question.type} questions in this version.`)
  const body = {
    model: route.model,
    state: source.text(),
    questions: wireQuestions(input.resolvedQuestions),
    max_tokens: route.maxOutputTokens,
  }
  // The effective context, enforced by refusing: an unreviewed limit, or a request that may not fit, sends nothing.
  const prompt = new TextEncoder().encode(JSON.stringify({ state: body.state, questions: body.questions })).byteLength
  if (route.effectiveContextTokens === null)
    throw new InferenceError("CONTEXT_LIMIT", `The effective context of ${route.model} on this endpoint has not been reviewed, so a request could be truncated silently; nothing was sent.`, "Use a route whose effective context is reviewed (see inference_capabilities).")
  // A server-side prompt template adds tokens the request does not contain: the limit is usable only net of a
  // documented allowance, as a per-token price is a ceiling only through a documented one.
  if (route.contextAllowance === null)
    throw new InferenceError("CONTEXT_LIMIT", `${route.model} has no documented template allowance for its effective context, so a request cannot be shown to fit; nothing was sent.`, "Use a route whose effective context and template allowance are reviewed (see inference_capabilities).")
  const usable = route.effectiveContextTokens - route.contextAllowance.tokens
  if (usable <= 0 || prompt > usable)
    throw new InferenceError("CONTEXT_LIMIT", `The state and questions (${prompt} bytes) may exceed the ${Math.max(usable, 0)} tokens left of the ${route.effectiveContextTokens}-token effective context of ${route.model} after its template allowance; the end of the source would not be read.`)
  const bytes = new TextEncoder().encode(JSON.stringify(body))
  if (route.maxRequestBytes !== null && bytes.byteLength > route.maxRequestBytes) throw new InferenceError("CONTEXT_LIMIT", `The request is larger than the ${route.maxRequestBytes} bytes ${route.model} takes.`)
  return { path: DECISIONS_PATH, body: bytes }
}

const quote = (route: RouteCapability, source: Snapshot, input: unknown) => {
  const built = request(input, source, route)
  return quoteOf(route, serializedRequest(built.body, route.maxOutputTokens))
}

// --- Answers ------------------------------------------------------------------------------------------------------------

/**
 * The reported `probabilities` over known labels, exactly as reported. `keyOf` turns a wire key into a label (a score's
 * keys are level indices); a key that names no label is refused. The total may not exceed 1; it need not reach 1.
 */
function distributionOf(value: Json | undefined, labels: readonly string[], what: string, keyOf: (key: string) => string | undefined = (key) => (labels.includes(key) ? key : undefined)): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined
  if (!isObject(value)) throw changed(`${what}.probabilities is not an object`)
  const out = new Map<string, string>()
  let total = 0n
  for (const [key, probability] of entries(value)) {
    const label = keyOf(key)
    if (label === undefined || out.has(label)) throw changed(`${what}.probabilities names a label that was not asked`)
    const p = probabilityOf(probability, `${what}.probabilities`)
    if (p === undefined) throw changed(`${what}.probabilities has an entry with no probability`)
    out.set(label, p)
    total += units(p)
  }
  if (total > ONE + SUM_TOLERANCE) throw changed(`${what}.probabilities totals more than 1`)
  return Object.fromEntries(out)
}

/** A score's level for a wire key: the level at that zero-based index ("0", "1", ...), or undefined. */
const levelAt = (levels: readonly string[]) => (key: string) => (/^(?:0|[1-9]\d{0,3})$/.test(key) ? levels[Number(key)] : undefined)

/** The documented answer keys (D1), and `truncated`, which an answer may carry. */
const ANSWER_KEYS = new Set(["type", "noul", "choice", "score", "probabilities", "legend", "confidence", "truncated", "message", "reason"])

function answerOf(key: string, question: Question, raw: Json | undefined, warnings: string[]): { answer: Unaccepted; truncated: boolean } {
  const what = `answers.${key}`
  if (!isObject(raw)) throw changed(`${what} is missing or not an object`)
  const answer = entries(raw)
  const unknown = [...answer.keys()].filter((name) => !ANSWER_KEYS.has(name))
  if (unknown.length > 8) throw changed(`${what} has too many unknown keys`)
  if (unknown.length) warnings.push(`${what}: ${unknown.length} unknown key(s) ignored`)
  const truncatedRaw = answer.get("truncated")
  if (truncatedRaw !== undefined && truncatedRaw !== null && typeof truncatedRaw !== "boolean") throw changed(`${what}.truncated is not a boolean`)
  const truncated = truncatedRaw === true
  const confidence = probabilityOf(answer.get("confidence"), `${what}.confidence`)
  // Each answer names its type (D1: required): the question's own, or a refusal.
  const type = answer.get("type")
  if (type !== question.type && type !== "refusal") throw changed(`${what}.type is not ${question.type} or refusal`)
  if (type === "refusal") {
    // A refusal carries no answer: one with a value is ambiguous, not a refusal.
    if (["noul", "choice", "score", "probabilities"].some((name) => answer.get(name) !== undefined && answer.get(name) !== null)) throw changed(`${what} both refuses and answers`)
    const reason = answer.get("reason") ?? answer.get("message")
    if (reason !== undefined && reason !== null && (typeof reason !== "string" || reason.length > 1000)) throw changed(`${what} refusal reason is not bounded text`)
    const refusal = typeof reason === "string" ? { reason } : {}
    const extra = confidence !== undefined ? { confidence } : {}
    if (question.type === "score") return { truncated, answer: { type: "score", levels: question.levels.map((level) => level.id), refusal, ...extra } }
    if (question.type === "choice") return { truncated, answer: { type: "choice", refusal, ...extra } }
    if (question.type === "noul") return { truncated, answer: { type: "noul", refusal, ...extra } }
    throw unsupported("Box questions are not supported in this version.")
  }
  switch (question.type) {
    case "noul": {
      const probability = probabilityOf(answer.get("noul"), `${what}.noul`)
      if (probability === undefined) throw changed(`${what}.noul is missing`)
      return { truncated, answer: { type: "noul", probability, ...(confidence !== undefined ? { confidence } : {}) } }
    }
    case "choice": {
      const labels = question.options.map((option) => option.id)
      const choice = answer.get("choice")
      if (typeof choice !== "string" || !labels.includes(choice)) throw changed(`${what}.choice is not one of the options`)
      const distribution = distributionOf(answer.get("probabilities"), labels, what)
      return { truncated, answer: { type: "choice", choice, ...(distribution ? { distribution } : {}), ...(confidence !== undefined ? { confidence } : {}) } }
    }
    case "score": {
      const levels = question.levels.map((level) => level.id)
      const score = answer.get("score")
      const expected = score instanceof JsonNumber ? decimalOf(score) : undefined
      if (expected === undefined || !isPlain(expected) || units(expected) > BigInt(levels.length - 1) * ONE) throw changed(`${what}.score is not a position on the rubric`)
      const distribution = distributionOf(answer.get("probabilities"), levels, what, levelAt(levels))
      // The legend echoes the criteria sent (D1: keyed by level index, "0" for the first): every level, each with exactly
      // the description sent for it. A legend that disagrees means the positions may not be the levels asked.
      const legend = answer.get("legend")
      if (legend !== undefined && legend !== null) {
        if (!isObject(legend)) throw changed(`${what}.legend is not an object`)
        const sent = question.levels.map((level) => level.description)
        const echoed = entries(legend)
        if (echoed.size !== sent.length || sent.some((description, index) => echoed.get(String(index)) !== description)) throw changed(`${what}.legend is not the levels that were sent`)
      }
      // A complete distribution must agree with its own expected index; it is checked, never adjusted, in exact arithmetic.
      if (distribution && Object.keys(distribution).length === levels.length) {
        const reported = new Map(Object.entries(distribution))
        const total = levels.reduce((sum, level) => sum + units(reported.get(level) ?? "0"), 0n)
        const mean = levels.reduce((sum, level, index) => sum + BigInt(index) * units(reported.get(level) ?? "0"), 0n)
        const gap = (a: bigint, b: bigint) => (a > b ? a - b : b - a)
        if (gap(total, ONE) <= MEAN_TOLERANCE && gap(mean, units(expected)) > MEAN_TOLERANCE) throw changed(`${what}.score disagrees with its distribution`)
      }
      return { truncated, answer: { type: "score", expectedIndex: decimal(units(expected)), levels, ...(distribution ? { distribution } : {}), ...(confidence !== undefined ? { confidence } : {}) } }
    }
    case "box":
      throw unsupported("Box questions are not supported in this version.")
  }
}

/** The documented top-level keys (D1), and `truncated`, which an answer may carry. */
const TOP_KEYS = new Set(["id", "model", "provider", "answers", "usage", "annotations", "truncated", "api_version", "question_set_digest"])

function parse(response: TransportResponse, context: { readonly source: Snapshot; readonly route: RouteCapability; readonly input: unknown }): AdapterResult {
  const input = context.input as PreparedDecision
  const { route } = context
  if (!/^application\/json\b/i.test(response.contentType ?? "")) throw changed("the answer is not application/json")
  let document: Json
  try {
    document = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(response.body))
  } catch (error) {
    if (error instanceof InferenceError) throw error
    throw changed("the answer is not UTF-8")
  }
  if (!isObject(document)) throw changed("the answer is not an object")
  const top = entries(document)
  const warnings: string[] = []
  const unknown = [...top.keys()].filter((key) => !TOP_KEYS.has(key))
  if (unknown.length > 32) throw changed("too many unknown top-level keys")
  if (unknown.length) warnings.push(`${unknown.length} unknown response key(s) ignored`)
  const model = top.get("model")
  if (model === undefined || model === null) throw changed("model is missing")
  if (!answeredBy(model, route)) throw changed("the answer came from another model")
  const id = top.get("id")
  if (id !== undefined && (typeof id !== "string" || !REQUEST_ID.test(id))) throw changed("id is not a request id")
  const provider = top.get("provider")
  if (provider !== undefined && provider !== null && (typeof provider !== "string" || provider.length > 128)) throw changed("provider is not a provider name")
  const annotations = top.get("annotations")
  if (annotations !== undefined && annotations !== null && (!Array.isArray(annotations) || annotations.length > 256)) throw changed("annotations is not a bounded list")
  const truncatedTop = top.get("truncated")
  if (truncatedTop !== undefined && truncatedTop !== null && typeof truncatedTop !== "boolean") throw changed("truncated is not a boolean")
  const answers = top.get("answers")
  if (!isObject(answers)) throw changed("answers is missing or not an object")
  const answerMap = entries(answers)
  const asked = new Map(Object.entries(input.resolvedQuestions))
  if ([...answerMap.keys()].some((key) => !asked.has(key))) throw changed("answers has keys that were not asked")

  const parsed = [...asked].map(([key, question]) => ({ key, question, ...answerOf(key, question, answerMap.get(key), warnings) }))
  const truncated = truncatedTop === true || parsed.some((item) => item.truncated)
  const computedDigest = `sha256:${createHash("sha256").update(canonicalJson(wireQuestions(input.resolvedQuestions))).digest("hex")}`
  const answerDigest = top.get("question_set_digest")
  if (answerDigest !== undefined && answerDigest !== null && answerDigest !== computedDigest) throw changed("question_set_digest is not the digest of the questions sent")
  const out = new Map<string, Answer>()
  for (const { key, question, answer } of parsed) {
    const acceptance = accept(answer, question, input.resolvedProfile, { model: route.model, adapterRevision: WIRE_REVISION, ...(input.resolvedSet ? { questionSet: input.resolvedSet } : {}), truncated })
    out.set(key, { ...answer, acceptance } as Answer)
  }
  const reasons = new Set<string>()
  for (const answer of out.values()) for (const reason of answer.acceptance.reasons) reasons.add(reason)
  const required = [...out.values()].some((answer) => answer.acceptance.disposition !== "accepted")
  return {
    data: {
      answers: Object.fromEntries(out),
      ...(input.resolvedSet ? { questionSet: { ...input.resolvedSet, digest: computedDigest } } : {}),
      questionSetDigest: computedDigest,
      acceptanceProfile: { name: input.resolvedProfile.name, mode: input.resolvedProfile.profile.mode },
    },
    usage: usageOf(top.get("usage"), changed),
    coverage: { status: truncated ? "partial" : "complete", basis: "provided-text", sourceTruncated: false, providerTruncated: truncated, warnings: warnings.slice(0, 32) },
    review: { required, reasons: [...reasons].sort().slice(0, 64), profileVersion: input.resolvedProfile.name },
    ...(typeof id === "string" ? { providerRequestId: id } : {}),
  }
}

/** The adapter the dispatcher runs for `decide`. */
export const decisionsAdapter: Adapter = { operation: "decide", revision: WIRE_REVISION, prepare, quote, request, parse }
