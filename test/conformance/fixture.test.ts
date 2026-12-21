// The committed fixture is the handlers' own answer, not a copy of one.
//
// Rebuilding it here and comparing it with the file on disk is what keeps a recording honest: a change to a preview, an
// action, a grant case or the status answer that was not recorded again fails this suite rather than reaching a
// reviewer as a plausible-looking file nobody replayed.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import type { ConnectionHost } from "../../src/accounts.js"
import { loadConfig } from "../../src/domain/config.js"
import type { HandlerDeps } from "../../src/handlers/deps.js"
import { createHandlers } from "../../src/handlers/index.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import type { OperationRuntime } from "../../src/runtime/operation.js"
import { buildFixture, FIXTURE_NOW } from "../support/fixture.js"
import { manifestOf, packageOf } from "../support/manifest.js"

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as Record<string, unknown>
const manifest = manifestOf()
const { version } = packageOf()

const deps: HandlerDeps = {
  manifest,
  version,
  hostVersion: "2.6.4",
  config: loadConfig({ accounts: { work: {}, personal: {} } }),
  fixture: MODELS_CAPABILITIES,
  profiles: [
    { alias: "work", profile: {} },
    { alias: "personal", profile: {} },
  ],
  accountProblems: [],
  integration: { connection: { active: async () => undefined } } as unknown as ConnectionHost,
  operation: {} as OperationRuntime,
  now: () => FIXTURE_NOW,
}

/** The preview handler for one plan method, run as its door would run it. */
async function preview(method: "plan_extract" | "plan_decide", input: Record<string, unknown>) {
  const handler = createHandlers(deps)[method]!
  const call = { account: "work", bus: { name: "inference", emit: async () => ({ ok: true }) }, signal: new AbortController().signal } as unknown as MethodCall
  return (await handler.run(input, call)) as Record<string, unknown>
}

test("the committed fixture is what the handlers answer now", async () => {
  expect(await buildFixture(preview)).toEqual(fixture)
}, 30_000)
