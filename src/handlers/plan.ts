import { PlanInput } from "../domain/contracts.js"
import { implemented } from "../domain/registry.js"
import { plan } from "../domain/routing.js"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerDeps } from "./deps.js"
import { fail } from "./failures.js"
import { parsed } from "./input.js"
import { PLAN_INPUT, PLAN_OUTPUT_SCHEMA } from "./schemas.js"

// `plan` is a local quote and review. It is class read without `plans: true`: it mints no planId and commits nothing.
// It never opens a file, uploads, calls a provider or spends, and its answer is not a permission.

const DESCRIPTION =
  "Plan an extract, decide or read call locally: { task, input }. Returns the route, exclusions, preparation, destination, quote, coverage, review and unknowns. Nothing is read, sent or spent. Stock OpenCode asks fresh on an unknown price; hosted paths need a verified bound."

export function planHandler(deps: HandlerDeps): MethodHandler {
  return {
    description: DESCRIPTION,
    input: PLAN_INPUT,
    output: PLAN_OUTPUT_SCHEMA,
    async run(raw) {
      try {
        const input = parsed(PlanInput, raw)
        return plan(input, {
          config: deps.config,
          fixture: deps.fixture,
          implemented,
          now: (deps.now ?? (() => new Date()))(),
          authority: deps.spendAuthority ?? "plugin-local",
        })
      } catch (error) {
        fail(error)
      }
    },
  }
}
