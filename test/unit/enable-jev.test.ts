// jev-1.14 is enabled for noul, choice and score over text after its compatibility canary passed on 2026-12-18. The
// committed route plans, sends and settles through Models POST /v1/systemone; a request above its reviewed context is
// refused before anything is sent.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { loadConfig } from "../../src/domain/config.js"
import { DecideInput, DecideResult, PlanInput } from "../../src/domain/contracts.js"
import { implemented } from "../../src/domain/registry.js"
import { plan } from "../../src/domain/routing.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import { decisionsAdapter, WIRE_REVISION } from "../../src/provider/decisions.js"
import { probeHarness } from "../support/operation-kit.js"
import { boundedRoute } from "../support/verified.js"

const JEV = MODELS_CAPABILITIES.routes.find((route) => route.model === "jev-1.14")!
const BOUNDED = boundedRoute(JEV, "0.004")
const FIXTURE = readFileSync(new URL("../fixtures/providers/models-decisions/jev-text.json", import.meta.url), "utf8")
const STATE = "Payment received for invoice AB-72. Thank you."
const QUESTIONS = {
  kind: { type: "choice", prompt: "Which document category fits?", options: [{ id: "invoice", description: "A request for payment" }, { id: "receipt", description: "Proof of payment" }, { id: "other", description: "Other" }] },
  paid: { type: "noul", prompt: "Has it been paid?" },
  urgency: { type: "score", prompt: "How urgent?", levels: [{ id: "low", description: "low" }, { id: "mid", description: "mid" }, { id: "high", description: "high" }] },
  language: { type: "choice", prompt: "Which language?", options: [{ id: "en", description: "English" }, { id: "de", description: "German" }] },
}
const decide = { name: "decide", class: "send" as const, operation: "decide" as const, module: "decisions" as const, effects: { network: true, uploadsSource: true, billable: true, readsFiles: true }, description: "decide", input: DecideInput, output: DecideResult }
const answer = (body: string) => ({ status: 200, contentType: "application/json", body: new TextEncoder().encode(body), elapsedMs: 5 })

test("the committed route records its canary, its reviewed context with its source, and the Models price", () => {
  expect(JEV).toMatchObject({
    enabled: true,
    canary: { status: "passed", on: "2026-12-18", reports: { request: "decisions-20261218T000000Z.json", malformed: "decisions-20261218T000001Z.json" }, wireRevision: WIRE_REVISION },
    inputs: { text: true, images: null, pdf: null },
    questionTypes: ["noul", "choice", "score"],
    effectiveContextTokens: 64000,
    contextAllowance: { tokens: 0, source: "Models catalogue" },
    apiRoute: "POST /v1/systemone",
    pricing: { revision: "models-catalog-2026-12-16", source: "M3", currency: "USD", perMillionInputTokens: "0.042", perMillionOutputTokens: "0", upperBound: false },
  })
  expect(JEV.pricing!.ceiling).toBeUndefined()
})

test("the built-in route plans for free but refuses a paid commit while its fixture is unverified and estimate-only", async () => {
  const planned = plan(PlanInput.parse({ task: "decide", input: { profile: "decide-text", source: { kind: "text", text: STATE }, questions: QUESTIONS } }), { config: loadConfig({}), fixture: MODELS_CAPABILITIES, implemented, now: new Date("2026-12-18T00:00:00Z") })
  expect(planned).toMatchObject({ route: { status: "ineligible", selected: { route: { model: "jev-1.14" } } }, execution: { available: false }, quote: { kind: "estimate" } })
  expect(planned.route.selected!.exclusions).toContain("PRICE_UNKNOWN")
  const probe = await probeHarness({ route: JEV, tool: decide, adapter: decisionsAdapter, options: { profiles: { probe: { model: JEV.model } } } })
  const refused = await Promise.resolve(probe.model({ profile: "probe", source: { kind: "text", text: STATE }, questions: QUESTIONS })).then(() => undefined, (error: Error) => error)
  expect(refused?.message).toMatch(/^PRICE_UNKNOWN: .*only an estimate/)
  expect(probe.sent).toEqual([])
  expect(await probe.journal.list()).toEqual([])
})

test("a verified current exact upper bound sends one request to POST /v1/systemone, settled at the reported charge; every answer goes to review", async () => {
  const probe = await probeHarness({ route: BOUNDED, tool: decide, adapter: decisionsAdapter, options: { profiles: { probe: { model: JEV.model } } } })
  probe.replies.push(answer(FIXTURE))
  const result = (await probe.model({ profile: "probe", source: { kind: "text", text: STATE }, questions: QUESTIONS })) as { output: { data: { answers: Record<string, { acceptance: { disposition: string } }>; questionSetDigest?: string } } }
  expect(DecideResult.safeParse(result.output).success).toBe(true)
  expect(result.output.data.questionSetDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
  expect(Object.values(result.output.data.answers).map((item) => item.acceptance.disposition).sort()).toEqual(["refused", "review", "review", "review"])
  expect(probe.sent.map((request) => request.path)).toEqual(["/v1/systemone"])
  const body = JSON.parse(new TextDecoder().decode(probe.sent[0]!.body))
  expect(body.model).toBe("jev-1.14")
  expect(body.provider).toBeUndefined()
  const [record] = await probe.journal.list()
  expect(record!.reservation).toMatchObject({ basis: "upper_bound", amount: "0.004", status: "settled" })
  expect(record!.charges[0]!.amount).toBe("0.000042000001")
})

test("a request above the reviewed context (64000 tokens of state and questions) is refused before anything is sent", async () => {
  const probe = await probeHarness({ route: BOUNDED, tool: decide, adapter: decisionsAdapter, options: { profiles: { probe: { model: JEV.model } } } })
  const long = "x".repeat(65_000)
  const refused = await Promise.resolve(probe.model({ profile: "probe", source: { kind: "text", text: long }, questions: { paid: { type: "noul", prompt: "Paid?" } } })).then(() => undefined, (error: Error) => error)
  expect(refused?.message).toMatch(/^CONTEXT_LIMIT: /)
  expect(probe.sent).toEqual([])
  expect(await probe.journal.list()).toEqual([])
  probe.replies.push(answer(JSON.stringify({ model: "jev-1.14", answers: { paid: { type: "noul", noul: 0.9 } }, usage: { input_tokens: 10, output_tokens: 0, cost: 0.0000001 } })))
  await probe.model({ profile: "probe", source: { kind: "text", text: "x".repeat(50_000) }, questions: { paid: { type: "noul", prompt: "Paid?" } } })
  expect(probe.sent).toHaveLength(1)
})
