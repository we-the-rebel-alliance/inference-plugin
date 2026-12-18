// Each adapter accepts only the route's reviewed Model id or its reviewed canonical id; never another model.
import { expect, test } from "bun:test"
import { loadConfig } from "../../src/domain/config.js"
import { DecideInput, ExtractInput } from "../../src/domain/contracts.js"
import { MODELS_CAPABILITIES, type RouteCapability } from "../../src/provider/capabilities.js"
import { decisionsAdapter } from "../../src/provider/decisions.js"
import { extractionsAdapter } from "../../src/provider/extractions.js"
import { snapshot, type FileAccess } from "../../src/runtime/sources.js"

const route = (model: string) => MODELS_CAPABILITIES.routes.find((item) => item.model === model)!
const TEXT = "Total EUR 1.00"

test("the fixture records the reviewed canonical ids, and none for unreviewed routes", () => {
  expect(Object.fromEntries(MODELS_CAPABILITIES.routes.map((item) => [item.model, item.canonicalSlug]))).toEqual({
    "deepseek-v4.1-flash": "deepseek-v4.1-flash",
    "byok/vllm/extractor": null,
    "jev-1.14": "typesafe/jev-1.14",
  })
  expect(MODELS_CAPABILITIES.sources.map((source) => source.id)).toContain("M3")
})

/** Whether the adapter refused the answer as coming from another model (it may refuse it later for other reasons). */
const refusalOf = async (kind: "extract" | "decide", capability: RouteCapability, model: string | undefined) => {
  const source = await snapshot({ kind: "text", text: TEXT }, {} as FileAccess, capability, new AbortController().signal)
  const response = { status: 200, contentType: "application/json", body: new TextEncoder().encode(JSON.stringify({ model, answers: {} })), elapsedMs: 1 }
  try {
    if (kind === "extract") {
      const input = extractionsAdapter.prepare!(ExtractInput.parse({ model: capability.model, source: { kind: "text", text: TEXT }, fields: { total: { type: "number" } } }), loadConfig({}))
      extractionsAdapter.parse(response, { source, route: capability, input })
    } else {
      const input = decisionsAdapter.prepare!(DecideInput.parse({ model: capability.model, source: { kind: "text", text: TEXT }, questions: { paid: { type: "noul", prompt: "Paid?" } } }), loadConfig({}))
      decisionsAdapter.parse(response, { source, route: capability, input })
    }
    return ""
  } catch (error) {
    expect((error as { code?: string }).code).toBe("PROVIDER_CONTRACT_CHANGED")
    return String((error as Error).message)
  }
}
const fromAnotherModel = async (kind: "extract" | "decide", capability: RouteCapability, model: string) => (await refusalOf(kind, capability, model)).includes("the answer came from another model")

test("each adapter accepts the model id or its reviewed canonical id", async () => {
  const cases: ["extract" | "decide", RouteCapability, string, boolean][] = [
    ["extract", route("deepseek-v4.1-flash"), "deepseek-v4.1-flash", false],
    ["extract", route("deepseek-v4.1-flash"), "deepseek-v4.1-flash-20261201", true],
    ["extract", route("deepseek-v4.1-flash"), "anthropic/claude-sonnet-5-5", true],
    ["extract", route("byok/vllm/extractor"), "byok/vllm/extractor", false],
    ["extract", route("byok/vllm/extractor"), "byok/vllm/extractor-2026", true],
    ["decide", route("jev-1.14"), "jev-1.14", false],
    ["decide", route("jev-1.14"), "typesafe/jev-1.14", false],
    ["decide", route("jev-1.14"), "typesafe/jev-1.13", true],
    ["decide", route("jev-1.14"), "jev-2", true],
  ]
  for (const [kind, capability, model, refused] of cases) expect({ kind, model, refused: await fromAnotherModel(kind, capability, model) }).toEqual({ kind, model, refused })
})

test("an answer without a model is refused: both Models routes require it", async () => {
  expect(await refusalOf("extract", route("deepseek-v4.1-flash"), undefined)).toMatch(/: model is missing\./)
  expect(await refusalOf("decide", route("jev-1.14"), undefined)).toMatch(/: model is missing\./)
})
