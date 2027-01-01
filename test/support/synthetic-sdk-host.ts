/**
 * A model-free embedded OpenCode 2.6.7 SDK host child for the programmatic synthetic provider fixture.
 *
 * The child patches the host process's `fetch` so the plugin transport reaches only the local fixture bridge; no
 * network socket is opened. Activation queues one non-resumable prompt (`resume: false`) and propagates any error. The
 * parent creates the disposable XDG roots and passes them in the environment, so a second child over the same roots
 * exercises restart and replay against the persisted journal. Every attempted fetch is captured at entry before any
 * validation, including foreign and malformed attempts, and permission asks are recorded only after an actual reply
 * succeeds. The child tears the host down on every exit path.
 */
import { OpenCode } from "@opencode/sdk"
import { waitForActivation } from "@we-the-rebel-alliance/plugin-contract/kit"
import {
  INFERENCE_PLUGIN,
  SYNTHETIC_ALIASES,
  SYNTHETIC_CREDENTIALS,
  SYNTHETIC_EXPECTED_EFFECTS,
  SYNTHETIC_GATEWAY_URL,
  SYNTHETIC_INPUTS,
  createFixture,
  createSyntheticBillingState,
  type SyntheticFixtureFactory,
  type SyntheticFixtureSpecWithOptions,
} from "../conformance/synthetic-fixture.js"
import { loadInstrumentedSyntheticKit, verifyObservedSyntheticFixture } from "./synthetic-kit.js"

export interface SyntheticHostRule {
  readonly action: string
  readonly resource: string
  readonly effect: "allow" | "ask" | "deny"
}

export interface SyntheticHostAskExpectation {
  readonly action: string
  readonly resources: readonly string[]
}

export interface SyntheticHostStep {
  readonly method: string
  readonly input?: Readonly<Record<string, unknown>>
  readonly planId?: string
  readonly planIdFromStep?: number
  readonly sessionRules?: readonly SyntheticHostRule[]
  readonly ask?: "approve" | "reject" | "none"
  readonly expectedAsk?: SyntheticHostAskExpectation
  readonly fetchMode?: "accept" | "drop-after-effect"
}

export interface SyntheticHostProbeAttempt {
  readonly url: string
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

export interface SyntheticHostJob {
  readonly packageDir: string
  readonly project: string
  readonly options: Readonly<Record<string, unknown>>
  readonly connect?: readonly string[]
  readonly initialState?: Readonly<Record<string, unknown>>
  readonly probeAttempts?: {
    readonly before?: readonly SyntheticHostProbeAttempt[]
    readonly after?: readonly SyntheticHostProbeAttempt[]
  }
  readonly steps: readonly SyntheticHostStep[]
}

export interface SyntheticHostAsk {
  readonly requestId: string
  readonly action: string
  readonly resources: readonly string[]
  readonly decision: "approve" | "reject"
}

export interface SyntheticHostRequestRecord {
  readonly seq: number
  readonly stepIndex: number | null
  readonly url: string
  readonly method: string
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  readonly headersError?: string
  readonly account?: string
  readonly body: string
  readonly bodyError?: string
  readonly json?: unknown
  readonly jsonError?: string
  readonly embeddedSdk: boolean
  readonly gateway: boolean
  readonly model?: string
  readonly contractMethod?: string
  readonly fetchMode: "accept" | "drop-after-effect"
  readonly ok: boolean
  readonly status?: number
  readonly error?: string
  readonly dropped?: boolean
  readonly recordedEffects: number
}

export interface SyntheticHostEffectRecord {
  readonly operation: string
  readonly account?: string
  readonly target: string
  readonly detail?: Readonly<Record<string, unknown>>
  readonly contractMethod?: string
}

export interface SyntheticHostEvent {
  readonly seq: number
  readonly stepIndex: number | null
  readonly kind: "ask-request" | "ask-replied" | "ask-reply-failed" | "fetch-attempt" | "effect-recorded"
  readonly action?: string
  readonly resources?: readonly string[]
  readonly requestId?: string
  readonly decision?: "approve" | "reject"
  readonly error?: string
  readonly url?: string
  readonly requestSeq?: number
  readonly operation?: string
  readonly account?: string
  readonly target?: string
}

export interface SyntheticHostOtherRequest {
  readonly url: string
  readonly method: string
  readonly embeddedSdk: boolean
}

export interface SyntheticHostStepResult {
  readonly index: number
  readonly method: string
  readonly ok: boolean
  readonly planId?: string
  readonly output?: unknown
  readonly rawRpcError?: unknown
  readonly code?: string
  readonly message?: string
  readonly next?: string
  readonly asks: readonly SyntheticHostAsk[]
  readonly stateBefore: Record<string, unknown>
  readonly stateAfter: Record<string, unknown>
  readonly requests: readonly SyntheticHostRequestRecord[]
  readonly effects: readonly SyntheticHostEffectRecord[]
  readonly events: readonly SyntheticHostEvent[]
}

export interface SyntheticHostRegistration {
  readonly plugins: readonly unknown[]
  readonly plugin: unknown
  readonly status: unknown
  readonly accountsList: unknown
}

export interface SyntheticHostShutdown {
  readonly requests: readonly SyntheticHostRequestRecord[]
  readonly effects: readonly SyntheticHostEffectRecord[]
  readonly events: readonly SyntheticHostEvent[]
}

export interface SyntheticHostResult {
  readonly hostVersion: string | null
  readonly plugin: { readonly id?: unknown; readonly source?: unknown; readonly features?: unknown; readonly state?: unknown } | null
  readonly pluginEntry: string | null
  readonly activation: { readonly messageTypes: readonly string[]; readonly assistantMessages: number }
  readonly registration: SyntheticHostRegistration
  readonly status: unknown
  readonly accountsList: unknown
  readonly steps: readonly SyntheticHostStepResult[]
  readonly stateInitial: Record<string, unknown>
  readonly stateFinal: Record<string, unknown>
  readonly startupRequests: readonly SyntheticHostRequestRecord[]
  readonly requests: readonly SyntheticHostRequestRecord[]
  readonly effects: readonly SyntheticHostEffectRecord[]
  readonly events: readonly SyntheticHostEvent[]
  readonly otherRequests: readonly SyntheticHostOtherRequest[]
  readonly shutdown: SyntheticHostShutdown
}

type MutableRequestRecord = { -readonly [K in keyof SyntheticHostRequestRecord]: SyntheticHostRequestRecord[K] }

interface StepGate {
  readonly stepIndex: number
  readonly askMode: "approve" | "reject"
  readonly expectedAsk: SyntheticHostAskExpectation
  readonly violations: string[]
  approved: boolean
  replies: number
}

interface SdkHost {
  readonly sessions: {
    create(input: Record<string, unknown>): Promise<{ readonly id: string }>
    prompt(input: Record<string, unknown>): Promise<unknown>
    context(input: { readonly sessionID: string }): Promise<readonly { readonly type?: unknown }[]>
  }
  readonly plugin: {
    list(input: Record<string, unknown>): Promise<{ readonly data?: readonly { readonly id?: unknown; readonly source?: unknown; readonly features?: unknown; readonly state?: unknown }[] }>
  }
  readonly integration: { readonly connect: { readonly key: (input: Record<string, unknown>) => Promise<void> } }
  readonly permission: {
    list(input: Record<string, unknown>): Promise<unknown>
    reply(input: Record<string, unknown>): Promise<void>
  }
  readonly rpc: { call(input: Record<string, unknown>): Promise<{ readonly output?: unknown }> }
  close(): Promise<void>
}

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const sameJson = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function bodyText(body: unknown): string {
  if (body === undefined || body === null) return ""
  if (typeof body === "string") return body
  if (body instanceof URLSearchParams) return body.toString()
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString("utf8")
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString("utf8")
  try {
    return JSON.stringify(body) ?? String(body)
  } catch {
    return String(body)
  }
}

function isEmbeddedSdkFetch(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.hostname === "opencode.ai" || parsed.hostname.endsWith(".opencode.ai")) return true
    if ((parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") && (parsed.port === "1234" || parsed.port === "11434" || parsed.port === "8000"))
      return true
  } catch {
    // Not a URL: not an embedded SDK probe.
  }
  return false
}

function accountFor(headers: Readonly<Record<string, string>>): string | undefined {
  const authorization = headers["authorization"]
  if (authorization === undefined) return undefined
  for (const [alias, credential] of Object.entries(SYNTHETIC_CREDENTIALS)) {
    if (authorization === `Bearer ${credential}`) return alias
  }
  return undefined
}

async function connectKey(host: SdkHost, project: string, alias: string): Promise<void> {
  const credential = (SYNTHETIC_CREDENTIALS as Readonly<Record<string, string>>)[alias]
  if (credential === undefined) throw new Error(`no synthetic credential for alias ${alias}`)
  await host.integration.connect.key({
    integrationID: alias === "default" ? "inference" : `inference-${alias}`,
    key: credential,
    location: { directory: project },
  })
}

export interface CapturedRpcFailure {
  readonly rawRpcError: unknown
  readonly code: string
  readonly message?: string
  readonly next?: string
}

/** Runtime stack source metadata is not part of the RPC error shape; every RPC field remains intact. */
const RUNTIME_ERROR_KEYS = new Set(["stack", "sourceURL", "originalLine", "originalColumn", "line", "column"])

function defineSnapshotField(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true })
}

function snapshotRawRpcError(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value
  if (seen.has(value)) throw new Error("the raw RPC error contains a cycle")
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map((item) => snapshotRawRpcError(item, seen))
    if (value instanceof Error) {
      const snapshot: Record<string, unknown> = {}
      defineSnapshotField(snapshot, "name", value.name)
      defineSnapshotField(snapshot, "message", value.message)
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== "string" || key === "name" || key === "message" || RUNTIME_ERROR_KEYS.has(key)) continue
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (descriptor === undefined || !("value" in descriptor)) {
          throw new Error(`the raw RPC error field ${key} is not a data property`)
        }
        defineSnapshotField(snapshot, key, snapshotRawRpcError(descriptor.value, seen))
      }
      return snapshot
    }
    const snapshot: Record<string, unknown> = {}
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") throw new Error("the raw RPC error contains a symbol field")
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new Error(`the raw RPC error field ${key} is not a data property`)
      }
      defineSnapshotField(snapshot, key, snapshotRawRpcError(descriptor.value, seen))
    }
    return snapshot
  } finally {
    seen.delete(value)
  }
}

function failureOf(error: unknown): { readonly code: string; readonly message?: string; readonly next?: string } {
  const held = error as { readonly data?: { readonly code?: unknown; readonly next?: unknown }; readonly type?: unknown; readonly message?: unknown } | undefined
  const code =
    typeof held?.data?.code === "string" ? held.data.code : typeof held?.type === "string" ? held.type : "UNAVAILABLE"
  return {
    code,
    ...(typeof held?.message === "string" ? { message: held.message } : {}),
    ...(typeof held?.data?.next === "string" ? { next: held.data.next } : {}),
  }
}

/** Capture the complete raw RPC error before projecting any fields for the existing step assertions. */
export function captureRpcFailure(error: unknown): CapturedRpcFailure {
  const rawRpcError = snapshotRawRpcError(error)
  const projected = failureOf(error)
  return {
    rawRpcError,
    ...projected,
  }
}

async function createObservedFixtureBridge(): Promise<{
  readonly fetch: ReturnType<typeof verifyObservedSyntheticFixture>["fetch"]
  readonly cleanup: () => void
}> {
  const kit = await loadInstrumentedSyntheticKit()
  try {
    let calls = 0
    let arity = -1
    let originalFetch: unknown
    let originalSpec: SyntheticFixtureSpecWithOptions | undefined
    const factory: SyntheticFixtureFactory = (spec, ...rest: unknown[]) => {
      calls += 1
      arity = 1 + rest.length
      originalSpec = spec
      originalFetch = spec.fetch
      return kit.conformance.syntheticProviderFixture(spec)
    }
    const fixture = createFixture(factory)
    if (calls !== 1 || arity !== 1 || originalSpec === undefined) {
      throw new Error("the synthetic fixture factory was not called once with one argument")
    }
    if (
      !Object.isFrozen(originalSpec) ||
      originalFetch === undefined ||
      originalSpec.fetch !== originalFetch ||
      originalSpec.mcp !== undefined ||
      originalSpec.answerAsk !== undefined ||
      originalSpec.uncertain !== undefined
    ) {
      throw new Error("the original synthetic fixture spec was changed or carried an unexpected adapter")
    }
    if (!kit.conformance.isTrustedSyntheticFixture(fixture)) {
      throw new Error("the matching public kit does not trust the returned synthetic fixture")
    }
    const accounts = SYNTHETIC_ALIASES.map((alias) => ({
      alias,
      profile: {},
      credential: SYNTHETIC_CREDENTIALS[alias],
    }))
    const adapter = verifyObservedSyntheticFixture(kit.observe(fixture), {
      plugin: INFERENCE_PLUGIN,
      accounts,
      state: createSyntheticBillingState(),
      inputs: SYNTHETIC_INPUTS,
      expectedEffects: SYNTHETIC_EXPECTED_EFFECTS,
      fetch: originalFetch,
    })
    return { fetch: adapter.fetch, cleanup: kit.cleanup }
  } catch (error) {
    kit.cleanup()
    throw error
  }
}

export async function runSyntheticHostJob(job: SyntheticHostJob): Promise<SyntheticHostResult> {
  const state = job.initialState === undefined ? (createSyntheticBillingState() as Record<string, unknown>) : clone(job.initialState) as Record<string, unknown>
  const stateInitial = clone(state)
  const requests: SyntheticHostRequestRecord[] = []
  const effects: SyntheticHostEffectRecord[] = []
  const events: SyntheticHostEvent[] = []
  const otherRequests: SyntheticHostOtherRequest[] = []
  const seenRequestIds = new Set<string>()
  let eventSeq = 0
  let currentMethod: string | undefined
  let currentFetchMode: "accept" | "drop-after-effect" = "accept"
  let currentStepIndex: number | null = null
  let currentGate: StepGate | undefined
  const fixtureBridge = await createObservedFixtureBridge()

  const pushEvent = (stepIndex: number | null, kind: SyntheticHostEvent["kind"], fields: Partial<Omit<SyntheticHostEvent, "seq" | "stepIndex" | "kind">>): void => {
    events.push({ seq: ++eventSeq, stepIndex, kind, ...fields })
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined
    const seq = requests.length + 1
    const stepIndex = currentStepIndex
    let url = "<unprintable>"
    try {
      url = request !== undefined ? request.url : input instanceof URL ? input.href : String(input)
    } catch {
      url = "<unprintable>"
    }
    let method = "GET"
    try {
      method = String(init?.method ?? request?.method ?? "GET").toUpperCase()
    } catch {
      method = "GET"
    }
    let path = url
    try {
      path = new URL(url).pathname
    } catch {
      path = url
    }
    const record: MutableRequestRecord = {
      seq,
      stepIndex,
      url,
      method,
      path,
      headers: {},
      body: "",
      embeddedSdk: isEmbeddedSdkFetch(url),
      gateway: false,
      ...(currentMethod === undefined ? {} : { contractMethod: currentMethod }),
      fetchMode: currentFetchMode,
      ok: false,
      recordedEffects: 0,
    }
    requests.push(record)
    pushEvent(stepIndex, "fetch-attempt", { url, requestSeq: seq })

    try {
      const headerBag = new Headers(init?.headers ?? (request !== undefined ? request.headers : undefined))
      const headers: Record<string, string> = {}
      for (const [key, value] of headerBag.entries()) headers[key.toLowerCase()] = value
      record.headers = headers
    } catch {
      record.headersError = "headers could not be read"
    }
    try {
      let body = ""
      if (init?.body !== undefined && init?.body !== null) body = bodyText(init.body)
      else if (request !== undefined && method !== "GET" && method !== "HEAD") body = await request.clone().text()
      record.body = body
      if (body !== "") {
        try {
          record.json = JSON.parse(body) as unknown
        } catch {
          record.jsonError = "the body is not valid JSON"
        }
      }
    } catch {
      record.bodyError = "the body could not be read"
    }
    const account = accountFor(record.headers)
    if (account !== undefined) record.account = account
    if (plain(record.json) && typeof record.json["model"] === "string") record.model = record.json["model"]
    if (plain(record.json) && typeof record.json["contractMethod"] === "string") record.contractMethod = record.json["contractMethod"]

    const gateway = url === SYNTHETIC_GATEWAY_URL || url.startsWith(`${SYNTHETIC_GATEWAY_URL}/`)
    record.gateway = gateway
    if (!gateway) {
      const error = record.embeddedSdk ? "embedded SDK model catalogue and probes are disabled" : "foreign origin refused"
      otherRequests.push({ url, method, embeddedSdk: record.embeddedSdk })
      record.status = 404
      record.error = error
      return new Response(JSON.stringify({ error }), { status: 404, headers: { "content-type": "application/json" } })
    }

    const gate = currentGate
    if (gate !== undefined) {
      const violation =
        gate.askMode === "approve" && !gate.approved
          ? "provider dispatch before successful approval"
          : gate.askMode === "reject"
            ? "provider dispatch after denied ask"
            : undefined
      if (violation !== undefined) {
        record.error = violation
        gate.violations.push(violation)
        throw new Error(violation)
      }
    }

    const effectsBefore = effects.length
    const syntheticRequest = {
      url,
      method,
      headers: record.headers,
      body: record.body,
      json: record.json,
      ...(record.account === undefined ? {} : { account: record.account }),
    }
    const context = {
      state,
      ...(currentMethod === undefined ? {} : { method: currentMethod }),
      ...(record.account === undefined ? {} : { account: record.account }),
      credentials: { ...SYNTHETIC_CREDENTIALS },
      recordEffect(effect: { readonly operation: string; readonly account?: string; readonly target: string; readonly detail?: Readonly<Record<string, unknown>> }) {
        effects.push({
          operation: effect.operation,
          ...(effect.account === undefined ? {} : { account: effect.account }),
          target: effect.target,
          ...(effect.detail === undefined ? {} : { detail: clone(effect.detail) }),
          ...(currentMethod === undefined ? {} : { contractMethod: currentMethod }),
        })
        record.recordedEffects = effects.length - effectsBefore
        pushEvent(stepIndex, "effect-recorded", {
          requestSeq: seq,
          operation: effect.operation,
          ...(effect.account === undefined ? {} : { account: effect.account }),
          target: effect.target,
        })
      },
    }
    let answer: Awaited<ReturnType<typeof fixtureBridge.fetch>>
    try {
      answer = await fixtureBridge.fetch(syntheticRequest as never, context as never)
    } catch (error) {
      record.error = messageOf(error)
      record.recordedEffects = effects.length - effectsBefore
      throw error
    }
    record.recordedEffects = effects.length - effectsBefore
    record.status = answer.status ?? 200
    if ((answer.status ?? 200) >= 400) {
      const bodyRecord = plain(answer.body) ? answer.body : {}
      record.error = typeof bodyRecord["error"] === "string" ? bodyRecord["error"] : `status ${answer.status ?? 200}`
      const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)
      return new Response(text, { status: answer.status ?? 200, headers: { "content-type": "application/json", ...(answer.headers ?? {}) } })
    }
    if (currentFetchMode === "drop-after-effect") {
      record.dropped = true
      record.error = "the synthetic connection dropped after the provider accepted the request"
      throw new Error(record.error)
    }
    record.ok = true
    const text = answer.body === undefined ? null : typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)
    const responseHeaders: Record<string, string> = { "content-type": "application/json" }
    for (const [key, value] of Object.entries(answer.headers ?? {})) responseHeaders[key] = value
    return new Response(text, { status: answer.status ?? 200, headers: responseHeaders })
  }) as typeof fetch

  const host = await OpenCode.create({
    config: {
      directory: job.project,
      content: JSON.stringify({ plugins: [{ package: job.packageDir, options: job.options }] }),
    },
    app: { name: "opencode", version: "2.6.7" },
    log: { level: "error", emit: () => undefined },
  }).catch((error: unknown) => {
    globalThis.fetch = originalFetch
    fixtureBridge.cleanup()
    throw error
  })
  const anyHost = host as unknown as SdkHost

  const callWithAsks = async (
    sessionID: string,
    stepIndex: number,
    step: SyntheticHostStep,
    run: () => Promise<unknown>,
  ): Promise<{ readonly ok: boolean; readonly value?: unknown; readonly error?: unknown; readonly asks: readonly SyntheticHostAsk[] }> => {
    const mode = step.ask ?? "none"
    if (mode === "none") {
      if (step.expectedAsk !== undefined) throw new Error(`step ${stepIndex} expected an ask with ask mode none`)
      try {
        return { ok: true, value: await run(), asks: [] }
      } catch (error) {
        return { ok: false, error, asks: [] }
      }
    }
    const expectedAsk = step.expectedAsk
    if (expectedAsk === undefined) throw new Error(`step ${stepIndex} needs expectedAsk for its ${mode} ask`)
    const gate: StepGate = { stepIndex, askMode: mode, expectedAsk, violations: [], approved: false, replies: 0 }
    currentGate = gate
    const asks: SyntheticHostAsk[] = []
    let loopError: Error | undefined
    let rejectRun: (error: Error) => void = () => undefined
    const failed = new Promise<never>((_, reject) => {
      rejectRun = reject
    })
    const fail = (text: string): void => {
      if (loopError !== undefined) return
      loopError = new Error(text)
      rejectRun(loopError)
    }
    let stopped = false
    const loop = (async () => {
      while (!stopped && loopError === undefined) {
        let listed: unknown
        try {
          listed = await anyHost.permission.list({ sessionID })
        } catch (error) {
          fail(`permission.list failed for step ${stepIndex}: ${messageOf(error)}`)
          break
        }
        const wrapped = plain(listed) && "data" in listed ? listed["data"] : undefined
        const rows = Array.isArray(listed) ? listed : Array.isArray(wrapped) ? wrapped : []
        for (const raw of rows as readonly { readonly id?: unknown; readonly action?: unknown; readonly resources?: unknown }[]) {
          if (typeof raw.id !== "string" || raw.id === "") {
            fail(`step ${stepIndex} received a permission row without an id`)
            break
          }
          if (seenRequestIds.has(raw.id)) {
            fail(`step ${stepIndex} reused permission request ${raw.id}; every approval must be fresh`)
            break
          }
          seenRequestIds.add(raw.id)
          const action = typeof raw.action === "string" ? raw.action : ""
          const resources = Array.isArray(raw.resources) && raw.resources.every((item): item is string => typeof item === "string") ? [...raw.resources] : undefined
          pushEvent(stepIndex, "ask-request", {
            requestId: raw.id,
            action,
            ...(resources === undefined ? {} : { resources }),
          })
          if (
            resources === undefined ||
            action !== expectedAsk.action ||
            !sameJson(resources, expectedAsk.resources)
          ) {
            pushEvent(stepIndex, "ask-reply-failed", {
              requestId: raw.id,
              action,
              ...(resources === undefined ? {} : { resources }),
              error: "permission ask did not match the exact fresh action and resources",
            })
            let cleanupError: string | undefined
            try {
              await anyHost.permission.reply({ sessionID, requestID: raw.id, decision: "reject", message: "synthetic ask mismatch" })
            } catch (error) {
              cleanupError = messageOf(error)
            }
            fail(
              `step ${stepIndex} permission ask ${JSON.stringify(action)} ${JSON.stringify(resources)} did not match expected ${JSON.stringify(expectedAsk)}${cleanupError === undefined ? "" : `; cleanup reject failed: ${cleanupError}`}`,
            )
            break
          }
          const decision = mode === "approve" ? "approve" : "reject"
          try {
            await anyHost.permission.reply({
              sessionID,
              requestID: raw.id,
              decision: mode === "approve" ? "once" : "reject",
              ...(mode === "reject" ? { message: "synthetic decline" } : {}),
            })
          } catch (error) {
            pushEvent(stepIndex, "ask-reply-failed", {
              requestId: raw.id,
              action,
              resources,
              error: messageOf(error),
            })
            fail(`step ${stepIndex} permission reply failed: ${messageOf(error)}`)
            break
          }
          pushEvent(stepIndex, "ask-replied", { requestId: raw.id, action, resources, decision })
          asks.push({ requestId: raw.id, action, resources, decision })
          gate.replies += 1
          if (decision === "approve") gate.approved = true
        }
        if (!stopped && loopError === undefined) await new Promise((resolve) => setTimeout(resolve, 3))
      }
    })()
    let outcome: { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: unknown }
    try {
      outcome = await Promise.race([
        run().then(
          (value) => ({ ok: true as const, value }),
          (error) => ({ ok: false as const, error }),
        ),
        failed,
      ])
    } catch (error) {
      outcome = { ok: false, error }
    } finally {
      stopped = true
      await loop
      currentGate = undefined
    }
    if (loopError !== undefined) throw loopError
    if (gate.violations.length > 0) throw new Error(gate.violations[0])
    if (gate.replies !== 1) throw new Error(`step ${stepIndex} expected exactly one permission reply, got ${gate.replies}`)
    if (mode === "approve" && !gate.approved) throw new Error(`step ${stepIndex} did not record a successful approval`)
    return { ...outcome, asks }
  }

  let closeAttempted = false
  const closeHost = async (): Promise<void> => {
    if (closeAttempted) return
    closeAttempted = true
    await anyHost.close()
  }

  try {
    const activation = await anyHost.sessions.create({
      location: { directory: job.project },
      agent: "build",
      permissions: [],
    })
    await anyHost.sessions.prompt({
      sessionID: activation.id,
      text: "activate the synthetic fixture host",
      delivery: "queue",
      resume: false,
    })
    await waitForActivation({
      isActive: async () => {
        const listed = await anyHost.plugin.list({ location: { directory: job.project } })
        return listed.data?.some((item) => item.id === "inference") ?? false
      },
      timeoutMs: 20_000,
    })
    const pluginList = (await anyHost.plugin.list({ location: { directory: job.project } })).data ?? []
    const plugin = pluginList.find((item) => item.id === "inference") ?? null
    if (plugin === null) throw new Error("the inference plugin did not register in the synthetic SDK host")
    const contextMessages = await anyHost.sessions.context({ sessionID: activation.id })
    const messageTypes = contextMessages.map((message) => String(message.type))
    const assistantMessages = messageTypes.filter((type) => type === "assistant").length
    if (assistantMessages !== 0) throw new Error("a model turn started during model-free activation")

    const sessions = new Map<string, string>()
    const sessionFor = async (rules: readonly SyntheticHostRule[] = []): Promise<string> => {
      const key = JSON.stringify(rules)
      const held = sessions.get(key)
      if (held !== undefined) return held
      const created = await anyHost.sessions.create({
        location: { directory: job.project },
        agent: "build",
        permissions: [...rules],
      })
      sessions.set(key, created.id)
      return created.id
    }
    const callRpc = async (sessionID: string, method: string, input: unknown): Promise<unknown> => {
      const answer = await anyHost.rpc.call({
        rpcID: "inference",
        method,
        input: { sessionID, input },
        location: { directory: job.project },
      })
      return answer?.output
    }
    const defaultSession = await sessionFor([])
    const startupStatus = await callRpc(defaultSession, "status", {})
    const startupAccountsList = await callRpc(defaultSession, "accounts_list", {})
    const startupRequests = clone(requests)
    const registration: SyntheticHostRegistration = {
      plugins: clone(pluginList),
      plugin: clone(plugin),
      status: clone(startupStatus),
      accountsList: clone(startupAccountsList),
    }

    for (const alias of job.connect ?? []) await connectKey(anyHost, job.project, alias)

    const runProbeAttempts = async (attempts: readonly SyntheticHostProbeAttempt[] | undefined): Promise<void> => {
      for (const attempt of attempts ?? []) {
        await globalThis.fetch(attempt.url, {
          method: attempt.method ?? "POST",
          ...(attempt.headers === undefined ? {} : { headers: attempt.headers }),
          ...(attempt.body === undefined ? {} : { body: attempt.body }),
        })
      }
    }
    await runProbeAttempts(job.probeAttempts?.before)

    const status = await callRpc(defaultSession, "status", {})
    const accountsList = await callRpc(defaultSession, "accounts_list", {})
    const hostVersion =
      plain(status) && plain(status["host"]) && typeof status["host"]["version"] === "string"
        ? status["host"]["version"]
        : null

    const results: SyntheticHostStepResult[] = []
    for (const [index, step] of job.steps.entries()) {
      const sessionID = await sessionFor(step.sessionRules ?? [])
      const planId = step.planId ?? (step.planIdFromStep === undefined ? undefined : results[step.planIdFromStep]?.planId)
      if (step.planIdFromStep !== undefined && planId === undefined) {
        throw new Error(`step ${index} references a planId that step ${step.planIdFromStep} did not answer`)
      }
      const input = planId === undefined ? (step.input ?? {}) : { ...(step.input ?? {}), planId }
      const stateBefore = clone(state)
      const requestsBefore = requests.length
      const effectsBefore = effects.length
      const eventsBefore = events.length
      currentStepIndex = index
      currentMethod = step.method
      currentFetchMode = step.fetchMode ?? "accept"
      const outcome = await callWithAsks(sessionID, index, step, () => callRpc(sessionID, step.method, input))
      currentFetchMode = "accept"
      currentMethod = undefined
      currentStepIndex = null
      const stateAfter = clone(state)
      if (outcome.ok) {
        const output = outcome.value
        const capturedPlanId =
          planId ??
          (plain(output) && typeof output["planId"] === "string" ? output["planId"] : undefined)
        results.push({
          index,
          method: step.method,
          ok: true,
          ...(capturedPlanId === undefined ? {} : { planId: capturedPlanId }),
          ...(output === undefined ? {} : { output }),
          asks: outcome.asks,
          stateBefore,
          stateAfter,
          requests: requests.slice(requestsBefore),
          effects: effects.slice(effectsBefore),
          events: events.slice(eventsBefore),
        })
      } else {
        const failed = captureRpcFailure(outcome.error)
        results.push({
          index,
          method: step.method,
          ok: false,
          rawRpcError: failed.rawRpcError,
          code: failed.code,
          ...(failed.message === undefined ? {} : { message: failed.message }),
          ...(failed.next === undefined ? {} : { next: failed.next }),
          asks: outcome.asks,
          stateBefore,
          stateAfter,
          requests: requests.slice(requestsBefore),
          effects: effects.slice(effectsBefore),
          events: events.slice(eventsBefore),
        })
      }
    }

    await runProbeAttempts(job.probeAttempts?.after)
    const shutdownRequestsBefore = requests.length
    const shutdownEffectsBefore = effects.length
    const shutdownEventsBefore = events.length
    await closeHost()
    const shutdownRequests = clone(requests.slice(shutdownRequestsBefore))
    const shutdownEffects = clone(effects.slice(shutdownEffectsBefore))
    const shutdownEvents = clone(events.slice(shutdownEventsBefore))

    return {
      hostVersion,
      plugin: clone(plugin),
      pluginEntry: typeof (host as unknown as { entry?: unknown }).entry === "string" ? String((host as unknown as { entry: string }).entry) : null,
      activation: { messageTypes, assistantMessages },
      registration,
      status,
      accountsList,
      steps: results,
      stateInitial,
      stateFinal: clone(state),
      startupRequests,
      requests: clone(requests),
      effects: clone(effects),
      events: clone(events),
      otherRequests: clone(otherRequests),
      shutdown: { requests: shutdownRequests, effects: shutdownEffects, events: shutdownEvents },
    }
  } finally {
    try {
      await closeHost()
    } finally {
      globalThis.fetch = originalFetch
      fixtureBridge.cleanup()
    }
  }
}

if (import.meta.main) {
  const raw = process.argv[2]
  if (raw === undefined) {
    console.error("SYNTHETIC_HOST_FATAL the job JSON is missing")
    process.exit(1)
  }
  try {
    const job = JSON.parse(raw) as SyntheticHostJob
    const result = await runSyntheticHostJob(job)
    console.log(`SYNTHETIC_HOST_RESULT ${JSON.stringify(result)}`)
    process.exit(0)
  } catch (error) {
    console.error(`SYNTHETIC_HOST_FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    process.exit(1)
  }
}
