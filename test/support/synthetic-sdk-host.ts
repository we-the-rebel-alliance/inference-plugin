/**
 * A model-free embedded OpenCode 2.6.7 SDK host child for the programmatic synthetic provider fixture.
 *
 * The child patches the host process's `fetch` so the plugin transport reaches only the local fixture bridge; no
 * network socket is opened. Activation queues one non-resumable prompt (`resume: false`) and propagates any error. The
 * parent creates the disposable XDG roots and passes them in the environment, so a second child over the same roots
 * exercises restart and replay against the persisted journal. Every synthetic request, effect and billing state
 * snapshot is returned as JSON; the child tears the host down on every exit path.
 */
import { OpenCode } from "@opencode/sdk"
import { waitForActivation } from "@we-the-rebel-alliance/plugin-contract/kit"
import {
  SYNTHETIC_CREDENTIALS,
  SYNTHETIC_GATEWAY_URL,
  createSyntheticBillingState,
  syntheticFixtureFetch,
} from "../conformance/synthetic-fixture.js"

export interface SyntheticHostRule {
  readonly action: string
  readonly resource: string
  readonly effect: "allow" | "ask" | "deny"
}

export interface SyntheticHostStep {
  readonly method: string
  readonly input?: Readonly<Record<string, unknown>>
  readonly planId?: string
  readonly planIdFromStep?: number
  readonly sessionRules?: readonly SyntheticHostRule[]
  readonly ask?: "approve" | "reject" | "none"
  readonly fetchMode?: "accept" | "drop-after-effect"
}

export interface SyntheticHostJob {
  readonly packageDir: string
  readonly project: string
  readonly options: Readonly<Record<string, unknown>>
  readonly connect?: readonly string[]
  readonly initialState?: Readonly<Record<string, unknown>>
  readonly steps: readonly SyntheticHostStep[]
}

export interface SyntheticHostAsk {
  readonly action: string
  readonly resources: readonly string[]
  readonly decision: "approve" | "reject"
}

export interface SyntheticHostRequestRecord {
  readonly url: string
  readonly method: string
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  readonly account?: string
  readonly body: string
  readonly json: unknown
  readonly model?: string
  readonly contractMethod?: string
  readonly fetchMode: "accept" | "drop-after-effect"
  ok: boolean
  status?: number
  error?: string
  dropped?: boolean
}

export interface SyntheticHostEffectRecord {
  readonly operation: string
  readonly account?: string
  readonly target: string
  readonly detail?: Readonly<Record<string, unknown>>
  readonly contractMethod?: string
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
  readonly code?: string
  readonly message?: string
  readonly next?: string
  readonly asks: readonly SyntheticHostAsk[]
  readonly stateBefore: Record<string, unknown>
  readonly stateAfter: Record<string, unknown>
  readonly requests: readonly SyntheticHostRequestRecord[]
  readonly effects: readonly SyntheticHostEffectRecord[]
}

export interface SyntheticHostResult {
  readonly hostVersion: string | null
  readonly plugin: { readonly id?: unknown; readonly source?: unknown; readonly features?: unknown; readonly state?: unknown } | null
  readonly pluginEntry: string | null
  readonly activation: { readonly messageTypes: readonly string[]; readonly assistantMessages: number }
  readonly status: unknown
  readonly steps: readonly SyntheticHostStepResult[]
  readonly stateInitial: Record<string, unknown>
  readonly stateFinal: Record<string, unknown>
  readonly requests: readonly SyntheticHostRequestRecord[]
  readonly effects: readonly SyntheticHostEffectRecord[]
  readonly otherRequests: readonly SyntheticHostOtherRequest[]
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

async function callWithAsks(
  host: SdkHost,
  sessionID: string,
  mode: SyntheticHostStep["ask"],
  run: () => Promise<unknown>,
): Promise<{ readonly ok: boolean; readonly value?: unknown; readonly error?: unknown; readonly asks: readonly SyntheticHostAsk[] }> {
  if (mode === undefined || mode === "none") {
    try {
      return { ok: true, value: await run(), asks: [] }
    } catch (error) {
      return { ok: false, error, asks: [] }
    }
  }
  const seen = new Set<string>()
  const asks: SyntheticHostAsk[] = []
  let stopped = false
  const loop = (async () => {
    while (!stopped) {
      const listed = await host.permission.list({ sessionID }).catch(() => [])
      const wrapped = plain(listed) && "data" in listed ? listed["data"] : undefined
      const rows = Array.isArray(listed) ? listed : Array.isArray(wrapped) ? wrapped : []
      for (const raw of rows as readonly { readonly id?: unknown; readonly action?: unknown; readonly resources?: unknown }[]) {
        if (typeof raw.id !== "string" || seen.has(raw.id)) continue
        seen.add(raw.id)
        const decision = mode === "approve" ? "approve" : "reject"
        asks.push({
          action: typeof raw.action === "string" ? raw.action : "",
          resources: Array.isArray(raw.resources) ? raw.resources.filter((item): item is string => typeof item === "string") : [],
          decision,
        })
        await host.permission
          .reply({
            sessionID,
            requestID: raw.id,
            decision: mode === "approve" ? "once" : "reject",
            ...(mode === "reject" ? { message: "synthetic decline" } : {}),
          })
          .catch(() => undefined)
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 3))
    }
  })()
  let outcome: { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: unknown }
  try {
    outcome = { ok: true, value: await run() }
  } catch (error) {
    outcome = { ok: false, error }
  } finally {
    stopped = true
    await loop.catch(() => undefined)
  }
  return { ...outcome, asks }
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

export async function runSyntheticHostJob(job: SyntheticHostJob): Promise<SyntheticHostResult> {
  const state = job.initialState === undefined ? (createSyntheticBillingState() as Record<string, unknown>) : clone(job.initialState) as Record<string, unknown>
  const stateInitial = clone(state)
  const requests: SyntheticHostRequestRecord[] = []
  const effects: SyntheticHostEffectRecord[] = []
  const otherRequests: SyntheticHostOtherRequest[] = []
  let currentMethod: string | undefined
  let currentFetchMode: "accept" | "drop-after-effect" = "accept"

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined
    const url = request !== undefined ? request.url : input instanceof URL ? input.href : String(input)
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase()
    if (!url.startsWith(SYNTHETIC_GATEWAY_URL)) {
      const embeddedSdk = isEmbeddedSdkFetch(url)
      otherRequests.push({ url, method, embeddedSdk })
      if (embeddedSdk) {
        return new Response(JSON.stringify({ error: "embedded SDK model catalogue and probes are disabled" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        })
      }
      throw new Error(`the synthetic host blocked non-gateway fetch ${method} ${url}`)
    }
    const headerBag = new Headers(init?.headers ?? (request !== undefined ? request.headers : undefined))
    const headers: Record<string, string> = {}
    for (const [key, value] of headerBag.entries()) headers[key.toLowerCase()] = value
    let body = ""
    if (init?.body !== undefined && init?.body !== null) body = bodyText(init.body)
    else if (request !== undefined && method !== "GET" && method !== "HEAD") body = await request.clone().text()
    let json: unknown
    try {
      json = body.trim() === "" ? undefined : (JSON.parse(body) as unknown)
    } catch {
      json = undefined
    }
    const account = accountFor(headers)
    const path = (() => {
      try {
        return new URL(url).pathname
      } catch {
        return url
      }
    })()
    const record: SyntheticHostRequestRecord = {
      url,
      method,
      path,
      headers,
      ...(account === undefined ? {} : { account }),
      body,
      json,
      ...(plain(json) && typeof json["model"] === "string" ? { model: json["model"] } : {}),
      ...(currentMethod === undefined ? {} : { contractMethod: currentMethod }),
      fetchMode: currentFetchMode,
      ok: false,
    }
    requests.push(record)
    const syntheticRequest = {
      url,
      method,
      headers,
      body,
      json,
      ...(account === undefined ? {} : { account }),
    }
    const context = {
      state,
      ...(currentMethod === undefined ? {} : { method: currentMethod }),
      ...(account === undefined ? {} : { account }),
      credentials: { ...SYNTHETIC_CREDENTIALS },
      recordEffect(effect: { readonly operation: string; readonly account?: string; readonly target: string; readonly detail?: Readonly<Record<string, unknown>> }) {
        effects.push({
          operation: effect.operation,
          ...(effect.account === undefined ? {} : { account: effect.account }),
          target: effect.target,
          ...(effect.detail === undefined ? {} : { detail: clone(effect.detail) }),
          ...(currentMethod === undefined ? {} : { contractMethod: currentMethod }),
        })
      },
    }
    let answer: Awaited<ReturnType<typeof syntheticFixtureFetch>>
    try {
      answer = await syntheticFixtureFetch(syntheticRequest, context)
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error)
      throw error
    }
    record.status = answer.status ?? 200
    if ((answer.status ?? 200) >= 400) {
      record.ok = false
      const bodyRecord = plain(answer.body) ? answer.body : {}
      record.error = typeof bodyRecord["error"] === "string" ? bodyRecord["error"] : `status ${answer.status ?? 200}`
      const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)
      return new Response(text, { status: answer.status ?? 200, headers: { "content-type": "application/json", ...(answer.headers ?? {}) } })
    }
    if (currentFetchMode === "drop-after-effect") {
      record.dropped = true
      record.ok = false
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
  })
  const anyHost = host as unknown as SdkHost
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
    const plugins = (await anyHost.plugin.list({ location: { directory: job.project } })).data ?? []
    const plugin = plugins.find((item) => item.id === "inference") ?? null
    if (plugin === null) throw new Error("the inference plugin did not register in the synthetic SDK host")
    const contextMessages = await anyHost.sessions.context({ sessionID: activation.id })
    const messageTypes = contextMessages.map((message) => String(message.type))
    const assistantMessages = messageTypes.filter((type) => type === "assistant").length
    if (assistantMessages !== 0) throw new Error("a model turn started during model-free activation")

    for (const alias of job.connect ?? []) await connectKey(anyHost, job.project, alias)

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
    const status = await callRpc(defaultSession, "status", {})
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
      currentMethod = step.method
      currentFetchMode = step.fetchMode ?? "accept"
      const outcome = await callWithAsks(anyHost, sessionID, step.ask, () => callRpc(sessionID, step.method, input))
      currentFetchMode = "accept"
      currentMethod = undefined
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
        })
      } else {
        const failed = failureOf(outcome.error)
        results.push({
          index,
          method: step.method,
          ok: false,
          code: failed.code,
          ...(failed.message === undefined ? {} : { message: failed.message }),
          ...(failed.next === undefined ? {} : { next: failed.next }),
          asks: outcome.asks,
          stateBefore,
          stateAfter,
          requests: requests.slice(requestsBefore),
          effects: effects.slice(effectsBefore),
        })
      }
    }

    return {
      hostVersion,
      plugin: plugin === null ? null : { id: plugin.id, source: plugin.source, features: plugin.features, state: plugin.state },
      pluginEntry: typeof (host as unknown as { entry?: unknown }).entry === "string" ? String((host as unknown as { entry: string }).entry) : null,
      activation: { messageTypes, assistantMessages },
      status,
      steps: results,
      stateInitial,
      stateFinal: clone(state),
      requests: clone(requests),
      effects: clone(effects),
      otherRequests: clone(otherRequests),
    }
  } finally {
    await anyHost.close().catch(() => undefined)
    globalThis.fetch = originalFetch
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
