/**
 * Direct proofs for the programmatic synthetic provider fixture.
 *
 * These tests use the public factory from this checkout's pinned contract and the real wire adapters to build the
 * exact requests a commit would send. They prove the fixture accepts the actual reviewed payloads for both aliases,
 * rejects wrong aliases, foreign origins, extra arguments and malformed bodies without mutating state or recording an
 * effect, derives the observed accounting transition independently, and keeps the expected effect table exact.
 */
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { isTrustedSyntheticFixture, syntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { loadConfig } from "../../src/domain/config.js"
import { DecideInput, ExtractInput } from "../../src/domain/contracts.js"
import { MODELS_CAPABILITIES, type RouteCapability } from "../../src/provider/capabilities.js"
import { decisionsAdapter } from "../../src/provider/decisions.js"
import { extractionsAdapter } from "../../src/provider/extractions.js"
import type { Snapshot } from "../../src/runtime/sources.js"
import {
  createFixture,
  createSyntheticBillingState,
  SYNTHETIC_ALIASES,
  SYNTHETIC_CREDENTIALS,
  SYNTHETIC_DECIDE_MICROS,
  SYNTHETIC_DECIDE_PATH,
  SYNTHETIC_DECISION_TEXT,
  SYNTHETIC_EXPECTED_EFFECTS,
  SYNTHETIC_EXTRACT_MICROS,
  SYNTHETIC_EXTRACT_PATH,
  SYNTHETIC_EXTRACT_TEXT,
  SYNTHETIC_GATEWAY_URL,
  SYNTHETIC_INPUTS,
  syntheticFixtureFetch,
  type SyntheticAlias,
  type SyntheticBillingState,
  type SyntheticFixtureFactory,
  type SyntheticOperation,
} from "./synthetic-fixture.js"

const config = loadConfig({})

function prepareExtraction(input: unknown): unknown {
  const prepare = extractionsAdapter.prepare
  if (prepare === undefined) throw new Error("the extraction adapter must prepare its input")
  return prepare(input, config)
}

function prepareDecision(input: unknown): unknown {
  const prepare = decisionsAdapter.prepare
  if (prepare === undefined) throw new Error("the decision adapter must prepare its input")
  return prepare(input, config)
}

const route = (operation: SyntheticOperation): RouteCapability => {
  const model = operation === "extract" ? "deepseek-v4.1-flash" : "jev-1.14"
  const found = MODELS_CAPABILITIES.routes.find((entry) => entry.operation === operation && entry.model === model)
  if (found === undefined) throw new Error(`no reviewed route for ${operation}`)
  return found
}

function textSnapshot(text: string): Snapshot {
  const bytes = new TextEncoder().encode(text)
  return {
    origin: "text",
    modality: "text",
    mimeType: "text/plain",
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(text).digest("hex"),
    codePoints: [...text].length,
    content: () => Uint8Array.from(bytes),
    text: () => text,
  }
}

function builtRequest(operation: SyntheticOperation, account: SyntheticAlias = "work") {
  const input = operation === "extract" ? SYNTHETIC_INPUTS.plan_extract : SYNTHETIC_INPUTS.plan_decide
  const routeOf = route(operation)
  const built =
    operation === "extract"
      ? extractionsAdapter.request(prepareExtraction(input), textSnapshot(SYNTHETIC_EXTRACT_TEXT), routeOf)
      : decisionsAdapter.request(prepareDecision(input), textSnapshot(SYNTHETIC_DECISION_TEXT), routeOf)
  const body = new TextDecoder().decode(built.body)
  return {
    url: SYNTHETIC_GATEWAY_URL + built.path,
    method: "POST",
    headers: {
      authorization: `Bearer ${SYNTHETIC_CREDENTIALS[account]}`,
      "content-type": "application/json",
    },
    body,
    json: JSON.parse(body) as unknown,
    account,
  }
}

function contextFor(state: Record<string, unknown> = createSyntheticBillingState() as unknown as Record<string, unknown>) {
  const effects: { operation: string; account?: string; target: string; detail?: Readonly<Record<string, unknown>> }[] = []
  return {
    effects,
    context: {
      state,
      credentials: { ...SYNTHETIC_CREDENTIALS },
      recordEffect(effect: { operation: string; account?: string; target: string; detail?: Readonly<Record<string, unknown>> }) {
        effects.push(effect)
      },
    },
  }
}

function bodyOf(response: { body?: unknown }): Record<string, unknown> {
  const value = typeof response.body === "string" ? (JSON.parse(response.body) as unknown) : response.body
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("the fixture answer has no object body")
  return value as Record<string, unknown>
}

/** Independent effect/state comparison used by the negative controls as well as positive assertions. */
function effectProblems(
  effects: readonly { readonly operation: string; readonly account?: string; readonly target: string }[],
  before: SyntheticBillingState,
  after: SyntheticBillingState,
  expected: {
    readonly operation: string
    readonly account: string
    readonly target: string
    readonly state: { readonly path: readonly string[]; readonly before: unknown; readonly after: unknown }
  },
): string[] {
  const problems: string[] = []
  if (effects.length !== 1) problems.push(`recorded ${effects.length} effects, not exactly one`)
  const actual = effects[0]
  if (actual === undefined) return [...problems, "no effect was recorded"]
  if (actual.operation !== expected.operation) problems.push(`operation ${actual.operation} != ${expected.operation}`)
  if (actual.account !== expected.account) problems.push(`account ${String(actual.account)} != ${expected.account}`)
  if (actual.target !== expected.target) problems.push(`target ${actual.target} != ${expected.target}`)
  const [operation, alias] = expected.state.path as readonly [SyntheticOperation, SyntheticAlias]
  if (operation === undefined || alias === undefined) problems.push("expected path is not operation/alias")
  else {
    const actualBefore = before[operation]?.[alias]
    const actualAfter = after[operation]?.[alias]
    if (JSON.stringify(actualBefore) !== JSON.stringify(expected.state.before)) problems.push(`before ${JSON.stringify(actualBefore)} != ${JSON.stringify(expected.state.before)}`)
    if (JSON.stringify(actualAfter) !== JSON.stringify(expected.state.after)) problems.push(`after ${JSON.stringify(actualAfter)} != ${JSON.stringify(expected.state.after)}`)
    for (const otherOperation of ["extract", "decide"] as const) {
      for (const otherAlias of SYNTHETIC_ALIASES) {
        if (otherOperation === operation && otherAlias === alias) continue
        if (JSON.stringify(before[otherOperation][otherAlias]) !== JSON.stringify(after[otherOperation][otherAlias]))
          problems.push(`${otherOperation}.${otherAlias} changed`)
      }
    }
  }
  return problems
}

describe("the programmatic Inference fixture", () => {
  test("uses the injected public factory, names both synthetic aliases and carries exact expected effects", () => {
    let calls = 0
    let seen: Record<string, unknown> | undefined
    const injected: SyntheticFixtureFactory = (spec) => {
      calls += 1
      seen = spec as unknown as Record<string, unknown>
      return syntheticProviderFixture(spec)
    }
    const fixture = createFixture(injected)
    expect(calls).toBe(1)
    expect(isTrustedSyntheticFixture(fixture)).toBe(true)
    expect(seen?.["plugin"]).toBe("inference")
    expect(seen?.["options"]).toEqual({ gatewayUrl: SYNTHETIC_GATEWAY_URL })
    expect(fixture.kind).toBe("synthetic-provider-fixture")
    expect(fixture.plugin).toBe("inference")
    expect(fixture.accounts).toEqual([
      { alias: "work", profile: {}, credential: SYNTHETIC_CREDENTIALS.work },
      { alias: "personal", profile: {}, credential: SYNTHETIC_CREDENTIALS.personal },
    ])
    for (const account of fixture.accounts) expect(account.credential?.startsWith("synthetic-")).toBe(true)
    expect(fixture.state).toEqual(createSyntheticBillingState())
    expect(Object.keys(fixture.inputs).sort()).toEqual(["plan_decide", "plan_extract", "probe"])
    expect(fixture.expectedEffects["commit_extract"]).toEqual(SYNTHETIC_EXPECTED_EFFECTS.commit_extract)
    expect(fixture.expectedEffects["commit_decide"]).toEqual(SYNTHETIC_EXPECTED_EFFECTS.commit_decide)
    expect(ExtractInput.safeParse(SYNTHETIC_INPUTS.plan_extract).success).toBe(true)
    expect(DecideInput.safeParse(SYNTHETIC_INPUTS.plan_decide).success).toBe(true)
    expect(isTrustedSyntheticFixture(createFixture())).toBe(true)
  })

  test("accepts exact plugin-built requests for both aliases and records independent billing transitions", () => {
    const initial = createSyntheticBillingState()
    const { context, effects } = contextFor(createSyntheticBillingState() as unknown as Record<string, unknown>)

    const workExtract = syntheticFixtureFetch(builtRequest("extract", "work"), context)
    expect(workExtract.status).toBe(200)
    const extractBody = bodyOf(workExtract)
    expect(extractBody).toMatchObject({ id: "chatcmpl-synthetic-work", model: "deepseek-v4.1-flash", usage: { cost: 0.000012 } })
    const firstChoice = (extractBody["choices"] as { message: { content: string } }[])[0]
    if (firstChoice === undefined) throw new Error("the extract answer has no choice")
    const content = JSON.parse(firstChoice.message.content) as {
      fields: { total: { value: number; exact: string; confidence: number; span: [number, number] } }
    }
    expect(content.fields.total).toMatchObject({ value: 120, exact: "120.00", confidence: 0.88 })
    const points = [...SYNTHETIC_EXTRACT_TEXT]
    expect(points.slice(content.fields.total.span[0], content.fields.total.span[1]).join("")).toBe("120.00")
    expect(context.state).toEqual({
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 0, micros: 0 } },
      decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
    })
    expect(effects).toHaveLength(1)
    expect(effects[0]).toMatchObject({
      operation: "models.extract",
      account: "work",
      target: "extract",
      detail: { path: SYNTHETIC_EXTRACT_PATH, calls: 1, micros: SYNTHETIC_EXTRACT_MICROS },
    })
    expect(effectProblems(effects, initial, context.state as unknown as SyntheticBillingState, SYNTHETIC_EXPECTED_EFFECTS.commit_extract)).toEqual([])

    const personalExtract = syntheticFixtureFetch(builtRequest("extract", "personal"), context)
    expect(personalExtract.status).toBe(200)
    expect(bodyOf(personalExtract)["id"]).toBe("chatcmpl-synthetic-personal")
    expect((context.state as unknown as SyntheticBillingState).extract.work).toEqual({ calls: 1, micros: SYNTHETIC_EXTRACT_MICROS })
    expect((context.state as unknown as SyntheticBillingState).extract.personal).toEqual({ calls: 1, micros: SYNTHETIC_EXTRACT_MICROS })
    expect(effects.at(-1)).toMatchObject({ operation: "models.extract", account: "personal", target: "extract" })

    const workDecide = syntheticFixtureFetch(builtRequest("decide", "work"), context)
    expect(workDecide.status).toBe(200)
    const decideBody = bodyOf(workDecide)
    expect(decideBody).toMatchObject({
      id: "sys1-synthetic-work",
      model: "jev-1.14",
      answers: { paid: { type: "noul", noul: 0.12 } },
      usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
    })
    expect((context.state as unknown as SyntheticBillingState).decide.work).toEqual({ calls: 1, micros: SYNTHETIC_DECIDE_MICROS })
    expect((context.state as unknown as SyntheticBillingState).decide.personal).toEqual({ calls: 0, micros: 0 })
    expect(effects.at(-1)).toMatchObject({
      operation: "models.decide",
      account: "work",
      target: "decide",
      detail: { path: SYNTHETIC_DECIDE_PATH, calls: 1, micros: SYNTHETIC_DECIDE_MICROS },
    })
  })

  test("preserves existing sibling billing values when one alias advances", () => {
    const state = {
      extract: { work: { calls: 3, micros: 7 }, personal: { calls: 2, micros: 5 } },
      decide: { work: { calls: 4, micros: 9 }, personal: { calls: 1, micros: 2 } },
    }
    const { context, effects } = contextFor(state as unknown as Record<string, unknown>)
    const response = syntheticFixtureFetch(builtRequest("decide", "personal"), context)
    expect(response.status).toBe(200)
    expect(state).toEqual({
      extract: { work: { calls: 3, micros: 7 }, personal: { calls: 2, micros: 5 } },
      decide: { work: { calls: 4, micros: 9 }, personal: { calls: 2, micros: 2 + SYNTHETIC_DECIDE_MICROS } },
    })
    expect(effects).toHaveLength(1)
    expect(effects[0]).toMatchObject({ account: "personal", target: "decide" })
  })

  test("rejects wrong aliases, foreign origins, extra arguments and malformed payloads without state or effect", () => {
    const validExtract = builtRequest("extract", "work")
    const validDecide = builtRequest("decide", "work")
    const cases: { readonly name: string; readonly request: Record<string, unknown>; readonly state?: unknown; readonly status: number }[] = [
      { name: "unknown alias", request: { ...validExtract, account: "nobody" }, status: 401 },
      { name: "missing alias", request: { ...validExtract, account: undefined }, status: 401 },
      {
        name: "mismatched credential",
        request: { ...validExtract, headers: { ...validExtract.headers, authorization: `Bearer ${SYNTHETIC_CREDENTIALS.personal}` } },
        status: 401,
      },
      { name: "missing credential", request: { ...validExtract, headers: { "content-type": "application/json" } }, status: 401 },
      { name: "foreign server", request: { ...validExtract, url: validExtract.url.replace("127.0.0.1", "localhost") }, status: 404 },
      { name: "foreign origin", request: { ...validExtract, url: `https://models.example.test${SYNTHETIC_EXTRACT_PATH}` }, status: 404 },
      { name: "extra path", request: { ...validExtract, url: `${validExtract.url}/extra` }, status: 404 },
      { name: "wrong path", request: { ...validExtract, url: `${SYNTHETIC_GATEWAY_URL}/v1/messages` }, status: 404 },
      { name: "wrong method", request: { ...validExtract, method: "GET" }, status: 405 },
      { name: "wrong content type", request: { ...validExtract, headers: { ...validExtract.headers, "content-type": "text/plain" } }, status: 415 },
      {
        name: "malformed JSON",
        request: { ...validExtract, body: "{", json: undefined },
        status: 400,
      },
      {
        name: "body differs from parsed JSON",
        request: { ...validExtract, json: { ...(validExtract.json as Record<string, unknown>), model: "other-model" } },
        status: 400,
      },
      {
        name: "extract extra argument",
        request: (() => {
          const json = { ...(validExtract.json as Record<string, unknown>), extra: true }
          return { ...validExtract, body: JSON.stringify(json), json }
        })(),
        status: 400,
      },
      {
        name: "extract wrong model",
        request: (() => {
          const json = { ...(validExtract.json as Record<string, unknown>), model: "jev-1.14" }
          return { ...validExtract, body: JSON.stringify(json), json }
        })(),
        status: 400,
      },
      {
        name: "extract wrong source",
        request: (() => {
          const json = JSON.parse(validExtract.body) as { messages: { content: string }[] }
          const userMessage = json.messages[1]
          if (userMessage === undefined) throw new Error("the built extract request has no user message")
          userMessage.content = "No amount is here."
          return { ...validExtract, body: JSON.stringify(json), json }
        })(),
        status: 400,
      },
      {
        name: "extract wrong schema",
        request: (() => {
          const json = JSON.parse(validExtract.body) as { response_format: { json_schema: { schema: { required: string[] } } } }
          json.response_format.json_schema.schema.required = ["other"]
          return { ...validExtract, body: JSON.stringify(json), json }
        })(),
        status: 400,
      },
      {
        name: "decide extra argument",
        request: (() => {
          const json = { ...(validDecide.json as Record<string, unknown>), extra: 1 }
          return { ...validDecide, body: JSON.stringify(json), json }
        })(),
        status: 400,
      },
      {
        name: "decide wrong question",
        request: (() => {
          const json = JSON.parse(validDecide.body) as { questions: { paid: { instructions: string } } }
          json.questions.paid.instructions = "A different question?"
          return { ...validDecide, body: JSON.stringify(json), json }
        })(),
        status: 400,
      },
      {
        name: "malformed state",
        request: validDecide,
        state: { extract: { work: { calls: 0, micros: 0 } }, decide: { work: { calls: 0, micros: 0 }, personal: { calls: -1, micros: 0 } } },
        status: 400,
      },
    ]
    for (const item of cases) {
      const state = (item.state ?? createSyntheticBillingState()) as Record<string, unknown>
      const before = JSON.stringify(state)
      const { context, effects } = contextFor(state)
      const response = syntheticFixtureFetch(item.request as never, context as never)
      expect({ name: item.name, status: response.status }).toEqual({ name: item.name, status: item.status })
      expect({ name: item.name, state: JSON.stringify(context.state) }).toEqual({ name: item.name, state: before })
      expect({ name: item.name, effects: effects.length }).toEqual({ name: item.name, effects: 0 })
    }
  })

  test("mutates state before effect recording so an uncertain failure keeps one applied transition", () => {
    const state = createSyntheticBillingState() as unknown as Record<string, unknown>
    const before = createSyntheticBillingState()
    const effects: { operation: string; account?: string; target: string }[] = []
    const context = {
      state,
      credentials: { ...SYNTHETIC_CREDENTIALS },
      recordEffect(effect: { operation: string; account?: string; target: string }) {
        effects.push(effect)
        throw new Error("synthetic adapter failed after the effect")
      },
    }
    expect(() => syntheticFixtureFetch(builtRequest("extract", "work"), context)).toThrow("synthetic adapter failed after the effect")
    const after = state as unknown as SyntheticBillingState
    expect(effects).toHaveLength(1)
    expect(effectProblems(effects, before, after, SYNTHETIC_EXPECTED_EFFECTS.commit_extract)).toEqual([])
  })

  test("negative controls fail on a wrong result, account, permission, state, rejection or attempt count", () => {
    const before = createSyntheticBillingState()
    const schedule: SyntheticBillingState = {
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 0, micros: 0 } },
      decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
    }
    const goodEffect = [{ operation: "models.extract", account: "work", target: "extract" }]
    expect(effectProblems(goodEffect, before, schedule, SYNTHETIC_EXPECTED_EFFECTS.commit_extract)).toEqual([])
    expect(effectProblems([{ operation: "models.decide", account: "work", target: "extract" }], before, schedule, SYNTHETIC_EXPECTED_EFFECTS.commit_extract).length).toBeGreaterThan(0)
    expect(effectProblems([{ operation: "models.extract", account: "personal", target: "extract" }], before, schedule, SYNTHETIC_EXPECTED_EFFECTS.commit_extract).length).toBeGreaterThan(0)
    expect(effectProblems([...goodEffect, ...goodEffect], before, schedule, SYNTHETIC_EXPECTED_EFFECTS.commit_extract).length).toBeGreaterThan(0)
    expect(effectProblems([], before, schedule, SYNTHETIC_EXPECTED_EFFECTS.commit_extract).length).toBeGreaterThan(0)
    const wrongState: SyntheticBillingState = {
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS + 1 }, personal: { calls: 0, micros: 0 } },
      decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
    }
    expect(effectProblems(goodEffect, before, wrongState, SYNTHETIC_EXPECTED_EFFECTS.commit_extract).length).toBeGreaterThan(0)
    const { context } = contextFor(before as unknown as Record<string, unknown>)
    const rejected = syntheticFixtureFetch({ ...builtRequest("extract", "work"), account: "personal" } as never, context as never)
    expect(rejected.status).toBe(401)
    expect((context.state as unknown as SyntheticBillingState).extract.work).toEqual({ calls: 0, micros: 0 })
  })
})
