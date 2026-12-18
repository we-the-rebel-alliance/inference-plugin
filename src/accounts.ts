import type { Plugin } from "@opencode/plugin"
import { accountName, accountsOf, registerAccounts, type AccountProfile, type AccountSignal, type AccountsRegistration } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { PLUGIN_NAME } from "./domain/ids.js"
import { scopeOf } from "./provider/http.js"

// The profile and credential wiring, through the contract's accounts module. One OpenCode integration per alias, named
// `inference` for `default` and `inference-<alias>` otherwise, each holding one Models gateway credential as a `key` auth method.
// A profile has no fields: the key belongs to the alias, and nothing about the provider is configured per account.

/** The integration id one alias signs in to. The transport resolves the key from exactly this id. */
export const integrationName = (alias: string) => accountName(PLUGIN_NAME, alias)

/** The part of the integration domain the connection state reads: presence and status, never the key. */
export type ConnectionHost = Pick<Plugin.Context["integration"], "connection">
type Connection = NonNullable<Awaited<ReturnType<ConnectionHost["connection"]["active"]>>>

/** The part of the host context the account wiring uses. */
export type AccountsHost = {
  readonly mcp: Pick<Plugin.Context["mcp"], "transform">
  readonly integration: Pick<Plugin.Context["integration"], "transform" | "connection">
  readonly event?: Pick<Plugin.Context["event"], "subscribe"> | undefined
}

/** Non-secret per-alias summary returned by `accounts_list`. */
export interface AccountListEntry {
  readonly account: string
  readonly integration: string
  readonly credentialID?: string
  readonly label?: string
  readonly active: boolean
}

/** Registration result with per-alias `revoke` cleanup and watcher disposal. */
export interface InferenceAccountsRegistration extends AccountsRegistration {
  revoke(alias: string): Promise<void>
  dispose(): Promise<void>
}

interface RegisterHooks {
  readonly onRevoke?: (alias: string, scope?: string) => void | Promise<void>
}

const WATCHED_EVENTS = ["integration.updated", "credential.updated", "credential.switched"] as const

function sanitizeLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const clean = raw.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 200)
  return clean === "" ? undefined : clean
}

const connectionKey = (connection: Connection): string =>
  connection.type === "credential" ? `credential:${connection.id}` : `env:${connection.name}`

/** Read one alias's non-secret connection details without mutating active credentials or resolving the key. */
export async function accountDetailsFor(integration: ConnectionHost, alias: string): Promise<AccountListEntry> {
  const integrationID = integrationName(alias)
  const activeConn = await integration.connection.active(integrationID).catch(() => undefined)
  let credentialID: string | undefined
  let label: string | undefined
  if (activeConn?.type === "credential") {
    if (typeof activeConn.id === "string" && activeConn.id !== "") credentialID = activeConn.id
    label = sanitizeLabel(activeConn.label)
  } else if (activeConn?.type === "env") {
    label = sanitizeLabel(activeConn.name)
  }
  const active = activeConn !== undefined && !activeConn.status
  return {
    account: alias,
    integration: integrationID,
    ...(credentialID === undefined ? {} : { credentialID }),
    ...(label === undefined ? {} : { label }),
    active,
  }
}

/** Registers one integration per alias, its key auth method, per-alias revoke cleanup and disconnect watcher. */
export async function register(
  context: AccountsHost,
  manifest: Manifest,
  options: Readonly<Record<string, unknown>> | undefined,
  hooks: RegisterHooks = {},
): Promise<InferenceAccountsRegistration> {
  const registration = await registerAccounts(context, {
    manifest,
    ...(options === undefined ? {} : { options }),
    auth: (account: AccountProfile, integrationID: string) => [
      { integrationID, method: { type: "key", label: `Models gateway key for the ${account.alias} account` } },
    ],
  })

  const plan = accountsOf(manifest, options ?? {})
  const aliases = plan.ok ? plan.value.accounts.map((account) => account.alias) : []
  const lastConnections = new Map<string, { readonly key: string; readonly scope: string }>()

  const revoke = async (alias: string): Promise<void> => {
    if (!aliases.includes(alias)) return
    let scope = lastConnections.get(alias)?.scope
    if (scope === undefined) {
      const conn = await context.integration.connection.active(integrationName(alias)).catch(() => undefined)
      if (conn) scope = scopeOf(conn)
    }
    lastConnections.delete(alias)
    await hooks.onRevoke?.(alias, scope)
  }

  const checkAlias = async (alias: string): Promise<void> => {
    const conn = await context.integration.connection.active(integrationName(alias)).catch(() => undefined)
    const current = conn && !conn.status ? { key: connectionKey(conn), scope: scopeOf(conn) } : undefined
    const previous = lastConnections.get(alias)
    if (current !== undefined) lastConnections.set(alias, current)
    else lastConnections.delete(alias)
    if (previous !== undefined && (current === undefined || previous.key !== current.key)) {
      await hooks.onRevoke?.(alias, previous.scope)
    }
  }

  const stopped = new AbortController()
  let watchTask: Promise<void> | undefined
  const subscribe = context.event?.subscribe
  if (subscribe !== undefined && aliases.length > 0) {
    for (const alias of aliases) {
      await checkAlias(alias).catch(() => undefined)
    }
    watchTask = (async () => {
      try {
        for await (const _event of subscribe({ types: [...WATCHED_EVENTS], signal: stopped.signal })) {
          if (stopped.signal.aborted) break
          for (const alias of aliases) {
            if (stopped.signal.aborted) break
            await checkAlias(alias).catch(() => undefined)
          }
        }
      } catch {
        // Subscription errors never break plugin lifecycle.
      }
    })()
  }

  return {
    ...registration,
    revoke,
    async dispose() {
      stopped.abort()
      await watchTask?.catch(() => undefined)
    },
  }
}

/**
 * One alias's state, from its active connection. The key is never resolved. A connection OpenCode reports a problem
 * for is an `error` (its saved key is not usable); no connection is `needs_sign_in`.
 */
export async function accountSignal(integration: ConnectionHost, alias: string): Promise<AccountSignal> {
  try {
    const connection = await integration.connection.active(integrationName(alias))
    if (!connection) return { state: "needs_sign_in" }
    if (connection.status) return { state: "error", reason: "OpenCode reports a problem with this account's saved key." }
    return { state: "ready" }
  } catch {
    return { state: "error", reason: "OpenCode did not report this account's connection." }
  }
}

/**
 * Every alias's state, in the options' order. An alias with no connection is left out: `accountStatuses` answers its
 * own "Not signed in yet." for a missing signal, so the sentence is the contract module's, not a copy.
 */
export async function accountSignals(integration: ConnectionHost, profiles: readonly AccountProfile[]): Promise<Readonly<Record<string, AccountSignal>>> {
  const entries = await Promise.all(profiles.map(async (profile) => [profile.alias, await accountSignal(integration, profile.alias)] as const))
  return Object.fromEntries(entries.filter(([, signal]) => signal.state !== "needs_sign_in"))
}

/**
 * The owner a probe reports, without reading the key. OpenCode knows which integration is signed in, not whose
 * Models account the key belongs to, so `verified` is false: the probe proves the credential is present and usable
 * by OpenCode, never the account behind it.
 */
export function ownerOf(alias: string) {
  const name = integrationName(alias)
  return { id: `integration:${name}`, label: `${name} (Models gateway key)`, verified: false as const }
}
