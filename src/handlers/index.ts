import type { HandlerTable } from "@we-the-rebel-alliance/plugin-contract/register"
import { Slots } from "../runtime/operation.js"
import { accountsListHandler } from "./accounts.js"
import { capabilitiesHandler } from "./capabilities.js"
import type { HandlerDeps } from "./deps.js"
import { planHandler } from "./plan.js"
import { probeHandler } from "./probe.js"
import { commitDecideHandler, commitExtractHandler, planDecideHandler, planExtractHandler } from "./send.js"
import { statusHandler } from "./status.js"

// The one handler table `register` wires every door from (contract §9). Each method lives in its own file; this module
// only composes them. The concurrency slots are one budget for the whole plugin instance, shared by both commits.

export function createHandlers(deps: HandlerDeps): HandlerTable {
  const slots = new Slots(deps.config.limits.concurrency)
  return {
    status: statusHandler(deps),
    accounts_list: accountsListHandler(deps),
    probe: probeHandler(deps),
    capabilities: capabilitiesHandler(deps),
    plan: planHandler(deps),
    plan_extract: planExtractHandler(deps),
    commit_extract: commitExtractHandler(deps, slots),
    plan_decide: planDecideHandler(deps),
    commit_decide: commitDecideHandler(deps, slots),
  }
}

export type { HandlerDeps }
