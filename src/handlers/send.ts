import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { fieldSetOf, questionSetOf } from "../domain/config.js"
import { DecideInput, ExtractInput, PlanInput, type PlanResult } from "../domain/contracts.js"
import { implemented } from "../domain/registry.js"
import { plan } from "../domain/routing.js"
import { extractionsAdapter } from "../provider/extractions.js"
import { decisionsAdapter } from "../provider/decisions.js"
import { runOperation, type Slots } from "../runtime/operation.js"
import { checkBudget, planAnswer, plannedRequest } from "./actions.js"
import { confirmSentences, keyCount } from "./confirm.js"
import type { HandlerDeps } from "./deps.js"
import { fail, needsSignIn } from "./failures.js"
import { parsed } from "./input.js"
import { COMMIT_DECIDE_OUTPUT, COMMIT_EXTRACT_OUTPUT, COMMIT_INPUT, DECIDE_INPUT, EXTRACT_INPUT, PLAN_ANSWER_OUTPUT } from "./schemas.js"

// The two sends, as preview-then-commit (contract §8): `plan_extract` answers what `commit_extract` would do, and
// `plan_decide` what `commit_decide` would. A preview runs exactly the local planner `plan` runs, so the quote, the
// coverage and the blockers a person confirms are the ones execution will meet; it reads no file, calls no provider and
// spends nothing. A commit takes only the planId, reads the input the preview kept, and runs the same pipeline as every
// send: the register's ask, the file effects, the budget reservation and the journal all happen in the commit.

/** The one local planner both the `plan` method and the two previews use. */
function localPlan(deps: HandlerDeps, task: "extract" | "decide", input: unknown): PlanResult {
  return plan(PlanInput.parse({ task, input }), {
    config: deps.config,
    fixture: deps.fixture,
    implemented,
    now: (deps.now ?? (() => new Date()))(),
  })
}

const EXTRACT_PLAN_DESCRIPTION =
  "Preview an extraction without running it: the same input extract takes (profile or model, source, fields or fieldSet). Returns the model, the API route, the price (an upper bound, an estimate that is never a ceiling, or unavailable), the digest, expected coverage, likely review and every reason the commit would be refused, then the planId commit_extract takes. It reads no file, sends nothing and spends nothing: nothing is charged until the commit runs. A plan is not a permission."

const EXTRACT_COMMIT_DESCRIPTION =
  "Commit an extraction preview: run exactly the call plan_extract quoted, on the account the preview was made for. Pass only the planId. The source is sent to Models chat completions with response_format json_schema and can be charged; the result keeps each field's nullable value, confidence, null probability, evidence spans, coverage, review reasons and usage."

const DECIDE_PLAN_DESCRIPTION =
  "Preview a decision without running it: the same input decide takes (profile or model, source, questions or questionSet, acceptanceProfile). Returns the model, the API route, the price (an upper bound, an estimate that is never a ceiling, or unavailable), the digest, expected coverage, likely review and every reason the commit would be refused, then the planId commit_decide takes. It reads no file, sends nothing and spends nothing: nothing is charged until the commit runs. A plan is not a permission."

const DECIDE_COMMIT_DESCRIPTION =
  "Commit a decision preview: run exactly the call plan_decide quoted, on the account the preview was made for. Pass only the planId. The source is sent to Models POST /v1/systemone and can be charged; each answer keeps its probability or distribution exactly as reported, with a deterministic acceptance that never authorises an action."

/** A preview: quote the call, then answer what its commit would do. */
function previewHandler(deps: HandlerDeps, task: "extract" | "decide"): MethodHandler {
  const method = task === "extract" ? "commit_extract" : "commit_decide"
  return {
    description: task === "extract" ? EXTRACT_PLAN_DESCRIPTION : DECIDE_PLAN_DESCRIPTION,
    input: task === "extract" ? EXTRACT_INPUT : DECIDE_INPUT,
    output: PLAN_ANSWER_OUTPUT,
    async run(raw, call) {
      try {
        // Parsed against the tool's own contract first, so an invalid request is refused before any planning repeats it.
        const request = parsed(task === "extract" ? ExtractInput : DecideInput, raw) as unknown as Readonly<Record<string, unknown>>
        const planned = localPlan(deps, task, request)
        const inline = task === "extract" ? request.fields : request.questions
        const named = task === "extract" ? request.fieldSet : request.questionSet
        const set = typeof named === "string" ? (task === "extract" ? fieldSetOf(deps.config, named)?.fields : questionSetOf(deps.config, named)?.questions) : undefined
        const keys = keyCount(inline, Object.keys(set ?? {}).length)
        const answer = planAnswer({
          method,
          account: call.account,
          plan: planned,
          task,
          changes: confirmSentences(planned, call.account, task === "extract" ? "field" : "question", keys),
          // The account is the register's, resolved from the plan at commit time; a request that carried one would be
          // refused by the commit's own strict input, so the plan keeps the input exactly as the preview received it.
          request,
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
type CommitRun = (request: Readonly<Record<string, unknown>>, call: MethodCall) => Promise<unknown>

/** A commit: run exactly the input the preview kept, under the schemas that describe its answer. */
function commitHandler(task: "extract" | "decide", description: string, output: MethodHandler["output"], run: CommitRun): MethodHandler {
  const method = task === "extract" ? "commit_extract" : "commit_decide"
  return {
    description,
    input: COMMIT_INPUT,
    output,
    async run(_raw, call) {
      // `needsSignIn` only applies to the send itself; a plan this commit cannot read is refused before it runs.
      let request: Readonly<Record<string, unknown>>
      try {
        request = plannedRequest(call, method)
        // A commit's input is the planId the register checked; the request is the preview's own, re-checked here so a
        // plan written by another version of this plugin is refused rather than run.
        parsed(task === "extract" ? ExtractInput : DecideInput, request)
      } catch (error) {
        fail(error)
      }
      try {
        return await run({ ...request, account: call.account }, call)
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
  return commitHandler("extract", EXTRACT_COMMIT_DESCRIPTION, COMMIT_EXTRACT_OUTPUT, async (request, call) => {
    const { output } = await runOperation({ name: "commit_extract" }, extractionsAdapter, request, call, deps.operation, slots)
    return { output, trust: "untrusted" }
  })
}

export function commitDecideHandler(deps: HandlerDeps, slots: Slots): MethodHandler {
  return commitHandler("decide", DECIDE_COMMIT_DESCRIPTION, COMMIT_DECIDE_OUTPUT, async (request, call) => {
    const { output } = await runOperation({ name: "commit_decide" }, decisionsAdapter, request, call, deps.operation, slots)
    return { output, trust: "untrusted" }
  })
}
