/**
 * The programmatic synthetic provider fixture for the Inference plugin.
 *
 * A caller can inject the public `syntheticProviderFixture` factory it also gives to `runConformance`; the fixture is
 * then trusted by that same factory. The default uses this checkout's pinned development dependency. Everything here
 * is synthetic: two aliases, invented credentials, invented profiles, one expected effect for each spend action and
 * fixed synthetic Models responses. No model, provider, paid API, sign-in or external network is reached.
 *
 * The fixture identity, payloads, complete expected responses and state are captured as an immutable reference before
 * any supplied factory is invoked. The factory result is validated against that reference, so a factory cannot widen
 * the plugin identity, inputs, accounts, state or expected effects. This check covers only public data; the caller
 * checks trust with its matching public verifier and its matching contract module observes and exercises the returned
 * adapters, which stay in the contract module's private WeakMap. The fetch bridge validates the complete request
 * envelope, headers and exact wire payload before it mutates the independent billing state and records one effect.
 * A malformed call is refused without changing state or recording an effect.
 */
import { isTrustedSyntheticFixture, syntheticProviderFixture, type SyntheticFetchRequest, type SyntheticFetchResponse, type SyntheticProviderContext, type SyntheticProviderFixture, type SyntheticProviderFixtureSpec } from "@we-the-rebel-alliance/plugin-contract/conformance"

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

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const deepFreeze = <T>(value: T, seen = new WeakSet<object>()): T => {
  if (typeof value !== "object" || value === null) return value
  if (seen.has(value)) return value
  seen.add(value)
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child, seen)
  return Object.freeze(value)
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

/** The exact extraction wire body for the fixture input, independent of the runtime adapter. */
export const SYNTHETIC_EXPECTED_EXTRACT_BODY = deepFreeze({
  model: "deepseek-v4.1-flash",
  messages: [
    { role: "system", content: EXTRACT_SYSTEM },
    { role: "user", content: SYNTHETIC_EXTRACT_TEXT },
  ],
  max_tokens: 4096,
  response_format: {
    type: "json_schema",
    json_schema: { name: "inference_extraction", strict: true, schema: extractionSchema() },
  },
})

/** The exact decision wire body for the fixture input, independent of the runtime adapter. */
export const SYNTHETIC_EXPECTED_DECIDE_BODY = deepFreeze({
  model: "jev-1.14",
  state: SYNTHETIC_DECISION_TEXT,
  questions: { paid: DECISION_QUESTION },
  max_tokens: 4096,
})

const extractStart = Array.from(SYNTHETIC_EXTRACT_TEXT.slice(0, SYNTHETIC_EXTRACT_TEXT.indexOf("120.00"))).length
const extractEnd = extractStart + Array.from("120.00").length
const extractContent = JSON.stringify({
  fields: {
    total: { value: 120, exact: "120.00", confidence: 0.88, nullProbability: 0.01, span: [extractStart, extractEnd] },
  },
})

/** The complete expected provider responses, captured as immutable references before any factory call. */
const EXPECTED_PROVIDER_RESPONSES = deepFreeze({
  extract: {
    work: {
      id: "chatcmpl-synthetic-work",
      object: "chat.completion",
      created: 1794000000,
      model: "deepseek-v4.1-flash",
      choices: [{ index: 0, message: { role: "assistant", content: extractContent }, finish_reason: "stop" }],
      usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000012 },
    },
    personal: {
      id: "chatcmpl-synthetic-personal",
      object: "chat.completion",
      created: 1794000000,
      model: "deepseek-v4.1-flash",
      choices: [{ index: 0, message: { role: "assistant", content: extractContent }, finish_reason: "stop" }],
      usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000012 },
    },
  },
  decide: {
    work: {
      id: "sys1-synthetic-work",
      model: "jev-1.14",
      api_version: "systemone/v1",
      answers: { paid: { type: "noul", noul: 0.12 } },
      usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
    },
    personal: {
      id: "sys1-synthetic-personal",
      model: "jev-1.14",
      api_version: "systemone/v1",
      answers: { paid: { type: "noul", noul: 0.12 } },
      usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
    },
  },
})

const FIXTURE_REFERENCE = deepFreeze({
  kind: "synthetic-provider-fixture" as const,
  plugin: INFERENCE_PLUGIN,
  accounts: SYNTHETIC_ALIASES.map((alias) => ({ alias, profile: {}, credential: SYNTHETIC_CREDENTIALS[alias] })),
  options: {},
  mcpStatus: {},
  state: createSyntheticBillingState(),
  inputs: clone(SYNTHETIC_INPUTS),
  expectedEffects: clone(SYNTHETIC_EXPECTED_EFFECTS),
  payloads: { extract: SYNTHETIC_EXPECTED_EXTRACT_BODY, decide: SYNTHETIC_EXPECTED_DECIDE_BODY },
  responses: EXPECTED_PROVIDER_RESPONSES,
})

const OLD_FIXTURE_KEYS = ["accounts", "expectedEffects", "inputs", "kind", "plugin", "state"]
const NEW_FIXTURE_KEYS = ["accounts", "expectedEffects", "inputs", "kind", "mcpStatus", "options", "plugin", "state"]

/** Reject hidden symbols, non-enumerable fields, accessors and mutable public content at every depth. */
function assertFrozenData(value: unknown, path: string, seen = new WeakSet<object>()): void {
  if (typeof value !== "object" || value === null) return
  if (seen.has(value)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a cyclic fixture field ${path}.`)
  seen.add(value)
  if (!Object.isFrozen(value)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a mutable fixture field ${path}.`)
  const array = Array.isArray(value)
  const prototype = Object.getPrototypeOf(value)
  if (array) {
    if (prototype !== Array.prototype) throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a non-plain array at ${path}.`)
  } else if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a non-plain object at ${path}.`)
  }
  const keys = Reflect.ownKeys(value)
  for (const key of keys) {
    if (typeof key !== "string") throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a hidden symbol field at ${path}.`)
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined ||
      descriptor.writable !== false ||
      descriptor.configurable !== false
    ) {
      throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a non-frozen data descriptor at ${path}.${key}.`)
    }
    if (array) {
      if (key === "length") {
        if (descriptor.enumerable !== false) throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a malformed array length at ${path}.`)
      } else {
        if (!/^(?:0|[1-9]\d*)$/.test(key)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned an extra array field at ${path}.${key}.`)
        const index = Number(key)
        if (index >= value.length || descriptor.enumerable !== true) {
          throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a malformed array item at ${path}.${key}.`)
        }
      }
    } else if (descriptor.enumerable !== true) {
      throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a non-enumerable field at ${path}.${key}.`)
    }
    assertFrozenData(descriptor.value, `${path}.${key}`, seen)
  }
  if (array) {
    const itemCount = keys.filter((key) => key !== "length").length
    if (itemCount !== value.length) throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a sparse array at ${path}.`)
  }
  seen.delete(value)
}

/** Throw when a factory result does not match the immutable reference captured before the factory ran. */
function assertFixtureReference(fixture: unknown): asserts fixture is SyntheticProviderFixture {
  const invalid = (what: string): never => {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory returned a fixture whose ${what} does not match the independent reference.`)
  }
  if (!plain(fixture) || Array.isArray(fixture)) invalid("shape")
  const value = fixture as Record<string, unknown>
  assertFrozenData(fixture, "fixture")
  const ownKeys = Reflect.ownKeys(value) as string[]
  const sortedKeys = ownKeys.slice().sort()
  const newShape = deepEqual(sortedKeys, NEW_FIXTURE_KEYS)
  if (!newShape && !deepEqual(sortedKeys, OLD_FIXTURE_KEYS)) invalid(`own fields ${sortedKeys.join(",")}`)
  for (const key of ["kind", "plugin", "accounts", "state", "inputs", "expectedEffects"] as const) {
    if (!Object.hasOwn(value, key) || !deepEqual(value[key], FIXTURE_REFERENCE[key])) invalid(`field ${key}`)
  }
  if (newShape) {
    if (!deepEqual(value["options"], FIXTURE_REFERENCE.options)) invalid("options")
    if (!deepEqual(value["mcpStatus"], FIXTURE_REFERENCE.mcpStatus)) invalid("mcpStatus")
  }
}

/** The fixture spec plus the newer-kit options field; old v0.8.3 factories ignore unknown spec keys. */
export type SyntheticFixtureSpecWithOptions = SyntheticProviderFixtureSpec & {
  readonly options?: Readonly<Record<string, unknown>> | undefined
}

/** The public factory shape. Passing the kit's public factory keeps the trusted identity shared with conformance. */
export type SyntheticFixtureFactory = (spec: SyntheticFixtureSpecWithOptions) => SyntheticProviderFixture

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

function extractResponse(account: SyntheticAlias): Record<string, unknown> {
  return clone(EXPECTED_PROVIDER_RESPONSES.extract[account])
}

function decideResponse(account: SyntheticAlias): Record<string, unknown> {
  return clone(EXPECTED_PROVIDER_RESPONSES.decide[account])
}

/**
 * The synthetic Models gateway bridge. It accepts only the exact reviewed POST requests on the trusted loopback
 * origin with one alias's credential and the complete expected wire body. A valid request first advances that alias's
 * billing entry in the independent state, then records exactly one provider effect derived from the request path and
 * account. Any malformed, foreign, refused or unexpected argument returns a 4xx answer and leaves state, effects and
 * sibling entries untouched.
 */
export function syntheticFixtureFetch(request: SyntheticFetchRequest, context: SyntheticProviderContext): SyntheticFetchResponse {
  if (!plain(request)) return reject(400, "SYNTHETIC_REQUEST_INVALID", "the request is malformed")
  const requestKeys = ["url", "method", "headers", "body", "json"]
  if (!hasExactKeys(request, requestKeys) && !hasExactKeys(request, [...requestKeys, "account"]))
    return reject(400, "SYNTHETIC_REQUEST_INVALID", "the request has missing or unknown fields")
  if (typeof request.url !== "string" || typeof request.method !== "string" || !plain(request.headers) || typeof request.body !== "string")
    return reject(400, "SYNTHETIC_REQUEST_INVALID", "the request has malformed fields")
  if (request.method !== "POST") return reject(405, "SYNTHETIC_METHOD_REFUSED", "only POST is accepted")

  if (!hasExactKeys(request.headers, ["accept", "authorization", "content-type"]))
    return reject(400, "SYNTHETIC_HEADERS_REFUSED", "the headers are not the exact reviewed set")
  for (const value of Object.values(request.headers)) {
    if (typeof value !== "string") return reject(400, "SYNTHETIC_HEADERS_REFUSED", "every header value must be text")
  }

  const extractUrl = `${SYNTHETIC_GATEWAY_URL}${SYNTHETIC_EXTRACT_PATH}`
  const decideUrl = `${SYNTHETIC_GATEWAY_URL}${SYNTHETIC_DECIDE_PATH}`
  const operation: SyntheticOperation | undefined = request.url === extractUrl ? "extract" : request.url === decideUrl ? "decide" : undefined
  if (operation === undefined) return reject(404, "SYNTHETIC_ROUTE_REFUSED", "the URL is not a reviewed Models path on the trusted loopback origin")

  const account = accountOf(request)
  if (account === undefined) return reject(401, "SYNTHETIC_ACCOUNT_REFUSED", "the request does not carry one known alias's synthetic credential")

  const contentType = header(request.headers, "content-type")
  if (contentType !== "application/json") return reject(415, "SYNTHETIC_CONTENT_TYPE_REFUSED", "content-type must be application/json")
  const accept = header(request.headers, "accept")
  if (accept !== "application/json") return reject(406, "SYNTHETIC_ACCEPT_REFUSED", "accept must be application/json")

  let parsed: unknown
  try {
    parsed = JSON.parse(request.body) as unknown
  } catch {
    return reject(400, "SYNTHETIC_BODY_INVALID", "the body is not one JSON object")
  }
  if (request.json === undefined || !deepEqual(parsed, request.json))
    return reject(400, "SYNTHETIC_BODY_INVALID", "the parsed body and request JSON differ")
  const expectedBody = operation === "extract" ? SYNTHETIC_EXPECTED_EXTRACT_BODY : SYNTHETIC_EXPECTED_DECIDE_BODY
  if (request.body !== JSON.stringify(expectedBody) || !deepEqual(parsed, expectedBody))
    return reject(400, "SYNTHETIC_PAYLOAD_REFUSED", "the body is not the exact reviewed synthetic payload with no extra arguments")

  if (!plain(context) || typeof context.recordEffect !== "function") return reject(400, "SYNTHETIC_CONTEXT_INVALID", "the provider context is malformed")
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

  return respond(operation === "extract" ? extractResponse(account) : decideResponse(account))
}

/**
 * Create the trusted programmatic fixture. The default factory is this checkout's pinned public factory; pass the
 * same public factory that you pass to `runConformance` so both share the trusted fixture identity. The immutable
 * reference is captured before the supplied factory is invoked and the returned fixture is checked against it.
 */
export function createFixture(factory: SyntheticFixtureFactory = syntheticProviderFixture): SyntheticProviderFixture {
  const spec: SyntheticFixtureSpecWithOptions = deepFreeze({
    plugin: FIXTURE_REFERENCE.plugin,
    accounts: clone(FIXTURE_REFERENCE.accounts),
    options: clone(FIXTURE_REFERENCE.options),
    state: clone(FIXTURE_REFERENCE.state),
    inputs: clone(FIXTURE_REFERENCE.inputs),
    expectedEffects: clone(FIXTURE_REFERENCE.expectedEffects),
    fetch: syntheticFixtureFetch,
  })
  const fixture = factory(spec)
  assertFixtureReference(fixture)
  if (factory === syntheticProviderFixture && !isTrustedSyntheticFixture(fixture)) {
    throw new Error("SYNTHETIC_FIXTURE_INVALID: the default public factory did not return its trusted fixture.")
  }
  return fixture
}
