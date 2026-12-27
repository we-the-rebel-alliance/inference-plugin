// The conformance recording: the two synthetic accounts the kit replays, the status answer and account nudge the
// plugin's own handlers produce, each action's own preview and the shape its commit answers, and the inputs the RPC door
// refuses without a confirmation. T0 and T1 are the kit's: `npx plugin-kit check` runs them on the real 2.6.7 host and
// on an unsupported one. `test/conformance/fixture.test.ts` fails when the committed file has drifted from what these
// handlers answer now.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import * as z from "zod"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { createHost } from "@we-the-rebel-alliance/plugin-contract/kit"
import { verifyGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import type { ConnectionHost } from "../../src/accounts.js"
import { loadConfig } from "../../src/domain/config.js"
import { DecideInput, ExtractInput } from "../../src/domain/contracts.js"
import { createHandlers } from "../../src/handlers/index.js"
import { PLAN_ANSWER_OUTPUT } from "../../src/handlers/schemas.js"
import type { HandlerDeps } from "../../src/handlers/deps.js"
import { MODELS_CAPABILITIES } from "../../src/provider/capabilities.js"
import type { OperationRuntime } from "../../src/runtime/operation.js"
import { FIXTURE_NOW } from "../support/fixture.js"
import { manifestOf, packageOf } from "../support/manifest.js"

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as Record<string, any>
const manifest = manifestOf()
const { version } = packageOf()
const ROOT = new URL("../../", import.meta.url).pathname

const unconnected: ConnectionHost = { connection: { active: async () => undefined } as never }

function deps(overrides: Partial<HandlerDeps> = {}): HandlerDeps {
  return {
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
    now: () => FIXTURE_NOW,
    ...overrides,
  }
}

/** The smallest call a preview handler needs: the account it quotes for, and a bus it never emits on. */
const previewCall = (account = "work") => ({ account, bus: { name: "inference", emit: async () => ({ ok: true }) }, signal: new AbortController().signal }) as unknown as MethodCall

/** The preview handler for one plan method, run as its door would run it. */
async function preview(method: "plan_extract" | "plan_decide", input: Record<string, unknown>) {
  const handler = createHandlers(deps())[method]!
  return (await handler.run(input, previewCall())) as Record<string, unknown>
}

describe("the recording", () => {
  test("names this package, the two aliases, and its registered namespace", () => {
    expect(fixture["plugin"]).toBe("@we-the-rebel-alliance/inference-plugin")
    expect(fixture["accounts"]["aliases"]).toEqual(["work", "personal"])
    expect(fixture["namespace"]).toBe(manifest.plugin.summary)
    expect(fixture["accounts"]["required"]).toEqual({ method: "probe", code: "ACCOUNT_REQUIRED" })
    expect(fixture["accounts"]["unknown"]).toEqual({ method: "probe", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" })
  })

  test("every recorded RPC input is a valid input for its preview method", () => {
    expect(ExtractInput.safeParse(fixture["rpc"]["inputs"]["plan_extract"]).success).toBe(true)
    expect(DecideInput.safeParse(fixture["rpc"]["inputs"]["plan_decide"]).success).toBe(true)
  })

  test("the actual fixture records no private request and its preview answers fit the public plan schema", () => {
    const publicPlan = z.fromJSONSchema(PLAN_ANSWER_OUTPUT)
    for (const recorded of fixture["actions"] as { id: string; preview: { answer: Record<string, unknown> } }[]) {
      expect({ id: recorded.id, request: Object.hasOwn(recorded.preview.answer, "request") }).toEqual({ id: recorded.id, request: false })
      expect(Object.keys(recorded.preview.answer).sort()).toEqual(["changes", "cost", "output", "trust"])
      expect(recorded.preview.answer["trust"]).toBe("untrusted")
      const action = manifest.actions.find((entry) => entry.id === recorded.id)!
      expect({ id: recorded.id, publicPlan: publicPlan.safeParse({ planId: "plan_fixture", method: action.commit, ...recorded.preview.answer }).success }).toEqual({ id: recorded.id, publicPlan: true })
    }
  })

  test("every action is recorded with a preview and a commit, and its preview is the handler's own answer", async () => {
    expect(fixture["actions"].map((recorded: { id: string }) => recorded.id)).toEqual(manifest.actions.map((action) => action.id))
    for (const action of manifest.actions) {
      const recorded = fixture["actions"].find((entry: { id: string }) => entry.id === action.id) as {
        preview: { answer: { output: unknown; changes: unknown; trust: unknown } }
        commit: { answer: unknown }
      }
      const answer = await preview(action.preview as "plan_extract" | "plan_decide", fixture["rpc"]["inputs"][action.preview])
      expect(recorded.preview.answer.output).toEqual(answer["output"])
      expect(recorded.preview.answer.changes).toEqual(answer["changes"])
      expect(recorded.preview.answer.trust).toBe("untrusted")
      expect(recorded.commit.answer).toBeDefined()
    }
  })

  test("the recorded grants verify as the kit will replay them: one valid and four refusals", async () => {
    const publicKey = fixture["grants"]["publicKey"] as string
    expect(publicKey).toContain("BEGIN PUBLIC KEY")
    const seen = new Set<string>()
    let verified = false
    for (const item of fixture["grants"]["cases"] as {
      token: string
      input: unknown
      request: Record<string, unknown>
      store: { used: string[] }
      expect: { ok: boolean; code?: string }
    }[]) {
      const used = new Set(item.store.used)
      const outcome = await verifyGrant({
        ...item.request,
        grant: item.token,
        input: item.input,
        keys: { keys: { host_fixture: publicKey } },
        store: {
          async consume(claims: { readonly jti: string }) {
            if (used.has(claims.jti)) return false
            used.add(claims.jti)
            return true
          },
        },
      } as never)
      if (item.expect.ok) {
        expect(outcome.ok).toBe(true)
        verified = true
        continue
      }
      expect(outcome.ok ? undefined : String(outcome.code)).toBe(item.expect.code)
      if (!outcome.ok) seen.add(String(outcome.code))
    }
    expect(verified).toBe(true)
    expect([...seen].sort()).toEqual(["GRANT_AUDIENCE_MISMATCH", "GRANT_DIGEST_MISMATCH", "GRANT_EXPIRED", "GRANT_REPLAYED"])
  })
})

describe("the recorded status", () => {
  test("is what the status handler answers with two aliases and neither signed in", async () => {
    const answer = await createHandlers(deps()).status!.run({}, { unguardedAgents: async () => ({ ok: true, agents: [] }) } as unknown as MethodCall)
    expect(answer).toEqual(fixture["events"]["status"])
  })
})

describe("the recorded account nudge", () => {
  test("probe emits account/needs_sign_in, then refuses with NEEDS_SIGN_IN", async () => {
    const emitted: unknown[] = []
    const bus = { name: "inference", emit: async (event: string, data: unknown) => (emitted.push({ event, data }), { ok: true }) } as never
    const call = { account: "work", bus, traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", unguardedAgents: async () => ({ ok: true, agents: [] }) } as unknown as MethodCall
    const probe = createHandlers(deps()).probe!
    await expect(probe.run({}, call)).rejects.toThrow(/^NEEDS_SIGN_IN:/)
    expect(emitted).toEqual([{ event: "account", data: { account: "work", state: "needs_sign_in" } }])
    expect(fixture["events"]["emitted"]).toEqual(["account"])
  })
})

describe("two accounts on the real host", () => {
  // Starting the embedded OpenCode 2.6.7 host inside the test takes longer than bun's five-second default on a busy
  // runner, and this is the only test in the file that starts it.
  test(
    "a missing account is ACCOUNT_REQUIRED, an unknown one is ACCOUNT_UNKNOWN, and a known one needs its sign-in",
    async () => {
      const run = await createHost({ directory: ROOT, version: "2.6.7", pluginId: "inference", options: { access: "all", accounts: { work: {}, personal: {} } } })
      try {
        expect(run.failure).toBeUndefined()
        expect(run.refusal).toBeUndefined()
        const missing = await run.call("probe", {})
        expect(missing.ok ? undefined : missing.code).toBe("ACCOUNT_REQUIRED")
        const unknown = await run.call("probe", { account: "nobodyhere" })
        expect(unknown.ok ? undefined : unknown.code).toBe("ACCOUNT_UNKNOWN")
        const known = await run.call("probe", { account: "work" })
        expect(known.ok).toBe(false)
        expect(known.ok === false ? known.code : undefined).toBe("NEEDS_SIGN_IN")
      } finally {
        await run.close()
      }
    },
    60_000,
  )
})
