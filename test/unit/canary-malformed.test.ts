// The canaries' malformed requests must be invalid by the Models contract, so a refusal says something about the error
// path; the adapter's own standard chat and System One requests keep every required field.
import { expect, test } from "bun:test"
import { loadConfig } from "../../src/domain/config.js"
import { DecideInput, DecideResult, ExtractInput } from "../../src/domain/contracts.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import { decisionsAdapter, WIRE_REVISION as DECISIONS_REVISION } from "../../src/provider/decisions.js"
import { extractionsAdapter } from "../../src/provider/extractions.js"
import { snapshot, type FileAccess } from "../../src/runtime/sources.js"
import { BREAKS, malformedBody, malformedRequest, SOURCES } from "../../scripts/canary-malformed.js"

test("each malformed body breaks exactly one documented requirement, and keeps every other", () => {
  expect(malformedBody("extractions", "deepseek-v4.1-flash", "a, b").messages).toBe("not-a-list")
  expect(malformedBody("decisions", "jev-1.14", "Paid.").state).toBeUndefined()
  expect(BREAKS.extractions).toContain("messages")
  expect(BREAKS.decisions).toContain("state")
  for (const url of Object.values(SOURCES)) expect(url).toMatch(/^https:\/\/models\.example\.com\/v1\/openapi\.json/)
  const request = malformedRequest("decisions", "jev-1.14", "Paid.")
  expect(request.path).toBe("/v1/systemone")
  expect(JSON.parse(new TextDecoder().decode(request.body))).toEqual(malformedBody("decisions", "jev-1.14", "Paid."))
})

test("the adapter's own requests keep every documented requirement: it can never send a malformed body", async () => {
  const deepseek = MODELS_CAPABILITIES.routes.find((route) => route.model === "deepseek-v4.1-flash")!
  const text = "Invoice AB-72, total EUR 1.00, items: pens, ink"
  const source = await snapshot({ kind: "text", text }, {} as FileAccess, deepseek, new AbortController().signal)
  const fields = { id: { type: "text" }, total: { type: "number", decimals: 2 }, on: { type: "date" }, items: { type: "list", items: "text" } }
  const extraction = JSON.parse(new TextDecoder().decode(extractionsAdapter.request(extractionsAdapter.prepare!(ExtractInput.parse({ model: deepseek.model, source: { kind: "text", text }, fields }), loadConfig({})), source, deepseek).body))
  expect(Array.isArray(extraction.messages)).toBe(true)
  expect(extraction.response_format.type).toBe("json_schema")

  const jev = { ...MODELS_CAPABILITIES.routes.find((route) => route.model === "jev-1.14")!, effectiveContextTokens: 4096, contextAllowance: { tokens: 512, source: "test" } }
  const decideSource = await snapshot({ kind: "text", text }, {} as FileAccess, jev, new AbortController().signal)
  const questions = {
    paid: { type: "noul", prompt: "Paid?" },
    kind: { type: "choice", prompt: "Which?", options: [{ id: "invoice", description: "An invoice" }, { id: "other", description: "Other" }] },
    size: { type: "score", prompt: "How large?", levels: [{ id: "small", description: "small" }, { id: "large", description: "large" }] },
  }
  const prepared = decisionsAdapter.prepare!(DecideInput.parse({ model: jev.model, source: { kind: "text", text }, questions }), loadConfig({}))
  const decision = JSON.parse(new TextDecoder().decode(decisionsAdapter.request(prepared, decideSource, jev).body))
  expect(decision.model).toBe("jev-1.14")
  expect(decision.state).toBe(text)
  expect(decision.questions.kind.criteria).toEqual({ invoice: "An invoice", other: "Other" })
})

test("a one-option choice is refused locally: no answer can be a decision, nothing is sent", async () => {
  const one = { only: { type: "choice", prompt: "Which?", options: [{ id: "one", description: "the only option" }] } }
  expect(DecideInput.safeParse({ model: "jev-1.14", source: { kind: "text", text: "Paid." }, questions: one }).success).toBe(false)
  expect(DecideInput.safeParse({ model: "jev-1.14", source: { kind: "text", text: "Paid." }, questions: { size: { type: "score", prompt: "How?", levels: [{ id: "only", description: "only" }] } } }).success).toBe(false)
  const { probeHarness, probeRoute } = await import("../support/operation-kit.js")
  const jev = MODELS_CAPABILITIES.routes.find((route) => route.model === "jev-1.14")!
  const route = probeRoute({ ...jev, enabled: true, canary: { status: "passed", on: "2026-12-18", reports: { request: "decisions-20261218T000000Z.json", malformed: "decisions-20261218T000001Z.json" }, wireRevision: DECISIONS_REVISION }, effectiveContextTokens: 4096, contextAllowance: { tokens: 512, source: "test" }, pricing: { revision: "test", currency: "USD", perRequest: "0.002", upperBound: true } })
  const tool = { name: "decide", class: "send" as const, operation: "decide" as const, module: "decisions" as const, effects: { network: true, uploadsSource: true, billable: true, readsFiles: true }, description: "decide", input: DecideInput, output: DecideResult }
  const harness = await probeHarness({ route, tool, adapter: decisionsAdapter, options: { profiles: { probe: { model: "jev-1.14" } } } })
  const error = await Promise.resolve(harness.model({ profile: "probe", source: { kind: "text", text: "Paid." }, questions: one })).then(() => undefined, (caught: Error) => caught)
  expect(error).toBeDefined()
  expect(harness.sent).toEqual([])
  expect(await harness.journal.list()).toEqual([])
})

test("both canaries' dry runs name what the malformed request breaks, and send nothing", () => {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "CI" && name !== "MODELS_CANARY_KEY" && name !== "OPENROUTER_CANARY_KEY"))
  for (const [script, endpoint] of [["canary-extractions", "extractions"], ["canary-decisions", "decisions"]] as const) {
    const child = Bun.spawnSync([process.execPath, new URL(`../../scripts/${script}.ts`, import.meta.url).pathname, "--yes-spend", "--budget-usd", "0.10", "--per-call-usd", "0.02", "--only", "malformed", "--dry-run"], {
      env: { ...base, MODELS_CANARY_KEY: "test-key-value" } as Record<string, string>,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect({ script, code: child.exitCode }).toEqual({ script, code: 0 })
    const report = JSON.parse(child.stdout.toString()) as { results: { canary: string; would?: string; bytes?: number; breaks?: string }[]; next: string }
    expect(report.results).toHaveLength(1)
    const path = endpoint === "extractions" ? "/v1/chat/completions" : "/v1/systemone"
    expect(report.results[0]).toMatchObject({ canary: "malformed", would: `POST ${path}`, bytes: malformedRequest(endpoint, endpoint === "extractions" ? "deepseek-v4.1-flash" : "jev-1.14", endpoint === "extractions" ? "a, b" : "Invoice AB-72 for EUR 1.00 was paid on 2026-11-01.").body.byteLength, breaks: BREAKS[endpoint] })
    expect(report.next).toBe("Dry run: nothing was sent.")
  }
}, 60_000)
