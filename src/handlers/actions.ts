import * as z from "zod"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { DecideInput, ExtractInput, PlanResult } from "../domain/contracts.js"
import { hostOf } from "../domain/egress.js"
import { InferenceError } from "../domain/errors.js"
import { roundUp } from "../domain/money.js"
import { taskDigest } from "../domain/routing.js"
import { unknownCostFor, type SpendAuthority, type UnknownUnitCost } from "../domain/spend.js"
import type { RouteCapability } from "../provider/capabilities.js"

// The plumbing every preview-then-commit send shares (contract §8). A preview writes nothing, opens no file, calls no
// provider and spends nothing: it quotes the call locally and answers what its commit will do, so a person sees the
// model, the price, the coverage and the blockers before anything leaves the machine. The register keeps that answer for
// 15 minutes, mints the planId and passes the answer back as `call.plan`; only the account the plan was made for can
// commit it, because the register resolves a commit's account from its plan.

/** What every answer is marked with: a provider's word is never a trusted fact. */
export const UNTRUSTED = "untrusted" as const

const Quote = PlanResult.shape.quote

/** The hosted USD cost bound: whole USD micros, never a second quote. */
const UsdBound = z
  .strictObject({
    usd_micros: z.number().int().min(0).meta({ title: "Cost bound" }).describe("The preview cost bound in whole USD micros, rounded up from the plan's quote."),
    currency: z.literal("USD"),
    kind: z.enum(["bound", "estimate"]).describe("bound for a verified upper bound or the configured cap when the price is unavailable; estimate otherwise."),
  })
  .describe("A hosted preview's finite USD cost bound. The full quote stays in output.quote.")

/** Stock OpenCode's unknown-price cost: vendor units only, never a zero-dollar placeholder. */
const UnknownCost = z
  .strictObject({
    kind: z.literal("unknown").meta({ title: "Kind" }),
    unit: z.string().min(1).max(40).meta({ title: "Unit" }).describe("The vendor unit: tokens for a token-priced route, calls for a per-request route."),
    limit: z.number().finite().nonnegative().optional().meta({ title: "Limit" }).describe("The call's finite unit ceiling."),
    estimate: z.number().finite().nonnegative().optional().meta({ title: "Estimate" }),
    note: z.string().max(160).optional().meta({ title: "Note" }).describe("Why the price is unknown."),
  })
  .describe("An unknown-price cost in vendor units with no USD amount.")

/** The preview cost the action surface reads: a hosted USD bound or stock OpenCode's unknown unit cost. */
const CostBound = z
  .union([UsdBound, UnknownCost])
  .meta({ title: "Cost" })
  .describe("The preview's cost: a finite hosted USD bound, or the unknown-price vendor-unit cost on stock OpenCode.")

const microsOf = (amount: string) => Number(roundUp(amount, 6).units / 1_000_000n)

/** The preview's cost bound from its plan quote on a hosted path, or the smallest finite cap when no price is known. */
export function costBoundOf(quote: PlanResult["quote"], fallbackUsdMicros: number): PlanAnswer["cost"] {
  const amount = quote.kind === "estimate" ? quote.range?.max ?? quote.amount : quote.amount
  if (amount === undefined) return { usd_micros: fallbackUsdMicros, currency: "USD", kind: "bound" }
  return { usd_micros: microsOf(amount), currency: "USD", kind: quote.kind === "estimate" ? "estimate" : "bound" }
}

/** The preview's cost: unknown vendor units on stock OpenCode, the hosted USD bound otherwise. */
export function previewCostOf(authority: SpendAuthority, quote: PlanResult["quote"], route: RouteCapability | undefined, fallbackUsdMicros: number): PlanAnswer["cost"] {
  if (authority === "plugin-local") return unknownCostFor(route, quote)
  return costBoundOf(quote, fallbackUsdMicros)
}

/** What a preview answers: the confirm surface, and nothing a person has to unwrap to see the price and destination. */
export const PlannedSend = z
  .strictObject({
    state: z.literal("planned").meta({ title: "State" }).describe("planned: nothing has been read, sent or charged."),
    account: z.string().min(1).max(320).meta({ title: "Account" }).describe("The alias the commit runs as."),
    task: z.enum(["extract", "decide"]).meta({ title: "Task" }),
    provider: z.string().min(1).max(64).nullable().meta({ title: "Provider" }).describe("The provider the commit would call, or null when the request has no route."),
    model: z.string().min(1).max(256).nullable().meta({ title: "Model" }).describe("The model the commit would call, or null when the request has no route."),
    apiRoute: z.string().min(1).max(128).nullable().meta({ title: "API route" }).describe("The provider path the commit would call, or null when the request has no route."),
    origin: z.string().url().max(512).nullable().meta({ title: "Origin" }).describe("The verified egress origin the commit would call, or null when the request has no route."),
    host: z.string().min(1).max(256).nullable().meta({ title: "Host" }).describe("The verified egress host the commit would call, or null when the request has no route."),
    quote: Quote.meta({ title: "Quote" }).describe("The price before sending: an upper bound, an estimate (never a ceiling) or unavailable."),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/).meta({ title: "Digest" }).describe("Of the canonical task: the request, its fields or questions, its route and its bound destination. Never of the source content."),
    coverage: PlanResult.shape.coverage.meta({ title: "Coverage" }).describe("What the commit is expected to read."),
    review: PlanResult.shape.review.meta({ title: "Review" }).describe("Whether the result is likely to need a person."),
    execution: PlanResult.shape.execution.meta({ title: "Execution" }).describe("Whether the call can run, and every reason it cannot."),
  })
  .describe("A preview: the destination, model, price, coverage and blockers, all from the local plan. Nothing was read, sent or charged.")

/** The public preview answer shape: the register mints the planId, and private plan request data is never exposed. */
export const PLAN_ANSWER = z
  .strictObject({
    planId: z.string().min(1).meta({ title: "Plan" }).describe("The single-use plan id this preview answered."),
    method: z.string().min(1).meta({ title: "Commit method" }).describe("The method that commits this plan."),
    output: PlannedSend,
    changes: z.array(z.string().min(1).max(500)).max(20).meta({ title: "Changes" }).describe("What the commit would send, in one sentence each."),
    cost: CostBound,
    trust: z.literal(UNTRUSTED).meta({ title: "Trust" }),
  })
  .describe("The public preview answer: the planId and commit method, the confirm surface and the sentences. Private plan request data is never part of it.")

/** The handler's private answer, kept by the register for the commit; it is never published. */
export const PLAN_HANDLER_ANSWER = z
  .strictObject({
    method: z.string().min(1).meta({ title: "Commit method" }).describe("The method that commits this plan."),
    output: PlannedSend,
    changes: z.array(z.string().min(1).max(500)).max(20).meta({ title: "Changes" }).describe("What the commit would send, in one sentence each."),
    cost: CostBound,
    trust: z.literal(UNTRUSTED).meta({ title: "Trust" }),
    request: z.record(z.string(), z.unknown()).meta({ title: "Request" }).describe("The exact tool input the commit reads from the plan. Private plan data, never answered publicly."),
  })
  .describe("The private preview handler answer: the register keeps its request for the commit and publishes only the public plan answer.")

/** The commit's answer: the action's declared output and the contract's untrusted mark, as `act` checks it. */
export const commitAnswer = <T extends z.ZodType>(output: T) =>
  z
    .strictObject({
      output: output.meta({ title: "Output" }).describe("The result the send produced, exactly as its own contract describes it."),
      trust: z.literal(UNTRUSTED).meta({ title: "Trust" }),
    })
    .describe("What a commit answers: the result, marked untrusted.")

/** What a preview answers, without a planId: the register mints it. */
export interface PlanAnswer {
  readonly method: string
  readonly output: Readonly<{
    readonly state: "planned"
    readonly account: string
    readonly task: "extract" | "decide"
    readonly provider: string | null
    readonly model: string | null
    readonly apiRoute: string | null
    readonly origin: string | null
    readonly host: string | null
    readonly quote: PlanResult["quote"]
    readonly digest: string
    readonly coverage: PlanResult["coverage"]
    readonly review: PlanResult["review"]
    readonly execution: PlanResult["execution"]
  }>
  readonly changes: readonly string[]
  readonly cost:
    | {
        readonly usd_micros: number
        readonly currency: "USD"
        readonly kind: "bound" | "estimate"
      }
    | UnknownUnitCost
  readonly trust: typeof UNTRUSTED
  readonly request: Readonly<Record<string, unknown>>
}

/**
 * One preview's answer, from the plan it just quoted. `cost` is the finite USD bound derived from the plan's quote,
 * never a second opinion; a null model or path is exactly what the plan says when the request has no route.
 */
export function planAnswer(input: {
  readonly method: string
  readonly account: string
  readonly plan: PlanResult
  readonly task: "extract" | "decide"
  readonly changes: readonly string[]
  readonly request: Readonly<Record<string, unknown>>
  readonly fallbackUsdMicros: number
  readonly authority?: SpendAuthority | undefined
  readonly route?: RouteCapability | undefined
}): PlanAnswer {
  const { plan } = input
  const authority = input.authority ?? "plugin-local"
  return {
    method: input.method,
    output: {
      state: "planned",
      account: input.account,
      task: input.task,
      provider: plan.transmission?.provider ?? null,
      model: plan.route.selected?.route.model ?? null,
      apiRoute: plan.transmission?.apiRoute ?? null,
      origin: plan.transmission?.origin ?? null,
      host: plan.transmission?.host ?? null,
      quote: plan.quote,
      digest: plan.digest,
      coverage: plan.coverage,
      review: plan.review,
      execution: plan.execution,
    },
    changes: [...input.changes],
    cost: previewCostOf(authority, plan.quote, input.route, input.fallbackUsdMicros),
    trust: UNTRUSTED,
    request: input.request,
  }
}

/**
 * The registered plan store keeps at most 64 KB of JSON, so a preview refuses a request its own plan could not carry,
 * naming the size and both fixes rather than failing later with an unexplained plan. The margin covers the answer's
 * other fields: the confirm surface, the sentences and the quote.
 */
export const PLAN_BUDGET = 60_000

/** Refuse a preview whose answer the register could not keep. */
export function checkBudget(answer: Readonly<Record<string, unknown>>): void {
  const bytes = Buffer.byteLength(JSON.stringify(answer), "utf8")
  if (bytes <= PLAN_BUDGET) return
  throw new InferenceError(
    "INPUT_INVALID",
    `The preview is ${bytes} bytes of JSON, over the ${PLAN_BUDGET} bytes one plan can hold.`,
    "Pass a path or an artifact instead of inline text, or split the work into smaller calls.",
  )
}

const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** A plan the commit did not get from its own preview: another method's, one without a request, or none at all. */
const invalidPlan = (method: string) =>
  new InferenceError("PLAN_INVALID", `The plan is not the one ${method}'s preview answered.`, `Preview the call again, then commit the planId it answers.`)

/** A plan made for another account. The register resolves a commit's account from the plan, so this cannot pass. */
const wrongAccount = (method: string, account: string) =>
  new InferenceError(
    "PLAN_INVALID",
    `The plan ${method} kept was made for another account than ${account}.`,
    `Preview the call again as ${account}, then commit the planId it answers.`,
  )

/**
 * The tool input the plan holds for this method. A direct call cannot forge one: the register keeps the preview's own
 * answer, and this function refuses anything that does not name this commit, carry an object request, and name the
 * account the commit runs as.
 */
export function plannedRequest(
  call: MethodCall,
  method: string,
  task: "extract" | "decide",
  destination: string,
  authority: SpendAuthority = "plugin-local",
): { readonly request: Readonly<Record<string, unknown>>; readonly quote?: { readonly amount: string; readonly priceRevision: string } } {
  const plan = call.plan
  if (!plain(plan)) throw invalidPlan(method)
  if (plan.method !== method) throw invalidPlan(method)
  const output = plan.output
  const plannedAccount = plain(output) ? output.account : undefined
  if (plannedAccount !== call.account) throw wrongAccount(method, call.account)
  const checkedOutput = PlannedSend.safeParse(output)
  if (!checkedOutput.success || checkedOutput.data.task !== task) throw invalidPlan(method)
  if (checkedOutput.data.origin !== destination || checkedOutput.data.host !== hostOf(destination)) throw invalidPlan(method)
  const request = plan.request
  if (!plain(request)) throw invalidPlan(method)
  const checkedRequest = (task === "extract" ? ExtractInput : DecideInput).safeParse(request)
  if (!checkedRequest.success) throw invalidPlan(method)
  if (checkedOutput.data.digest !== taskDigest({ task, input: checkedRequest.data } as never, destination)) throw invalidPlan(method)
  const quote = checkedOutput.data.quote
  if (authority === "plugin-local")
    return { request: checkedRequest.data as unknown as Readonly<Record<string, unknown>> }
  if (quote.freshness.stale)
    throw new InferenceError(
      "PRICE_UNKNOWN",
      `This plan's price is stale: it was reviewed on ${quote.freshness.reviewedOn}, ${quote.freshness.ageDays} days ago.`,
      "Refresh the reviewed capability fixture and preview the call again.",
    )
  if (quote.kind !== "upper_bound" || quote.amount === undefined || quote.priceRevision === undefined)
    throw new InferenceError(
      "PRICE_UNKNOWN",
      "This plan has no verified, current, exact upper bound or documented ceiling to authorise a charge.",
      "Preview the call again when a reviewed, verified, current price with an exact upper bound is available.",
    )
  return {
    request: checkedRequest.data as unknown as Readonly<Record<string, unknown>>,
    quote: { amount: quote.amount, priceRevision: quote.priceRevision },
  }
}
