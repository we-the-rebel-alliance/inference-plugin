import { describe, expect, test } from "bun:test"
import { catalogDrift, catalogModels } from "../../src/provider/catalog.js"
import { CapabilityFixture, MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"

describe("catalog drift is a compatibility status, never an enablement", () => {
  test("new catalogue models are disabled candidates; reviewed models missing from the catalogue are reported", () => {
    const catalog = catalogModels({ data: [{ id: "deepseek-v4.1-flash", name: "DeepSeek" }, { id: "acme/new-extractor" }] })
    const drift = catalogDrift(MODELS_CAPABILITIES, "extract", catalog)
    expect(drift).toEqual({
      endpoint: "/v1/chat/completions",
      reviewed: ["deepseek-v4.1-flash"],
      candidates: ["acme/new-extractor"],
      missing: ["byok/vllm/extractor"],
      aliases: [],
      unexpected: [],
      slugChanged: [],
      drift: true,
      enables: false,
    })
    expect(MODELS_CAPABILITIES.routes.some((route) => route.model === "acme/new-extractor")).toBe(false)
    expect(catalogDrift(MODELS_CAPABILITIES, "decide", catalogModels({ data: [{ id: "jev-1.14" }] })).drift).toBe(false)
  })

  test("aliases, missing slugs and unexpected entries are reported, never enabled", () => {
    const catalog = catalogModels({
      data: [{ id: "jev-1.14", canonical_slug: "typesafe/jev-1.14-20261201" }, { id: "~jev-latest", alias_target: { slug: "jev-1.14" } }, {}, { id: "NOT A MODEL" }],
    })
    const drift = catalogDrift(MODELS_CAPABILITIES, "decide", catalog)
    expect(drift.aliases).toEqual([{ id: "~jev-latest", target: "jev-1.14" }])
    expect(drift.slugChanged).toEqual([{ model: "jev-1.14", reviewed: "typesafe/jev-1.14", listed: "typesafe/jev-1.14-20261201" }])
    expect(drift.unexpected).toHaveLength(2)
    expect(drift).toMatchObject({ drift: true, enables: false })
  })

  test("a catalogue that is not a bounded list is refused; an odd entry is reported by its id's shape", () => {
    for (const bad of [null, {}, { data: "x" }, { data: Array.from({ length: 5001 }, () => ({ id: "a/b" })) }]) expect(() => catalogModels(bad)).toThrow()
    const catalog = catalogModels({ data: [{}, { id: "NOT A MODEL" }, { id: 7 }, "x"] })
    expect(catalog.unexpected.map((entry) => entry.shape)).toEqual(["no id", 'a string of 11: "AAA?A?AAAAA"', "an id that is a number", "not an object"])
    expect(catalogModels({ data: [{ id: "A".repeat(200) }] }).unexpected[0]!.shape).toBe(`a string of 200: "${"A".repeat(96)}..."`)
  })

  test("the fixture refuses an enabled route whose canary has not passed, or whose evidence is incomplete", () => {
    expect(MODELS_CAPABILITIES.routes.filter((route) => route.canary.status !== "passed" && route.enabled)).toEqual([])
    const enable = (model: string, canary: Record<string, unknown>) =>
      CapabilityFixture.safeParse({ ...MODELS_CAPABILITIES, routes: MODELS_CAPABILITIES.routes.map((route) => (route.model === model ? { ...route, enabled: true, canary } : route)) }).success
    const reports = { request: "extractions-20261218T000000Z.json", malformed: "extractions-20261218T000001Z.json" }
    const evidence = { reports, wireRevision: "models-chat-extraction-2026-12-18.1" }
    expect(enable("byok/vllm/extractor", { status: "not_run", on: null, ...evidence })).toBe(false)
    expect(enable("byok/vllm/extractor", { status: "passed", on: "2026-12-18" })).toBe(false)
    expect(enable("byok/vllm/extractor", { status: "passed", on: "2026-12-18", reports: { request: reports.request }, wireRevision: evidence.wireRevision })).toBe(false)
    expect(enable("byok/vllm/extractor", { status: "passed", on: "2026-12-18", reports: { ...reports, image: reports.request }, wireRevision: evidence.wireRevision })).toBe(false)
    expect(enable("byok/vllm/extractor", { status: "passed", on: "2026-12-18", reports: { request: "decisions-20261218T000000Z.json", malformed: reports.malformed }, wireRevision: evidence.wireRevision })).toBe(false)
    expect(enable("byok/vllm/extractor", { status: "passed", on: "2026-12-18", ...evidence })).toBe(true)
  })
})
