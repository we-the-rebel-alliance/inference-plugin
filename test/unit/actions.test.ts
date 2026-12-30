// The two previews and their commits, through the real handlers.
//
// A preview writes nothing, opens no file, calls no provider and spends nothing: this suite proves that first, then
// that it answers what its commit will do, that the commit reads only the request the preview kept, and that a plan
// made for another account or answered by another method is refused before anything runs. The commit's own pipeline is
// proved by test/unit/operation.test.ts; here a commit is driven to its first refusal, which is enough to show it took
// the plan's input rather than the caller's.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import * as z from "zod"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { PLAN_ANSWER_OUTPUT } from "../../src/handlers/schemas.js"
import type { ConnectionHost } from "../../src/accounts.js"
import { loadConfig } from "../../src/domain/config.js"
import { DecideInput, ExtractInput } from "../../src/domain/contracts.js"
import { createGrantStore, grantWiringFor, type GrantStorage } from "../../src/grant.js"
import { createHandlers } from "../../src/handlers/index.js"
import type { HandlerDeps } from "../../src/handlers/deps.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import { files as hostFiles } from "../../src/files.js"
import { createJournalStore } from "../../src/journal-store.js"
import { decisionsAdapter } from "../../src/provider/decisions.js"
import { extractionsAdapter } from "../../src/provider/extractions.js"
import { Journal } from "../../src/runtime/journal.js"
import type { OperationRuntime } from "../../src/runtime/operation.js"
import { spyNetwork } from "../support/network-spy.js"
import { manifestOf, packageOf } from "../support/manifest.js"
import { tempRoot } from "../support/temp.js"
import { boundedRoute, verifiedFixture } from "../support/verified.js"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

const manifest = manifestOf()
const { version } = packageOf()

let network: ReturnType<typeof spyNetwork>
beforeEach(() => {
  network = spyNetwork()
})
afterEach(() => {
  network.restore()
  // A preview and a refused commit reach no network. A commit that runs past its plan is caught before it sends.
  expect(network.calls).toEqual([])
})

const unconnected: ConnectionHost = { connection: { active: async () => undefined } as never }

const deps = (overrides: Partial<HandlerDeps> = {}): HandlerDeps => ({
  manifest,
  version,
  hostVersion: "2.6.7",
  config: loadConfig({ accounts: { work: {}, personal: {} } }),
  fixture: MODELS_CAPABILITIES,
  profiles: [
    { alias: "work", profile: {} },
    { alias: "personal", profile: {} },
  ],
  accountProblems: [],
  integration: unconnected,
  operation: {} as OperationRuntime,
  now: () => new Date("2026-12-21T12:00:00Z"),
  ...overrides,
})

/** A call carrying the plan the register would hand a commit, and nothing else. */
const call = (account: string, plan?: unknown) =>
  ({
    account,
    sessionID: "ses_1",
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
    bus: { name: "inference", emit: async () => ({ ok: true }) },
    ...(plan === undefined ? {} : { plan }),
  }) as unknown as MethodCall

const EXTRACT = {
  profile: "extract-typed",
  source: { kind: "text", text: "Invoice AB-72. Total EUR 120.00." },
  fields: { total: { type: "number", decimals: 2 } },
} as const

const DECIDE = {
  profile: "decide-text",
  source: { kind: "text", text: "Paid in full." },
  questions: { paid: { type: "noul", prompt: "Is the invoice paid in full?" } },
} as const

/** The refusal one async call answers, as its formatted message. */
async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error) {
    return (error as Error).message
  }
  return "no refusal"
}

describe("a preview", () => {
  test("answers the commit it names, the account, the model, the price and the confirm sentences, and names no planId", async () => {
    const answer = (await createHandlers(deps()).plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    expect(answer["method"]).toBe("commit_extract")
    expect(answer["trust"]).toBe("untrusted")
    // The register mints the planId; a handler that answered one would be refused at the door.
    expect(Object.hasOwn(answer, "planId")).toBe(false)
    const output = answer["output"] as { state: string; account: string; task: string; model: string; apiRoute: string; quote: { kind: string }; execution: { available: boolean; tool: string; reasons: string[] } }
    expect(output).toMatchObject({ state: "planned", account: "work", task: "extract", model: "deepseek-v4.1-flash", apiRoute: "POST /v1/chat/completions" })
    expect(output.quote.kind).toBe("estimate")
    // Stock OpenCode accepts the unverified estimate with an unknown-price disclosure and allow-by-default access.
    expect(output.execution).toEqual({ available: true, tool: "inference.commit_extract", reasons: [] })
    expect(answer["cost"]).toMatchObject({ kind: "unknown", unit: "tokens", limit: 16_781_312 })
    expect(answer["cost"]).not.toHaveProperty("usd_micros")
    expect(answer["cost"]).not.toHaveProperty("usd")
    expect((answer["changes"] as string[]).join(" ")).toContain("off this machine")
    expect((answer["changes"] as string[]).join(" ")).toContain("models POST /v1/chat/completions")
    expect((answer["changes"] as string[]).join(" ")).toContain("deepseek-v4.1-flash")
    expect((answer["changes"] as string[]).join(" ")).toContain("price is unknown")
    // The kept request is the input the commit will run, exactly as the preview received it.
    expect(answer["request"]).toEqual(EXTRACT)
    // A hosted path keeps the strict verified-USD preview and refuses the unverified estimate.
    const hosted = (await createHandlers(deps({ spendAuthority: "host" })).plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    const hostedOutput = hosted["output"] as { execution: { available: boolean; reasons: string[] } }
    expect(hostedOutput.execution.available).toBe(false)
    expect(hostedOutput.execution.reasons.join(" ")).toContain("not verified against the provider")
    expect(hosted["cost"]).toEqual({ usd_micros: 2145, currency: "USD", kind: "estimate" })
    expect((hosted["changes"] as string[]).join(" ")).toContain("never a ceiling")
    expect((hosted["changes"] as string[]).join(" ")).toContain("refused now")
  })

  test("quotes a decision on its own route, and answers the plan's blockers when the request cannot run", async () => {
    const eligible = (await createHandlers(deps()).plan_decide!.run(DECIDE, call("work"))) as Record<string, unknown>
    expect((eligible["output"] as { model: string; apiRoute: string }).model).toBe("jev-1.14")
    expect((eligible["output"] as { apiRoute: string }).apiRoute).toBe("POST /v1/systemone")

    // A module turned off makes the commit impossible, and the preview says so rather than pretending it would run.
    const off = deps({ config: loadConfig({ accounts: { work: {} }, modules: { decisions: false } }) })
    const blocked = (await createHandlers(off).plan_decide!.run(DECIDE, call("work"))) as Record<string, unknown>
    const output = blocked["output"] as { execution: { available: boolean; reasons: string[] } }
    expect(output.execution.available).toBe(false)
    expect(output.execution.reasons.length).toBeGreaterThan(0)
    expect((blocked["changes"] as string[]).join(" ")).toContain("refused")
  })

  test("refuses an input its commit would refuse, before quoting anything", async () => {
    const handlers = createHandlers(deps())
    // Both a profile and a model is what the contract refuses; the preview says the same thing the commit would.
    expect(await refusal(handlers.plan_extract!.run({ ...EXTRACT, model: "deepseek-v4.1-flash" }, call("work")))).toMatch(/^INPUT_INVALID: /)
    // A field and a field set together is refused the same way, and neither is sent.
    expect(await refusal(handlers.plan_extract!.run({ ...EXTRACT, fieldSet: "invoice-v1" }, call("work")))).toMatch(/^INPUT_INVALID: /)
    expect(await refusal(handlers.plan_decide!.run({ ...DECIDE, questionSet: "invoice-v1" }, call("work")))).toMatch(/^INPUT_INVALID: /)
  })

  test("PLAN_ANSWER_OUTPUT is the public plan answer: it requires planId and excludes the private request", async () => {
    const answer = (await createHandlers(deps()).plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    const { request: _request, ...publicFields } = answer
    const publicAnswer = { planId: "plan_public", ...publicFields }
    const schema = z.fromJSONSchema(PLAN_ANSWER_OUTPUT)
    expect(schema.safeParse(publicAnswer).success).toBe(true)
    expect(schema.safeParse({ ...publicAnswer, request: EXTRACT }).success).toBe(false)
    expect(schema.safeParse(publicFields).success).toBe(false)
    const properties = (PLAN_ANSWER_OUTPUT as { properties?: Record<string, unknown> }).properties ?? {}
    expect(properties["planId"]).toBeDefined()
    expect(Object.hasOwn(properties, "request")).toBe(false)
    expect((PLAN_ANSWER_OUTPUT as { required?: string[] }).required).toContain("planId")
  })

  test("every answer is a plan the register can keep, and one too large is refused by name", async () => {
    const answer = (await createHandlers(deps()).plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    expect(Buffer.byteLength(JSON.stringify(answer), "utf8")).toBeLessThan(64 * 1024)
    // Inline text is the one input that can outgrow a plan, and the refusal names both fixes.
    const huge = { ...EXTRACT, source: { kind: "text", text: "x".repeat(200_000) } }
    expect(await refusal(createHandlers(deps()).plan_extract!.run(huge, call("work")))).toMatch(/^INPUT_INVALID: The preview is \d+ bytes of JSON/)
  })
})

describe("a commit", () => {
  /** A plan the register would keep for one preview's answer, plus the planId it minted. */
  const kept = (answer: Record<string, unknown>, planId = "plan_test") => ({ ...answer, planId })

  test("runs the request the preview kept, not one the caller passes, and refuses a plan from another method", async () => {
    const handlers = createHandlers(deps())
    const preview = (await handlers.plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    // A commit whose plan names another method is refused before anything runs.
    const decided = await handlers.plan_decide!.run(DECIDE, call("work"))
    const crossed = await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("work", kept(decided as Record<string, unknown>))))
    expect(crossed).toMatch(/^PLAN_INVALID: The plan is not the one commit_extract's preview answered\./)
    // Its own plan is read, and the commit then meets its first real gate: no transport is wired in this harness.
    const own = await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("work", kept(preview))))
    expect(own).not.toMatch(/^PLAN_INVALID/)
  })

  test("keeps a plan to the account whose preview answered it", async () => {
    const handlers = createHandlers(deps())
    const preview = (await handlers.plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    const crossed = await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("personal", kept(preview))))
    expect(crossed).toMatch(/^PLAN_INVALID: The plan commit_extract kept was made for another account than personal\./)
  })

  test("refuses a call with no plan at all, one whose request is no longer valid, and one whose request drifted from its digest", async () => {
    const handlers = createHandlers(deps())
    expect(await refusal(handlers.commit_decide!.run({ planId: "plan_test" }, call("work")))).toMatch(/^PLAN_INVALID: /)
    // A plan written by an older version, whose request no longer parses, is refused as PLAN_INVALID rather than INPUT_INVALID.
    const stale = { method: "commit_extract", output: { account: "work" }, request: { profile: "extract-typed" }, changes: [], trust: "untrusted" }
    expect(await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("work", kept(stale))))).toMatch(/^PLAN_INVALID: /)
    // A tampered schema-valid request whose task digest no longer matches the previewed plan is also PLAN_INVALID.
    const preview = (await handlers.plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    const tampered = { ...preview, request: { ...EXTRACT, fields: { hacked: { type: "text" } } } }
    expect(await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("work", kept(tampered))))).toMatch(/^PLAN_INVALID: /)
  })

  test("a hosted commit whose preview had no exact upper bound is refused before the pipeline, reading or sending anything", async () => {
    const handlers = createHandlers(deps({ spendAuthority: "host" }))
    const preview = (await handlers.plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    const message = await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("work", { ...preview, planId: "plan_test" })))
    expect(message).toMatch(/^INPUT_INVALID: This plan has no verified, current, exact upper bound/)
  })

  test("runs through the real pipeline to the credential gate, nudges the bus, and sends nothing", async () => {
    // A runtime the way src/index.ts builds one, with a synthetic verified exact upper bound, a real journal and a
    // transport that reports no connected account: the route is eligible, the credential is absent, and the pipeline
    // stops there.
    const root = tempRoot("actions")
    const project = join(root, "project")
    mkdirSync(project, { recursive: true })
    const config = loadConfig({ accounts: { work: {} } })
    const fixture = verifiedFixture(MODELS_CAPABILITIES.routes.map((route) => (route.enabled ? boundedRoute(route) : route)))
    const journal = new Journal(createJournalStore(join(root, "state", "journal"), { lockWaitMs: 200 }), `models:${"0".repeat(16)}`)
    const sent: unknown[] = []
    const runtime: OperationRuntime = {
      config,
      fixture,
      project: { id: "prj_actions", directory: project, worktree: project },
      files: hostFiles,
      authorize: async () => undefined,
      transport: {
        account: async () => undefined,
        post: async (request) => {
          sent.push(request)
          throw new Error("a commit that reaches the transport with no account has already failed its own gate")
        },
      },
      journal: () => journal,
      adapters: { extract: extractionsAdapter, decide: decisionsAdapter },
      now: () => new Date("2026-12-21T12:00:00Z"),
      authority: "host",
    }
    const handlers = createHandlers({ ...deps(), config, fixture, operation: runtime, spendAuthority: "host" })
    const preview = (await handlers.plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    expect((preview["output"] as { quote: { kind: string }; execution: { available: boolean } })).toMatchObject({ quote: { kind: "upper_bound" }, execution: { available: true } })
    const emitted: unknown[] = []
    const bus = { name: "inference", emit: async (event: string, data: unknown) => (emitted.push({ event, data }), { ok: true }) }
    const signedOut = { ...call("work", { ...preview, planId: "plan_test" }), bus } as unknown as MethodCall
    const message = await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, signedOut))
    expect(message).toMatch(/^NEEDS_SIGN_IN: /)
    expect(emitted).toEqual([{ event: "account", data: { account: "work", state: "needs_sign_in" } }])
    expect(sent).toEqual([])
  })

})

describe("the action contracts", () => {
  test("both actions are declared as spends with a preview and a distinct commit, and their inputs take an account", () => {
    expect(manifest.actions.map((action) => [action.id, action.effects, action.preview, action.commit])).toEqual([
      ["inference.extract", ["spend"], "plan_extract", "commit_extract"],
      ["inference.decide", ["spend"], "plan_decide", "commit_decide"],
    ])
    for (const action of manifest.actions) {
      const input = action.input as { properties: Record<string, unknown>; additionalProperties: boolean }
      expect(Object.hasOwn(input.properties, "account")).toBe(true)
      expect(input.additionalProperties).toBe(false)
    }
    // The preview input is the commit's own contract, with the account the preview quotes for.
    expect(ExtractInput.safeParse({ ...EXTRACT, account: "work" }).success).toBe(false)
    expect(DecideInput.safeParse({ ...DECIDE, account: "work" }).success).toBe(false)
  })

  test("a preview and a commit both answer the same value, so one declared output covers them", () => {
    // `act` checks the answer's own `output` value against the action's declared output, so the two branches are the
    // plan (with a `state` of "planned") and the result envelope (which carries a schemaVersion), never a wrapper.
    for (const action of manifest.actions) {
      const output = action.output as { anyOf: { properties: Record<string, { const?: unknown }> }[] }
      expect(output.anyOf).toHaveLength(2)
      expect(output.anyOf[0]?.properties["state"]?.const).toBe("planned")
      expect(output.anyOf[1]?.properties["schemaVersion"]?.const).toBe(1)
      expect(Object.hasOwn(output.anyOf[1]?.properties["output"] ?? {}, "type")).toBe(false)
    }
  })
})

describe("grant verification wiring and durable single-use store", () => {
  const METAL_KEY = Symbol.for("metal.action-key")
  const OPENCODE_KEY = Symbol.for("opencode.action-key")
  const globals = globalThis as Record<symbol, unknown>
  let priorMetal: unknown
  let priorOpencode: unknown

  beforeEach(() => {
    priorMetal = globals[METAL_KEY]
    priorOpencode = globals[OPENCODE_KEY]
    delete globals[METAL_KEY]
    delete globals[OPENCODE_KEY]
  })

  afterEach(() => {
    if (priorMetal === undefined) delete globals[METAL_KEY]
    else globals[METAL_KEY] = priorMetal
    if (priorOpencode === undefined) delete globals[OPENCODE_KEY]
    else globals[OPENCODE_KEY] = priorOpencode
  })

  test("grantWiringFor accepts valid Ed25519 PEM and JWK public keys and refuses private, non-Ed25519, or missing keys", () => {
    const ed = generateKeyPairSync("ed25519")
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const storage: GrantStorage = { get: async () => undefined, set: async () => undefined }

    expect(grantWiringFor({ storage }, "@we-the-rebel-alliance/inference-plugin")).toBeUndefined()

    // Rejects private PEM, JWK carrying `d`, and RSA public key.
    globals[METAL_KEY] = { kid: "k1", publicKey: ed.privateKey.export({ type: "pkcs8", format: "pem" }).toString() }
    expect(grantWiringFor({ storage }, "@we-the-rebel-alliance/inference-plugin")).toBeUndefined()

    globals[METAL_KEY] = { kid: "k1", jwk: ed.privateKey.export({ format: "jwk" }) }
    expect(grantWiringFor({ storage }, "@we-the-rebel-alliance/inference-plugin")).toBeUndefined()

    globals[METAL_KEY] = { kid: "k1", publicKey: rsa.publicKey.export({ type: "spki", format: "pem" }).toString() }
    expect(grantWiringFor({ storage }, "@we-the-rebel-alliance/inference-plugin")).toBeUndefined()

    // Accepts valid Ed25519 PEM public key and preserves revoked key ids.
    globals[METAL_KEY] = { kid: "k1", publicKey: ed.publicKey.export({ type: "spki", format: "pem" }).toString(), revoked: ["k0"] }
    const fromPem = grantWiringFor({ storage }, "@we-the-rebel-alliance/inference-plugin")
    expect(fromPem?.keys.keys["k1"]).toBeDefined()
    expect(fromPem?.keys.revoked).toEqual(["k0"])

    // Accepts valid Ed25519 public JWK via opencode.action-key.
    delete globals[METAL_KEY]
    globals[OPENCODE_KEY] = { kid: "k2", jwk: ed.publicKey.export({ format: "jwk" }) }
    const fromJwk = grantWiringFor({ storage }, "@we-the-rebel-alliance/inference-plugin")
    expect(fromJwk?.keys.keys["k2"]).toBeDefined()
  })

  test("createGrantStore fails closed without storage, enforces durable single-use, and deduplicates concurrent calls", async () => {
    const claims = { jti: "jti_once", act: "inference.extract", digest: "sha256:0", exp: 9999999999, cfm: true } as never
    await expect(createGrantStore(undefined).consume(claims)).rejects.toThrow(/GRANT_STORE_UNAVAILABLE/)

    const backing = new Map<string, unknown>()
    const store = createGrantStore({
      get: async (key) => backing.get(key),
      set: async (key, value) => {
        backing.set(key, value)
      },
    })
    const [first, second] = await Promise.all([store.consume(claims), store.consume(claims)])
    expect([first, second].sort()).toEqual([false, true])
    expect(await store.consume(claims)).toBe(false)
    // A fresh store over the same durable backing still sees the spent grant after restart.
    const restarted = createGrantStore({
      get: async (key) => backing.get(key),
      set: async (key, value) => {
        backing.set(key, value)
      },
    })
    expect(await restarted.consume(claims)).toBe(false)
  })
})
