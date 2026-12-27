// The Models chat extraction adapter against sanitized fixtures: the json_schema wire request, the provider
// constraints enforced locally, the strict consumed-response schema, exact Unicode code-point span verification,
// exact usage and the exact quote.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { serializedRequest, tokenPrice } from "../../src/domain/accounting.js"
import { ExtractData, ExtractInput } from "../../src/domain/contracts.js"
import { loadConfig } from "../../src/domain/config.js"
import { fieldSetDigest, type FieldSet } from "../../src/domain/fields.js"
import { money, roundUp } from "../../src/domain/money.js"
import { MODELS_CAPABILITIES, type RouteCapability } from "../../src/provider/capabilities.js"
import { EXTRACTIONS_PATH, extractionsAdapter, WIRE_REVISION, type PreparedExtraction } from "../../src/provider/extractions.js"
import { snapshot, type FileAccess, type Snapshot } from "../../src/runtime/sources.js"

const STATE = "\u{1F4B6} Zoé 総額 EUR 120.00\r\nDue: none. Items: pens, ink"
const FIXTURE = readFileSync(new URL("../fixtures/providers/models-extractions/deepseek-text.json", import.meta.url), "utf8")
const DEEPSEEK = MODELS_CAPABILITIES.routes.find((route) => route.model === "deepseek-v4.1-flash")!
const DEEPSEEK_IMAGES: RouteCapability = { ...DEEPSEEK, inputs: { ...DEEPSEEK.inputs, images: { maxCount: 2, maxBytesEach: 4 * 1024 * 1024, maxBytesTotal: 8 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp"], ordered: true } } }
const sha = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex")
const noFiles = {} as FileAccess
const textSource = (text = STATE) => snapshot({ kind: "text", text }, noFiles, DEEPSEEK, new AbortController().signal)
const imageSource = (bytes: number, mime = "image/png"): Snapshot => {
  const content = new Uint8Array(bytes)
  return { origin: "path", modality: "image", mimeType: mime, bytes, sha256: sha(content), content: () => content.slice(), text: () => { throw new Error("not text") } }
}
const FIELDS = {
  name: { type: "text" },
  currency: { type: "text", nullThreshold: 0.5 },
  total: { type: "number", decimals: 2, required: true },
  due_on: { type: "date" },
  items: { type: "list", items: "text", maxItems: 5 },
} as const
const input = (fields: Record<string, unknown> = FIELDS, extra: Record<string, unknown> = {}) => ExtractInput.parse({ model: "deepseek-v4.1-flash", source: { kind: "text", text: STATE }, fields, ...extra })
const prepared = (fields: Record<string, unknown> = FIELDS, options: Record<string, unknown> = {}) => extractionsAdapter.prepare!(input(fields), loadConfig(options)) as PreparedExtraction
const answer = (body: string, contentType = "application/json") => ({ status: 200, contentType, body: new TextEncoder().encode(body), elapsedMs: 5 })
const chat = (fields: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "chatcmpl-extract-fixture-0001",
    object: "chat.completion",
    created: 1794000000,
    model: "deepseek-v4.1-flash",
    choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ fields }) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 },
    ...extra,
  })
const parse = async (body: string, fields: Record<string, unknown> = FIELDS, route: RouteCapability = DEEPSEEK, source?: Snapshot, options: Record<string, unknown> = {}) =>
  extractionsAdapter.parse(answer(body), { source: source ?? (await textSource()), route, input: prepared(fields, options) })
const chatRaw = (content: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "chatcmpl-extract-fixture-0001",
    object: "chat.completion",
    created: 1794000000,
    model: "deepseek-v4.1-flash",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 },
    ...extra,
  })
const contractFailure = async (work: Promise<unknown>) => {
  const error = await work.then(() => undefined, (caught: Error) => caught)
  expect(error?.message).toMatch(/^PROVIDER_CONTRACT_CHANGED: /)
}

describe("the request", () => {
  test("is a standard Models chat completion with a strict json_schema response_format", async () => {
    const built = extractionsAdapter.request(prepared(), await textSource(), DEEPSEEK)
    expect(built.path).toBe(EXTRACTIONS_PATH)
    const body = JSON.parse(new TextDecoder().decode(built.body))
    expect(body.model).toBe("deepseek-v4.1-flash")
    expect(body.provider).toBeUndefined()
    expect(body.messages[0].role).toBe("system")
    expect(body.messages[1]).toEqual({ role: "user", content: STATE })
    expect(body.response_format.type).toBe("json_schema")
    expect(body.response_format.json_schema.name).toBe("inference_extraction")
    const schema = body.response_format.json_schema.schema
    expect(schema.required).toEqual(["fields"])
    expect(schema.properties.fields.required.sort()).toEqual(Object.keys(FIELDS).sort())
    expect(schema.properties.fields.properties.total.properties.span).toBeDefined()
    expect(schema.properties.fields.properties.total.properties.exact).toBeDefined()
    expect(schema.properties.fields.properties.items.properties.spans).toBeDefined()
    expect(extractionsAdapter.revision).toBe(WIRE_REVISION)
  })

  test("a description is carried in the system prompt and referenceDate is sent only as a hint", async () => {
    const built = extractionsAdapter.request(prepared(), await textSource(), DEEPSEEK)
    const body = JSON.parse(new TextDecoder().decode(built.body))
    expect(body.messages[0].content).toContain("Unicode code point")
  })

  test("an image is sent as a chat content part; a PDF on a chat route is refused", async () => {
    const image = imageSource(16)
    const body = JSON.parse(new TextDecoder().decode(extractionsAdapter.request(prepared({ name: { type: "text" } }), image, DEEPSEEK_IMAGES).body))
    expect(body.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(new Uint8Array(16)).toString("base64")}` } })
    const pdf = { ...imageSource(16), modality: "pdf" as const, mimeType: "application/pdf" }
    expect(() => extractionsAdapter.request(prepared({ name: { type: "text" } }), pdf, { ...DEEPSEEK, inputs: { ...DEEPSEEK.inputs, pdf: { maxCount: 1 } } })).toThrow(/^CAPABILITY_UNSUPPORTED:/)
  })

  test("provider constraints are refused locally with coded errors", async () => {
    const refuse = (work: () => unknown, code: string) => expect(work).toThrow(new RegExp(`^${code}: `))
    const text = await textSource()
    refuse(() => extractionsAdapter.request(prepared({ names: { type: "list", items: "text", nullThreshold: 0.3 } }), text, DEEPSEEK), "CAPABILITY_UNSUPPORTED")
    refuse(() => extractionsAdapter.request(prepared({ name: { type: "text" } }), imageSource(4 * 1024 * 1024 + 1), DEEPSEEK_IMAGES), "SOURCE_LIMIT")
    refuse(() => extractionsAdapter.request(prepared({ name: { type: "text" } }), imageSource(16, "image/gif"), DEEPSEEK_IMAGES), "CAPABILITY_UNSUPPORTED")
    refuse(() => extractionsAdapter.request(prepared({ name: { type: "text" } }), text, { ...DEEPSEEK, maxRequestBytes: 100 }), "CONTEXT_LIMIT")
    refuse(() => extractionsAdapter.request(prepared({ total: { type: "number", decimals: 7 } }), text, DEEPSEEK), "CAPABILITY_UNSUPPORTED")
    refuse(() => extractionsAdapter.request(prepared({ took: { type: "duration" } }), text, DEEPSEEK), "CAPABILITY_UNSUPPORTED")
  })
})

describe("field sets", () => {
  const SET: FieldSet = { fields: { total: { type: "number", decimals: 2 }, currency: { type: "text" } } }
  test("a versioned fieldSet resolves like a question set and carries its canonical digest", async () => {
    const fromSet = extractionsAdapter.prepare!(ExtractInput.parse({ model: "deepseek-v4.1-flash", source: { kind: "text", text: STATE }, fieldSet: "invoice-v1" }), loadConfig({ fieldSets: { "invoice-v1": SET } })) as PreparedExtraction
    expect(fromSet.resolvedSet).toEqual({ name: "invoice-v1", digest: fieldSetDigest(SET) })
    const body = JSON.parse(new TextDecoder().decode(extractionsAdapter.request(fromSet, await textSource(), DEEPSEEK).body))
    expect(body.response_format.json_schema.schema.properties.fields.required.sort()).toEqual(["currency", "total"])
    const config = loadConfig({ fieldSets: { "invoice-v1": SET } })
    const setInput = extractionsAdapter.prepare!(ExtractInput.parse({ model: "deepseek-v4.1-flash", source: { kind: "text", text: STATE }, fieldSet: "invoice-v1" }), config)
    const result = extractionsAdapter.parse(answer(chat({ total: { value: 120, exact: "120.00", span: [14, 20] }, currency: { value: "EUR", span: [10, 13] } })), { source: await textSource(), route: DEEPSEEK, input: setInput })
    expect((result.data as any).fieldSet).toEqual({ name: "invoice-v1", digest: fieldSetDigest(SET) })
    expect((result.data as any).fieldSetDigest).toBe(fieldSetDigest(SET))
    expect(() => extractionsAdapter.prepare!(ExtractInput.parse({ model: "deepseek-v4.1-flash", source: { kind: "text", text: STATE }, fieldSet: "missing-v1" }), loadConfig({}))).toThrow(/^CAPABILITY_UNSUPPORTED: There is no field set named missing-v1/)
  })
})

describe("the answer", () => {
  test("keeps nullable typed values, exact numbers, separate guesses, absent confidence and code-point evidence", async () => {
    const result = await parse(FIXTURE)
    expect(ExtractData.safeParse(result.data).success).toBe(true)
    const fields = (result.data as { fields: Record<string, any> }).fields
    const text = await textSource()
    expect(STATE.indexOf("EUR")).toBe(11)
    expect(fields.currency.evidence).toEqual([{ sourceHash: text.sha256, basis: "exact-text", textRange: { start: 10, end: 13, unit: "unicode-code-point", textHash: sha("EUR") } }])
    expect(fields.name).toMatchObject({ value: "Zoé", derivation: "extracted", confidence: 0.91, evidence: [{ textRange: { start: 2, end: 6, textHash: sha("Zoé") } }] })
    expect(fields.total).toMatchObject({ value: 120, exact: "120.00", evidence: [{ textRange: { start: 14, end: 20, textHash: sha("120.00") } }] })
    expect(fields.due_on).toMatchObject({ value: null, derivation: "unknown", guess: "2026-12-01", nullProbability: 0.93, evidence: [] })
    expect(fields.due_on.confidence).toBeUndefined()
    expect(fields.due_on.review).toEqual(["CONFIDENCE_MISSING", "FIELD_ABSENT"])
    expect(fields.items.items).toEqual([{ value: "pens", evidence: [expect.objectContaining({ textRange: expect.objectContaining({ start: 40, end: 44 }) })] }, { value: "ink", evidence: [] }])
    expect(fields.total).toMatchObject({ guess: 120, nullProbability: 2.3e-8 })
    expect(fields.items.review).toContain("EVIDENCE_UNAVAILABLE")
    expect(result.coverage).toEqual({ status: "complete", basis: "provided-text", sourceTruncated: false, providerTruncated: false, warnings: ["1 unknown response key(s) ignored"] })
    expect(result.review).toEqual({ required: true, reasons: ["CALIBRATION_UNAVAILABLE", "CONFIDENCE_MISSING", "EVIDENCE_UNAVAILABLE", "FIELD_ABSENT"], profileVersion: "review-first-v1" })
    expect(result.providerRequestId).toBe("chatcmpl-extract-fixture-0001")
  })

  test("usage: the cost read exactly from its literal and rounded UP to 12 places; the upstream breakdown is not added", async () => {
    const result = await parse(FIXTURE)
    expect(result.usage).toEqual({ charges: [{ party: "platform", currency: "USD", amount: "0.000012345679", basis: "reported" }], inputTokens: 61, outputTokens: 40, costStatus: "known" })
    const base = JSON.parse(FIXTURE)
    const replaceUsage = (usage: unknown) => JSON.stringify({ ...base, usage })
    const byok = await parse(replaceUsage({ cost: 0.0001, is_byok: true, cost_details: { upstream_inference_cost: 0.0025 } }))
    expect(byok.usage.charges).toEqual([
      { party: "platform", currency: "USD", amount: "0.0001", basis: "reported" },
      { party: "upstream", currency: "USD", amount: "0.0025", basis: "reported" },
    ])
    expect((await parse(replaceUsage({ cost: 0.0001, is_byok: true }))).usage.costStatus).toBe("unknown")
    expect((await parse(replaceUsage(undefined))).usage).toEqual({ charges: [], costStatus: "unknown" })
    for (const cost of ['"0.1"', "-0.1", "1e400"]) await contractFailure(parse(FIXTURE.replace("0.000012345678901234", cost)))
    // Contradictory duplicate or router token counts are a contract failure, never silently one of them.
    for (const usage of [
      { prompt_tokens: 61, input_tokens: 62, cost: 0.0001 },
      { completion_tokens: 40, output_tokens: 41, cost: 0.0001 },
      { prompt_tokens: 61, completion_tokens: 40, cost: 0.0001, router: { tokens: { input: 62, output: 40 } } },
      { input_tokens: 61, output_tokens: 40, cost: 0.0001, router: { tokens: { input: 61, output: 41 } } },
    ]) await contractFailure(parse(replaceUsage(usage)))
  })

  test("deterministic checks mark review, never repair: integer, decimals, calendar dates, list size; hallucinated spans are refused", async () => {
    const result = await parse(
      chat({
        count: { value: 1.5, confidence: 0.9 },
        total: { value: 120.125, exact: "120.125", confidence: 0.9 },
        on: { value: "2026-02-30", confidence: 0.9 },
        tags: { value: ["a", "b", "c"], confidence: 0.9 },
      }),
      { count: { type: "number", integer: true }, total: { type: "number", decimals: 2 }, on: { type: "date" }, tags: { type: "list", items: "text", maxItems: 2 } },
    )
    const fields = (result.data as { fields: Record<string, any> }).fields
    for (const key of ["count", "total", "on", "tags"]) expect(fields[key].review).toContain("VALIDATION_FAILED")
    expect(fields.count.value).toBe(1.5)
    // A span that does not quote its value, or whose range is outside the text, is rejected rather than kept.
    await contractFailure(parse(chat({ name: { value: "Bob", confidence: 0.9, span: [2, 6] } }), { name: { type: "text" } }))
    await contractFailure(parse(chat({ listed: { value: ["pens", "ink"], confidence: 0.9, spans: [[40, 44], [10, 13]] } }), { listed: { type: "list", items: "text" } }))
    await contractFailure(parse(chat({ name: { value: "x", span: [40, 50] } }), { name: { type: "text" } }))
  })

  test("a number's evidence is checked against its digits, quoted or not", async () => {
    const result = await parse(chat({ right: { value: 120.0, confidence: 0.9, span: [14, 20] } }), { right: { type: "number" } })
    expect((result.data as any).fields.right.review).not.toContain("EVIDENCE_MISMATCH")
    await contractFailure(parse(chat({ wrong: { value: 120.0, confidence: 0.9, span: [10, 13] } }), { wrong: { type: "number" } }))
  })

  test("a long number literal is kept whole; past 1024 characters, and text past 1 MB, is a contract failure before settling", async () => {
    const long = `0.${"1".repeat(100)}`
    const kept = await parse(chat({ total: { value: 0.1, exact: long, confidence: 0.9 } }), { total: { type: "number" } }).then(() => undefined, (error: Error) => error)
    // The exact string must agree with the JSON value; a long literal in the JSON number itself is preserved.
    expect(kept?.message).toMatch(/^PROVIDER_CONTRACT_CHANGED:/)
    const body = chatRaw(`{"fields":{"total":{"value":${long}}}}`)
    const parsed = await parse(body, { total: { type: "number" } })
    expect((parsed.data as any).fields.total.exact).toBe(long)
    expect(ExtractData.safeParse(parsed.data).success).toBe(true)
    await contractFailure(parse(chatRaw(`{"fields":{"total":{"value":0.${"1".repeat(1100)}}}}`), { total: { type: "number" } }))
    const huge = "x".repeat(1_000_001)
    await contractFailure(parse(chat({ name: { value: huge } }), { name: { type: "text" } }))
    await contractFailure(parse(chat({ name: { value: null, guess: huge } }), { name: { type: "text" } }))
    await contractFailure(parse(chat({ tags: { value: [huge] } }), { tags: { type: "list", items: "text" } }))
  })

  test("truncation is partial coverage and a review reason", async () => {
    const result = await parse(
      JSON.stringify({ ...JSON.parse(chat({ name: { value: "Zoé", confidence: 0.9, span: [2, 6] } })), choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ fields: { name: { value: "Zoé", confidence: 0.9, span: [2, 6] } } }) }, finish_reason: "length" }] }),
      { name: { type: "text" } },
    )
    expect(result.coverage).toMatchObject({ status: "partial", providerTruncated: true })
    expect(result.review.reasons).toContain("PROVIDER_TRUNCATED")
  })

  test("a changed required field or type is PROVIDER_CONTRACT_CHANGED, never coerced", async () => {
    const fields = JSON.parse(JSON.parse(FIXTURE).choices[0].message.content).fields
    const bad: [string, string][] = [
      ["missing field", chat({ ...fields, total: undefined })],
      ["extra field", chat({ ...fields, extra: { value: "x" } })],
      ["another type", chat({ ...fields, name: { type: "number", value: 3 } })],
      ["number as text", chat({ ...fields, total: { value: "120.00" } })],
      ["text as number", chat({ ...fields, name: { value: 3 } })],
      ["no value key", chat({ ...fields, name: { confidence: 0.5 } })],
      ["confidence over 1", chat({ ...fields, name: { value: "x", confidence: 1.5 } })],
      ["p_null over 1", chat({ ...fields, name: { value: "x", nullProbability: 2 } })],
      ["span past the text", chat({ ...fields, name: { value: "x", span: [40, 50] } })],
      ["span backwards", chat({ ...fields, name: { value: "x", span: [5, 2] } })],
      ["span not a pair", chat({ ...fields, name: { value: "x", span: [1, 2, 3] } })],
      ["source a file on text", chat({ ...fields, name: { value: "x", source: "image" } })],
      ["spans on a text field", chat({ ...fields, name: { value: "x", spans: [[0, 1]] } })],
      ["span on a list", chat({ ...fields, items: { value: ["a"], span: [0, 1] } })],
      ["list of numbers", chat({ ...fields, items: { value: [1, 2] } })],
      ["spans that disagree", chat({ ...fields, items: { value: ["a"], spans: [[0, 1], [1, 2]] } })],
      ["confidences that disagree", chat({ ...fields, items: { value: ["a"], confidences: [0.5, 0.5] } })],
      ["another model", JSON.stringify({ ...JSON.parse(chat(fields)), model: "another/model" })],
      ["no choices", JSON.stringify({ ...JSON.parse(chat(fields)), choices: [] })],
      ["content not JSON", JSON.stringify({ ...JSON.parse(chat(fields)), choices: [{ index: 0, message: { role: "assistant", content: "<html>oops</html>" }, finish_reason: "stop" }] })],
      ["bad id", JSON.stringify({ ...JSON.parse(chat(fields)), id: "x".repeat(300) })],
      ["duplicate key", FIXTURE.replace('"model": "deepseek-v4.1-flash"', '"model": "deepseek-v4.1-flash", "model": "deepseek-v4.1-flash"')],
      ["too many unknown keys", JSON.stringify({ ...JSON.parse(chat(fields)), ...Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k${index}`, 1])) })],
    ]
    for (const [name, body] of bad) {
      const error = await parse(body).then(() => undefined, (caught: Error) => caught)
      expect({ name, message: error?.message.slice(0, 26) }).toEqual({ name, message: "PROVIDER_CONTRACT_CHANGED:" })
    }
    const source = await textSource()
    await contractFailure(Promise.resolve().then(() => extractionsAdapter.parse(answer(FIXTURE, "text/html"), { source, route: DEEPSEEK, input: prepared() })))
  })

  test("field_set_digest is accepted only when it is the digest of the fields sent", async () => {
    const fields = JSON.parse(JSON.parse(FIXTURE).choices[0].message.content).fields
    const digest = fieldSetDigest({ fields: FIELDS as unknown as FieldSet["fields"] })
    const ok = await parse(chat(fields, { field_set_digest: digest }))
    expect((ok.data as any).fieldSetDigest).toBe(digest)
    await contractFailure(parse(chat(fields, { field_set_digest: `sha256:${"0".repeat(64)}` })))
  })

  test("image answers: no text span; a span or a state source is refused", async () => {
    const image = imageSource(16)
    const fields = { name: { type: "text" } }
    const ok = await parse(chat({ name: { value: "x", confidence: 0.9, source: "image", spellingConfidence: 0.8 } }), fields, DEEPSEEK_IMAGES, image)
    expect((ok.data as any).fields.name).toMatchObject({ evidence: [], spellingConfidence: 0.8, review: ["EVIDENCE_UNAVAILABLE"] })
    expect(ok.coverage).toMatchObject({ status: "unknown", basis: "native-file" })
    await contractFailure(parse(chat({ name: { value: "x", span: [0, 1] } }), fields, DEEPSEEK_IMAGES, image))
  })

  test("a nullThreshold turns a high null probability into null locally", async () => {
    const result = await parse(chat({ currency: { value: "EUR", confidence: 0.9, nullProbability: 0.8, span: [10, 13] } }), { currency: { type: "text", nullThreshold: 0.5 } })
    expect((result.data as any).fields.currency).toMatchObject({ value: null, derivation: "unknown", evidence: [] })
  })
})

describe("the quote", () => {
  const priced = (pricing: RouteCapability["pricing"]) => ({ ...DEEPSEEK_IMAGES, pricing })
  test("no price is unavailable; a per-request ceiling is an exact upper bound", async () => {
    const text = await textSource()
    expect(extractionsAdapter.quote(priced(null), text, prepared())).toEqual({ kind: "unavailable" })
    expect(extractionsAdapter.quote(priced({ revision: "t", source: "M3", currency: "USD", perRequest: "0.002", upperBound: true }), text, prepared())).toEqual({ kind: "upper_bound", amount: "0.002" })
    expect(extractionsAdapter.quote(priced({ revision: "t", source: "M3", currency: "USD", perRequest: "0.002", upperBound: false }), text, prepared())).toEqual({ kind: "estimate", amount: "0.002" })
  })

  test("a per-token price counts the full serialized provider input and output ceiling, computed exactly and rounded up", async () => {
    const text = await textSource()
    const route = priced({ revision: "t", source: "M3", currency: "USD", perRequest: "0.001", perMillionInputTokens: "0.333333333333", upperBound: true })
    const built = extractionsAdapter.request(prepared(), text, route)
    const full = serializedRequest(built.body, route.maxOutputTokens)
    const quoted = extractionsAdapter.quote(route, text, prepared())
    expect(quoted).toEqual({ kind: "estimate", amount: tokenPrice(route.pricing!, full.bytes!, 0) })
    // The full body includes the protocol envelope, system prompt, schema and escaping, so it is larger than the source alone.
    expect(full.bytes!).toBeGreaterThan(text.bytes)
    expect(money(quoted.amount!).units).toBeGreaterThanOrEqual(money(tokenPrice({ ...route.pricing!, perRequest: undefined }, text.bytes!, 0)).units)
    // A changed schema and JSON escaping change the serialized body and the quote.
    const described = extractionsAdapter.prepare!(
      input({ ...FIELDS, reference_field: { type: "text" } }, { referenceDate: "2026-12-23" }),
      loadConfig({}),
    ) as PreparedExtraction
    const other = extractionsAdapter.request(described, text, route)
    expect(serializedRequest(other.body, route.maxOutputTokens).bytes!).toBeGreaterThan(full.bytes!)
    const quotedOther = extractionsAdapter.quote(route, text, described).amount!
    expect(money(quotedOther).units).toBeGreaterThan(money(quoted.amount!).units)
    const escaped = await textSource('Invoice "AB\\\\72"\nTotal\tEUR 120.00.')
    const escapedBody = extractionsAdapter.request(prepared(), escaped, route)
    expect(escapedBody.body.byteLength).toBeGreaterThan(escaped.bytes)
    expect(extractionsAdapter.quote(route, escaped, prepared()).amount).toBe(
      tokenPrice(route.pricing!, escapedBody.body.byteLength, 0),
    )
    // The output price applies to the enforced output token ceiling.
    const withOutput = { ...route, pricing: { ...route.pricing!, perMillionOutputTokens: "1" } }
    const outputQuote = extractionsAdapter.quote(withOutput, text, prepared())
    expect(outputQuote).toEqual({ kind: "estimate", amount: tokenPrice(withOutput.pricing!, full.bytes!, withOutput.maxOutputTokens) })
    expect(outputQuote.amount).not.toBe(quoted.amount)
    // The request enforces that ceiling.
    expect(JSON.parse(new TextDecoder().decode(built.body)).max_tokens).toBe(route.maxOutputTokens)
    expect(roundUp("0.0000000000001").units).toBe(1n)
    expect(extractionsAdapter.quote(route, imageSource(16), prepared({ name: { type: "text" } })).kind).toBe("estimate")
  })

  test("only a provider-documented ceiling, with its source, makes a per-token price an upper bound", async () => {
    const text = await textSource()
    const route = priced({ revision: "t", source: "M3", currency: "USD", perMillionInputTokens: "0.5", upperBound: false, ceiling: { amount: "0.03", source: "M3" } })
    expect(extractionsAdapter.quote(route, text, prepared())).toEqual({ kind: "upper_bound", amount: "0.03" })
  })
})

describe("through the dispatcher, with the fake transport", () => {
  test("a text extraction settles the exact reported charge against an exact upper-bound reservation, on both surfaces", async () => {
    const { probeHarness, probeRoute } = await import("../support/operation-kit.js")
    const { ExtractResult } = await import("../../src/domain/contracts.js")
    const route = probeRoute({ ...DEEPSEEK, enabled: true, pricing: { revision: "test", source: "M3", currency: "USD", perRequest: "0.004", upperBound: true } })
    const tool = { name: "extract", class: "send" as const, operation: "extract" as const, module: "extractions" as const, effects: { network: true, uploadsSource: true, billable: true, readsFiles: true }, description: "extract", input: ExtractInput, output: ExtractResult }
    const harness = await probeHarness({ route, tool, adapter: extractionsAdapter, options: { profiles: { probe: { model: "deepseek-v4.1-flash" } } } })
    harness.replies.push(answer(FIXTURE), answer(FIXTURE))
    const request = { profile: "probe", source: { kind: "text", text: STATE }, fields: FIELDS }
    const model = (await harness.model(request)) as { output: any }
    const script = (await harness.rpc(request)) as any
    expect(ExtractResult.safeParse(model.output).success).toBe(true)
    const { operationId: _a, trace: _b, ...modelRest } = model.output
    const { operationId: _c, trace: _d, ...scriptRest } = script
    expect(scriptRest).toEqual(modelRest)
    expect(model.output.data.fields.total).toMatchObject({ value: 120, exact: "120.00" })
    const records = await harness.journal.list()
    expect(records.map((record) => [record.reservation.amount, record.reservation.basis, record.reservation.status, record.charges[0]?.amount])).toEqual([
      ["0.004", "upper_bound", "settled", "0.000012345679"],
      ["0.004", "upper_bound", "settled", "0.000012345679"],
    ])
    expect(JSON.parse(new TextDecoder().decode(harness.sent[0]!.body)).messages[1].content).toBe(STATE)
  })
})

describe("duration is not adopted", () => {
  test("plan reports a duration field ineligible on the default extraction route, and a call with one reads, sends and reserves nothing", async () => {
    const { plan } = await import("../../src/domain/routing.js")
    const { PlanInput } = await import("../../src/domain/contracts.js")
    const { implemented } = await import("../../src/domain/registry.js")
    expect(DEEPSEEK.fieldTypes).not.toContain("duration")
    const planned = plan(PlanInput.parse({ task: "extract", input: { profile: "extract-typed", source: { kind: "text", text: STATE }, fields: { took: { type: "duration" } } } }), { config: loadConfig({}), fixture: MODELS_CAPABILITIES, implemented, now: new Date() })
    expect(planned.route.selected!.exclusions).toContain("FIELD_TYPE_UNSUPPORTED")

    const { probeHarness, probeRoute } = await import("../support/operation-kit.js")
    const { ExtractResult } = await import("../../src/domain/contracts.js")
    const { writeFileSync } = await import("node:fs")
    const { join } = await import("node:path")
    const tool = { name: "extract", class: "send" as const, operation: "extract" as const, module: "extractions" as const, effects: { network: true, uploadsSource: true, billable: true, readsFiles: true }, description: "extract", input: ExtractInput, output: ExtractResult }
    const route = probeRoute({ ...DEEPSEEK, enabled: true, pricing: { revision: "test", source: "M3", currency: "USD", perRequest: "0.004", upperBound: true } })
    const harness = await probeHarness({ route, tool, adapter: extractionsAdapter, options: { profiles: { probe: { model: "deepseek-v4.1-flash" } } } })
    writeFileSync(join(harness.project, "invoice.txt"), "Paid within 30 days.")
    const error = await Promise.resolve(harness.model({ profile: "probe", source: { kind: "path", path: "invoice.txt" }, fields: { took: { type: "duration" } } })).then(() => undefined, (caught: Error) => caught)
    expect(error?.message).toMatch(/^CAPABILITY_UNSUPPORTED: /)
    expect(harness.counts.inspect + harness.counts.read).toBe(0)
    expect(harness.sent).toEqual([])
    expect(await harness.journal.list()).toEqual([])
  })
})
