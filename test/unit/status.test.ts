import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { z } from "zod"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { createEventLog, validateEvent, type TelemetryEvent } from "@we-the-rebel-alliance/plugin-contract/telemetry"
import { commandStatus } from "../../src/commands.js"
import { loadConfig } from "../../src/domain/config.js"
import { createHandlers } from "../../src/handlers/index.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import type { ConnectionHost } from "../../src/accounts.js"
import type { HandlerDeps } from "../../src/handlers/deps.js"
import type { OperationRuntime } from "../../src/runtime/operation.js"
import { manifestOf } from "../support/manifest.js"
import { tempRoot } from "../support/temp.js"

const schema = z.fromJSONSchema(STATUS_SCHEMA as never)

const connection = (state: "ready" | "needs_sign_in" | "error"): ConnectionHost => ({
  connection: {
    active: async (id: string) => {
      if (state === "needs_sign_in") return undefined
      if (state === "error") return { type: "credential", id: `cred_${id}`, label: id, method: "key", status: { type: "needs_auth" } } as never
      return { type: "credential", id: `cred_${id}`, label: id, method: "key" } as never
    },
  } as never,
})

function deps(overrides: Partial<HandlerDeps> = {}): HandlerDeps {
  const manifest = manifestOf()
  return {
    manifest,
    version: "0.0.0-beta.2",
    hostVersion: "2.6.7",
    config: loadConfig({}),
    fixture: MODELS_CAPABILITIES,
    profiles: [
      { alias: "work", profile: {} },
      { alias: "personal", profile: {} },
    ],
    accountProblems: [],
    integration: connection("needs_sign_in"),
    operation: {} as OperationRuntime,
    ...overrides,
  }
}

const call = (unguardedAgents: () => Promise<{ ok: true; agents: readonly string[] } | { ok: false; error: string }> = async () => ({ ok: true, agents: [] })): MethodCall =>
  ({ account: "work", sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1", signal: new AbortController().signal, progress: async () => undefined, door: "rpc", traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", tracestate: "inference=test", unguardedAgents }) as unknown as MethodCall

/** Run `body` with the plugin's default event log under a fresh data root, and hand it the events written there. */
async function withDataHome(name: string, body: (events: () => readonly TelemetryEvent[]) => Promise<void>): Promise<void> {
  const dataHome = tempRoot(name)
  const previous = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = dataHome
  const log = createEventLog({ path: join(dataHome, "opencode", "plugin-data", "inference", "events.jsonl") })
  try {
    await body(() => log.read())
  } finally {
    if (previous === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = previous
  }
}

describe("status", () => {
  test("with two aliases and no sign-in, it is needs_sign_in and lists both in the options' order", async () => {
    const status = createHandlers(deps()).status!
    const answer = await status.run({}, call())
    expect(schema.safeParse(answer).success).toBe(true)
    expect(answer).toMatchObject({
      name: "inference",
      version: "0.0.0-beta.2",
      host: { version: "2.6.7", range: "2.6.7", tested: [] },
      state: "needs_sign_in",
      accounts: [
        { alias: "work", state: "needs_sign_in" },
        { alias: "personal", state: "needs_sign_in" },
      ],
      unguardedAgents: [],
      nextStep: "Open /connect, choose Inference (work) and sign in, or run: opencode auth login inference-work",
    })
  })

  test("a connected alias is ready, a rejected one is error, and no alias needs signing in makes the plugin ready", async () => {
    const ready = await createHandlers(deps({ integration: connection("ready") })).status!.run({}, call())
    expect(ready).toMatchObject({ state: "ready", nextStep: null, accounts: [{ alias: "work", state: "ready" }, { alias: "personal", state: "ready" }] })
    const rejected = await createHandlers(deps({ integration: connection("error") })).status!.run({}, call())
    expect(rejected).toMatchObject({ state: "error", accounts: [{ alias: "work", state: "error", reason: expect.any(String) }, { alias: "personal", state: "error", reason: expect.any(String) }] })
    expect((rejected as { nextStep: string }).nextStep.length).toBeLessThanOrEqual(160)
  })

  test("an unreadable agent list is unknown, never zero: the state is error and the next step is redacted", async () => {
    const status = createHandlers(deps({ integration: connection("ready") })).status!
    const answer = (await status.run({}, call(async () => ({ ok: false as const, error: "agents unavailable for ana@example.com?token=abc" })))) as {
      state: string
      unguardedAgents: string[]
      nextStep: string
    }
    expect(answer.state).toBe("error")
    expect(answer.unguardedAgents).toEqual([])
    expect(answer.nextStep).not.toContain("abc")
    expect(answer.nextStep.length).toBeLessThanOrEqual(160)
  })

  test("the command wrapper turns a rejected agent list into a status problem, never zero", async () => {
    const status = createHandlers(deps({ integration: connection("ready") })).status!
    const rules = rulesFor(deps().manifest, "read-only", ["work", "personal"])
    const failed = await commandStatus(status, async () => Promise.reject(new Error("agents unavailable for ana@example.com?token=abc")), rules)
    expect(failed.state).toBe("error")
    expect(failed.unguardedAgents).toEqual([])
    expect(failed.nextStep).not.toContain("abc")
    // An agent holding none of the generated rules is judged by its own rules: under `read-only` it never denies a
    // send the plugin denies, so it is unguarded; under `all` every generated rule allows and it is not.
    const listed = await commandStatus(status, async () => ({ data: [{ id: "reviewer", permissions: [] }] }), rules)
    expect(listed.unguardedAgents).toEqual(["reviewer"])
    const allowing = await commandStatus(status, async () => ({ data: [{ id: "reviewer", permissions: [] }] }), rulesFor(deps().manifest, "all", ["work", "personal"]))
    expect(allowing.unguardedAgents).toEqual([])
  })

  test("unguarded agents and registration problems are reported, and a plugin with no accounts lists none", async () => {
    const withAgents = (await createHandlers(deps({ integration: connection("ready") })).status!.run({}, call(async () => ({ ok: true as const, agents: ["reviewer"] })))) as { unguardedAgents: string[] }
    expect(withAgents.unguardedAgents).toEqual(["reviewer"])
    const problems = (await createHandlers(deps({ integration: connection("ready"), accountProblems: ["accounts.work: the integration could not be registered"] })).status!.run({}, call())) as {
      state: string
      nextStep: string
    }
    expect(problems.state).toBe("error")
    expect(problems.nextStep).toContain("accounts.work")
    const none = (await createHandlers(deps({ profiles: [] })).status!.run({}, call())) as { accounts: unknown[]; state: string }
    expect(none.accounts).toEqual([])
  })

  test("a status that changes an account writes its one event, and an unchanged status writes none", async () => {
    await withDataHome("status-telemetry", async (events) => {
      let connected = false
      const integration = {
        connection: {
          active: async (id: string) => (connected ? ({ type: "credential", id: `cred_${id}`, label: id, method: "key" } as never) : undefined),
        },
      } as ConnectionHost
      const status = createHandlers(deps({ integration })).status!

      await status.run({}, call())
      const first = events()
      expect(first.map((event) => event.type)).toEqual(["account.needs_sign_in@1", "account.needs_sign_in@1"])
      expect(first.map((event) => event.data["account"])).toEqual(["work", "personal"])
      expect(first[0]?.source).toBe("plugin://inference/0.0.0-beta.2")
      // The account event continues the call's trace rather than starting a root one.
      expect(first[0]?.traceparent).toBe("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
      expect(first[0]?.tracestate).toBe("inference=test")
      for (const event of first) expect(validateEvent(event).ok).toBe(true)

      // The same list again changes nothing, so the log gains no line.
      await status.run({}, call())
      expect(events()).toHaveLength(2)

      // Signing both aliases in, and then out, writes one event per change and none for the repeated read.
      connected = true
      await status.run({}, call())
      await status.run({}, call())
      expect(events().map((event) => event.type)).toEqual([
        "account.needs_sign_in@1",
        "account.needs_sign_in@1",
        "account.signed_in@1",
        "account.signed_in@1",
      ])

      connected = false
      await status.run({}, call())
      expect(events().map((event) => event.type).slice(4)).toEqual(["account.signed_out@1", "account.signed_out@1"])

      // A plugin with no accounts has no state to report, so it writes nothing.
      await createHandlers(deps({ profiles: [] })).status!.run({}, call())
      expect(events()).toHaveLength(6)
    })
  })
})
