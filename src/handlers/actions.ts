import * as z from "zod"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { DecideInput, ExtractInput, PlanResult } from "../domain/contracts.js"
import { InferenceError } from "../domain/errors.js"
import { taskDigest } from "../domain/routing.js"

// The plumbing every preview-then-commit send shares (contract §8). A preview writes nothing, opens no file, calls no
// provider and spends nothing: it quotes the call locally and answers what its commit will do, so a person sees the
// model, the price, the coverage and the blockers before anything leaves the machine. The register keeps that answer for
// 15 minutes, mints the planId and passes the answer back as `call.plan`; only the account the plan was made for can
// commit it, because the register resolves a commit's account from its plan.

/** What every answer is marked with: a provider's word is never a trusted fact. */
export const UNTRUSTED = "untrusted" as const

const Quote = PlanResult.shape.quote

/** What a preview answers: the confirm surface, and nothing a person has to unwrap to see the price. */
export const PlannedSend = z
  .strictObject({
    state: z.literal("planned").meta({ title: "State" }).describe("planned: nothing has been read, sent or charged."),
    account: z.string().min(1).max(320).meta({ title: "Account" }).describe("The alias the commit runs as."),
    task: z.enum(["extract", "decide"]).meta({ title: "Task" }),
    model: z.string().min(1).max(256).nullable().meta({ title: "Model" }).describe("The model the commit would call, or null when the request has no route."),
    apiRoute: z.string().min(1).max(128).nullable().meta({ title: "API route" }).describe("The provider path the commit would call, or null when the request has no route."),
    quote: Quote.meta({ title: "Quote" }).describe("The price before sending: an upper bound, an estimate (never a ceiling) or unavailable."),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/).meta({ title: "Digest" }).describe("Of the canonical task: the request, its fields or questions, and the route. Never of the source content."),
    coverage: PlanResult.shape.coverage.meta({ title: "Coverage" }).describe("What the commit is expected to read."),
    review: PlanResult.shape.review.meta({ title: "Review" }).describe("Whether the result is likely to need a person."),
    execution: PlanResult.shape.execution.meta({ title: "Execution" }).describe("Whether the call can run, and every reason it cannot."),
  })
  .describe("A preview: the model, the price, the coverage and the blockers, all from the local plan. Nothing was read, sent or charged.")

/** The exact tool input a commit reads back from its plan. It is kept, never answered. */
export const PLAN_REQUEST = z.record(z.string(), z.unknown()).meta({ title: "Request" }).describe("The exact tool input the commit reads from the plan. It is kept, never answered.")

/** The preview handler's own answer shape. The register mints the planId and keeps `request` for the commit. */
export const PLAN_ANSWER = z
  .strictObject({
    method: z.string().min(1).meta({ title: "Commit method" }).describe("The method that commits this plan."),
    output: PlannedSend,
    changes: z.array(z.string().min(1).max(500)).max(20).meta({ title: "Changes" }).describe("What the commit would send, in one sentence each."),
    cost: z.unknown().meta({ title: "Quote" }).describe("The local quote: an upper bound, an estimate or unavailable."),
    trust: z.literal(UNTRUSTED).meta({ title: "Trust" }),
    request: PLAN_REQUEST,
  })
  .describe("The preview's answer: the commit it names, the confirm surface, the sentences and the request the commit runs.")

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
    readonly model: string | null
    readonly apiRoute: string | null
    readonly quote: PlanResult["quote"]
    readonly digest: string
    readonly coverage: PlanResult["coverage"]
    readonly review: PlanResult["review"]
    readonly execution: PlanResult["execution"]
  }>
  readonly changes: readonly string[]
  readonly cost: PlanResult["quote"]
  readonly trust: typeof UNTRUSTED
  readonly request: Readonly<Record<string, unknown>>
}

/**
 * One preview's answer, from the plan it just quoted. `cost` is the plan's own quote, never a second opinion; a null
 * model or path is exactly what the plan says when the request has no route.
 */
export function planAnswer(input: {
  readonly method: string
  readonly account: string
  readonly plan: PlanResult
  readonly task: "extract" | "decide"
  readonly changes: readonly string[]
  readonly request: Readonly<Record<string, unknown>>
}): PlanAnswer {
  const { plan } = input
  return {
    method: input.method,
    output: {
      state: "planned",
      account: input.account,
      task: input.task,
      model: plan.route.selected?.route.model ?? null,
      apiRoute: plan.transmission?.apiRoute ?? null,
      quote: plan.quote,
      digest: plan.digest,
      coverage: plan.coverage,
      review: plan.review,
      execution: plan.execution,
    },
    changes: [...input.changes],
    cost: plan.quote,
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
export function plannedRequest(call: MethodCall, method: string, task: "extract" | "decide"): Readonly<Record<string, unknown>> {
  const plan = call.plan
  if (!plain(plan)) throw invalidPlan(method)
  if (plan.method !== method) throw invalidPlan(method)
  const output = plan.output
  const plannedAccount = plain(output) ? output.account : undefined
  if (plannedAccount !== call.account) throw wrongAccount(method, call.account)
  const checkedOutput = PlannedSend.safeParse(output)
  if (!checkedOutput.success || checkedOutput.data.task !== task) throw invalidPlan(method)
  const request = plan.request
  if (!plain(request)) throw invalidPlan(method)
  const checkedRequest = (task === "extract" ? ExtractInput : DecideInput).safeParse(request)
  if (!checkedRequest.success) throw invalidPlan(method)
  if (checkedOutput.data.digest !== taskDigest({ task, input: checkedRequest.data } as never)) throw invalidPlan(method)
  return checkedRequest.data as unknown as Readonly<Record<string, unknown>>
}
