// The two previews and their commits, through the real handlers.
//
// A preview writes nothing, opens no file, calls no provider and spends nothing: this suite proves that first, then
// that it answers what its commit will do, that the commit reads only the request the preview kept, and that a plan
// made for another account or answered by another method is refused before anything runs. The commit's own pipeline is
// proved by test/unit/operation.test.ts; here a commit is driven to its first refusal, which is enough to show it took
// the plan's input rather than the caller's.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import type { ConnectionHost } from "../../src/accounts.js"
import { loadConfig } from "../../src/domain/config.js"
import { DecideInput, ExtractInput } from "../../src/domain/contracts.js"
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
  hostVersion: "2.6.4",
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
    const output = answer["output"] as { state: string; account: string; task: string; model: string; apiRoute: string; quote: { kind: string }; execution: { available: boolean } }
    expect(output).toMatchObject({ state: "planned", account: "work", task: "extract", model: "deepseek-v4.1-flash", apiRoute: "POST /v1/chat/completions" })
    expect(output.quote.kind).toBe("estimate")
    expect(output.execution.available).toBe(true)
    // The quote a person reads is the plan's own, and the sentences describe the transmission.
    expect(answer["cost"]).toEqual(output.quote)
    expect((answer["changes"] as string[]).join(" ")).toContain("deepseek-v4.1-flash")
    expect((answer["changes"] as string[]).join(" ")).toContain("never a ceiling")
    // The kept request is the input the commit will run, exactly as the preview received it.
    expect(answer["request"]).toEqual(EXTRACT)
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

  test("refuses a call with no plan at all, and one whose request is no longer valid", async () => {
    const handlers = createHandlers(deps())
    expect(await refusal(handlers.commit_decide!.run({ planId: "plan_test" }, call("work")))).toMatch(/^PLAN_INVALID: /)
    // A plan written by an older version, whose request no longer parses, is refused rather than run.
    const stale = { method: "commit_extract", output: { account: "work" }, request: { profile: "extract-typed" }, changes: [], trust: "untrusted" }
    expect(await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("work", kept(stale))))).toMatch(/^INPUT_INVALID: /)
  })

  test("a commit runs the whole pipeline once it has its plan, and spends nothing before its own gate", async () => {
    // The pipeline's own suites prove every step with a recording transport; here the commit is shown to reach that
    // pipeline with the plan's request rather than the caller's, and to stop at its first real gate.
    const handlers = createHandlers(deps())
    const preview = (await handlers.plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
    const message = await refusal(handlers.commit_extract!.run({ planId: "plan_test" }, call("work", { ...preview, planId: "plan_test" })))
    // The empty runtime has no config, so the pipeline refuses at its first step: it was reached, with the plan's input.
    expect(message).not.toMatch(/^PLAN_INVALID/)
    expect(message).not.toMatch(/^INPUT_INVALID/)
  })

  test("runs through the real pipeline to the credential gate, nudges the bus, and sends nothing", async () => {
    // A runtime the way src/index.ts builds one, with the real reviewed fixture, a real journal and a transport that
    // reports no connected account: the route is eligible, the credential is absent, and the pipeline stops there.
    const root = tempRoot("actions")
    const project = join(root, "project")
    mkdirSync(project, { recursive: true })
    const config = loadConfig({ accounts: { work: {} } })
    const journal = new Journal(createJournalStore(join(root, "state", "journal"), { lockWaitMs: 200 }), `models:${"0".repeat(16)}`)
    const sent: unknown[] = []
    const runtime: OperationRuntime = {
      config,
      fixture: MODELS_CAPABILITIES,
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
    }
    const handlers = createHandlers({ ...deps(), config, operation: runtime })
    const preview = (await handlers.plan_extract!.run(EXTRACT, call("work"))) as Record<string, unknown>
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
    expect(manifest.actions.map((action) => [action.id, action.effect, action.preview, action.commit])).toEqual([
      ["inference.extract", "spend", "plan_extract", "commit_extract"],
      ["inference.decide", "spend", "plan_decide", "commit_decide"],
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
