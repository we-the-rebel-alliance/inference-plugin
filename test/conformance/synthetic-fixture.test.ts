/**
 * Direct proofs for the programmatic synthetic provider fixture.
 *
 * These tests use the public factory from this checkout's pinned contract and the real wire adapters to build the
 * exact requests a commit would send. They prove the fixture validates its immutable reference including the plugin
 * identity, accepts only the exact reviewed payloads for both aliases, rejects wrong aliases, foreign origins, extra
 * or null arguments, substituted text and malformed bodies without mutating state or recording an effect, records
 * attempts separately from application, and keeps the expected effect table exact.
 */
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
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
  SYNTHETIC_EXPECTED_DECIDE_BODY,
  SYNTHETIC_EXPECTED_EFFECTS,
  SYNTHETIC_EXPECTED_EXTRACT_BODY,
  SYNTHETIC_EXTRACT_MICROS,
  SYNTHETIC_EXTRACT_PATH,
  SYNTHETIC_EXTRACT_TEXT,
  SYNTHETIC_GATEWAY_URL,
  SYNTHETIC_INPUTS,
  syntheticFixtureFetch,
  type SyntheticAlias,
  type SyntheticBillingState,
  type SyntheticFixtureFactory,
  type SyntheticFixtureSpecWithOptions,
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
      accept: "application/json",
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

/** The complete expected provider responses for the exact fixture input, independent of the fixture functions. */
const expectedExtractResponse = (account: SyntheticAlias): Record<string, unknown> => ({
  id: `chatcmpl-synthetic-${account}`,
  object: "chat.completion",
  created: 1794000000,
  model: "deepseek-v4.1-flash",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: JSON.stringify({
          fields: {
            total: { value: 120, exact: "120.00", confidence: 0.88, nullProbability: 0.01, span: [25, 31] },
          },
        }),
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000012 },
})

const expectedDecideResponse = (account: SyntheticAlias): Record<string, unknown> => ({
  id: `sys1-synthetic-${account}`,
  model: "jev-1.14",
  api_version: "systemone/v1",
  answers: { paid: { type: "noul", noul: 0.12 } },
  usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
})

function mutatedBody(request: ReturnType<typeof builtRequest>, mutate: (json: Record<string, unknown>) => void) {
  const json = JSON.parse(request.body) as Record<string, unknown>
  mutate(json)
  return { ...request, body: JSON.stringify(json), json }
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
  test("uses the injected public factory and validates a frozen reference including the plugin identity", () => {
    let calls = 0
    let seen: SyntheticFixtureSpecWithOptions | undefined
    const injected: SyntheticFixtureFactory = (spec) => {
      calls += 1
      seen = spec
      return syntheticProviderFixture(spec)
    }
    const fixture = createFixture(injected)
    expect(calls).toBe(1)
    expect(isTrustedSyntheticFixture(fixture)).toBe(true)
    expect(seen?.["plugin"]).toBe("inference")
    expect(seen?.["options"]).toEqual({ gatewayUrl: SYNTHETIC_GATEWAY_URL })
    expect(seen?.["accounts"]).toEqual([
      { alias: "work", profile: {}, credential: SYNTHETIC_CREDENTIALS.work },
      { alias: "personal", profile: {}, credential: SYNTHETIC_CREDENTIALS.personal },
    ])
    expect(seen?.["state"]).toEqual(createSyntheticBillingState())
    expect(seen?.["inputs"]).toEqual(SYNTHETIC_INPUTS)
    expect(seen?.["expectedEffects"]).toEqual(SYNTHETIC_EXPECTED_EFFECTS)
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

  test("uses a separately loaded public factory for trust identity", async () => {
    const resolved = import.meta.resolve("@we-the-rebel-alliance/plugin-contract/conformance")
    const packageRoot = dirname(dirname(fileURLToPath(resolved)))
    const copyRoot = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "inference-separate-factory-"))
    try {
      cpSync(join(packageRoot, "dist"), join(copyRoot, "dist"), { recursive: true })
      cpSync(join(packageRoot, "package.json"), join(copyRoot, "package.json"))
      const separate = (await import(pathToFileURL(join(copyRoot, "dist", "conformance.js")).href)) as typeof import("@we-the-rebel-alliance/plugin-contract/conformance")
      const fixture = createFixture(separate.syntheticProviderFixture)
      expect(separate.isTrustedSyntheticFixture(fixture)).toBe(true)
      expect(isTrustedSyntheticFixture(fixture)).toBe(false)
    } finally {
      rmSync(copyRoot, { recursive: true, force: true })
    }
  })

  test("rejects a factory that alters the plugin identity, inputs, accounts, state, expected effects or options", () => {
    const copySpec = (spec: SyntheticFixtureSpecWithOptions): SyntheticFixtureSpecWithOptions => ({
      ...spec,
      accounts: JSON.parse(JSON.stringify(spec.accounts ?? [])) as SyntheticFixtureSpecWithOptions["accounts"],
      options: JSON.parse(JSON.stringify(spec.options ?? {})) as SyntheticFixtureSpecWithOptions["options"],
      state: JSON.parse(JSON.stringify(spec.state ?? {})) as SyntheticFixtureSpecWithOptions["state"],
      inputs: JSON.parse(JSON.stringify(spec.inputs ?? {})) as SyntheticFixtureSpecWithOptions["inputs"],
      expectedEffects: JSON.parse(JSON.stringify(spec.expectedEffects ?? {})) as SyntheticFixtureSpecWithOptions["expectedEffects"],
    })
    const tamper = (mutate: (spec: SyntheticFixtureSpecWithOptions) => void): SyntheticFixtureFactory => (spec) => {
      const copy = copySpec(spec)
      mutate(copy)
      return syntheticProviderFixture(copy)
    }
    const cases: readonly [string, SyntheticFixtureFactory][] = [
      [
        "plugin",
        tamper((spec) => {
          ;(spec as { plugin: string }).plugin = "other-plugin"
        }),
      ],
      [
        "decision input",
        tamper((spec) => {
          const inputs = spec.inputs as Record<string, { source: { text: string } }>
          const decision = inputs["plan_decide"]
          if (decision === undefined) throw new Error("missing decision input")
          decision.source.text = "Contradiction."
        }),
      ],
      [
        "account",
        tamper((spec) => {
          const accounts = spec.accounts as unknown as { credential: string }[]
          const first = accounts[0]
          if (first === undefined) throw new Error("missing work account")
          first.credential = "synthetic-other"
        }),
      ],
      [
        "state",
        tamper((spec) => {
          const state = spec.state as { extract: { work: { calls: number } } }
          state.extract.work.calls = 2
        }),
      ],
      [
        "expected effects",
        tamper((spec) => {
          const effects = spec.expectedEffects as Record<string, { state: { after: { micros: number } } }>
          const commitment = effects["commit_extract"]
          if (commitment === undefined) throw new Error("missing expected effect")
          commitment.state.after.micros = 13
        }),
      ],
      [
        "options",
        (spec) =>
          ({
            ...syntheticProviderFixture(spec),
            options: { gatewayUrl: "http://127.0.0.1:9999" },
          }) as never,
      ],
      ["kind", (spec) => ({ ...syntheticProviderFixture(spec), kind: "other-kind" }) as never],
      ["extra field", (spec) => ({ ...syntheticProviderFixture(spec), extra: true }) as never],
    ]
    for (const [name, factory] of cases) expect({ name, throws: (() => { try { createFixture(factory); return false } catch { return true } })() }).toEqual({ name, throws: true })
  })

  test("accepts exact plugin-built requests for both aliases and records independent billing transitions", () => {
    expect(builtRequest("extract", "work").json).toEqual(SYNTHETIC_EXPECTED_EXTRACT_BODY)
    expect(builtRequest("decide", "work").json).toEqual(SYNTHETIC_EXPECTED_DECIDE_BODY)
    const initial = createSyntheticBillingState()
    const { context, effects } = contextFor(createSyntheticBillingState() as unknown as Record<string, unknown>)

    const workExtract = syntheticFixtureFetch(builtRequest("extract", "work"), context)
    expect(workExtract.status).toBe(200)
    expect(bodyOf(workExtract)).toEqual(expectedExtractResponse("work"))
    expect(context.state).toEqual({
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 0, micros: 0 } },
      decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
    })
    expect(effects).toEqual([
      {
        operation: "models.extract",
        account: "work",
        target: "extract",
        detail: { path: SYNTHETIC_EXTRACT_PATH, calls: 1, micros: SYNTHETIC_EXTRACT_MICROS },
      },
    ])
    expect(effectProblems(effects, initial, context.state as unknown as SyntheticBillingState, SYNTHETIC_EXPECTED_EFFECTS.commit_extract)).toEqual([])

    const personalExtract = syntheticFixtureFetch(builtRequest("extract", "personal"), context)
    expect(personalExtract.status).toBe(200)
    expect(bodyOf(personalExtract)).toEqual(expectedExtractResponse("personal"))
    expect(context.state).toEqual({
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS } },
      decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
    })

    const workDecide = syntheticFixtureFetch(builtRequest("decide", "work"), context)
    expect(workDecide.status).toBe(200)
    expect(bodyOf(workDecide)).toEqual(expectedDecideResponse("work"))
    expect(context.state).toEqual({
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS } },
      decide: { work: { calls: 1, micros: SYNTHETIC_DECIDE_MICROS }, personal: { calls: 0, micros: 0 } },
    })

    const personalDecide = syntheticFixtureFetch(builtRequest("decide", "personal"), context)
    expect(personalDecide.status).toBe(200)
    expect(bodyOf(personalDecide)).toEqual(expectedDecideResponse("personal"))
    expect(context.state).toEqual({
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS } },
      decide: { work: { calls: 1, micros: SYNTHETIC_DECIDE_MICROS }, personal: { calls: 1, micros: SYNTHETIC_DECIDE_MICROS } },
    })
    expect(effects).toHaveLength(4)
  })

  test("preserves existing sibling billing values when one alias advances", () => {
    const state = {
      extract: { work: { calls: 3, micros: 7 }, personal: { calls: 2, micros: 5 } },
      decide: { work: { calls: 4, micros: 9 }, personal: { calls: 1, micros: 2 } },
    }
    const { context, effects } = contextFor(state as unknown as Record<string, unknown>)
    const response = syntheticFixtureFetch(builtRequest("decide", "personal"), context)
    expect(response.status).toBe(200)
    expect(bodyOf(response)).toEqual(expectedDecideResponse("personal"))
    expect(state).toEqual({
      extract: { work: { calls: 3, micros: 7 }, personal: { calls: 2, micros: 5 } },
      decide: { work: { calls: 4, micros: 9 }, personal: { calls: 2, micros: 2 + SYNTHETIC_DECIDE_MICROS } },
    })
    expect(effects).toEqual([
      {
        operation: "models.decide",
        account: "personal",
        target: "decide",
        detail: { path: SYNTHETIC_DECIDE_PATH, calls: 2, micros: 2 + SYNTHETIC_DECIDE_MICROS },
      },
    ])
  })

  test("rejects wrong aliases, foreign origins, extra or null arguments, substituted text and malformed payloads without state or effect", () => {
    const validExtract = builtRequest("extract", "work")
    const validDecide = builtRequest("decide", "work")
    const noAccount = (({ account: _account, ...rest }) => rest)(validExtract)
    const cases: { readonly name: string; readonly request: unknown; readonly state?: unknown; readonly status: number }[] = [
      { name: "unknown alias", request: { ...validExtract, account: "nobody" }, status: 401 },
      { name: "missing alias", request: noAccount, status: 401 },
      { name: "null alias", request: { ...validExtract, account: null }, status: 401 },
      {
        name: "mismatched credential",
        request: { ...validExtract, headers: { ...validExtract.headers, authorization: `Bearer ${SYNTHETIC_CREDENTIALS.personal}` } },
        status: 401,
      },
      { name: "missing credential", request: { ...validExtract, headers: { accept: "application/json", "content-type": "application/json" } }, status: 400 },
      { name: "foreign server", request: { ...validExtract, url: validExtract.url.replace("127.0.0.1", "localhost") }, status: 404 },
      { name: "foreign origin", request: { ...validExtract, url: `https://models.example.test${SYNTHETIC_EXTRACT_PATH}` }, status: 404 },
      { name: "extra path", request: { ...validExtract, url: `${validExtract.url}/extra` }, status: 404 },
      { name: "wrong path", request: { ...validExtract, url: `${SYNTHETIC_GATEWAY_URL}/v1/messages` }, status: 404 },
      { name: "wrong method", request: { ...validExtract, method: "GET" }, status: 405 },
      { name: "wrong content type", request: { ...validExtract, headers: { ...validExtract.headers, "content-type": "text/plain" } }, status: 415 },
      { name: "wrong accept", request: { ...validExtract, headers: { ...validExtract.headers, accept: "text/plain" } }, status: 406 },
      { name: "extra header", request: { ...validExtract, headers: { ...validExtract.headers, "x-extra": "yes" } }, status: 400 },
      { name: "null header", request: { ...validExtract, headers: { ...validExtract.headers, "x-extra": null } }, status: 400 },
      { name: "unexpected null argument", request: { ...validExtract, unexpected: null }, status: 400 },
      { name: "missing json field", request: { ...validExtract, json: undefined }, status: 400 },
      { name: "malformed JSON", request: { ...validExtract, body: "{", json: undefined }, status: 400 },
      {
        name: "body differs from parsed JSON",
        request: { ...validExtract, json: { ...(validExtract.json as Record<string, unknown>), model: "other-model" } },
        status: 400,
      },
      {
        name: "extract extra argument",
        request: mutatedBody(validExtract, (json) => {
          json["extra"] = true
        }),
        status: 400,
      },
      {
        name: "extract extra null argument",
        request: mutatedBody(validExtract, (json) => {
          json["extra"] = null
        }),
        status: 400,
      },
      {
        name: "extract wrong model",
        request: mutatedBody(validExtract, (json) => {
          json["model"] = "jev-1.14"
        }),
        status: 400,
      },
      {
        name: "extract substituted source still containing 120.00",
        request: mutatedBody(validExtract, (json) => {
          const messages = json["messages"] as { content: string }[]
          const user = messages[1]
          if (user === undefined) throw new Error("no user message")
          user.content = "A completely different invoice 120.00."
        }),
        status: 400,
      },
      {
        name: "extract wrong schema",
        request: mutatedBody(validExtract, (json) => {
          const format = json["response_format"] as { json_schema: { schema: { required: string[] } } }
          format.json_schema.schema.required = ["other"]
        }),
        status: 400,
      },
      {
        name: "decide extra argument",
        request: mutatedBody(validDecide, (json) => {
          json["extra"] = 1
        }),
        status: 400,
      },
      {
        name: "decide extra null argument",
        request: mutatedBody(validDecide, (json) => {
          json["extra"] = null
        }),
        status: 400,
      },
      {
        name: "decide contradictory state",
        request: mutatedBody(validDecide, (json) => {
          json["state"] = "Not paid at all."
        }),
        status: 400,
      },
      {
        name: "decide wrong question",
        request: mutatedBody(validDecide, (json) => {
          const questions = json["questions"] as { paid: { instructions: string } }
          questions.paid.instructions = "A different question?"
        }),
        status: 400,
      },
      {
        name: "malformed state",
        request: validDecide,
        state: { extract: { work: { calls: 0, micros: 0 } }, decide: { work: { calls: 0, micros: 0 }, personal: { calls: -1, micros: 0 } } },
        status: 400,
      },
      {
        name: "unexpected null state field",
        request: validDecide,
        state: {
          extract: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
          decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
          extra: null,
        },
        status: 400,
      },
    ]
    const attempts: { readonly name: string; readonly response: unknown }[] = []
    for (const item of cases) {
      const state = (item.state ?? createSyntheticBillingState()) as Record<string, unknown>
      const before = JSON.stringify(state)
      const { context, effects } = contextFor(state)
      attempts.push({ name: item.name, response: undefined })
      const response = syntheticFixtureFetch(item.request as never, context as never)
      attempts[attempts.length - 1] = { name: item.name, response }
      expect({ name: item.name, status: response.status }).toEqual({ name: item.name, status: item.status })
      expect({ name: item.name, state: JSON.stringify(context.state) }).toEqual({ name: item.name, state: before })
      expect({ name: item.name, effects: effects.length }).toEqual({ name: item.name, effects: 0 })
    }
    expect(attempts.map((attempt) => attempt.name)).toEqual(cases.map((item) => item.name))
    expect(attempts).toHaveLength(cases.length)
  })

  test("records attempts separately from application for refusals before success and after an applied call", () => {
    const state = createSyntheticBillingState() as unknown as Record<string, unknown>
    const { context, effects } = contextFor(state)
    const attempts: { readonly name: string; readonly status?: number }[] = []
    const attempt = (name: string, request: unknown) => {
      const response = syntheticFixtureFetch(request as never, context as never)
      attempts.push({ name, status: response.status })
      return response
    }
    const before = createSyntheticBillingState()
    const validExtract = builtRequest("extract", "work")
    const validDecide = builtRequest("decide", "work")
    const refusedBefore = attempt(
      "refused before success",
      mutatedBody(validExtract, (json) => {
        const messages = json["messages"] as { content: string }[]
        const user = messages[1]
        if (user === undefined) throw new Error("no user message")
        user.content = "Substituted 120.00 text."
      }),
    )
    expect(refusedBefore.status).toBe(400)
    expect(state).toEqual(before)
    expect(effects).toEqual([])

    const success = attempt("success", validExtract)
    expect(success.status).toBe(200)
    expect(bodyOf(success)).toEqual(expectedExtractResponse("work"))
    const afterSuccess = state as unknown as SyntheticBillingState
    expect(afterSuccess).toEqual({
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 0, micros: 0 } },
      decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
    })
    expect(effects).toHaveLength(1)

    const refusedAfter = attempt(
      "refused after success",
      mutatedBody(validDecide, (json) => {
        json["state"] = "Contradiction."
      }),
    )
    expect(refusedAfter.status).toBe(400)
    expect(attempts).toEqual([
      { name: "refused before success", status: 400 },
      { name: "success", status: 200 },
      { name: "refused after success", status: 400 },
    ])
    expect(state).toEqual({
      extract: { work: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS }, personal: { calls: 0, micros: 0 } },
      decide: { work: { calls: 0, micros: 0 }, personal: { calls: 0, micros: 0 } },
    })
    expect(effects).toHaveLength(1)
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
    const { context, effects } = contextFor(before as unknown as Record<string, unknown>)
    const rejected = syntheticFixtureFetch({ ...builtRequest("extract", "work"), account: "personal" } as never, context as never)
    expect(rejected.status).toBe(401)
    expect((context.state as unknown as SyntheticBillingState).extract.work).toEqual({ calls: 0, micros: 0 })
    expect(effects).toEqual([])
    expect(expectedExtractResponse("work")).not.toEqual(expectedExtractResponse("personal"))
    expect(mutatedBody(builtRequest("extract", "work"), (json) => { json["model"] = "other" }).body).not.toBe(builtRequest("extract", "work").body)
  })
})
