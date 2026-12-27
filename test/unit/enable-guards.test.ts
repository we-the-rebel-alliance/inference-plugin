// An enabled route runs only on the wire contract its canary checked: when the adapter's WIRE_REVISION is not the one the
// route's canary recorded, the call refuses with ROUTE_NOT_VERIFIED before the key, the file or the network, and says to
// re-run the canary. An adapter change can never keep a route enabled without a new canary.
import { expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../../src/domain/config.js"
import { ExtractInput, ExtractResult } from "../../src/domain/contracts.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import { WIRE_REVISION as DECISIONS_REVISION } from "../../src/provider/decisions.js"
import { extractionsAdapter, WIRE_REVISION } from "../../src/provider/extractions.js"
import { resolveRoute } from "../../src/runtime/operation.js"
import { probeHarness } from "../support/operation-kit.js"
import { FIXTURE_NOW } from "../support/fixture.js"
import { boundedRoute, verifiedFixture } from "../support/verified.js"

const DEEPSEEK = MODELS_CAPABILITIES.routes.find((route) => route.model === "deepseek-v4.1-flash")!
const tool = { name: "extract", class: "send" as const, operation: "extract" as const, module: "extractions" as const, effects: { network: true, uploadsSource: true, billable: true, readsFiles: true }, description: "extract", input: ExtractInput, output: ExtractResult }
const BUMPED = "models-chat-extraction-2099-01-01.1"
const input = { model: "deepseek-v4.1-flash", source: { kind: "text" as const, text: "Total EUR 1.00" }, fields: { total: { type: "number" as const } } }

test("an adapter whose revision is not the canary's refuses with ROUTE_NOT_VERIFIED: nothing read, sent or reserved", async () => {
  const bumped = { ...extractionsAdapter, revision: BUMPED }
  const probe = await probeHarness({ route: DEEPSEEK, tool, adapter: bumped, options: { profiles: { probe: { model: DEEPSEEK.model } } } })
  writeFileSync(join(probe.project, "invoice.txt"), "Total EUR 1.00")
  const error = await Promise.resolve(probe.model({ profile: "probe", source: { kind: "path", path: "invoice.txt" }, fields: { total: { type: "number" } } })).then(() => undefined, (caught: Error) => caught)
  expect(error?.message).toStartWith("ROUTE_NOT_VERIFIED: deepseek-v4.1-flash's compatibility canary passed against wire revision models-chat-extraction-2026-12-18.1")
  expect(error?.message).toContain(BUMPED)
  expect(error?.message).toContain("Re-run the compatibility canary for this revision")
  expect(probe.counts).toEqual({ inspect: 0, read: 0 })
  expect(probe.sent).toEqual([])
  expect(await probe.journal.list()).toEqual([])
  const scripted = await Promise.resolve(probe.rpc({ profile: "probe", source: { kind: "text", text: "Total EUR 1.00" }, fields: { total: { type: "number" } } })).then(() => undefined, (caught: Error) => caught)
  expect(scripted?.message).toMatch(/^ROUTE_NOT_VERIFIED:/)
})

test("the committed route resolves under its adapter's own revision; any other revision, or none recorded, refuses", () => {
  const config = loadConfig({})
  const verified = verifiedFixture(MODELS_CAPABILITIES.routes.map((route) => (route.model === "deepseek-v4.1-flash" ? boundedRoute(route) : route)))
  expect(DEEPSEEK.canary.wireRevision).toBe(WIRE_REVISION)
  expect(resolveRoute("extract", input, config, verified, WIRE_REVISION, FIXTURE_NOW).model).toBe("deepseek-v4.1-flash")
  expect(() => resolveRoute("extract", input, config, verified, BUMPED, FIXTURE_NOW)).toThrow(/^ROUTE_NOT_VERIFIED: /)
  const unrecorded = { ...verified, routes: verified.routes.map((route) => (route.model === "deepseek-v4.1-flash" ? { ...route, canary: { status: "passed" as const, on: "2026-12-18" } } : route)) }
  expect(() => resolveRoute("extract", input, config, unrecorded, WIRE_REVISION, FIXTURE_NOW)).toThrow(/^ROUTE_NOT_VERIFIED: .*\(none recorded\)/)
  const compatible = { ...input, model: "byok/vllm/extractor", fields: { name: { type: "text" as const } } }
  expect(() => resolveRoute("extract", compatible, config, verified, BUMPED, FIXTURE_NOW)).toThrow(/^CAPABILITY_UNSUPPORTED: byok\/vllm\/extractor is disabled/)
})

test("both enabled routes resolve on their adapters' current revisions; bumping either adapter's revision makes that route refuse", () => {
  const config = loadConfig({})
  const verified = verifiedFixture(MODELS_CAPABILITIES.routes.map((route) => (route.enabled ? boundedRoute(route) : route)))
  const decideInput = { model: "jev-1.14", source: { kind: "text" as const, text: "Paid." }, questions: { paid: { type: "noul" as const, prompt: "Paid?" } } }
  const routes = [
    { operation: "extract" as const, model: "deepseek-v4.1-flash", input, revision: WIRE_REVISION },
    { operation: "decide" as const, model: "jev-1.14", input: decideInput, revision: DECISIONS_REVISION },
  ]
  expect(MODELS_CAPABILITIES.routes.filter((route) => route.enabled).map((route) => [route.model, route.canary.wireRevision])).toEqual(routes.map((route) => [route.model, route.revision]))
  for (const route of routes) {
    expect(resolveRoute(route.operation, route.input, config, verified, route.revision, FIXTURE_NOW).model).toBe(route.model)
    const bumped = route.revision.replace(/\d+$/, (n) => String(Number(n) + 1))
    expect(bumped).not.toBe(route.revision)
    expect(() => resolveRoute(route.operation, route.input, config, verified, bumped, FIXTURE_NOW)).toThrow(new RegExp(`^ROUTE_NOT_VERIFIED: ${route.model.replace("/", "\\/")}'s compatibility canary`))
  }
})
