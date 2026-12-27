import { describe, expect, test } from "bun:test"
import { capabilities } from "../../src/domain/capabilities.js"
import { loadConfig, type Config } from "../../src/domain/config.js"
import { PlanInput, PlanResult } from "../../src/domain/contracts.js"
import { implemented, OPERATION_INFO } from "../../src/domain/registry.js"
import { canonicalJson } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { plan, taskDigest } from "../../src/domain/routing.js"

const canonical = (value: unknown) => canonicalJson(value)
import { CapabilityFixture, MODELS_CAPABILITIES, type RouteCapability } from "../../src/provider/capabilities.js"
import { boundedRoute, verifiedFixture } from "../support/verified.js"

const NOW = new Date("2026-11-12T12:00:00Z")
const text = { kind: "text", text: "Invoice AB-72. Issued 2026-11-01. Total EUR 120.00. Terms net 30 days." } as const
const fields = { invoice_id: { type: "text" }, total: { type: "number", decimals: 2 }, issued_on: { type: "date" } } as const

const run = (request: unknown, options: { config?: Config; fixture?: CapabilityFixture; implemented?: (operation: string) => boolean; now?: Date } = {}) => {
  const result = plan(PlanInput.parse(request), {
    config: options.config ?? loadConfig({}),
    fixture: options.fixture ?? MODELS_CAPABILITIES,
    implemented: options.implemented ?? implemented,
    now: options.now ?? NOW,
  })
  // Every plan is a valid PlanResult.
  expect(PlanResult.safeParse(result).success).toBe(true)
  return result
}

describe("the committed capability fixture", () => {
  test("is dated and documentation-derived; a route is enabled only with a passed canary, its reports, its wire revision and a price", async () => {
    expect(CapabilityFixture.safeParse(MODELS_CAPABILITIES).success).toBe(true)
    expect(MODELS_CAPABILITIES).toMatchObject({ reviewedOn: "2026-12-18", basis: "documentation", verified: false })
    expect(MODELS_CAPABILITIES.routes.map((route) => route.model).sort()).toEqual(["byok/vllm/extractor", "deepseek-v4.1-flash", "jev-1.14"])
    const { WIRE_REVISION: EXTRACTIONS } = await import("../../src/provider/extractions.js")
    const { WIRE_REVISION: DECISIONS } = await import("../../src/provider/decisions.js")
    const adapterRevision = { extract: EXTRACTIONS, decide: DECISIONS, read: undefined } as const
    for (const route of MODELS_CAPABILITIES.routes) {
      // A pass is evidence for one wire revision: when the adapter's revision changes, the canary must run again.
      if (route.enabled)
        expect({ model: route.model, canary: route.canary.status, reports: Object.keys(route.canary.reports ?? {}), revision: route.canary.wireRevision, priced: route.pricing !== null }).toEqual({
          model: route.model,
          canary: "passed",
          reports: ["request", "malformed"],
          revision: adapterRevision[route.operation],
          priced: true,
        })
      // A price is recorded only for a route whose canary passed: none is invented for the others.
      else if (route.canary.status !== "passed") expect({ model: route.model, pricing: route.pricing }).toEqual({ model: route.model, pricing: null })
    }
  })

  test("records the provider constraints the adapters must enforce", () => {
    const route = (model: string) => MODELS_CAPABILITIES.routes.find((item) => item.model === model)!
    // The chat extraction route uses response_format json_schema and takes no PDF or images in this version.
    expect(route("deepseek-v4.1-flash")).toMatchObject({ operation: "extract", apiRoute: "POST /v1/chat/completions", inputs: { text: true, pdf: null } })
    expect(route("deepseek-v4.1-flash").nullThreshold.unsupportedOn).toEqual(["list"])
    expect(route("byok/vllm/extractor")).toMatchObject({ status: "unconfirmed", enabled: false, pricing: null })
    expect(route("jev-1.14")).toMatchObject({ operation: "decide", apiRoute: "POST /v1/systemone", questionTypes: ["noul", "choice", "score"] })
  })
})

describe("plan", () => {
  test("text extraction on the default profile: free planning shows the route and estimate, and refuses the commit until the price is verified and bounded", () => {
    const result = run({ task: "extract", input: { source: text, profile: "extract-typed", fields } })
    expect(result.route).toMatchObject({ status: "ineligible", requested: { profile: "extract-typed" }, reasons: [] })
    expect(result.route.selected).toMatchObject({ route: { model: "deepseek-v4.1-flash", capabilityRevision: MODELS_CAPABILITIES.revision }, eligible: false })
    expect(result.route.selected!.exclusions).toContain("PRICE_UNKNOWN")
    expect(result.execution.available).toBe(false)
    expect(result.execution.tool).toBe("inference.commit_extract")
    expect(result.execution.reasons.join(" ")).toContain("not verified against the provider")
    expect(result.execution.reasons.join(" ")).toContain("only an estimate")
    // A per-token price is an estimate, never a ceiling, and the built-in fixture is documentation-derived.
    expect(result.quote).toMatchObject({ kind: "estimate", basis: "fixture", priceRevision: "models-catalog-2026-12-16", freshness: { reviewedOn: "2026-12-18", ageDays: 0, stale: false } })
    expect(result.quote.unknowns).toContain("the fixture price is documentation-derived and not verified against the provider")
    expect(result.transmission).toEqual({ provider: "models", apiRoute: "POST /v1/chat/completions", representation: "text", credentialScope: "inference (per-account: inference-<alias>)", origin: "http://127.0.0.1:8080", host: "127.0.0.1" })
    expect(result.coverage).toMatchObject({ expected: "complete", basis: "provided-text" })
    expect(result.review).toEqual({ likely: true, reasons: ["CALIBRATION_UNAVAILABLE"], profileVersion: "review-first-v1" })
    expect(result.source).toMatchObject({ kind: "text", bytes: Buffer.byteLength(text.text), codePoints: [...text.text].length, declared: false })
  })

  test("lists other routes as alternatives with their own reasons, and never picks one", () => {
    const result = run({ task: "extract", input: { source: text, profile: "extract-typed", fields } })
    const compatible = result.route.alternatives.find((item) => item.route.model === "byok/vllm/extractor")!
    expect(compatible.exclusions).toContain("ROUTE_UNCONFIRMED")
    expect(result.route.alternatives.map((item) => item.route.model)).not.toContain("jev-1.14")
  })

  test("counts code points, not UTF-16 units, for supplied text with emoji and CJK", () => {
    const value = "総額 💶 120.00 — é"
    const result = run({ task: "extract", input: { source: { kind: "text", text: value }, profile: "extract-typed", fields } })
    expect(result.source.codePoints).toBe([...value].length)
    expect(result.source.codePoints).not.toBe(value.length)
    expect(result.source.bytes).toBe(Buffer.byteLength(value, "utf8"))
  })

  test("a local path is never opened: size and hash stay unknown, and preparation names the authorised snapshot", () => {
    const result = run({ task: "extract", input: { source: { kind: "path", path: "does/not/exist/invoice.pdf" }, profile: "extract-typed", fields } })
    expect(result.source).toMatchObject({ kind: "path", representation: "local-file", declared: false, mimeType: "application/pdf" })
    expect(result.source.bytes).toBeUndefined()
    expect(result.source.sha256).toBeUndefined()
    expect(result.source.unknowns).toEqual(["bytes", "sha256", "mimeType (only guessed from the file name)"])
    expect(result.preparation.map((step) => step.step)).toEqual(["authorise-and-snapshot", "pdf-text or pdf-render"])
    expect(result.route.selected!.exclusions).toContain("MODALITY_UNSUPPORTED")
    expect(result.coverage.expected).toBe("unknown")
  })

  test("a PDF is planned with preparation, but the chat route takes no PDF in this version", () => {
    const pdf = { kind: "path", path: "inputs/invoice.pdf" } as const
    const planned = run({ task: "extract", input: { source: pdf, profile: "extract-pdf", fields: { invoice_id: { type: "text" }, refs: { type: "list", items: "text" } } } })
    expect(planned.route.selected!.exclusions).toEqual(expect.arrayContaining(["ROUTE_DISABLED", "ROUTE_UNCONFIRMED", "MODALITY_UNSUPPORTED", "PRICE_UNKNOWN"]))
    expect(planned.preparation.map((step) => step.step)).toEqual(["authorise-and-snapshot", "pdf-text or pdf-render"])
  })

  test("an artifact's size and hash are reported as declared, to be verified at execution", () => {
    const artifact = { schemaVersion: 1, id: "a", ownerPluginId: "x", projectId: "p", kind: "image", mimeType: "image/gif", bytes: 10, sha256: "c".repeat(64), locator: { kind: "local", path: "a.gif" }, createdAt: "2026-11-11T00:00:00Z", origin: { kind: "captured", parentIds: [] }, trust: "untrusted" }
    const result = run({ task: "extract", input: { source: { kind: "artifact", artifact }, profile: "extract-typed", fields } })
    expect(result.source).toMatchObject({ kind: "artifact", bytes: 10, sha256: "c".repeat(64), declared: true })
    expect(result.route.selected!.exclusions).toContain("MODALITY_UNSUPPORTED") // GIF is not an image type the route takes
    expect(result.preparation.map((step) => step.step)).toEqual(["verify-artifact"])
  })

  test("a bundle is refused by every route", () => {
    const result = run({ task: "extract", input: { source: { kind: "bundle", items: [{ key: "p1", role: "page", source: text }] }, profile: "extract-typed", fields } })
    expect([result.route.selected!, ...result.route.alternatives].every((item) => item.exclusions.includes("BUNDLE_UNSUPPORTED"))).toBe(true)
  })

  test("an unknown profile or model is a request-level reason, not an exception", () => {
    const profile = run({ task: "extract", input: { source: text, profile: "nope", fields } })
    expect(profile.route).toMatchObject({ status: "ineligible", reasons: ["PROFILE_UNKNOWN"] })
    expect(profile.route.selected).toBeUndefined()
    expect(profile.transmission).toBeNull()
    expect(profile.quote.kind).toBe("unavailable")
    const model = run({ task: "extract", input: { source: text, model: "acme/unknown", fields } })
    expect(model.route.reasons).toEqual(["MODEL_UNKNOWN"])
  })

  test("a model for another operation is reported, not silently swapped", () => {
    const result = run({ task: "extract", input: { source: text, model: "jev-1.14", fields } })
    expect(result.route.selected!.exclusions).toContain("OPERATION_MISMATCH")
  })

  test("decisions: box needs an image route; a question set is unknown; text noul/choice/score fit Jev", () => {
    const choice = { type: "choice", prompt: "Which?", options: [{ id: "a", description: "A" }, { id: "b", description: "B" }] }
    const ok = run({ task: "decide", input: { source: text, profile: "decide-text", questions: { kind: choice, true_claim: { type: "noul", prompt: "Is it paid?" } } } })
    // Jev is enabled and priced, but its unverified estimate cannot authorise a charge.
    expect(ok.route.selected!.exclusions).toContain("PRICE_UNKNOWN")
    const box = run({ task: "decide", input: { source: text, profile: "decide-text", questions: { where: { type: "box", prompt: "Where is the total?" } } } })
    expect(box.route.selected!.exclusions).toContain("QUESTION_TYPE_UNSUPPORTED")
    const set = run({ task: "decide", input: { source: text, profile: "decide-text", questionSet: "document-kind-v1" } })
    expect(set.route.selected!.exclusions).toContain("QUESTION_SET_UNKNOWN")
  })

  test("reading has no reviewed route in this version", () => {
    const result = run({ task: "read", input: { source: text, model: "deepseek-v4.1-flash", question: "What is the total?" } })
    expect(result.route.selected!.exclusions).toEqual(expect.arrayContaining(["OPERATION_MISMATCH", "MODULE_DISABLED", "NOT_IMPLEMENTED"]))
    expect(result.route.alternatives).toEqual([])
    expect(result.execution.tool).toBe("inference.read")
  })

  test("trusted options narrow eligibility: modules, field limit, ZDR and the price rules are not overridable", () => {
    const strict = loadConfig({ modules: { extractions: false }, limits: { maxFields: 2 }, data: { requireZdr: true } })
    const result = run({ task: "extract", input: { source: text, profile: "extract-typed", fields } }, { config: strict })
    expect(result.route.selected!.exclusions).toEqual(expect.arrayContaining(["MODULE_DISABLED", "FIELD_LIMIT", "PRICE_UNKNOWN"]))
    expect(result.route.selected!.exclusions).not.toContain("ZDR_UNKNOWN")
    // Legacy spend flags remain accepted without weakening the hosted price checks.
    expect(loadConfig({ spend: { requirePricedRoute: false, requireUpperBound: false } }).spend).toEqual({ requestUsd: "0.10", sessionUsd: "1.00", rolling24hUsd: "10.00" })
    const verified = run(
      { task: "extract", input: { source: text, profile: "extract-typed", fields } },
      { fixture: verifiedFixture(MODELS_CAPABILITIES.routes.map((route) => (route.model === "deepseek-v4.1-flash" ? boundedRoute(route) : route))) },
    )
    expect(verified.route.selected!.exclusions).toEqual([])
    expect(verified.execution.available).toBe(true)
  })

  test("a tool input can only lower the deadline", () => {
    expect(run({ task: "extract", input: { source: text, profile: "extract-typed", fields, limits: { deadlineMs: 5000 } } }).limits.deadlineMs).toBe(5000)
    expect(run({ task: "extract", input: { source: text, profile: "extract-typed", fields, limits: { deadlineMs: 600_000 } } }).limits.deadlineMs).toBe(60_000)
  })

  test("the digest covers the task, not the source content, and is stable under key order", () => {
    const a = PlanInput.parse({ task: "extract", input: { source: text, profile: "extract-typed", fields } })
    const b = PlanInput.parse({ task: "extract", input: { fields: { issued_on: { type: "date" }, total: { decimals: 2, type: "number" }, invoice_id: { type: "text" } }, profile: "extract-typed", source: { kind: "text", text: "different content" } } })
    expect(taskDigest(a)).toBe(taskDigest(b))
    const c = PlanInput.parse({ task: "extract", input: { source: text, profile: "extract-typed", fields: { invoice_id: { type: "text" } } } })
    expect(taskDigest(c)).not.toBe(taskDigest(a))
    expect(canonical({ b: 1, a: [2, { d: 3, c: undefined }] })).toBe('{"a":[2,{"d":3}],"b":1}')
  })

  test("a stale fixture is reported in the quote's freshness and blocks even a verified exact upper bound", () => {
    const fixture = verifiedFixture(MODELS_CAPABILITIES.routes.map((route) => (route.enabled ? boundedRoute(route) : route)))
    const result = run({ task: "extract", input: { source: text, profile: "extract-typed", fields } }, { fixture, now: new Date("2027-02-01T00:00:00Z") })
    expect(result.quote).toMatchObject({ kind: "upper_bound", freshness: { reviewedOn: "2026-12-18", ageDays: 45, stale: true } })
    expect(result.quote.unknowns).toContain("the fixture price is stale: last reviewed on 2026-12-18, 45 days ago")
    expect(result.route.selected!.exclusions).toContain("PRICE_UNKNOWN")
    expect(result.execution.available).toBe(false)
    expect(result.execution.reasons.join(" ")).toContain("stale")
  })
})

describe("quotes from a synthetic verified fixture", () => {
  const priced = (pricing: RouteCapability["pricing"]): CapabilityFixture => ({
    ...verifiedFixture(),
    routes: MODELS_CAPABILITIES.routes.map((route) => (route.model === "deepseek-v4.1-flash" ? { ...route, enabled: true, pricing } : route)),
  })
  const request = { task: "extract", input: { source: text, profile: "extract-typed", fields } }

  test("a per-request price that is a ceiling is an upper bound; otherwise an estimate that cannot authorise", () => {
    const bounded = run(request, { fixture: priced({ revision: "t1", source: "M3", currency: "USD", perRequest: "0.002", upperBound: true }) })
    expect(bounded.quote).toMatchObject({ kind: "upper_bound", amount: "0.002", currency: "USD", basis: "fixture", priceRevision: "t1" })
    expect(bounded.route.selected!.exclusions).not.toContain("PRICE_UNKNOWN")
    const estimate = run(request, { fixture: priced({ revision: "t1", source: "M3", currency: "USD", perRequest: "0.002", upperBound: false }) })
    expect(estimate.quote).toMatchObject({ kind: "estimate", amount: "0.002" })
    expect(estimate.route.selected!.exclusions).toContain("PRICE_UNKNOWN")
    expect(estimate.execution.available).toBe(false)
  })

  test("a token price gives an estimate range over the full serialized input and output ceiling, in exact decimals", () => {
    const quote = run(request, { fixture: priced({ revision: "t2", source: "M3", currency: "USD", perMillionInputTokens: "1.50", perMillionOutputTokens: "0.48", upperBound: false }) }).quote
    expect(quote.kind).toBe("estimate")
    expect(quote.range).toEqual({ min: "0.0007245", max: "0.00631008" })
    expect(quote.unknowns).toEqual(["server-side prompt template tokens", "provider passes"])
  })

  test("a verified zero or non-positive price is ineligible and never authorises a charge", () => {
    const cases: RouteCapability["pricing"][] = [
      { revision: "t0", source: "M3", currency: "USD", perRequest: "0", upperBound: true },
      { revision: "t0", source: "M3", currency: "USD", perMillionInputTokens: "0", perMillionOutputTokens: "0", upperBound: false, ceiling: { amount: "0", source: "M3" } },
    ]
    for (const pricing of cases) {
      const fixture = priced(pricing)
      const planned = run(request, { fixture })
      expect(planned.route.selected!.exclusions).toContain("PRICE_UNKNOWN")
      expect(planned.execution.available).toBe(false)
      expect(planned.execution.reasons.join(" ")).toContain("not a positive USD amount")
      const routes = capabilities({}, { config: loadConfig({}), fixture, operations: OPERATION_INFO, implemented, now: NOW }).routes
      const selected = routes.find((route) => route.model === "deepseek-v4.1-flash")!
      expect({ available: selected.available, priceBlocked: selected.reasons.includes("PRICE_UNKNOWN") }).toEqual({ available: false, priceBlocked: true })
    }
  })

  test("with an enabled, verified upper bound and an implemented tool, the plan is eligible and executable", () => {
    const result = run(request, { fixture: priced({ revision: "t1", source: "M3", currency: "USD", perRequest: "0.002", upperBound: true }), implemented: () => true })
    expect(result.route.status).toBe("eligible")
    expect(result.route.selected!.exclusions).toEqual([])
    expect(result.execution).toEqual({ available: true, tool: "inference.commit_extract", reasons: [] })
  })
})

describe("capabilities", () => {
  const context = (config = loadConfig({})) => ({ config, fixture: MODELS_CAPABILITIES, operations: OPERATION_INFO, implemented, now: NOW })

  test("names extract and decide as implemented and read as not, and every route with why it cannot run", () => {
    const result = capabilities({}, context())
    expect(result.operations.map((operation) => [operation.tool, operation.class, operation.implemented])).toEqual([
      ["inference.commit_extract", "send", true],
      ["inference.commit_decide", "send", true],
      ["inference.read", "send", false],
    ])
    // The built-in fixture is documentation-derived and its prices are estimates: free planning shows every route, but
    // none is available to charge; a disabled route also says ROUTE_DISABLED.
    for (const route of result.routes) {
      const enabled = MODELS_CAPABILITIES.routes.find((item) => item.model === route.model && item.operation === route.operation)!.enabled
      expect({ model: route.model, available: route.available, disabled: route.reasons.includes("ROUTE_DISABLED"), priceBlocked: route.reasons.includes("PRICE_UNKNOWN") }).toEqual({
        model: route.model,
        available: false,
        disabled: !enabled,
        priceBlocked: true,
      })
    }
    expect(result.routes.filter((route) => route.reasons.includes("NOT_IMPLEMENTED"))).toEqual([])
    expect(result.routes.find((route) => route.model === "deepseek-v4.1-flash")!.profiles).toEqual(["extract-typed"])
    expect(result.fixture).toMatchObject({ revision: MODELS_CAPABILITIES.revision, verified: false, ageDays: 0, stale: false })
    expect(result.routing).toEqual({ mode: "explicit", fallbacks: [] })
    // A synthetic verified, current upper bound becomes available.
    const verified = capabilities({}, { ...context(), fixture: verifiedFixture(MODELS_CAPABILITIES.routes.map((route) => (route.enabled ? boundedRoute(route) : route))) })
    expect(verified.routes.filter((route) => route.available).map((route) => route.model)).toEqual(["deepseek-v4.1-flash", "jev-1.14"])
  })

  test("filters by operation and model, and reports profiles naming unknown models", () => {
    expect(capabilities({ operation: "decide" }, context()).routes.map((route) => route.model)).toEqual(["jev-1.14"])
    expect(capabilities({ model: "byok/vllm/extractor" }, context()).routes.map((route) => route.model)).toEqual(["byok/vllm/extractor"])
    const custom = capabilities({}, context(loadConfig({ profiles: { mine: { model: "acme/other" } } })))
    expect(custom.profiles).toEqual([{ name: "mine", model: "acme/other", operation: null }])
  })
})

describe("null thresholds are refused locally where a route does not take them", () => {
  const extract = (model: string, fieldsIn: Record<string, unknown>) => run({ task: "extract", input: { model, source: text, fields: fieldsIn } })
  const excluded = (result: ReturnType<typeof run>) => result.route.selected!.exclusions.includes("NULL_THRESHOLD_UNSUPPORTED")
  test("the enabled chat route: on a text, number or date field yes; on a list no", () => {
    expect(excluded(extract("deepseek-v4.1-flash", { name: { type: "text", nullThreshold: 0.5 }, total: { type: "number", nullThreshold: 0.2 }, on: { type: "date", nullThreshold: 0.9 } }))).toBe(false)
    expect(excluded(extract("deepseek-v4.1-flash", { names: { type: "list", items: "text", nullThreshold: 0.5 } }))).toBe(true)
  })
  test("a route whose support is unknown: never", () => {
    expect(excluded(extract("byok/vllm/extractor", { name: { type: "text", nullThreshold: 0.5 } }))).toBe(true)
    expect(excluded(extract("byok/vllm/extractor", { name: { type: "text" } }))).toBe(false)
  })
  test("a threshold must be a probability", () => {
    expect(() => PlanInput.parse({ task: "extract", input: { model: "deepseek-v4.1-flash", source: text, fields: { name: { type: "text", nullThreshold: 1.5 } } } })).toThrow()
  })
})

describe("plan quotes for per-token prices", () => {
  test("an estimate unless the fixture records a documented ceiling", () => {
    const priced = (pricing: RouteCapability["pricing"]) => ({ ...verifiedFixture(), routes: MODELS_CAPABILITIES.routes.map((route) => (route.model === "deepseek-v4.1-flash" ? { ...route, pricing } : route)) })
    const quote = (pricing: RouteCapability["pricing"]) => run({ task: "extract", input: { source: text, profile: "extract-typed", fields } }, { fixture: priced(pricing) }).quote
    expect(quote({ revision: "t", source: "M3", currency: "USD", perMillionInputTokens: "0.2", upperBound: true }).kind).toBe("estimate")
    expect(quote({ revision: "t", source: "M3", currency: "USD", perMillionInputTokens: "0.2", upperBound: false, ceiling: { amount: "0.02", source: "M3" } })).toMatchObject({ kind: "upper_bound", amount: "0.02" })
  })
})

describe("decide plans: question sets from the trusted options, and Box refused locally", () => {
  const SET = { questions: { kind: { type: "choice", prompt: "Which kind?", options: [{ id: "invoice", description: "invoice" }, { id: "other", description: "other" }] } } }
  const decide = (input: Record<string, unknown>, config = loadConfig({ questionSets: { "document-kind-v1": SET } })) =>
    run({ task: "decide", input: { source: text, profile: "decide-text", ...input } }, { config })
  test("a configured versioned set resolves; an unknown one is QUESTION_SET_UNKNOWN", () => {
    expect(decide({ questionSet: "document-kind-v1" }).route.selected!.exclusions).not.toContain("QUESTION_SET_UNKNOWN")
    expect(decide({ questionSet: "document-kind-v2" }).route.selected!.exclusions).toContain("QUESTION_SET_UNKNOWN")
    expect(() => PlanInput.parse({ task: "decide", input: { source: text, profile: "decide-text", questionSet: "unversioned" } })).toThrow()
  })
  test("Box is refused whatever the route documents; noul, choice and score are not", () => {
    expect(decide({ questions: { region: { type: "box", prompt: "Where is the total?" } } }).route.selected!.exclusions).toContain("QUESTION_TYPE_UNSUPPORTED")
    expect(decide({ questions: { paid: { type: "noul", prompt: "Paid?" } } }).route.selected!.exclusions).not.toContain("QUESTION_TYPE_UNSUPPORTED")
  })
  test("a configured acceptance profile is known; an unknown one is reported", () => {
    const config = loadConfig({ acceptanceProfiles: { "careful-v1": { mode: "review" } } })
    expect(decide({ questions: { paid: { type: "noul", prompt: "Paid?" } }, acceptanceProfile: "careful-v1" }, config).review.reasons).toEqual(["CALIBRATION_UNAVAILABLE"])
    expect(decide({ questions: { paid: { type: "noul", prompt: "Paid?" } }, acceptanceProfile: "missing-v1" }, config).review.reasons).toEqual(["CALIBRATION_UNAVAILABLE", "ACCEPTANCE_PROFILE_UNKNOWN"])
  })
})
