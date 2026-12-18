// deepseek-v4.1-flash is enabled for text after its compatibility canary passed on 2026-12-18. The committed route
// plans, sends and settles through Models chat; images and PDFs stay refused; a disabled compatible sibling refuses;
// and the chat request is the standard json_schema wire.
import { expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../../src/domain/config.js"
import { ExtractInput, ExtractResult, PlanInput } from "../../src/domain/contracts.js"
import { implemented } from "../../src/domain/registry.js"
import { plan } from "../../src/domain/routing.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import { extractionsAdapter, WIRE_REVISION } from "../../src/provider/extractions.js"
import { probeHarness } from "../support/operation-kit.js"

const DEEPSEEK = MODELS_CAPABILITIES.routes.find((route) => route.model === "deepseek-v4.1-flash")!
const COMPATIBLE = MODELS_CAPABILITIES.routes.find((route) => route.model === "byok/vllm/extractor")!
const FIXTURE = readFileSync(new URL("../fixtures/providers/models-extractions/deepseek-text.json", import.meta.url), "utf8")
const STATE = "\u{1F4B6} Zoé 総額 EUR 120.00\r\nDue: none. Items: pens, ink"
const FIELDS = { name: { type: "text" as const }, currency: { type: "text" as const, nullThreshold: 0.5 }, total: { type: "number" as const, decimals: 2, required: true }, due_on: { type: "date" as const }, items: { type: "list" as const, items: "text" as const, maxItems: 5 } }
const tool = { name: "extract", class: "send" as const, operation: "extract" as const, module: "extractions" as const, effects: { network: true, uploadsSource: true, billable: true, readsFiles: true }, description: "extract", input: ExtractInput, output: ExtractResult }
const answer = (body: string) => ({ status: 200, contentType: "application/json", body: new TextEncoder().encode(body), elapsedMs: 5 })
const harness = (route = DEEPSEEK) => probeHarness({ route, tool, adapter: extractionsAdapter, options: { profiles: { probe: { model: route.model } } } })

test("the committed route records its canary: passed on 2026-12-18, both reports, against the adapter's current wire revision", () => {
  expect(DEEPSEEK).toMatchObject({
    enabled: true,
    canary: { status: "passed", on: "2026-12-18", reports: { request: "extractions-20261218T000000Z.json", malformed: "extractions-20261218T000001Z.json" }, wireRevision: WIRE_REVISION },
    inputs: { text: true, images: null, pdf: null },
    effectiveContextTokens: 1_000_000,
    contextAllowance: null,
    apiRoute: "POST /v1/chat/completions",
    pricing: { revision: "models-catalog-2026-12-16", currency: "USD", perMillionInputTokens: "0.12", perMillionOutputTokens: "0.48", upperBound: false },
  })
  expect(DEEPSEEK.pricing!.ceiling).toBeUndefined()
})

test("the enabled route plans and sends: one chat request to the reviewed path, settled at the reported charge", async () => {
  const planned = plan(PlanInput.parse({ task: "extract", input: { profile: "extract-typed", source: { kind: "text", text: STATE }, fields: FIELDS } }), { config: loadConfig({}), fixture: MODELS_CAPABILITIES, implemented, now: new Date("2026-12-18T00:00:00Z") })
  expect(planned).toMatchObject({ route: { status: "eligible", selected: { route: { model: "deepseek-v4.1-flash" }, exclusions: [] } }, execution: { available: true }, quote: { kind: "estimate" } })
  const probe = await harness()
  probe.replies.push(answer(FIXTURE))
  const result = (await probe.model({ profile: "probe", source: { kind: "text", text: STATE }, fields: FIELDS })) as { output: { data: { fields: Record<string, unknown> } } }
  expect(ExtractResult.safeParse(result.output).success).toBe(true)
  expect(probe.sent.map((request) => request.path)).toEqual(["/v1/chat/completions"])
  const body = JSON.parse(new TextDecoder().decode(probe.sent[0]!.body))
  expect(body).toMatchObject({ model: "deepseek-v4.1-flash" })
  expect(body.response_format.type).toBe("json_schema")
  expect(body.messages[1]).toEqual({ role: "user", content: STATE })
  const [record] = await probe.journal.list()
  expect(record!.reservation).toMatchObject({ basis: "admission_budget", status: "settled" })
  expect(record!.charges[0]!.amount).toBe("0.000012345679")
})

test("its images and PDFs, never observed by the canary, are refused before the file is read; a disabled sibling still refuses", async () => {
  const image = await harness()
  writeFileSync(join(image.project, "scan.png"), Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const refused = await Promise.resolve(image.model({ profile: "probe", source: { kind: "path", path: "scan.png" }, fields: { name: { type: "text" } } })).then(() => undefined, (error: Error) => error)
  expect(refused?.message).toMatch(/^CAPABILITY_UNSUPPORTED: /)
  expect(image.counts.read).toBe(0)
  expect(image.sent).toEqual([])
  expect(COMPATIBLE.enabled).toBe(false)
  const sibling = await harness(COMPATIBLE)
  const declined = await Promise.resolve(sibling.model({ profile: "probe", source: { kind: "text", text: STATE }, fields: { name: { type: "text" } } })).then(() => undefined, (error: Error) => error)
  expect(declined?.message).toMatch(/^CAPABILITY_UNSUPPORTED: byok\/vllm\/extractor is disabled/)
  expect(sibling.sent).toEqual([])
  expect(await sibling.journal.list()).toEqual([])
})
