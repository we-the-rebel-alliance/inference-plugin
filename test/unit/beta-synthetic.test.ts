/**
 * The v2 beta acceptance path over an isolated synthetic Models service double.
 *
 * A loopback HTTP server counts every request and answers only the two reviewed Models paths with invented bodies.
 * The real handlers, register, grant verifier, transport, operation pipeline, budget and journal are used end to end;
 * no real inference, model, credential, provider or stock host binary is reached. The assertions separate the free
 * local reads and previews from the metered commits, disclose the provider transfer, prove confirmed spend, denial,
 * duplicate protection, budget refusal, uncertain outcomes and provenance.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type IncomingHttpHeaders, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { act, type ActHost } from "@we-the-rebel-alliance/plugin-contract/act"
import type { ActGrant, PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { createHostExecution, openExecutionJournal } from "@we-the-rebel-alliance/plugin-contract/execution"
import { createHostRegistration, register, type MethodCall, type RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"
import { parseUnknownUnitCost } from "@we-the-rebel-alliance/plugin-contract/execution"
import { loadConfig } from "../../src/domain/config.js"
import { files as hostFiles } from "../../src/files.js"
import { createHandlers } from "../../src/handlers/index.js"
import type { HandlerDeps } from "../../src/handlers/deps.js"
import { MODELS_CAPABILITIES, type CapabilityFixture } from "../../src/provider/capabilities.js"
import { decisionsAdapter } from "../../src/provider/decisions.js"
import { extractionsAdapter } from "../../src/provider/extractions.js"
import { createTransport } from "../../src/provider/http.js"
import { createJournalStore } from "../../src/journal-store.js"
import { Journal } from "../../src/runtime/journal.js"
import type { OperationRuntime } from "../../src/runtime/operation.js"
import { FIXTURE_NOW } from "../support/fixture.js"
import { manifestOf, packageOf } from "../support/manifest.js"
import { tempRoot } from "../support/temp.js"
import { verifiedFixture } from "../support/verified.js"

const manifest = manifestOf()
const { version } = packageOf()
const NOW = 1_800_000_000
const CONSUMER = "consumer:beta"
const SOURCE = "Invoice AB-72. Total EUR 120.00."
const FIELDS = { total: { type: "number", decimals: 2 } } as const
const QUESTIONS = { paid: { type: "noul", prompt: "Is the invoice paid in full?" } } as const
const KEY = "synthetic-beta-key"
const CONNECTION = { type: "credential", id: "cred_work", label: "Work", method: "key" } as const

/** The paid-path tests use a synthetic verified fixture with exact per-request upper bounds; the built-in one is unverified. */
const BETA_CAPABILITIES: CapabilityFixture = verifiedFixture(
  MODELS_CAPABILITIES.routes.map((route) =>
    route.enabled
      ? {
          ...route,
          pricing: { revision: route.pricing!.revision, source: "M3", currency: "USD", perRequest: route.model === "deepseek-v4.1-flash" ? "0.05" : "0.02", upperBound: true },
        }
      : route,
  ),
)

interface Seen {
  readonly path: string
  readonly headers: IncomingHttpHeaders
  readonly body: string
}

interface Double {
  readonly origin: string
  readonly seen: Seen[]
  reply: (path: string, body: unknown) => { status: number; headers?: Record<string, string>; body: string } | undefined
  close(): void
}

async function startDouble(): Promise<Double> {
  const seen: Seen[] = []
  const holder: { reply: Double["reply"] } = { reply: () => undefined }
  const server: Server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")))
    request.on("end", () => {
      const path = request.url ?? ""
      seen.push({ path, headers: request.headers, body })
      const answer = holder.reply(path, body)
      if (answer === undefined) {
        response.writeHead(400, { "content-type": "application/json" })
        response.end('{"error":"unexpected synthetic request"}')
        return
      }
      response.writeHead(answer.status, { "content-type": "application/json", "x-request-id": "req_synthetic_beta", ...(answer.headers ?? {}) })
      response.end(answer.body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    get reply() {
      return holder.reply
    },
    set reply(next) {
      holder.reply = next
    },
    close: () => {
      server.close()
    },
  }
}

/** A synthetic chat answer whose span truly quotes the supplied text. */
function chatAnswer(text: string): string {
  const start = [...text.slice(0, text.indexOf("120.00"))].length
  const end = start + [..."120.00"].length
  return JSON.stringify({
    id: "chatcmpl-beta-synthetic",
    object: "chat.completion",
    created: 1794000000,
    model: "deepseek-v4.1-flash",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: JSON.stringify({ fields: { total: { value: 120, exact: "120.00", confidence: 0.88, nullProbability: 0.01, span: [start, end] } } }),
        },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000012 },
  })
}

function systemOneAnswer(): string {
  return JSON.stringify({
    id: "sys1-beta-synthetic",
    model: "jev-1.14",
    api_version: "systemone/v1",
    answers: { paid: { type: "noul", noul: 0.12 } },
    usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
  })
}

/** The fake OpenCode integration: one active key connection per alias and a synthetic key resolved only at dispatch. */
const integration = (active = true) =>
  ({
    connection: {
      active: async (id: string) => (active && (id === "inference-work" || id === "inference" || id === "inference-personal") ? CONNECTION : undefined),
      resolve: async () => ({ type: "key", key: KEY }),
      status: async () => undefined,
    },
  }) as never

interface TestAgent {
  readonly id: string
  permissions: PermissionRule[]
}

function fakeContext(options: Record<string, unknown>, gate: { declineCommits?: boolean } = {}) {
  const agents: TestAgent[] = [{ id: "build", permissions: [{ action: "*", resource: "*", effect: "allow" }] }]
  const sessions = new Map<string, { agent: string; permissions: readonly PermissionRule[] }>()
  const asks: { action: string; resources: readonly string[]; metadata?: unknown; save?: unknown }[] = []
  let nextSession = 0
  let handlers: Readonly<Record<string, (input: unknown, context: { signal: AbortSignal; error(type: "failed", message: string, data: { code: string; next: string }): unknown }) => Promise<unknown>>> | undefined
  const context = {
    options,
    app: { version: "2.6.7" },
    agent: {
      async list() {
        return { data: agents }
      },
      async get(input: { agentID: string }) {
        return { data: { permissions: agents.find((agent) => agent.id === input.agentID)?.permissions ?? [] } }
      },
      async transform(callback: (editor: { list(): readonly TestAgent[]; update(id: string, update: (agent: { permissions: PermissionRule[] }) => void): void }) => void) {
        callback({
          list: () => agents,
          update(id, update) {
            const agent = agents.find((held) => held.id === id)
            if (agent !== undefined) update(agent)
          },
        })
        return { dispose: async () => {} }
      },
    },
    tool: {
      async transform(callback: (editor: { namespace(namespace: { name: string; description: string }): void; add(tool: unknown): void; list(): readonly unknown[] }) => void) {
        callback({ namespace: () => {}, add: () => {}, list: () => [] })
        return { dispose: async () => {} }
      },
    },
    session: {
      async get(input: { sessionID: string }) {
        const session = sessions.get(input.sessionID)
        if (session === undefined) throw new Error(`no session ${input.sessionID}`)
        return session
      },
    },
    permission: {
      async hook() {
        return { dispose: async () => {} }
      },
      async assert(input: { action: string; resources: readonly string[]; metadata?: unknown; save?: unknown }) {
        asks.push({ action: input.action, resources: input.resources, ...(input.metadata === undefined ? {} : { metadata: input.metadata }), ...(input.save === undefined ? {} : { save: input.save }) })
        if (gate.declineCommits === true && input.action.startsWith("inference.commit_")) {
          throw Object.assign(new Error("The person declined the change"), { _tag: "Permission.DeclinedError" })
        }
      },
      async list() {
        return []
      },
      async reply() {},
    },
    rpc: {
      async register(_definition: unknown, registered: typeof handlers) {
        handlers = registered
        return { events: { emit: async () => {} }, dispose: async () => {} }
      },
    },
  } as unknown as RegisterContext
  const call = async (method: string, input: unknown): Promise<unknown> => {
    const handler = handlers?.[method]
    if (handler === undefined) throw new Error(`no RPC method ${method}`)
    const result = await handler(input, { signal: new AbortController().signal, error: (_type, message, data) => Object.assign(new Error(message), { data }) })
    if (result instanceof Error) throw result
    return result
  }
  const openSession = (rules: readonly PermissionRule[]) => {
    const sessionID = `beta_${++nextSession}`
    sessions.set(sessionID, { agent: "build", permissions: rules })
    return { sessionID, close: async () => void sessions.delete(sessionID) }
  }
  const host: ActHost = {
    openSession: ({ rules }) => Promise.resolve(openSession(rules)),
    async status() {
      const session = openSession([{ action: "*", resource: "*", effect: "allow" }])
      try {
        return await call("status", { sessionID: session.sessionID, input: {} })
      } finally {
        await session.close()
      }
    },
    async call({ method, sessionID, input, grant, consumer }) {
      return call(method, { sessionID, input, ...(grant === undefined ? {} : { grant }), ...(consumer === undefined ? {} : { consumer }) })
    },
  }
  const callRpc = async (method: string, input: unknown) => {
    const session = openSession([])
    try {
      return await call(method, { sessionID: session.sessionID, input })
    } finally {
      await session.close()
    }
  }
  return { context, host, asks, callRpc }
}

function runtimeFor(double: Double, project: string, options: Record<string, unknown> = {}, fixture: CapabilityFixture = BETA_CAPABILITIES, authority: "host" | "plugin-local" = "host") {
  const root = tempRoot("beta-synthetic")
  mkdirSync(project, { recursive: true })
  const config = loadConfig({ accounts: { work: {}, personal: {} }, ...options })
  const journal = new Journal(createJournalStore(join(root, "state", "journal"), { lockWaitMs: 200 }), `models:${"0".repeat(16)}`)
  const transport = createTransport({ integration: integration(), manifest, gatewayUrl: double.origin, options })
  const operation: OperationRuntime = {
    config,
    fixture,
    project: { id: "prj_beta", directory: project, worktree: project },
    files: hostFiles,
    authorize: async () => undefined,
    transport,
    journal: () => journal,
    adapters: { extract: extractionsAdapter, decide: decisionsAdapter },
    now: () => FIXTURE_NOW,
    authority,
  }
  return { operation, journal, root, config }
}

function depsFor(operation: OperationRuntime, overrides: Partial<HandlerDeps> = {}): HandlerDeps {
  return {
    manifest,
    version,
    hostVersion: "2.6.7",
    config: operation.config,
    fixture: operation.fixture,
    profiles: [
      { alias: "work", profile: {} },
      { alias: "personal", profile: {} },
    ],
    accountProblems: [],
    integration: integration(),
    operation,
    now: () => FIXTURE_NOW,
    spendAuthority: "host",
    ...overrides,
  }
}

const directCall = (account = "work", plan?: unknown) =>
  ({
    account,
    sessionID: "ses_beta",
    agent: "build",
    messageID: "msg_beta",
    id: `call_beta_${Math.random().toString(36).slice(2)}`,
    signal: new AbortController().signal,
    bus: { name: "inference", emit: async () => ({ ok: true }) },
    unguardedAgents: async () => ({ ok: true, agents: [] }),
    ...(plan === undefined ? {} : { plan }),
  }) as unknown as MethodCall

let double: Double
let root: string
let operation: OperationRuntime
let journal: Journal

beforeAll(async () => {
  double = await startDouble()
  root = tempRoot("beta-gateway")
  const project = join(root, "project")
  mkdirSync(project, { recursive: true })
  const runtime = runtimeFor(double, project)
  operation = runtime.operation
  journal = runtime.journal
})

afterAll(async () => {
  double?.close()
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
})

const resetDouble = (reply: Double["reply"]) => {
  double.seen.length = 0
  double.reply = reply
}

describe("free local reads and previews against the synthetic service double", () => {
  test("status, accounts_list, capabilities, plan, plan_extract and plan_decide send nothing and spend nothing", async () => {
    resetDouble(() => undefined)
    const handlers = createHandlers(depsFor(operation))
    const listed = await handlers.accounts_list!.run({}, directCall())
    expect((listed as { trust: string }).trust).toBe("untrusted")
    expect((await handlers.status!.run({}, directCall()) as { state: string }).state).toBe("ready")
    expect((await handlers.capabilities!.run({}, directCall()) as { operations: unknown[] }).operations).toHaveLength(3)
    expect((await handlers.plan!.run({ task: "extract", input: { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS } }, directCall()) as { route: { status: string } }).route.status).toBe("eligible")
    expect((await handlers.plan!.run({ task: "decide", input: { profile: "decide-text", source: { kind: "text", text: SOURCE }, questions: QUESTIONS } }, directCall()) as { route: { status: string } }).route.status).toBe("eligible")
    const extractPreview = (await handlers.plan_extract!.run({ profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }, directCall())) as { changes: string[]; cost: { kind: string }; output: { state: string; provider: string; model: string; apiRoute: string; origin: string; host: string; execution: { available: boolean } } }
    const decidePreview = (await handlers.plan_decide!.run({ profile: "decide-text", source: { kind: "text", text: SOURCE }, questions: QUESTIONS }, directCall())) as { changes: string[]; cost: { kind: string }; output: { state: string; provider: string; model: string; apiRoute: string; origin: string; host: string; execution: { available: boolean } } }
    for (const preview of [extractPreview, decidePreview]) {
      expect(preview.output.state).toBe("planned")
      expect(preview.output.origin).toBe("http://127.0.0.1:8080")
      expect(preview.output.host).toBe("127.0.0.1")
      expect(preview.output.provider).toBe("models")
      expect(preview.changes.join(" ")).toContain("off this machine")
      expect(preview.changes.join(" ")).toContain("configured gateway host 127.0.0.1 (http://127.0.0.1:8080)")
      expect(preview.changes.join(" ")).toContain("models")
      expect(preview.changes.join(" ")).toContain("charge")
      expect(preview.cost.kind).toBe("bound")
      expect(preview.output.execution.available).toBe(true)
    }
    expect(extractPreview.changes.join(" ")).toContain("deepseek-v4.1-flash")
    expect(extractPreview.changes.join(" ")).toContain("POST /v1/chat/completions")
    expect(decidePreview.changes.join(" ")).toContain("jev-1.14")
    expect(decidePreview.changes.join(" ")).toContain("POST /v1/systemone")
    expect(double.seen).toEqual([])
    expect(await journal.list()).toEqual([])
  })

  test("the built-in unverified, estimate-only fixture still plans for free and refuses every commit before a provider call", async () => {
    resetDouble(() => undefined)
    const handlers = createHandlers(depsFor(operation, { fixture: MODELS_CAPABILITIES }))
    const planned = (await handlers.plan!.run({ task: "extract", input: { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS } }, directCall())) as {
      route: { status: string; selected: { exclusions: string[] } }
      quote: { kind: string; freshness: { stale: boolean } }
      execution: { available: boolean; reasons: string[] }
    }
    expect(planned.route.status).toBe("ineligible")
    expect(planned.route.selected.exclusions).toContain("PRICE_UNKNOWN")
    expect(planned.quote.kind).toBe("estimate")
    expect(planned.quote.freshness.stale).toBe(false)
    expect(planned.execution.available).toBe(false)
    expect(planned.execution.reasons.join(" ")).toContain("not verified against the provider")
    const preview = (await handlers.plan_extract!.run({ profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }, directCall())) as {
      changes: string[]
      cost: { kind: string }
      output: { execution: { available: boolean }; quote: { kind: string } }
    }
    expect(preview.output.execution.available).toBe(false)
    expect(preview.output.quote.kind).toBe("estimate")
    expect(preview.cost.kind).toBe("estimate")
    expect(preview.changes.join(" ")).toContain("refused now")
    expect(double.seen).toEqual([])
    expect(await journal.list()).toEqual([])
  })
})

describe("confirmed metered spend through the synthetic gateway", () => {
  async function installed(options: Record<string, unknown>, gate: { declineCommits?: boolean } = {}) {
    const { context, host, asks, callRpc } = fakeContext({ accounts: { work: {}, personal: {} }, ...options }, gate)
    const { publicKey, privateKey } = generateKeyPairSync("ed25519")
    const spent = new Set<string>()
    let seq = 0
    const executionPath = join(root, `execution-${seq++}.sqlite`)
    const executionJournal = openExecutionJournal({ path: executionPath })
    const execution = createHostExecution({
      journal: executionJournal,
      authorize(request) {
        return {
          operationId: `op:inference-beta:${request.method}:${request.planId ?? request.account}`,
          package: request.package,
          principal: { actor: { kind: "agent", id: "build" }, onBehalfOf: { kind: "person", id: "acct_beta_synthetic" } },
          credential: `credential:${request.account}`,
          policyVersion: "policy:beta-synthetic:1",
          authority: { grantRev: 1, scope: "synthetic" },
          authorityExpiresAt: 4102444800000,
          maxCostUsdMicros: 10_000_000,
          targets: { package: request.package, plugin: request.plugin, account: request.account, resource: request.action ?? "plugin" },
        }
      },
      measure(request) {
        return {
          ...request,
          phase: "result" as const,
          complete: true as const,
          calls: [{ id: "call_beta_1", complete: true as const, usage: { usd_micros: 100 } }],
          usage: { usd_micros: 100 },
        }
      },
      measurementAvailable() {
        return true
      },
    })
    const hostRegistration = createHostRegistration({
      execution,
      authenticateInvocation(request) {
        return { sessionID: request.claimedSessionID, agent: "build", consumer: request.claimedConsumer ?? CONSUMER, messageID: "msg_beta_rpc" }
      },
    })
    const registration = await hostRegistration.register(context, manifest, createHandlers(depsFor(operation)), {
      grant: {
        keys: { keys: { host_beta: publicKey } },
        audience: "@we-the-rebel-alliance/inference-plugin",
        now: () => NOW,
        store: {
          async consume(claims) {
            if (spent.has(claims.jti)) return false
            spent.add(claims.jti)
            return true
          },
        },
      },
    })
    const close = async () => {
      await registration.dispose()
      executionJournal.close()
      rmSync(executionPath, { force: true })
    }
    const installedPackage = { package: "@we-the-rebel-alliance/inference-plugin", version, directory: root, manifest, hash: manifestHash(manifest) }
    const sign = (action: string, planId: string, account: string, jti = `grant_beta_${++seq}`) => {
      const declared = manifest.actions.find((entry) => entry.id === action)!
      return signGrant({
        key: privateKey,
        kid: "host_beta",
        audience: installedPackage.package,
        consumer: CONSUMER,
        capability: `inference.${declared.commit}`,
        account,
        act: action,
        manifest: installedPackage.hash,
        input: { planId },
        iat: NOW,
        exp: NOW + 60,
        jti,
        cfm: true,
      })
    }
    const grant = (account: string, action: string): ActGrant => ({ consumer: CONSUMER, action, account, manifestHash: installedPackage.hash })
    return { host, asks, callRpc, close, installedPackage, sign, grant }
  }

  test("an extraction preview is free, the confirmed commit sends once, keeps typed evidence and provenance, and a replay never charges twice", async () => {
    resetDouble((path) => {
      if (path === "/v1/chat/completions") return { status: 200, body: chatAnswer(SOURCE) }
      return undefined
    })
    const host = await installed({ access: "all" })
    try {
      const input = { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }
      const preview = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "preview", input })
      expect(preview.ok).toBe(true)
      if (!preview.ok || preview.phase !== "preview") return
      expect(double.seen).toEqual([])
      expect((preview.preview.changes ?? []).join(" ")).toContain("off this machine")
      expect(preview.preview.cost).toEqual({ usd_micros: 50000, currency: "USD", kind: "bound" })
      const planId = preview.preview.planId
      const token = host.sign("inference.extract", planId, "work")
      const committed = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "commit", planId, grantToken: token })
      expect(committed.ok).toBe(true)
      if (!committed.ok || committed.phase !== "commit") return
      expect(double.seen).toHaveLength(1)
      const posted = double.seen[0]!
      expect(posted.path).toBe("/v1/chat/completions")
      expect(posted.headers.authorization).toBe(`Bearer ${KEY}`)
      expect(posted.body).toContain("Invoice AB-72")
      const result = committed.result.output as {
        schemaVersion: number
        operationId: string
        data: { fields: { total: { value: number; exact: string; confidence: number; evidence: unknown[] } } }
        route: Record<string, unknown>
        usage: Record<string, unknown>
        trace: Record<string, unknown>
        trust: string
      }
      expect(result.schemaVersion).toBe(1)
      expect(result.trust).toBe("untrusted")
      expect(result.operationId).toMatch(/^op_[0-9a-f-]{36}$/)
      expect(result.data.fields.total).toMatchObject({ value: 120, exact: "120.00", confidence: 0.88 })
      expect(result.data.fields.total.evidence).toHaveLength(1)
      expect(result.route).toEqual({ provider: "models", model: "deepseek-v4.1-flash", apiRoute: "POST /v1/chat/completions", endpointProfile: "models-chat-json-schema", capabilityRevision: "models-2026-12-18.1" })
      expect(result.usage).toMatchObject({ charges: [{ party: "platform", currency: "USD", amount: "0.000012", basis: "reported" }], costStatus: "known" })
      expect(result.trace).toMatchObject({ providerRequestId: "chatcmpl-beta-synthetic", attempts: 1, cacheHit: false })
      const records = await journal.list()
      expect(records.at(-1)).toMatchObject({ id: result.operationId, state: "completed", providerRequestId: "chatcmpl-beta-synthetic" })
      expect(JSON.stringify(records.at(-1))).not.toContain("Invoice AB-72")

      // A fresh grant on the completed planId returns the cached result with no second provider call.
      const replayed = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "commit", planId, grantToken: host.sign("inference.extract", planId, "work") })
      expect(replayed.ok).toBe(true)
      expect(double.seen).toHaveLength(1)
      // The already-spent grant token is refused before dispatch.
      const spent = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "commit", planId, grantToken: token })
      expect(spent.ok).toBe(false)
      if (!spent.ok) expect(spent.failure.code).toBe("GRANT_INVALID")
      expect(double.seen).toHaveLength(1)
    } finally {
      await host.close()
    }
  })

  test("a decision preview is free and its confirmed commit keeps exact probabilities and provenance", async () => {
    resetDouble((path) => {
      if (path === "/v1/systemone") return { status: 200, body: systemOneAnswer() }
      return undefined
    })
    const host = await installed({ access: "all" })
    try {
      const input = { profile: "decide-text", source: { kind: "text", text: SOURCE }, questions: QUESTIONS }
      const preview = await act(host.host, { installed: host.installedPackage, action: "inference.decide", grant: host.grant("work", "inference.decide"), consumer: CONSUMER, phase: "preview", input })
      expect(preview.ok).toBe(true)
      if (!preview.ok || preview.phase !== "preview") return
      expect(double.seen).toEqual([])
      const committed = await act(host.host, { installed: host.installedPackage, action: "inference.decide", grant: host.grant("work", "inference.decide"), consumer: CONSUMER, phase: "commit", planId: preview.preview.planId, grantToken: host.sign("inference.decide", preview.preview.planId, "work") })
      expect(committed.ok).toBe(true)
      if (!committed.ok || committed.phase !== "commit") return
      expect(double.seen).toHaveLength(1)
      expect(double.seen[0]!.path).toBe("/v1/systemone")
      const result = committed.result.output as {
        data: { answers: { paid: { probability: string; acceptance: unknown } } }
        route: Record<string, unknown>
        usage: Record<string, unknown>
        trace: Record<string, unknown>
      }
      expect(result.data.answers.paid).toMatchObject({ type: "noul", probability: "0.12", acceptance: { disposition: "review", reasons: ["CALIBRATION_UNAVAILABLE"] } })
      expect(result.route).toEqual({ provider: "models", model: "jev-1.14", apiRoute: "POST /v1/systemone", endpointProfile: "models-systemone", capabilityRevision: "models-2026-12-18.1" })
      expect(result.usage).toMatchObject({ charges: [{ party: "platform", currency: "USD", amount: "0.000004", basis: "reported" }], costStatus: "known" })
      expect(result.trace).toMatchObject({ providerRequestId: "sys1-beta-synthetic", attempts: 1 })
    } finally {
      await host.close()
    }
  })

  test("every metered commit follows allow-by-default access: allowed under all, asked under ask-changes, then spends once with no grant token", async () => {
    for (const access of ["all", "ask-changes"] as const) {
      resetDouble((path) => {
        if (path === "/v1/chat/completions") return { status: 200, body: chatAnswer(SOURCE) }
        return undefined
      })
      const host = await installed({ access })
      try {
        const input = { account: "work", profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }
        const preview = (await host.callRpc("plan_extract", input)) as { planId: string; changes: string[] }
        expect(double.seen).toEqual([])
        expect(host.asks.map((ask) => ask.action)).not.toContain("inference.commit_extract")
        expect(preview.changes.join(" ")).toContain("off this machine")
        expect(preview.changes.join(" ")).toContain("configured gateway host 127.0.0.1 (http://127.0.0.1:8080)")
        const committed = (await host.callRpc("commit_extract", { planId: preview.planId })) as { output: { operationId: string }; trust: string }
        expect(committed.trust).toBe("untrusted")
        expect(committed.output.operationId).toMatch(/^op_/)
        const commitAsk = host.asks.find((ask) => ask.action === "inference.commit_extract")
        expect(commitAsk).toBeDefined()
        if (access === "all") expect(commitAsk!.metadata).not.toMatchObject({ required: true })
        else expect(commitAsk!.metadata).toMatchObject({ required: true })
        expect(double.seen).toHaveLength(1)
        const replay = (await host.callRpc("commit_extract", { planId: preview.planId })) as { output: { operationId: string } }
        expect(replay.output.operationId).toBe(committed.output.operationId)
        expect(double.seen).toHaveLength(1)
      } finally {
        await host.close()
      }
    }
  })

  test("preview and commit use the same exact upper-bound accounting, and a changed price bound refuses before any provider call", async () => {
    resetDouble((path) => {
      if (path === "/v1/chat/completions") return { status: 200, body: chatAnswer(SOURCE) }
      return undefined
    })
    const fixture = verifiedFixture(
      MODELS_CAPABILITIES.routes.map((route) =>
        route.enabled && route.model === "deepseek-v4.1-flash"
          ? { ...route, pricing: { revision: route.pricing!.revision, source: "M3", currency: "USD", perRequest: "0.05", upperBound: true } }
          : route,
      ),
    )
    const runtime = runtimeFor(double, tempRoot("beta-accounting"), { spend: { requestUsd: null } }, fixture)
    const handlers = createHandlers(depsFor(runtime.operation))
    const preview = (await handlers.plan_extract!.run({ profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }, directCall("work"))) as Record<string, unknown> & { output: { quote: { kind: string; amount?: string; priceRevision?: string } }; request: Record<string, unknown>; changes: string[]; cost: unknown; method: string; trust: string }
    expect(preview.output.quote).toMatchObject({ kind: "upper_bound", amount: "0.05", priceRevision: "models-catalog-2026-12-16" })
    expect(preview.cost).toEqual({ usd_micros: 50000, currency: "USD", kind: "bound" })
    const committed = (await handlers.commit_extract!.run({ planId: "plan_accounting" }, directCall("work", { ...preview, planId: "plan_accounting" }))) as { output: { schemaVersion: number } }
    expect(committed.output.schemaVersion).toBe(1)
    expect(double.seen).toHaveLength(1)
    // With the per-request scope unset, the exact upper bound reserves only itself; the session admission check still runs.
    const record = (await runtime.journal.list()).at(-1)
    expect(record?.reservation).toMatchObject({ amount: "0.05", basis: "upper_bound" })
    expect(record?.sourceRefs).toEqual([{ sha256: expect.any(String) }])
    // A price change after the preview requires a new review: no second provider call.
    const next = (await handlers.plan_extract!.run({ profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }, directCall("work"))) as Record<string, unknown> & { output: { quote: { amount?: string } } }
    const mutable = fixture.routes.find((route) => route.model === "deepseek-v4.1-flash")!
    mutable.pricing = { ...mutable.pricing!, revision: "models-catalog-2026-12-17", perRequest: "0.06" }
    const refused = await handlers.commit_extract!.run({ planId: "plan_changed" }, directCall("work", { ...next, planId: "plan_changed" })).then(
      () => "no refusal",
      (error: Error) => error.message,
    )
    expect(refused).toMatch(/^PLAN_INVALID: .*price cannot authorise this commit/)
    expect(double.seen).toHaveLength(1)
  })

  test("a lower price bound after the preview still requires a new preview and sends nothing", async () => {
    resetDouble((path) => {
      if (path === "/v1/chat/completions") return { status: 200, body: chatAnswer(SOURCE) }
      return undefined
    })
    const fixture = verifiedFixture(
      MODELS_CAPABILITIES.routes.map((route) =>
        route.enabled && route.model === "deepseek-v4.1-flash"
          ? { ...route, pricing: { revision: route.pricing!.revision, source: "M3", currency: "USD", perRequest: "0.05", upperBound: true } }
          : route,
      ),
    )
    const runtime = runtimeFor(double, tempRoot("beta-lower-bound"), {}, fixture)
    const handlers = createHandlers(depsFor(runtime.operation))
    const preview = (await handlers.plan_extract!.run({ profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }, directCall("work"))) as Record<string, unknown> & { output: { quote: { amount?: string } } }
    expect(preview.output.quote.amount).toBe("0.05")
    const mutable = fixture.routes.find((route) => route.model === "deepseek-v4.1-flash")!
    mutable.pricing = { ...mutable.pricing!, perRequest: "0.04" }
    const refused = await handlers.commit_extract!.run({ planId: "plan_lower" }, directCall("work", { ...preview, planId: "plan_lower" })).then(
      () => "no refusal",
      (error: Error) => error.message,
    )
    expect(refused).toMatch(/^PLAN_INVALID: .*differs from the approved bound/)
    expect(double.seen).toEqual([])
  })

  test("the preview discloses the verified egress host and a plan cannot commit to another destination", async () => {
    resetDouble(() => ({ status: 200, body: chatAnswer(SOURCE) }))
    const project = tempRoot("beta-destination")
    const runtime = runtimeFor(double, project, { accounts: { work: { gatewayUrl: "https://models.example.com" } } })
    const handlers = createHandlers(depsFor(runtime.operation))
    const preview = (await handlers.plan_extract!.run({ profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }, directCall("work"))) as Record<string, unknown> & { changes: string[]; output: { origin: string; host: string } }
    expect(preview.output.origin).toBe("https://models.example.com")
    expect(preview.output.host).toBe("models.example.com")
    expect(preview.changes.join(" ")).toContain("configured gateway host models.example.com (https://models.example.com)")
    expect(preview.changes.join(" ")).toContain("off this machine")
    expect(double.seen).toEqual([])
    // Moving the account's destination after preview invalidates the plan before any provider call.
    const mutable = runtime.operation.config.accountGatewayUrls as Record<string, string>
    mutable["work"] = "http://127.0.0.1:8080"
    const refusal = await handlers.commit_extract!.run({ planId: "plan_destination" }, directCall("work", { ...preview, planId: "plan_destination" })).then(
      () => "no refusal",
      (error: Error) => error.message,
    )
    expect(refusal).toMatch(/^PLAN_INVALID: /)
    expect(double.seen).toEqual([])
  })

  test("read-only refuses the commit even with a valid grant, and a declined confirmation is final: no provider call", async () => {
    resetDouble(() => ({ status: 200, body: chatAnswer(SOURCE) }))
    const input = { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }
    const cases: readonly [{ readonly access: string }, { readonly declineCommits?: boolean }][] = [
      [{ access: "read-only" }, {}],
      [{ access: "ask-changes" }, { declineCommits: true }],
    ]
    for (const [options, gate] of cases) {
      const before = (await journal.list()).length
      const host = await installed(options, gate)
      try {
        const preview = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "preview", input })
        expect(preview.ok).toBe(true)
        if (!preview.ok || preview.phase !== "preview") continue
        expect(double.seen).toEqual([])
        const planId = preview.preview.planId
        const committed = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "commit", planId, grantToken: host.sign("inference.extract", planId, "work") })
        expect(committed.ok).toBe(false)
        if (!committed.ok) expect(committed.failure.code).toBe("PERMISSION_DENIED")
        expect(double.seen).toEqual([])
        expect((await journal.list()).length).toBe(before)
      } finally {
        await host.close()
      }
    }
  })

  test("budget denial and an unconfigured route refuse before any provider call, with no silent fallback", async () => {
    resetDouble(() => ({ status: 200, body: chatAnswer(SOURCE) }))
    const host = await installed({ access: "all" })
    try {
      const input = { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS, limits: { maxEstimatedCostUsd: "0.0000001" } }
      const preview = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "preview", input })
      expect(preview.ok).toBe(true)
      if (!preview.ok || preview.phase !== "preview") return
      const committed = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "commit", planId: preview.preview.planId, grantToken: host.sign("inference.extract", preview.preview.planId, "work") })
      expect(committed.ok).toBe(false)
      if (!committed.ok) {
        expect(committed.failure.code).toBe("BUDGET_EXCEEDED")
      }
      expect(double.seen).toEqual([])
    } finally {
      await host.close()
    }
    // A disabled module is refused at the preview with the reason, and never swaps to another route.
    const off = createHandlers(depsFor(operation, { config: loadConfig({ accounts: { work: {} }, modules: { decisions: false } }) }))
    const blocked = (await off.plan_decide!.run({ profile: "decide-text", source: { kind: "text", text: SOURCE }, questions: QUESTIONS }, directCall())) as { changes: string[]; output: { execution: { available: boolean; reasons: string[] } } }
    expect(blocked.output.execution.available).toBe(false)
    expect(blocked.output.execution.reasons.length).toBeGreaterThan(0)
    expect(blocked.changes.join(" ")).toContain("The commit would be refused now:")
    expect(double.seen).toEqual([])
  })

  test("a provider error is never retried or routed elsewhere, the reservation is retained, and the outcome is uncertain", async () => {
    resetDouble(() => ({ status: 500, body: '{"error":"synthetic failure"}' }))
    const host = await installed({ access: "all" })
    try {
      const input = { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }
      const preview = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "preview", input })
      expect(preview.ok).toBe(true)
      if (!preview.ok || preview.phase !== "preview") return
      const planId = preview.preview.planId
      const committed = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "commit", planId, grantToken: host.sign("inference.extract", planId, "work") })
      expect(committed.ok).toBe(false)
      if (!committed.ok) {
        expect(committed.failure.code).toBe("UNAVAILABLE")
        expect(committed.failure.message).toContain("outcome could not be confirmed")
      }
      expect(double.seen).toHaveLength(1)
      const record = (await journal.list()).at(-1)
      expect(record).toMatchObject({ state: "failed", reservation: { status: "retained" }, costStatus: "unknown", error: { code: "PROVIDER_ERROR" } })
      // A new attempt is new spend, not an automatic retry: the plan stays spent.
      const again = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "commit", planId, grantToken: host.sign("inference.extract", planId, "work") })
      expect(again.ok).toBe(false)
      if (!again.ok) expect(again.failure.code).toBe("PLAN_USED")
      expect(double.seen).toHaveLength(1)
    } finally {
      await host.close()
    }
  })

  test("a plan made for work cannot be committed by personal, and a refused commit spends nothing", async () => {
    resetDouble(() => ({ status: 200, body: chatAnswer(SOURCE) }))
    const host = await installed({ access: "all" })
    try {
      const input = { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS }
      const preview = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("work", "inference.extract"), consumer: CONSUMER, phase: "preview", input })
      expect(preview.ok).toBe(true)
      if (!preview.ok || preview.phase !== "preview") return
      const wrong = await act(host.host, { installed: host.installedPackage, action: "inference.extract", grant: host.grant("personal", "inference.extract"), consumer: CONSUMER, phase: "commit", planId: preview.preview.planId, grantToken: host.sign("inference.extract", preview.preview.planId, "personal") })
      expect(wrong.ok).toBe(false)
      if (!wrong.ok) expect(wrong.failure.code).toBe("ACCOUNT_MISMATCH")
      expect(double.seen).toEqual([])
    } finally {
      await host.close()
    }
  })
})

describe("stock OpenCode unknown-price calls", () => {
  async function stock(options: Record<string, unknown> = {}, extra: { readonly fixture?: typeof MODELS_CAPABILITIES; readonly now?: () => Date } = {}) {
    const fixture = extra.fixture ?? MODELS_CAPABILITIES
    const runtime = runtimeFor(double, tempRoot("beta-stock"), options, fixture, "plugin-local")
    const operation = extra.now === undefined ? runtime.operation : { ...runtime.operation, now: extra.now }
    const { context, host, asks, callRpc } = fakeContext({ accounts: { work: {}, personal: {} }, ...options })
    const handlers = createHandlers(depsFor(operation, { fixture, spendAuthority: "plugin-local", ...(extra.now === undefined ? {} : { now: extra.now }) }))
    const registration = await register(context, manifest, handlers, { telemetry: { version } })
    return { runtime, host, asks, callRpc, registration }
  }

  test("the unverified fixture previews unknown tokens, commits under allow-by-default access and settles an estimate reservation", async () => {
    resetDouble((path) => (path === "/v1/chat/completions" ? { status: 200, body: chatAnswer(SOURCE) } : undefined))
    const { runtime, asks, callRpc, registration } = await stock()
    try {
      expect(MODELS_CAPABILITIES.verified).toBe(false)
      const preview = (await callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: { kind: "text", text: SOURCE },
        fields: FIELDS,
      })) as { planId: string; cost: Record<string, unknown>; output: { execution: { available: boolean }; quote: { kind: string } }; changes: string[] }
      expect(preview.output.execution.available).toBe(true)
      expect(preview.output.quote.kind).toBe("estimate")
      expect(preview.cost).toMatchObject({ kind: "unknown", unit: "tokens" })
      expect(preview.cost).not.toHaveProperty("usd_micros")
      expect(preview.cost).not.toHaveProperty("usd")
      expect(parseUnknownUnitCost(preview.cost).ok).toBe(true)
      expect(preview.changes.join(" ")).toContain("price is unknown")
      expect(double.seen).toEqual([])
      expect(asks.map((ask) => ask.action)).not.toContain("inference.commit_extract")

      const committed = (await callRpc("commit_extract", { planId: preview.planId })) as { output: { operationId: string }; trust: string }
      expect(committed.trust).toBe("untrusted")
      expect(committed.output.operationId).toMatch(/^op_[0-9a-f-]{36}$/)
      expect(double.seen).toHaveLength(1)
      const ask = asks.find((item) => item.action === "inference.commit_extract")
      expect(ask).toBeDefined()
      expect(ask!.save).toBeUndefined()
      expect(ask!.metadata).not.toMatchObject({ required: true })
      expect(ask!.metadata).toMatchObject({ input: { cost: expect.stringContaining("price unknown: unit tokens") } })
      const record = (await runtime.journal.list()).at(-1)
      expect(record).toMatchObject({ state: "completed", reservation: { basis: "estimate", status: "settled" } })
    } finally {
      await registration.dispose()
    }
  })

  test("configured spend, size and token option limits still refuse on stock OpenCode", async () => {
    resetDouble(() => ({ status: 200, body: chatAnswer(SOURCE) }))
    // A tight per-request spend cap refuses the estimated bound before anything is sent.
    const capped = await stock({ spend: { requestUsd: "0.0000001" } })
    try {
      const preview = (await capped.callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: { kind: "text", text: SOURCE },
        fields: FIELDS,
      })) as { planId: string }
      const refused = (await capped.callRpc("commit_extract", { planId: preview.planId }).catch((error: unknown) => error)) as Error
      expect(refused.message).toMatch(/^(?:BUDGET_EXCEEDED:|UNAVAILABLE: .*outcome could not be confirmed)/)
      expect(double.seen).toEqual([])
      expect(await capped.runtime.journal.list()).toEqual([])
    } finally {
      await capped.registration.dispose()
    }
    // The maxFields option still refuses a request naming more fields, before any send.
    const narrow = await stock({ limits: { maxFields: 1 } })
    try {
      const preview = (await narrow.callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: { kind: "text", text: SOURCE },
        fields: { ...FIELDS, note: { type: "text" } },
      })) as { planId: string; output: { execution: { available: boolean; reasons: string[] } } }
      expect(preview.output.execution.available).toBe(false)
      expect(preview.output.execution.reasons.join(" ")).toContain("FIELD_LIMIT")
      const refused = (await narrow.callRpc("commit_extract", { planId: preview.planId }).catch((error: unknown) => error)) as Error
      expect(refused.message).toMatch(/FIELD_LIMIT|outcome could not be confirmed/)
      expect(double.seen).toEqual([])
      expect(await narrow.runtime.journal.list()).toEqual([])
    } finally {
      await narrow.registration.dispose()
    }
  })

  test("a custom HTTPS gateway origin is accepted and its host appears in the preview", async () => {
    const project = tempRoot("beta-custom-https")
    const runtime = runtimeFor(double, project, { gatewayUrl: "https://models.mycompany.com" }, MODELS_CAPABILITIES, "plugin-local")
    const handlers = createHandlers(depsFor(runtime.operation, { fixture: MODELS_CAPABILITIES, spendAuthority: "plugin-local" }))
    const preview = (await handlers.plan_extract!.run(
      { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: FIELDS },
      directCall("work"),
    )) as { output: { origin: string; host: string }; changes: string[] }
    expect(preview.output.origin).toBe("https://models.mycompany.com")
    expect(preview.output.host).toBe("models.mycompany.com")
    expect(preview.changes.join(" ")).toContain("models.mycompany.com (https://models.mycompany.com)")
  })

  test("a file path and an artifact path appear first in the confirmation question", async () => {
    const { callRpc, asks, registration } = await stock()
    try {
      const filePreview = (await callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: { kind: "path", path: "payroll.txt" },
        fields: FIELDS,
      })) as { planId: string; changes: string[] }
      expect(filePreview.changes[0]?.startsWith("payroll.txt")).toBe(true)

      // Trigger the commit gate (it refuses before reading since payroll.txt does not exist, after the gate).
      await callRpc("commit_extract", { planId: filePreview.planId }).catch(() => undefined)
      const fileAsk = asks.find((item) => item.action === "inference.commit_extract")
      const askInput = (fileAsk?.metadata as { readonly input?: Record<string, unknown> } | undefined)?.input
      expect(String(askInput?.["changes"] ?? "")).toMatch(/^\["payroll\.txt/)

      const artifactPreview = (await callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: {
          kind: "artifact",
          artifact: {
            schemaVersion: 1,
            id: "art_1",
            ownerPluginId: "inference",
            projectId: "proj_1",
            kind: "text",
            mimeType: "text/plain",
            bytes: 42,
            sha256: "a".repeat(64),
            locator: { kind: "local", path: "docs/contract.txt" },
            createdAt: "2026-12-18T00:00:00Z",
            origin: { kind: "imported", parentIds: [] },
            trust: "untrusted",
          },
        },
        fields: FIELDS,
      })) as { changes: string[] }
      expect(artifactPreview.changes[0]?.startsWith("docs/contract.txt")).toBe(true)
    } finally {
      await registration.dispose()
    }
  })

  test("legacy spend options including three null limits are accepted on stock OpenCode", async () => {
    resetDouble((path) => (path === "/v1/chat/completions" ? { status: 200, body: chatAnswer(SOURCE) } : undefined))
    const { callRpc, registration } = await stock({
      spend: {
        requestUsd: null,
        sessionUsd: null,
        rolling24hUsd: null,
        requirePricedRoute: false,
        requireUpperBound: false,
      },
    })
    try {
      const preview = (await callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: { kind: "text", text: SOURCE },
        fields: FIELDS,
      })) as { planId: string; output: { execution: { available: boolean } } }
      expect(preview.output.execution.available).toBe(true)
      const committed = (await callRpc("commit_extract", { planId: preview.planId })) as { trust: string }
      expect(committed.trust).toBe("untrusted")
      expect(double.seen).toHaveLength(1)
    } finally {
      await registration.dispose()
    }
  })

  test("two years ahead, an old price is disclosed in the question and never refuses on stock OpenCode", async () => {
    resetDouble((path) => (path === "/v1/chat/completions" ? { status: 200, body: chatAnswer(SOURCE) } : undefined))
    const twoYearsAhead = () => new Date("2028-12-27T00:00:00Z")
    const { callRpc, asks, registration } = await stock({}, { now: twoYearsAhead })
    try {
      const preview = (await callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: { kind: "text", text: SOURCE },
        fields: FIELDS,
      })) as { planId: string; cost: { note?: string }; changes: string[]; output: { execution: { available: boolean }; quote: { freshness: { stale: boolean } } } }
      expect(preview.output.execution.available).toBe(true)
      expect(preview.output.quote.freshness.stale).toBe(true)
      expect(preview.changes.join(" ")).toMatch(/price list is old|reviewed 2026-12-18/i)
      expect(preview.cost.note).toMatch(/old/i)
      const committed = (await callRpc("commit_extract", { planId: preview.planId })) as { trust: string }
      expect(committed.trust).toBe("untrusted")
      expect(double.seen).toHaveLength(1)
      const ask = asks.find((item) => item.action === "inference.commit_extract")
      expect(ask).toBeDefined()
    } finally {
      await registration.dispose()
    }
  })

  test("a route with a missing price is disclosed and still runs on stock OpenCode", async () => {
    resetDouble((path) => (path === "/v1/chat/completions" ? { status: 200, body: chatAnswer(SOURCE) } : undefined))
    const unpricedFixture = {
      ...MODELS_CAPABILITIES,
      routes: MODELS_CAPABILITIES.routes.map((route) => (route.model === "deepseek-v4.1-flash" ? { ...route, pricing: null } : route)),
    }
    const { callRpc, registration } = await stock({}, { fixture: unpricedFixture })
    try {
      const preview = (await callRpc("plan_extract", {
        account: "work",
        profile: "extract-typed",
        source: { kind: "text", text: SOURCE },
        fields: FIELDS,
      })) as { planId: string; cost: { note?: string }; changes: string[]; output: { execution: { available: boolean }; quote: { kind: string } } }
      expect(preview.output.execution.available).toBe(true)
      expect(preview.output.quote.kind).toBe("unavailable")
      expect(preview.changes.join(" ")).toMatch(/no price estimate is available/i)
      expect(preview.cost.note).toMatch(/No price estimate is available/i)
      const committed = (await callRpc("commit_extract", { planId: preview.planId })) as { trust: string }
      expect(committed.trust).toBe("untrusted")
      expect(double.seen).toHaveLength(1)
    } finally {
      await registration.dispose()
    }
  })
})
