// A real embedded OpenCode 2.6.7 SDK host for the release probes. It loads the built package through the host's own
// plugin configuration, connects synthetic accounts, and runs plugin methods through the registered RPC door. The
// parent test owns the loopback gateway and the separate process restarts; this file never talks to a provider.
import { mkdirSync } from "node:fs"
import { OpenCode } from "@opencode/sdk"
import { resolve } from "@opencode/plugin/host"
import { waitForActivation } from "@we-the-rebel-alliance/plugin-contract/kit"

export interface HostRule {
  readonly action: string
  readonly resource: string
  readonly effect: "allow" | "ask" | "deny"
}

export interface HostStep {
  readonly method: string
  readonly input?: Record<string, unknown>
  readonly planId?: string
  readonly planIdFromStep?: number
  readonly sessionRules?: readonly HostRule[]
  readonly ask?: "approve" | "reject" | "none"
}

export interface HostJob {
  readonly repo: string
  readonly project: string
  readonly options: Record<string, unknown>
  readonly connect?: readonly string[]
  readonly steps: readonly HostStep[]
}

export interface HostAsk {
  readonly action: string
  readonly resources: readonly string[]
  readonly decision: "approve" | "reject"
}

export interface HostStepResult {
  readonly ok: boolean
  readonly method: string
  readonly planId?: string
  readonly output?: unknown
  readonly code?: string
  readonly message?: string
  readonly next?: string
  readonly asks?: readonly HostAsk[]
}

export interface HostResult {
  readonly status: unknown
  readonly hostVersion: string | null
  readonly plugin: unknown
  readonly pluginEntry: string | null
  readonly steps: readonly HostStepResult[]
}

interface SdkHost {
  readonly sessions: {
    create(input: Record<string, unknown>): Promise<{ readonly id: string }>
    prompt(input: Record<string, unknown>): Promise<unknown>
  }
  readonly plugin: {
    list(input: Record<string, unknown>): Promise<{ readonly data?: readonly { readonly id?: string; readonly source?: unknown; readonly features?: unknown; readonly state?: unknown }[] }>
  }
  readonly integration: { readonly connect: { readonly key: (input: Record<string, unknown>) => Promise<void> } }
  readonly permission: {
    list(input: Record<string, unknown>): Promise<unknown>
    reply(input: Record<string, unknown>): Promise<void>
  }
  readonly rpc: { call(input: Record<string, unknown>): Promise<{ readonly output?: unknown }> }
  close(): Promise<void>
}

async function connectKey(host: SdkHost, project: string, alias: string): Promise<void> {
  const integrationID = alias === "default" ? "inference" : `inference-${alias}`
  await host.integration.connect.key({
    integrationID,
    key: `synthetic-${alias}-key`,
    location: { directory: project },
  })
}

async function callWithAsks(
  host: SdkHost,
  sessionID: string,
  mode: HostStep["ask"],
  run: () => Promise<unknown>,
): Promise<{ readonly ok: boolean; readonly value?: unknown; readonly error?: unknown; readonly asks: readonly HostAsk[] }> {
  if (mode === undefined || mode === "none") {
    try {
      return { ok: true, value: await run(), asks: [] }
    } catch (error) {
      return { ok: false, error, asks: [] }
    }
  }
  const seen = new Set<string>()
  const asks: HostAsk[] = []
  let stopped = false
  const loop = (async () => {
    while (!stopped) {
      const listed = await host.permission.list({ sessionID }).catch(() => [])
      const wrapped = typeof listed === "object" && listed !== null && "data" in listed ? (listed as { readonly data?: unknown }).data : undefined
      const rows = Array.isArray(listed) ? listed : Array.isArray(wrapped) ? wrapped : []
      for (const row of rows as { readonly id: string; readonly action?: unknown; readonly resources?: unknown }[]) {
        if (typeof row.id !== "string" || seen.has(row.id)) continue
        seen.add(row.id)
        const decision = mode === "approve" ? "approve" : "reject"
        asks.push({
          action: typeof row.action === "string" ? row.action : "",
          resources: Array.isArray(row.resources) ? row.resources.filter((item): item is string => typeof item === "string") : [],
          decision,
        })
        await host.permission
          .reply({
            sessionID,
            requestID: row.id,
            decision: mode === "approve" ? "once" : "reject",
            ...(mode === "reject" ? { message: "synthetic decline" } : {}),
          })
          .catch(() => undefined)
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 5))
    }
  })()
  let outcome: { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: unknown }
  try {
    outcome = { ok: true, value: await run() }
  } catch (error) {
    outcome = { ok: false, error }
  } finally {
    stopped = true
    await loop
  }
  return { ...outcome, asks }
}

function stepResult(method: string, outcome: { readonly ok: boolean; readonly value?: unknown; readonly error?: unknown; readonly asks: readonly HostAsk[] }, planId?: string): HostStepResult {
  if (outcome.ok) {
    const output = outcome.value
    const captured =
      planId ??
      (typeof output === "object" && output !== null && typeof (output as { planId?: unknown }).planId === "string"
        ? (output as { planId: string }).planId
        : undefined)
    return {
      ok: true,
      method,
      ...(captured === undefined ? {} : { planId: captured }),
      ...(output === undefined ? {} : { output }),
      ...(outcome.asks.length === 0 ? {} : { asks: outcome.asks }),
    }
  }
  const error = outcome.error as { readonly data?: { readonly code?: unknown; readonly next?: unknown }; readonly type?: unknown; readonly message?: unknown } | undefined
  const code =
    typeof error?.data?.code === "string" ? error.data.code : typeof error?.type === "string" ? error.type : "UNAVAILABLE"
  return {
    ok: false,
    method,
    code,
    ...(typeof error?.message === "string" ? { message: error.message } : {}),
    ...(typeof error?.data?.next === "string" ? { next: error.data.next } : {}),
    ...(outcome.asks.length === 0 ? {} : { asks: outcome.asks }),
  }
}

export async function runHostJob(job: HostJob): Promise<HostResult> {
  mkdirSync(job.project, { recursive: true })
  const entry = resolve({ directory: job.repo }).server
  const host = await OpenCode.create({
    config: {
      directory: job.project,
      content: JSON.stringify({ plugins: [{ package: job.repo, options: job.options }] }),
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
    await anyHost.sessions
      .prompt({ sessionID: activation.id, text: "activate the inference plugin", delivery: "queue" })
      .catch(() => undefined)
    await waitForActivation({
      isActive: async () => {
        const listed = await anyHost.plugin.list({ location: { directory: job.project } }).catch(() => undefined)
        return listed?.data?.some((item: { readonly id?: string }) => item.id === "inference") ?? false
      },
      timeoutMs: 20_000,
    })
    const plugins = (await anyHost.plugin.list({ location: { directory: job.project } }).catch(() => undefined))?.data ?? []
    const plugin = plugins.find((item: { readonly id?: string }) => item.id === "inference") ?? null
    if (plugin === null) throw new Error("the inference plugin did not register in the SDK host")

    for (const alias of job.connect ?? []) await connectKey(anyHost, job.project, alias)

    const sessions = new Map<string, string>()
    const sessionFor = async (rules: readonly HostRule[] = []): Promise<string> => {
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
    const call = async (sessionID: string, method: string, input: unknown): Promise<unknown> => {
      const answer = await anyHost.rpc.call({
        rpcID: "inference",
        method,
        input: { sessionID, input },
        location: { directory: job.project },
      })
      return answer?.output
    }
    const defaultSession = await sessionFor([])
    const status = await call(defaultSession, "status", {})
    const hostVersion =
      typeof status === "object" && status !== null && typeof (status as { host?: { version?: unknown } }).host?.version === "string"
        ? (status as { host: { version: string } }).host.version
        : null

    const results: HostStepResult[] = []
    for (const [index, step] of job.steps.entries()) {
      const sessionID = await sessionFor(step.sessionRules)
      const planId =
        step.planId ??
        (step.planIdFromStep === undefined
          ? undefined
          : results[step.planIdFromStep]?.planId)
      if (step.planIdFromStep !== undefined && planId === undefined) {
        throw new Error(`step ${index} references a planId that step ${step.planIdFromStep} did not answer`)
      }
      const input =
        planId === undefined
          ? (step.input ?? {})
          : ({ ...(step.input ?? {}), planId } as Record<string, unknown>)
      const outcome = await callWithAsks(anyHost, sessionID, step.ask, () => call(sessionID, step.method, input))
      results.push(stepResult(step.method, outcome, planId))
    }

    return {
      status,
      hostVersion,
      plugin: { id: plugin.id, source: plugin.source, features: plugin.features, state: plugin.state },
      pluginEntry: entry === undefined ? null : String(entry),
      steps: results,
    }
  } finally {
    await anyHost.close().catch(() => undefined)
  }
}

if (import.meta.main) {
  const raw = process.argv[2]
  if (raw === undefined) {
    console.error("SDK_HOST_FATAL the job JSON is missing")
    process.exit(1)
  }
  try {
    const job = JSON.parse(raw) as HostJob
    const result = await runHostJob(job)
    console.log(`SDK_HOST_RESULT ${JSON.stringify(result)}`)
    process.exit(0)
  } catch (error) {
    console.error(`SDK_HOST_FATAL ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
