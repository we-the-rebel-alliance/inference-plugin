// Records `fixtures/conformance.json` from the handlers, so the committed file is their own answer rather than a copy.
//
//   npm run fixtures
//
// The previews are local: no account, no provider and no network, and the clock is fixed so a quote's freshness cannot
// move with the day. The commit answers are the shapes their schemas describe, with invented values, because a live
// commit would spend. The grants are signed with a throwaway key. Run `npm run test:conformance` afterwards: it rebuilds
// the file and fails when the committed one has drifted.
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import type { ConnectionHost } from "../src/accounts.js"
import { loadConfig } from "../src/domain/config.js"
import type { HandlerDeps } from "../src/handlers/deps.js"
import { createHandlers } from "../src/handlers/index.js"
import { MODELS_CAPABILITIES } from "../src/provider/capabilities.js"
import type { OperationRuntime } from "../src/runtime/operation.js"
import { buildFixture, FIXTURE_NOW } from "../test/support/fixture.js"
import { manifestOf, packageOf } from "../test/support/manifest.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const manifest = manifestOf()
const { version } = packageOf()
const unconnected: ConnectionHost = { connection: { active: async () => undefined } as never }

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
  integration: unconnected,
  operation: {} as OperationRuntime,
  now: () => FIXTURE_NOW,
}

/** The preview handler for one plan method, run as its door would run it. */
async function preview(method: "plan_extract" | "plan_decide", input: Record<string, unknown>) {
  const handler = createHandlers(deps)[method]!
  const call = { account: "work", bus: { name: "inference", emit: async () => ({ ok: true }) }, signal: new AbortController().signal } as unknown as MethodCall
  return (await handler.run(input, call)) as Record<string, unknown>
}

writeFileSync(join(root, "fixtures/conformance.json"), `${JSON.stringify(await buildFixture(preview), null, 2)}\n`)
console.log("recorded fixtures/conformance.json")
