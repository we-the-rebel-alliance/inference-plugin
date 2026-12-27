/**
 * The two spend actions through the contract's own `act`, its `register` and a real permission gate.
 *
 * The handler suite proves what each preview and commit does. This suite proves the wiring a host depends on: the act id
 * the manifest declares is previewable, the preview answers a fresh planId and the commit method the act names, the
 * commit runs once, a second commit of the same planId is `PLAN_USED` rather than a second charge, and a grant for
 * another account cannot commit the plan. The fake context is the smallest host the register needs.
 *
 * The commit's own pipeline is driven only to its first gate (no account in this harness), which is enough: the grant,
 * the plan and the action's output are what this file is about.
 */
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { act, type ActHost } from "@we-the-rebel-alliance/plugin-contract/act"
import type { ActGrant, PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { createHostExecution, openExecutionJournal } from "@we-the-rebel-alliance/plugin-contract/execution"
import { createHostRegistration, type RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"
import { loadConfig } from "../../src/domain/config.js"
import { grantWiringFor, type GrantStorage } from "../../src/grant.js"
import { files as hostFiles } from "../../src/files.js"
import { createHandlers } from "../../src/handlers/index.js"
import type { HandlerDeps } from "../../src/handlers/deps.js"
import { createJournalStore } from "../../src/journal-store.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import { decisionsAdapter } from "../../src/provider/decisions.js"
import { extractionsAdapter } from "../../src/provider/extractions.js"
import { Journal } from "../../src/runtime/journal.js"
import type { OperationRuntime } from "../../src/runtime/operation.js"
import { manifestOf, packageOf } from "../support/manifest.js"
import { FIXTURE_NOW } from "../support/fixture.js"
import { tempRoot } from "../support/temp.js"
import { boundedRoute, verifiedFixture } from "../support/verified.js"

const NOW = 1_800_000_000
const CONSUMER = "consumer:test"
const manifest = manifestOf()
const { version } = packageOf()

function hostRegistrar(root: string) {
  const journal = openExecutionJournal({ path: join(root, "execution.sqlite") })
  const execution = createHostExecution({
    journal,
    authorize(request) {
      return {
        operationId: `op:inference-act:${request.method}:${request.planId ?? request.account}`,
        package: request.package,
        principal: { actor: { kind: "agent", id: "build" }, onBehalfOf: { kind: "person", id: "acct_act" } },
        credential: `credential:${request.account}`,
        policyVersion: "policy:act:1",
        authority: { grantRev: 1, scope: "act-test" },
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
        calls: [{ id: "call_act_1", complete: true as const, usage: { usd_micros: 100 } }],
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
      return { sessionID: request.claimedSessionID, agent: "build", consumer: request.claimedConsumer ?? CONSUMER, messageID: "msg_act_rpc" }
    },
  })
  return {
    register: hostRegistration.register,
    close() {
      journal.close()
    },
  }
}

type RpcHandler = (input: unknown, context: { readonly signal: AbortSignal; error(type: "failed", message: string, data: { readonly code: string; readonly next: string }): unknown }) => Promise<unknown>

interface TestAgent {
  readonly id: string
  permissions: PermissionRule[]
}

/** The smallest register context an act test needs: one agent, sessions, permission, tools and one RPC host. */
function fakeContext() {
  const agents: TestAgent[] = [{ id: "build", permissions: [{ action: "*", resource: "*", effect: "allow" }] }]
  const sessions = new Map<string, { agent: string; permissions: readonly PermissionRule[] }>()
  let nextSession = 0
  let handlers: Readonly<Record<string, RpcHandler>> | undefined

  const context = {
    options: { access: "all", accounts: { work: {}, personal: {} } },
    agent: {
      async list() {
        return { data: agents }
      },
      async get(input: { readonly agentID: string }) {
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
      async get(input: { readonly sessionID: string }) {
        const session = sessions.get(input.sessionID)
        if (session === undefined) throw new Error(`no session ${input.sessionID}`)
        return session
      },
    },
    permission: {
      async hook() {
        return { dispose: async () => {} }
      },
      async assert() {},
      async list() {
        return []
      },
      async reply() {},
    },
    rpc: {
      async register(_definition: unknown, registered: Readonly<Record<string, RpcHandler>>) {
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
    const sessionID = `act_${++nextSession}`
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

  return { context, host }
}

const VERIFIED = verifiedFixture(MODELS_CAPABILITIES.routes.map((route) => (route.enabled ? boundedRoute(route) : route)))

/** A runtime the way src/index.ts builds one, with no signed-in account, so a commit stops before it sends. */
function runtime(): OperationRuntime {
  const root = tempRoot("actions-act")
  const project = join(root, "project")
  mkdirSync(project, { recursive: true })
  const journal = new Journal(createJournalStore(join(root, "state", "journal"), { lockWaitMs: 200 }), `models:${"0".repeat(16)}`, () => FIXTURE_NOW)
  return {
    config: loadConfig({ accounts: { work: {}, personal: {} } }),
    fixture: VERIFIED,
    project: { id: "prj_act", directory: project, worktree: project },
    files: hostFiles,
    authorize: async () => undefined,
    transport: {
      account: async () => undefined,
      post: async () => {
        throw new Error("a commit that reached the transport without an account has already failed its own gate")
      },
    },
    journal: () => journal,
    adapters: { extract: extractionsAdapter, decide: decisionsAdapter },
    now: () => FIXTURE_NOW,
    authority: "host",
  }
}

/** The handler dependencies the actions need, over one runtime. */
function deps(operation: OperationRuntime): HandlerDeps {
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
    integration: { connection: { active: async () => undefined } } as never,
    operation,
    now: () => FIXTURE_NOW,
    spendAuthority: "host",
  }
}

const CASES: ReadonlyArray<readonly [string, string, Record<string, unknown>]> = [
  ["inference.extract", "commit_extract", { profile: "extract-typed", source: { kind: "text", text: "Invoice AB-72. Total EUR 120.00." }, fields: { total: { type: "number", decimals: 2 } } }],
  ["inference.decide", "commit_decide", { profile: "decide-text", source: { kind: "text", text: "Paid in full." }, questions: { paid: { type: "noul", prompt: "Is the invoice paid in full?" } } }],
]

test("act previews every spend, answers its commit and keeps the plan to its account", async () => {
  const root = mkdtempSync(join(tmpdir(), "inference-act-"))
  const { context, host } = fakeContext()
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const spent = new Set<string>()
  let number = 0
  const installed = { package: "@we-the-rebel-alliance/inference-plugin", version, directory: root, manifest, hash: manifestHash(manifest) }
  const hostRegistration = hostRegistrar(root)
  const registration = await hostRegistration.register(context, manifest, createHandlers(deps(runtime())), {
    grant: {
      keys: { keys: { host_test: publicKey } },
      audience: installed.package,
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
  const sign = (action: string, planId: string, account: string): string => {
    const declared = manifest.actions.find((entry) => entry.id === action)
    assert.ok(declared, `${action} is declared`)
    return signGrant({
      key: privateKey,
      kid: "host_test",
      audience: installed.package,
      consumer: CONSUMER,
      capability: `inference.${declared.commit}`,
      account,
      act: action,
      manifest: installed.hash,
      input: { planId },
      iat: NOW,
      exp: NOW + 60,
      jti: `grant_${++number}`,
      cfm: true,
    })
  }
  const grant = (account: string, action: string): ActGrant => ({ consumer: CONSUMER, action, account, manifestHash: installed.hash })

  try {
    for (const [action, commit, input] of CASES) {
      // A commit with an input is refused: a plan is the only input a commit takes.
      const withInput = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "commit", planId: "plan_x", grantToken: sign(action, "plan_x", "work"), input })
      assert.equal(withInput.ok, false, `${action}'s commit takes only a planId`)
      if (!withInput.ok) assert.equal(withInput.failure.code, "SCHEMA_VIOLATION")

      // A preview answers its planId, the commit it names, and an output that is the preview's plan.
      const preview = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "preview", input })
      assert.equal(preview.ok, true, preview.ok ? "" : `${action}: ${preview.failure.message}`)
      if (!preview.ok) continue
      assert.equal(preview.phase, "preview")
      assert.equal(preview.preview.method, commit, action)
      assert.match(preview.preview.planId, /^[A-Za-z0-9_-]+$/)
      assert.equal(preview.preview.trust, "untrusted")
      assert.equal((preview.preview.output as { state: string }).state, "planned")
      assert.ok((preview.preview.changes ?? []).length > 0)
      const planId = preview.preview.planId

      // The commit takes the planId and its grant. It stops at the credential gate this harness leaves empty, and
      // the contract passes that refusal on; no charge is attempted and the plan is spent once.
      const committed = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "commit", planId, grantToken: sign(action, planId, "work") })
      assert.equal(committed.ok, false, `${action}'s commit is refused at the missing credential`)
      if (!committed.ok) {
        assert.equal(committed.failure.code, "NEEDS_SIGN_IN")
      }

      // The plan is spent: a second commit of the same planId is refused, never a second charge.
      const replay = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "commit", planId, grantToken: sign(action, planId, "work") })
      assert.equal(replay.ok, false, `${action}'s plan is used once`)
      if (!replay.ok) assert.equal(replay.failure.code, "PLAN_USED")

      // A plan belongs to the account its preview was made for, so another account's grant cannot commit it.
      const second = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "preview", input })
      assert.equal(second.ok, true)
      if (!second.ok || second.phase !== "preview") continue
      const crossed = await act(host, { installed, action, grant: grant("personal", action), consumer: CONSUMER, phase: "commit", planId: second.preview.planId, grantToken: sign(action, second.preview.planId, "personal") })
      assert.equal(crossed.ok, false, `${action}'s plan is refused for another account`)
      if (!crossed.ok) assert.equal(crossed.failure.code, "ACCOUNT_MISMATCH")
    }
  } finally {
    await registration.dispose()
    hostRegistration.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("act refuses a preview with no plan behind it, and a grant signed for another action", async () => {
  const root = mkdtempSync(join(tmpdir(), "inference-act-negative-"))
  const { context, host } = fakeContext()
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const installed = { package: "@we-the-rebel-alliance/inference-plugin", version, directory: root, manifest, hash: manifestHash(manifest) }
  const hostRegistration = hostRegistrar(root)
  const registration = await hostRegistration.register(context, manifest, createHandlers(deps(runtime())), {
    grant: { keys: { keys: { host_test: publicKey } }, audience: installed.package, now: () => NOW, store: { async consume() { return true } } },
  })
  try {
    // A preview whose grant is signed for the other action is refused before any handler runs.
    const grant: ActGrant = { consumer: CONSUMER, action: "inference.decide", account: "work", manifestHash: installed.hash }
    const wrong = await act(host, { installed, action: "inference.extract", grant, consumer: CONSUMER, phase: "preview", input: CASES[0]![2] })
    assert.equal(wrong.ok, false)
    if (!wrong.ok) assert.equal(wrong.failure.code, "PERMISSION_DENIED")

    // A manifest that changed since consent is refused, so a person reviews the new action.
    const changed = { ...installed, hash: `sha256:${"b".repeat(64)}` }
    const moved = await act(host, { installed: changed, action: "inference.extract", grant: { ...grant, action: "inference.extract" }, consumer: CONSUMER, phase: "preview", input: CASES[0]![2] })
    assert.equal(moved.ok, false)
    if (!moved.ok) assert.equal(moved.failure.code, "PERMISSION_DENIED")

    void privateKey
  } finally {
    await registration.dispose()
    hostRegistration.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("act completes preview and commit for both extract and decide via grantWiringFor and durable storage", async () => {
  const root = mkdtempSync(join(tmpdir(), "inference-act-commit-"))
  const project = join(root, "project")
  mkdirSync(project, { recursive: true })
  const journal = new Journal(createJournalStore(join(root, "state", "journal"), { lockWaitMs: 200 }), `models:${"0".repeat(16)}`)
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const METAL_KEY = Symbol.for("metal.action-key")
  const globals = globalThis as Record<symbol, unknown>
  const prior = globals[METAL_KEY]
  globals[METAL_KEY] = { kid: "host_commit", publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() }

  let posts = 0
  const okBody = (body: unknown) => ({
    status: 200,
    contentType: "application/json",
    requestId: `req_act_${posts}`,
    body: new TextEncoder().encode(JSON.stringify(body)),
    elapsedMs: 5,
  })
  const operation: OperationRuntime = {
    config: loadConfig({ accounts: { work: {}, personal: {} } }),
    fixture: VERIFIED,
    project: { id: "prj_act_ok", directory: project, worktree: project },
    files: hostFiles,
    authorize: async () => undefined,
    transport: {
      account: async (alias) => ({
        alias,
        integrationID: `inference-${alias}`,
        scope: `models:${"1".repeat(16)}`,
        connection: { type: "credential", id: "cred_act", label: "Work", method: "key" } as never,
      }),
      post: async (request) => {
        posts += 1
        if (request.path === "/v1/chat/completions") {
          return okBody({
            id: "chatcmpl-act-1",
            object: "chat.completion",
            created: 1794000000,
            model: "deepseek-v4.1-flash",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: JSON.stringify({ fields: { total: { value: 120, exact: "120.00", confidence: 0.94, nullProbability: 0.01, span: [25, 31] } } }) },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 20, completion_tokens: 15, cost: 0.0001 },
          })
        }
        return okBody({
          id: "sys1-act-1",
          model: "jev-1.14",
          api_version: "systemone/v1",
          answers: { paid: { type: "noul", noul: 0.91 } },
          usage: { input_tokens: 12, output_tokens: 4, cost: 0.0001 },
        })
      },
    },
    journal: () => journal,
    adapters: { extract: extractionsAdapter, decide: decisionsAdapter },
    now: () => FIXTURE_NOW,
    authority: "host",
  }

  const backing = new Map<string, unknown>()
  const storage: GrantStorage = {
    get: async (key) => backing.get(key),
    set: async (key, value) => {
      backing.set(key, value)
    },
  }
  const { context, host } = fakeContext()
  const installed = { package: "@we-the-rebel-alliance/inference-plugin", version, directory: root, manifest, hash: manifestHash(manifest) }
  const grantWiring = grantWiringFor({ storage }, installed.package, () => NOW)
  assert.ok(grantWiring, "grantWiringFor builds verifier from published Ed25519 key")
  const hostRegistration = hostRegistrar(root)
  const registration = await hostRegistration.register(context, manifest, createHandlers(deps(operation)), { grant: grantWiring })
  let seq = 0
  const sign = (action: string, planId: string, account: string, jti = `grant_ok_${++seq}`): string => {
    const declared = manifest.actions.find((entry) => entry.id === action)!
    return signGrant({
      key: privateKey,
      kid: "host_commit",
      audience: installed.package,
      consumer: CONSUMER,
      capability: `inference.${declared.commit}`,
      account,
      act: action,
      manifest: installed.hash,
      input: { planId },
      iat: NOW,
      exp: NOW + 60,
      jti,
      cfm: true,
    })
  }
  const grant = (account: string, action: string): ActGrant => ({ consumer: CONSUMER, action, account, manifestHash: installed.hash })

  try {
    for (const [action, _commit, input] of CASES) {
      const beforePosts = posts
      const preview = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "preview", input })
      assert.equal(preview.ok, true, preview.ok ? "" : `${action} preview: ${preview.failure.message}`)
      if (!preview.ok || preview.phase !== "preview") continue
      assert.equal(posts, beforePosts, "preview sends nothing")

      const token = sign(action, preview.preview.planId, "work")
      const committed = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "commit", planId: preview.preview.planId, grantToken: token })
      assert.equal(committed.ok, true, committed.ok ? "" : `${action} commit: ${committed.failure.message}`)
      if (!committed.ok || committed.phase !== "commit") continue
      assert.equal(committed.result.trust, "untrusted")
      assert.equal((committed.result.output as { schemaVersion?: unknown }).schemaVersion, 1)
      assert.equal(posts, beforePosts + 1, "commit sends exactly once")

      // Replaying the spent grant token fails closed with GRANT_INVALID and never calls the transport again.
      const spentGrant = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "commit", planId: preview.preview.planId, grantToken: token })
      assert.equal(spentGrant.ok, false)
      if (!spentGrant.ok) assert.equal(spentGrant.failure.code, "GRANT_INVALID")
      assert.equal(posts, beforePosts + 1)

      // A fresh grant on the already-completed planId returns the cached result without charging again.
      const replayed = await act(host, { installed, action, grant: grant("work", action), consumer: CONSUMER, phase: "commit", planId: preview.preview.planId, grantToken: sign(action, preview.preview.planId, "work") })
      assert.equal(replayed.ok, true, replayed.ok ? "" : `${action} replay: ${replayed.failure.message}`)
      assert.equal(posts, beforePosts + 1)
    }
  } finally {
    await registration.dispose()
    hostRegistration.close()
    if (prior === undefined) delete globals[METAL_KEY]
    else globals[METAL_KEY] = prior
    rmSync(root, { recursive: true, force: true })
  }
})
