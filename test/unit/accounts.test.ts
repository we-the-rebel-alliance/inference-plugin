import { describe, expect, test } from "bun:test"
import { accountsOf, resolveAccount } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { register as registerAccounts, type AccountListEntry, type AccountsHost, type InferenceAccountsRegistration } from "../../src/accounts.js"
import { loadConfig } from "../../src/domain/config.js"
import { createHandlers } from "../../src/handlers/index.js"
import { OPENROUTER_CAPABILITIES } from "../../src/provider/capabilities.js"
import type { OperationRuntime } from "../../src/runtime/operation.js"
import { manifestOf } from "../support/manifest.js"

const manifest = manifestOf()

describe("multi-account registration, listing, resolution and revocation", () => {
  test("default, work and personal register, list without resolving secrets, resolve and revoke independently", async () => {
    const options = { accounts: { default: {}, work: {}, personal: {} } }
    const integrations = new Map<string, { name: string }>()
    const methods: { integrationID: string; method: { type: string; label?: string } }[] = []
    const connections = new Map<string, { type: "credential"; id: string; label: string; method: "key"; status?: { status: "needs_auth"; message: string } }>([
      ["inference", { type: "credential", id: "cred_default", label: "Default\nKey", method: "key" }],
      ["inference-work", { type: "credential", id: "cred_work", label: "Work Key", method: "key" }],
      ["inference-personal", { type: "credential", id: "cred_personal", label: "Personal Key", method: "key" }],
    ])
    let resolveCalls = 0
    let pushEvent: ((event: unknown) => void) | undefined
    let readyResolve: (() => void) | undefined
    const ready = new Promise<void>((resolve) => {
      readyResolve = resolve
    })
    let ended = false
    const revoked: { alias: string; scope?: string }[] = []

    const host: AccountsHost = {
      mcp: {
        transform: async () => ({ dispose: async () => undefined }) as never,
      },
      integration: {
        transform: async (callback) => {
          callback({
            list: () => [],
            get: () => undefined,
            update: (id: string, update: (integration: { id: string; name: string }) => void) => {
              const draft = { id, name: "" }
              update(draft)
              integrations.set(id, { name: draft.name })
            },
            remove: () => undefined,
            method: {
              list: () => [],
              update: (item: { integrationID: string; method: { type: string; label?: string } }) => {
                methods.push(item)
              },
              remove: () => undefined,
            },
          } as never)
          return { dispose: async () => undefined } as never
        },
        connection: {
          active: async (integrationID: string) => connections.get(integrationID) as never,
          resolve: async () => {
            resolveCalls += 1
            return undefined
          },
          status: async () => undefined,
        },
      },
      event: {
        subscribe: (({ signal }: { readonly signal?: AbortSignal }) => ({
          [Symbol.asyncIterator]() {
            return {
              next: () =>
                new Promise((resolve) => {
                  if (signal?.aborted) {
                    ended = true
                    resolve({ value: undefined, done: true })
                    return
                  }
                  pushEvent = (event) => resolve({ value: event, done: false })
                  readyResolve?.()
                  signal?.addEventListener(
                    "abort",
                    () => {
                      ended = true
                      resolve({ value: undefined, done: true })
                    },
                    { once: true },
                  )
                }),
            }
          },
        })) as never,
      },
    }

    const registration: InferenceAccountsRegistration = await registerAccounts(host, manifest, options, {
      onRevoke: (alias, scope) => {
        revoked.push(scope === undefined ? { alias } : { alias, scope })
      },
    })

    try {
      expect(registration.problems).toEqual([])
      expect([...integrations.keys()].sort()).toEqual(["inference", "inference-personal", "inference-work"])
      expect(methods.map((item) => [item.integrationID, item.method.type]).sort()).toEqual([
        ["inference", "key"],
        ["inference-personal", "key"],
        ["inference-work", "key"],
      ])

      const plan = accountsOf(manifest, options)
      expect(plan.ok).toBe(true)
      if (!plan.ok) return

      expect(resolveAccount(plan.value.accounts, {})).toMatchObject({ ok: false, code: "ACCOUNT_REQUIRED" })
      expect(resolveAccount(plan.value.accounts, { account: "nobody" })).toMatchObject({ ok: false, code: "ACCOUNT_UNKNOWN" })
      expect(resolveAccount(plan.value.accounts, { account: "default" })).toEqual({ ok: true, alias: "default" })
      expect(resolveAccount(plan.value.accounts, { account: "work" })).toEqual({ ok: true, alias: "work" })
      expect(resolveAccount(plan.value.accounts, { account: "personal" })).toEqual({ ok: true, alias: "personal" })

      const handlers = createHandlers({
        manifest,
        version: "0.0.10",
        hostVersion: "2.5.1",
        config: loadConfig(options),
        fixture: OPENROUTER_CAPABILITIES,
        profiles: plan.value.accounts,
        accountProblems: registration.problems,
        integration: host.integration as never,
        operation: {} as OperationRuntime,
      })

      const listed = (await handlers.accounts_list!.run({}, {} as never)) as { accounts: readonly AccountListEntry[]; trust: string }
      expect(resolveCalls).toBe(0)
      expect(listed).toEqual({
        accounts: [
          { account: "default", integration: "inference", credentialID: "cred_default", label: "Default Key", active: true },
          { account: "work", integration: "inference-work", credentialID: "cred_work", label: "Work Key", active: true },
          { account: "personal", integration: "inference-personal", credentialID: "cred_personal", label: "Personal Key", active: true },
        ],
        trust: "untrusted",
      })
      await expect(handlers.accounts_list!.run({ extra: true }, {} as never)).rejects.toThrow(/^INPUT_INVALID:/)

      // Explicit per-alias revoke clears only work.
      await registration.revoke("work")
      expect(revoked).toHaveLength(1)
      expect(revoked[0]?.alias).toBe("work")
      expect(revoked[0]?.scope).toMatch(/^openrouter:[0-9a-f]{16}$/)

      // Event-stream credential drop on personal revokes only personal.
      await ready
      connections.delete("inference-personal")
      pushEvent?.({ type: "credential.updated", data: {} })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(revoked.map((entry) => entry.alias)).toEqual(["work", "personal"])

      const after = (await handlers.accounts_list!.run({}, {} as never)) as { accounts: readonly AccountListEntry[] }
      expect(after.accounts.map((entry) => [entry.account, entry.active])).toEqual([
        ["default", true],
        ["work", true],
        ["personal", false],
      ])
    } finally {
      await registration.dispose()
      expect(ended).toBe(true)
    }
  })
})
