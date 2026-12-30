import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { fieldSetOf, questionSetOf } from "../domain/config.js"
import { DecideInput, ExtractInput, PlanInput, type PlanResult } from "../domain/contracts.js"
import { gatewayOriginFor } from "../domain/egress.js"
import { roundUp } from "../domain/money.js"
import { implemented } from "../domain/registry.js"
import { plan } from "../domain/routing.js"
import { extractionsAdapter } from "../provider/extractions.js"
import { decisionsAdapter } from "../provider/decisions.js"
import { runOperation, type Slots } from "../runtime/operation.js"
import type { SpendAuthority } from "../domain/spend.js"
import { checkBudget, planAnswer, plannedRequest } from "./actions.js"
import { confirmSentences, keyCount } from "./confirm.js"
import type { HandlerDeps } from "./deps.js"
import { fail, needsSignIn } from "./failures.js"
import { parsed } from "./input.js"
import { COMMIT_DECIDE_OUTPUT, COMMIT_EXTRACT_OUTPUT, COMMIT_INPUT, DECIDE_INPUT, EXTRACT_INPUT, PLAN_HANDLER_OUTPUT } from "./schemas.js"

// The two sends, as preview-then-commit (contract §8): `plan_extract` answers what `commit_extract` would do, and
// `plan_decide` what `commit_decide` would. A preview runs exactly the local planner `plan` runs, so the quote, the
// coverage and the blockers a person confirms are the ones execution will meet; it reads no file, calls no provider and
// spends nothing. A commit takes only the planId, reads the input the preview kept, and runs the same pipeline as every
// send: the register's ask, the file effects, the budget reservation and the journal all happen in the commit.

const authorityOf = (deps: HandlerDeps): SpendAuthority => deps.spendAuthority ?? "plugin-local"

/** The one local planner both the `plan` method and the two previews use. */
function localPlan(deps: HandlerDeps, task: "extract" | "decide", input: unknown, account: string): PlanResult {
  return plan(PlanInput.parse({ task, input }), {
    config: deps.config,
    fixture: deps.fixture,
    implemented,
    now: (deps.now ?? (() => new Date()))(),
    account,
    authority: authorityOf(deps),
  })
}

const EXTRACT_PLAN_DESCRIPTION =
  "Preview an extraction locally: profile or model, source, fields or fieldSet. Returns the planId, model, destination, quote, digest, coverage, review and refusal reasons; changes disclose the transfer and charge. Stock OpenCode discloses an unknown price; hosted paths need a verified bound."

const EXTRACT_COMMIT_DESCRIPTION =
  "Commit an extraction preview by planId. Revalidates the request and all configured caps before sending; missing or contradictory usage stays uncertain. Transfers source off this machine to Models chat completions; follows the access level and returns fields, evidence, review and usage."

const DECIDE_PLAN_DESCRIPTION =
  "Preview a decision locally: profile or model, source, questions or questionSet. Returns the planId, model, destination, quote, digest, coverage, review and refusal reasons; changes disclose the transfer and charge. Stock OpenCode discloses an unknown price; hosted paths need a verified bound."

const DECIDE_COMMIT_DESCRIPTION =
  "Commit a decision preview by planId. Revalidates the request and all configured caps before sending; missing or contradictory usage stays uncertain. Transfers source off this machine to Models System One; follows the access level and returns probabilities, acceptance, review and usage."

/** The smallest finite configured spend cap in whole USD micros, used only when a preview has no price bound. */
function fallbackBoundMicros(deps: HandlerDeps): number {
  const caps = [deps.config.spend.requestUsd, deps.config.spend.sessionUsd, deps.config.spend.rolling24hUsd].filter((value): value is string => value !== null)
  if (caps.length === 0) return 0
  return Math.min(...caps.map((amount) => Number(roundUp(amount, 6).units / 1_000_000n)))
}

/** A preview: quote the call, then answer what its commit would do. */
function previewHandler(deps: HandlerDeps, task: "extract" | "decide"): MethodHandler {
  const method = task === "extract" ? "commit_extract" : "commit_decide"
  return {
    description: task === "extract" ? EXTRACT_PLAN_DESCRIPTION : DECIDE_PLAN_DESCRIPTION,
    input: task === "extract" ? EXTRACT_INPUT : DECIDE_INPUT,
    output: PLAN_HANDLER_OUTPUT,
    async run(raw, call) {
      try {
        // Parsed against the tool's own contract first, so an invalid request is refused before any planning repeats it.
        const request = parsed(task === "extract" ? ExtractInput : DecideInput, raw) as unknown as Readonly<Record<string, unknown>>
        const planned = localPlan(deps, task, request, call.account)
        const authority = authorityOf(deps)
        const inline = task === "extract" ? request.fields : request.questions
        const named = task === "extract" ? request.fieldSet : request.questionSet
        const set = typeof named === "string" ? (task === "extract" ? fieldSetOf(deps.config, named)?.fields : questionSetOf(deps.config, named)?.questions) : undefined
        const keys = keyCount(inline, Object.keys(set ?? {}).length)
        const route = planned.route.selected === undefined ? undefined : deps.fixture.routes.find((item) => item.operation === task && item.model === planned.route.selected?.route.model)
        const rawSource = request.source as { readonly kind?: string; readonly path?: unknown; readonly artifact?: { readonly locator?: { readonly path?: unknown } } } | undefined
        const sourcePath =
          rawSource?.kind === "path" && typeof rawSource.path === "string"
            ? rawSource.path
            : rawSource?.kind === "artifact" && typeof rawSource.artifact?.locator?.path === "string"
              ? rawSource.artifact.locator.path
              : undefined
        const answer = planAnswer({
          method,
          account: call.account,
          plan: planned,
          task,
          changes: confirmSentences(planned, call.account, task === "extract" ? "field" : "question", keys, authority, sourcePath),
          // The account is the register's, resolved from the plan at commit time; a request that carried one would be
          // refused by the commit's own strict input, so the plan keeps the input exactly as the preview received it.
          request,
          fallbackUsdMicros: fallbackBoundMicros(deps),
          authority,
          ...(route === undefined ? {} : { route }),
        })
        checkBudget(answer as unknown as Readonly<Record<string, unknown>>)
        return answer
      } catch (error) {
        fail(error)
      }
    },
  }
}

/** A commit's work: run the request the preview kept, through the pipeline every send uses. */
type CommitRun = (
  request: Readonly<Record<string, unknown>>,
  call: MethodCall,
  price: { readonly amount: string; readonly priceRevision: string } | undefined,
) => Promise<unknown>

/** A commit: run exactly the input the preview kept, under the schemas that describe its answer. */
function commitHandler(deps: HandlerDeps, task: "extract" | "decide", description: string, output: MethodHandler["output"], run: CommitRun): MethodHandler {
  const method = task === "extract" ? "commit_extract" : "commit_decide"
  return {
    description,
    input: COMMIT_INPUT,
    output,
    async run(_raw, call) {
      // `needsSignIn` only applies to the send itself; a plan this commit cannot read or whose digest drifted is refused as PLAN_INVALID before it runs.
      let request: Readonly<Record<string, unknown>>
      let price: { readonly amount: string; readonly priceRevision: string } | undefined
      try {
        const planned = plannedRequest(call, method, task, gatewayOriginFor(deps.config, call.account), authorityOf(deps))
        request = planned.request
        price = planned.quote
      } catch (error) {
        fail(error)
      }
      try {
        return await run({ ...request, account: call.account }, call, price)
      } catch (error) {
        if (needsSignIn(error)) await call.bus.emit("account", { account: call.account, state: "needs_sign_in" })
        fail(error)
      }
    },
  }
}

export function planExtractHandler(deps: HandlerDeps): MethodHandler {
  return previewHandler(deps, "extract")
}

export function planDecideHandler(deps: HandlerDeps): MethodHandler {
  return previewHandler(deps, "decide")
}

export function commitExtractHandler(deps: HandlerDeps, slots: Slots): MethodHandler {
  return commitHandler(deps, "extract", EXTRACT_COMMIT_DESCRIPTION, COMMIT_EXTRACT_OUTPUT, async (request, call, price) => {
    const { output } = await runOperation({ name: "commit_extract" }, extractionsAdapter, request, call, deps.operation, slots, price)
    return { output, trust: "untrusted" }
  })
}

export function commitDecideHandler(deps: HandlerDeps, slots: Slots): MethodHandler {
  return commitHandler(deps, "decide", DECIDE_COMMIT_DESCRIPTION, COMMIT_DECIDE_OUTPUT, async (request, call, price) => {
    const { output } = await runOperation({ name: "commit_decide" }, decisionsAdapter, request, call, deps.operation, slots, price)
    return { output, trust: "untrusted" }
  })
}
