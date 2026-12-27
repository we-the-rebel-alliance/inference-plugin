import { capabilities, type CapabilitiesResult } from "../domain/capabilities.js"
import { CapabilitiesInput } from "../domain/contracts.js"
import { implemented, OPERATION_INFO } from "../domain/registry.js"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerDeps } from "./deps.js"
import { fail } from "./failures.js"
import { parsed } from "./input.js"
import { CAPABILITIES_INPUT, CAPABILITIES_OUTPUT } from "./schemas.js"

const DESCRIPTION =
  "List implemented operations and reviewed Models routes: inputs, kinds, limits, prices and why each cannot run now. Filter by operation or model. The fixture stays unverified; stock OpenCode discloses unknown prices and hosted paths keep verified bounds. Nothing is refreshed, called or charged."

export function capabilitiesHandler(deps: HandlerDeps): MethodHandler {
  return {
    description: DESCRIPTION,
    input: CAPABILITIES_INPUT,
    output: CAPABILITIES_OUTPUT,
    async run(raw) {
      try {
        const input = parsed(CapabilitiesInput, raw)
        return capabilities(input, {
          config: deps.config,
          fixture: deps.fixture,
          operations: OPERATION_INFO,
          implemented,
          now: (deps.now ?? (() => new Date()))(),
          authority: deps.spendAuthority ?? "plugin-local",
        }) satisfies CapabilitiesResult
      } catch (error) {
        fail(error)
      }
    },
  }
}
