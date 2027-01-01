/**
 * The programmatic synthetic provider fixture for the Inference plugin.
 *
 * A caller can inject the public `syntheticProviderFixture` factory it also gives to `runConformance`; the fixture is
 * then trusted by that same factory. The default uses this checkout's pinned development dependency. Everything here
 * is synthetic: two aliases, invented credentials, invented profiles, one expected effect for each spend action and
 * fixed synthetic Models responses. No model, provider, paid API, sign-in or external network is reached.
 *
 * The fetch bridge derives an effect from the actual HTTP method, URL, credential, account and body. It validates the
 * exact reviewed wire payload before mutating the independent billing state, then records the effect. A malformed call
 * is refused without changing state or recording an effect. The billing state keeps attempts and USD micros per alias
 * and operation, so the expected transition for `work` is independent of `personal`.
 */
import { syntheticProviderFixture, type SyntheticFetchRequest, type SyntheticFetchResponse, type SyntheticProviderContext, type SyntheticProviderFixture, type SyntheticProviderFixtureSpec } from "@we-the-rebel-alliance/plugin-contract/conformance"

/** The plugin's manifest name. */
export const INFERENCE_PLUGIN = "inference"
/** The default bare loopback Models gateway origin, the same origin the plugin uses without an option. */
export const SYNTHETIC_GATEWAY_URL = "http://127.0.0.1:8080"
/** The two synthetic aliases, in their manifest/profile order. */
export const SYNTHETIC_ALIASES = ["work", "personal"] as const
/** Clearly synthetic credentials for the two aliases, never real keys. */
export const SYNTHETIC_CREDENTIALS = Object.freeze({
  work: "synthetic-work",
  personal: "synthetic-personal",
} as const satisfies Record<(typeof SYNTHETIC_ALIASES)[number], string>)
/** The supplied extraction text in the fixture input. */
export const SYNTHETIC_EXTRACT_TEXT = "Invoice AB-72. Total EUR 120.00."
/** The supplied decision text in the fixture input. */
export const SYNTHETIC_DECISION_TEXT = "Paid in full."
/** The synthetic provider request paths. */
export const SYNTHETIC_EXTRACT_PATH = "/v1/chat/completions"
export const SYNTHETIC_DECIDE_PATH = "/v1/systemone"
/** Cost micros the synthetic answers report, matching their usage.cost literal. */
export const SYNTHETIC_EXTRACT_MICROS = 12
export const SYNTHETIC_DECIDE_MICROS = 4

export type SyntheticAlias = (typeof SYNTHETIC_ALIASES)[number]
export type SyntheticOperation = "extract" | "decide"

/** One alias's synthetic billing state for one operation. */
export interface SyntheticBillingEntry {
  readonly calls: number
  readonly micros: number
}

/** The independent mutable provider state. Every mutation changes only one alias's entry. */
export interface SyntheticBillingState {
  readonly extract: Readonly<Record<SyntheticAlias, SyntheticBillingEntry>>
  readonly decide: Readonly<Record<SyntheticAlias, SyntheticBillingEntry>>
  readonly [key: string]: unknown
}

/** A fresh initial provider state with both aliases at zero. */
export function createSyntheticBillingState(): SyntheticBillingState {
  return {
    extract: {
      work: { calls: 0, micros: 0 },
      personal: { calls: 0, micros: 0 },
    },
    decide: {
      work: { calls: 0, micros: 0 },
      personal: { calls: 0, micros: 0 },
    },
  }
}

/** The two exact plan inputs for the synthetic probes, each independent of any network. */
export const SYNTHETIC_INPUTS = {
  probe: {},
  plan_extract: {
    profile: "extract-typed",
    source: { kind: "text", text: SYNTHETIC_EXTRACT_TEXT },
    fields: { total: { type: "number", decimals: 2 } },
  },
  plan_decide: {
    profile: "decide-text",
    source: { kind: "text", text: SYNTHETIC_DECISION_TEXT },
    questions: { paid: { type: "noul", prompt: "Is the invoice paid in full?" } },
  },
} as const

/** The exact provider effect expected for the first alias's approved commit of each action. */
export const SYNTHETIC_EXPECTED_EFFECTS = {
  commit_extract: {
    operation: "models.extract",
    account: "work",
    target: "extract",
    state: {
      path: ["extract", "work"],
      before: { calls: 0, micros: 0 },
      after: { calls: 1, micros: SYNTHETIC_EXTRACT_MICROS },
    },
  },
  commit_decide: {
    operation: "models.decide",
    account: "work",
    target: "decide",
    state: {
      path: ["decide", "work"],
      before: { calls: 0, micros: 0 },
      after: { calls: 1, micros: SYNTHETIC_DECIDE_MICROS },
    },
  },
} as const

/** The fixture spec plus the newer-kit options field; old v0.8.3 factories ignore unknown spec keys. */
export type SyntheticFixtureSpecWithOptions = SyntheticProviderFixtureSpec & {
  readonly options?: Readonly<Record<string, unknown>> | undefined
}

/** The public factory shape. Passing the kit's public factory keeps the trusted identity shared with conformance. */
export type SyntheticFixtureFactory = (spec: SyntheticFixtureSpecWithOptions) => SyntheticProviderFixture

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

const deepEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => deepEqual(item, right[index]))
  }
  if (!plain(left) || !plain(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]))
}

const header = (headers: Readonly<Record<string, string>>, name: string): string | undefined => {
  const wanted = name.toLowerCase()
  let found: string | undefined
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) {
      if (found !== undefined && found !== value) return undefined
      found = value
    }
  }
  return found
}

const reject = (status: number, error: string, reason: string): SyntheticFetchResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: { error, reason },
})

const respond = (body: unknown): SyntheticFetchResponse => ({
  status: 200,
  headers: { "content-type": "application/json" },
  body,
})

const EXTRACT_SYSTEM =
  "Extract the requested fields from the source. Reply with only a JSON object that matches the response schema. Use null when the source does not state a field. Never invent a value. Copy values from the source; a span is a [start, end] pair of Unicode code point offsets into the source text and its slice must quote the value."
const DECISION_QUESTION = { type: "noul", instructions: "Is the invoice paid in full?" } as const

/** The exact JSON schema the extraction adapter sends for the fixture's one numeric field. */
function extractionSchema(): Record<string, unknown> {
  const span = { type: "array", items: { type: "integer", minimum: 0 }, minItems: 2, maxItems: 2 }
  const nullable = (value: unknown) => ({ anyOf: [value, { type: "null" }] })
  return {
    type: "object",
    additionalProperties: false,
    required: ["fields"],
    properties: {
      fields: {
        type: "object",
        additionalProperties: false,
        required: ["total"],
        properties: {
          total: {
            type: "object",
            additionalProperties: false,
            properties: {
              value: nullable({ type: "number" }),
              confidence: nullable({ type: "number", minimum: 0, maximum: 1 }),
              nullProbability: nullable({ type: "number", minimum: 0, maximum: 1 }),
              spellingConfidence: nullable({ type: "number", minimum: 0, maximum: 1 }),
              guess: nullable({ type: "number" }),
              span: nullable(span),
              spans: nullable({ type: "null" }),
              exact: nullable({ type: "string" }),
            },
            required: ["value", "confidence", "nullProbability", "span"],
          },
        },
      },
    },
  }
}

function validateExtractPayload(body: unknown): { readonly ok: true; readonly source: string } | { readonly ok: false; readonly reason: string } {
  if (!plain(body)) return { ok: false, reason: "body must be a JSON object" }
  if (!hasExactKeys(body, ["model", "messages", "max_tokens", "response_format"])) return { ok: false, reason: "body has missing or unknown fields" }
  if (body["model"] !== "deepseek-v4.1-flash") return { ok: false, reason: "model is not the reviewed extraction route" }
  if (body["max_tokens"] !== 4096) return { ok: false, reason: "max_tokens is not the reviewed output ceiling" }
  const messages = body["messages"]
  if (!Array.isArray(messages) || messages.length !== 2) return { ok: false, reason: "messages must be the system and user pair" }
  const [system, user] = messages
  if (!plain(system) || !hasExactKeys(system, ["role", "content"]) || system["role"] !== "system" || system["content"] !== EXTRACT_SYSTEM)
    return { ok: false, reason: "system message is not the reviewed extraction instruction" }
  if (!plain(user) || !hasExactKeys(user, ["role", "content"]) || user["role"] !== "user" || typeof user["content"] !== "string" || user["content"] === "")
    return { ok: false, reason: "user message is not supplied non-empty text" }
  if (user["content"].length > 1_000_000) return { ok: false, reason: "user message exceeds the source bound" }
  if (!user["content"].includes("120.00")) return { ok: false, reason: "extraction source does not state the fixture value 120.00" }
  const responseFormat = body["response_format"]
  if (!plain(responseFormat) || !hasExactKeys(responseFormat, ["type", "json_schema"]) || responseFormat["type"] !== "json_schema")
    return { ok: false, reason: "response_format is not json_schema" }
  const jsonSchema = responseFormat["json_schema"]
  if (
    !plain(jsonSchema) ||
    !hasExactKeys(jsonSchema, ["name", "strict", "schema"]) ||
    jsonSchema["name"] !== "inference_extraction" ||
    jsonSchema["strict"] !== true ||
    !deepEqual(jsonSchema["schema"], extractionSchema())
  )
    return { ok: false, reason: "response_format.json_schema is not the reviewed extraction schema" }
  return { ok: true, source: user["content"] }
}

function validateDecidePayload(body: unknown): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!plain(body)) return { ok: false, reason: "body must be a JSON object" }
  if (!hasExactKeys(body, ["model", "state", "questions", "max_tokens"])) return { ok: false, reason: "body has missing or unknown fields" }
  if (body["model"] !== "jev-1.14") return { ok: false, reason: "model is not the reviewed decision route" }
  if (body["max_tokens"] !== 4096) return { ok: false, reason: "max_tokens is not the reviewed output ceiling" }
  if (typeof body["state"] !== "string" || body["state"] === "" || body["state"].length > 1_000_000)
    return { ok: false, reason: "state is not supplied non-empty text" }
  const questions = body["questions"]
  if (!plain(questions) || !hasExactKeys(questions, ["paid"])) return { ok: false, reason: "questions are not the reviewed paid question" }
  const paid = questions["paid"]
  if (!plain(paid) || !hasExactKeys(paid, ["type", "instructions"]) || !deepEqual(paid, DECISION_QUESTION))
    return { ok: false, reason: "paid question is not the reviewed noul question" }
  return { ok: true }
}

function billingEntry(value: unknown): SyntheticBillingEntry | undefined {
  if (!plain(value) || !hasExactKeys(value, ["calls", "micros"])) return undefined
  const calls = value["calls"]
  const micros = value["micros"]
  if (
    typeof calls !== "number" ||
    !Number.isSafeInteger(calls) ||
    calls < 0 ||
    typeof micros !== "number" ||
    !Number.isSafeInteger(micros) ||
    micros < 0
  )
    return undefined
  return { calls, micros }
}

function billingTable(value: unknown): Record<SyntheticAlias, SyntheticBillingEntry> | undefined {
  if (!plain(value) || !hasExactKeys(value, [...SYNTHETIC_ALIASES])) return undefined
  const work = billingEntry(value["work"])
  const personal = billingEntry(value["personal"])
  if (work === undefined || personal === undefined) return undefined
  return value as unknown as Record<SyntheticAlias, SyntheticBillingEntry>
}

/** Validate the complete independent billing state, so a malformed state cannot hide a mutation. */
function readBillingState(state: unknown): Record<SyntheticOperation, Record<SyntheticAlias, SyntheticBillingEntry>> | undefined {
  if (!plain(state) || !hasExactKeys(state, ["extract", "decide"])) return undefined
  const extract = billingTable(state["extract"])
  const decide = billingTable(state["decide"])
  if (extract === undefined || decide === undefined) return undefined
  return { extract, decide }
}

function accountOf(request: SyntheticFetchRequest): SyntheticAlias | undefined {
  const account = request.account
  if (account !== "work" && account !== "personal") return undefined
  const authorization = header(request.headers, "authorization")
  if (authorization !== `Bearer ${SYNTHETIC_CREDENTIALS[account]}`) return undefined
  return account
}

function parseWireBody(request: SyntheticFetchRequest): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (typeof request.body !== "string" || request.body.trim() === "") return { ok: false }
  try {
    const value = JSON.parse(request.body) as unknown
    if (request.json !== undefined && !deepEqual(value, request.json)) return { ok: false }
    return { ok: true, value }
  } catch {
    return { ok: false }
  }
}

function extractResponse(account: SyntheticAlias, source: string): Record<string, unknown> {
  const start = Array.from(source.slice(0, source.indexOf("120.00"))).length
  const end = start + Array.from("120.00").length
  return {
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
              total: {
                value: 120,
                exact: "120.00",
                confidence: 0.88,
                nullProbability: 0.01,
                span: [start, end],
              },
            },
          }),
        },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000012 },
  }
}

function decideResponse(account: SyntheticAlias): Record<string, unknown> {
  return {
    id: `sys1-synthetic-${account}`,
    model: "jev-1.14",
    api_version: "systemone/v1",
    answers: { paid: { type: "noul", noul: 0.12 } },
    usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
  }
}

/**
 * The synthetic Models gateway bridge. It accepts only the exact reviewed POST requests on the trusted loopback
 * origin with one alias's credential and the expected wire payload. A valid request first advances that alias's
 * billing entry in the independent state, then records exactly one provider effect derived from the request path and
 * account. An invalid request returns a 4xx answer and leaves state, effects and sibling entries untouched.
 */
export function syntheticFixtureFetch(request: SyntheticFetchRequest, context: SyntheticProviderContext): SyntheticFetchResponse {
  if (!plain(request) || typeof request.url !== "string" || typeof request.method !== "string" || !plain(request.headers))
    return reject(400, "SYNTHETIC_REQUEST_INVALID", "the request is malformed")
  if (request.method !== "POST") return reject(405, "SYNTHETIC_METHOD_REFUSED", "only POST is accepted")

  const extractUrl = `${SYNTHETIC_GATEWAY_URL}${SYNTHETIC_EXTRACT_PATH}`
  const decideUrl = `${SYNTHETIC_GATEWAY_URL}${SYNTHETIC_DECIDE_PATH}`
  const operation: SyntheticOperation | undefined = request.url === extractUrl ? "extract" : request.url === decideUrl ? "decide" : undefined
  if (operation === undefined) return reject(404, "SYNTHETIC_ROUTE_REFUSED", "the URL is not a reviewed Models path on the trusted loopback origin")

  const account = accountOf(request)
  if (account === undefined) return reject(401, "SYNTHETIC_ACCOUNT_REFUSED", "the request does not carry one known alias's synthetic credential")

  const contentType = header(request.headers, "content-type") ?? ""
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return reject(415, "SYNTHETIC_CONTENT_TYPE_REFUSED", "content-type must be application/json")

  const parsed = parseWireBody(request)
  if (!parsed.ok) return reject(400, "SYNTHETIC_BODY_INVALID", "the body is not one JSON object")

  let source = ""
  if (operation === "extract") {
    const validated = validateExtractPayload(parsed.value)
    if (!validated.ok) return reject(400, "SYNTHETIC_PAYLOAD_REFUSED", validated.reason)
    source = validated.source
  } else {
    const validated = validateDecidePayload(parsed.value)
    if (!validated.ok) return reject(400, "SYNTHETIC_PAYLOAD_REFUSED", validated.reason)
  }

  const state = readBillingState(context.state)
  if (state === undefined) return reject(400, "SYNTHETIC_STATE_INVALID", "the independent billing state is malformed")

  const micros = operation === "extract" ? SYNTHETIC_EXTRACT_MICROS : SYNTHETIC_DECIDE_MICROS
  const current = state[operation][account]
  const next: SyntheticBillingEntry = { calls: current.calls + 1, micros: current.micros + micros }
  // Mutate the independent state before recording the effect, so an uncertain adapter failure after acceptance
  // still leaves the observed provider transition.
  ;(state[operation] as Record<SyntheticAlias, SyntheticBillingEntry>)[account] = next
  context.recordEffect({
    operation: `models.${operation}`,
    target: operation,
    account,
    detail: { path: operation === "extract" ? SYNTHETIC_EXTRACT_PATH : SYNTHETIC_DECIDE_PATH, calls: next.calls, micros: next.micros },
  })

  return respond(operation === "extract" ? extractResponse(account, source) : decideResponse(account))
}

/**
 * Create the trusted programmatic fixture. The default factory is this checkout's pinned public factory; pass the
 * same public factory that you pass to `runConformance` so both share the trusted fixture identity.
 */
export function createFixture(factory: SyntheticFixtureFactory = syntheticProviderFixture): SyntheticProviderFixture {
  const spec: SyntheticFixtureSpecWithOptions = {
    plugin: INFERENCE_PLUGIN,
    accounts: SYNTHETIC_ALIASES.map((alias) => ({ alias, profile: {}, credential: SYNTHETIC_CREDENTIALS[alias] })),
    // Newer kits accept non-secret plugin options on the trusted fixture. The old pinned factory ignores the key,
    // and the plugin's default gateway origin is the same loopback origin, so both produce the same behaviour.
    options: { gatewayUrl: SYNTHETIC_GATEWAY_URL },
    state: createSyntheticBillingState(),
    inputs: {
      probe: {},
      plan_extract: {
        profile: "extract-typed",
        source: { kind: "text", text: SYNTHETIC_EXTRACT_TEXT },
        fields: { total: { type: "number", decimals: 2 } },
      },
      plan_decide: {
        profile: "decide-text",
        source: { kind: "text", text: SYNTHETIC_DECISION_TEXT },
        questions: { paid: { type: "noul", prompt: "Is the invoice paid in full?" } },
      },
    },
    expectedEffects: {
      commit_extract: {
        ...SYNTHETIC_EXPECTED_EFFECTS.commit_extract,
        state: {
          ...SYNTHETIC_EXPECTED_EFFECTS.commit_extract.state,
          path: [...SYNTHETIC_EXPECTED_EFFECTS.commit_extract.state.path],
          before: { ...SYNTHETIC_EXPECTED_EFFECTS.commit_extract.state.before },
          after: { ...SYNTHETIC_EXPECTED_EFFECTS.commit_extract.state.after },
        },
      },
      commit_decide: {
        ...SYNTHETIC_EXPECTED_EFFECTS.commit_decide,
        state: {
          ...SYNTHETIC_EXPECTED_EFFECTS.commit_decide.state,
          path: [...SYNTHETIC_EXPECTED_EFFECTS.commit_decide.state.path],
          before: { ...SYNTHETIC_EXPECTED_EFFECTS.commit_decide.state.before },
          after: { ...SYNTHETIC_EXPECTED_EFFECTS.commit_decide.state.after },
        },
      },
    },
    fetch: syntheticFixtureFetch,
  }
  return factory(spec)
}
