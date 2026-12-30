// The four release probes and their acceptance cases on the built package in the real embedded OpenCode 2.6.7 SDK host.
//
// Every host step runs in a separate process through the host's package loader and registered RPC door, with its own
// throwaway XDG roots. A loopback HTTP server is the Models gateway stand-in: it counts every request, accepts the two
// reviewed paths with invented bodies, and can drop a success response after accepting the effect. No test calls a real
// provider, model, credential, user document or stock host binary.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { createServer, type Server } from "node:http"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { HostJob, HostResult } from "../support/sdk-plugin-host.js"
import { tempRoot } from "../support/temp.js"

setDefaultTimeout(300_000)
const REPO = fileURLToPath(new URL("../../", import.meta.url))
const CHILD = fileURLToPath(new URL("../support/sdk-plugin-host.ts", import.meta.url))
const SOURCE = "Invoice AB-72. Total EUR 120.00."
const DECISION_SOURCE = "Paid in full."
const START = [...SOURCE.slice(0, SOURCE.indexOf("120.00"))].length
const END = START + [..."120.00"].length

const CHAT = JSON.stringify({
  id: "chatcmpl-release-extract",
  object: "chat.completion",
  created: 1794000000,
  model: "deepseek-v4.1-flash",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: JSON.stringify({ fields: { total: { value: 120, exact: "120.00", confidence: 0.88, nullProbability: 0.01, span: [START, END] } } }),
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000012 },
})

const SYSTEM_ONE = JSON.stringify({
  id: "sys1-release-decide",
  model: "jev-1.14",
  api_version: "systemone/v1",
  answers: { paid: { type: "noul", noul: 0.12 } },
  usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
})

interface Gateway {
  readonly origin: string
  readonly records: { readonly path: string; readonly authorization?: string }[]
  readonly counts: { requests: number; effects: number; charges: number; chargeMicros: number }
  setMode(mode: "accept" | "drop"): void
  reset(): void
  close(): Promise<void>
}

async function startGateway(): Promise<Gateway> {
  const records: { path: string; authorization?: string }[] = []
  const counts = { requests: 0, effects: 0, charges: 0, chargeMicros: 0 }
  let mode: "accept" | "drop" = "accept"
  const server: Server = createServer((request, response) => {
    request.resume()
    request.on("end", () => {
      const path = request.url ?? ""
      records.push({ path, ...(typeof request.headers.authorization === "string" ? { authorization: request.headers.authorization } : {}) })
      counts.requests++
      const known = path === "/v1/chat/completions" || path === "/v1/systemone"
      if (known) {
        counts.effects++
        counts.charges++
        counts.chargeMicros += path === "/v1/chat/completions" ? 12 : 4
      }
      if (mode === "drop" && known) {
        request.socket.destroy()
        return
      }
      if (path === "/v1/chat/completions") {
        response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_release_extract" })
        response.end(CHAT)
        return
      }
      if (path === "/v1/systemone") {
        response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_release_decide" })
        response.end(SYSTEM_ONE)
        return
      }
      response.writeHead(404, { "content-type": "application/json" })
      response.end('{"error":"unexpected synthetic route"}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    records,
    counts,
    setMode(next) {
      mode = next
    },
    reset() {
      records.length = 0
      counts.requests = 0
      counts.effects = 0
      counts.charges = 0
      counts.chargeMicros = 0
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

interface Scenario {
  readonly root: string
  readonly project: string
  readonly envRoot: string
  readonly env: NodeJS.ProcessEnv
}

const CACHE_ROOT = join(tempRoot("release-probes-cache"), "cache")
const SCENARIOS: Scenario[] = []
mkdirSync(CACHE_ROOT, { recursive: true })

function makeScenario(name: string): Scenario {
  const root = tempRoot(`release-probes-${name}`)
  const project = join(root, "project")
  const envRoot = join(root, "env")
  const dirs = ["home", "state", "data", "config", "tmp"] as const
  mkdirSync(project, { recursive: true })
  for (const dir of dirs) mkdirSync(join(envRoot, dir), { recursive: true })
  const scenario: Scenario = {
    root,
    project,
    envRoot,
    env: {
      ...process.env,
      HOME: join(envRoot, "home"),
      TMPDIR: join(envRoot, "tmp"),
      XDG_STATE_HOME: join(envRoot, "state"),
      XDG_DATA_HOME: join(envRoot, "data"),
      XDG_CONFIG_HOME: join(envRoot, "config"),
      XDG_CACHE_HOME: CACHE_ROOT,
    },
  }
  SCENARIOS.push(scenario)
  return scenario
}

async function runHost(job: Omit<HostJob, "repo" | "project">, scenario: Scenario): Promise<HostResult> {
  const child = Bun.spawn([process.execPath, CHILD, JSON.stringify({ ...job, repo: REPO, project: scenario.project })], {
    cwd: REPO,
    env: scenario.env,
    stdout: "pipe",
    stderr: "pipe",
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill()
  }, 45_000)
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  clearTimeout(timer)
  if (timedOut) throw new Error("the SDK host child did not finish within 45 seconds")
  if (code !== 0) throw new Error(`the SDK host child failed (${code}):\n${stderr}\n${stdout}`)
  const line = stdout.split("\n").find((entry) => entry.startsWith("SDK_HOST_RESULT "))
  if (line === undefined) throw new Error(`the SDK host child printed no result:\n${stdout}\n${stderr}`)
  return JSON.parse(line.slice("SDK_HOST_RESULT ".length)) as HostResult
}

function pluginJournal(scenario: Scenario): Record<string, unknown>[] {
  const base = join(scenario.envRoot, "state", "inference-plugin", "journals")
  if (!existsSync(base)) return []
  const records: Record<string, unknown>[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name === "journal.json") {
        const document = JSON.parse(readFileSync(path, "utf8")) as { readonly records?: Record<string, unknown>[] }
        if (Array.isArray(document.records)) records.push(...document.records)
      }
    }
  }
  walk(base)
  return records
}


function step(result: HostResult, index: number): HostResult["steps"][number] {
  const found = result.steps[index]
  if (found === undefined) throw new Error(`missing step ${index}`)
  return found
}

function planIdOf(result: HostResult, index: number): string {
  const found = step(result, index).planId
  if (found === undefined) throw new Error(`step ${index} answered no planId`)
  return found
}

const ITEMS = [
  {
    action: "inference.extract",
    planMethod: "plan_extract",
    commitMethod: "commit_extract",
    path: "/v1/chat/completions",
    cost: "0.000012",
    micros: 12,
    input: {
      account: "work",
      profile: "extract-typed",
      source: { kind: "text", text: SOURCE },
      fields: { total: { type: "number", decimals: 2 } },
    },
  },
  {
    action: "inference.decide",
    planMethod: "plan_decide",
    commitMethod: "commit_decide",
    path: "/v1/systemone",
    cost: "0.000004",
    micros: 4,
    input: {
      account: "work",
      profile: "decide-text",
      source: { kind: "text", text: DECISION_SOURCE },
      questions: { paid: { type: "noul", prompt: "Is the invoice paid in full?" } },
    },
  },
] as const

let gateway: Gateway
beforeAll(async () => {
  gateway = await startGateway()
})
afterAll(async () => {
  await gateway?.close()
  for (const scenario of SCENARIOS) rmSync(scenario.root, { recursive: true, force: true })
  rmSync(join(CACHE_ROOT, ".."), { recursive: true, force: true })
})

describe("release probes on the built plugin in OpenCode 2.6.7", () => {
  for (const item of ITEMS) {
    test(`${item.commitMethod}: declined confirmation spends nothing; approval and replay after restart have one metered effect`, async () => {
      gateway.reset()
      gateway.setMode("accept")
      const scenario = makeScenario(`${item.commitMethod}-confirm-replay`)
      const options = { access: "ask-changes", accounts: { work: {}, personal: {} }, gatewayUrl: gateway.origin }

      const first = await runHost(
        {
          options,
          connect: ["work"],
          steps: [
            { method: item.planMethod, input: item.input },
            { method: item.commitMethod, planIdFromStep: 0, ask: "reject" },
          ],
        },
        scenario,
      )
      expect(first.hostVersion).toBe("2.6.7")
      expect(first.pluginEntry ?? "").toContain("dist/index.js")
      expect(first.plugin).toMatchObject({ id: "inference", source: { type: "local" }, features: { server: true }, state: { status: "active" } })
      expect(first.status).toMatchObject({
        host: { version: "2.6.7", range: "2.6.7" },
        accounts: expect.arrayContaining([{ alias: "work", state: "ready" }]),
      })

      const plan = step(first, 0)
      expect(plan.ok).toBe(true)
      expect(plan.planId).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(plan.output).toMatchObject({
        planId: plan.planId,
        method: item.commitMethod,
        output: { state: "planned", account: "work", origin: gateway.origin, host: "127.0.0.1" },
      })
      const planAnswer = plan.output as { readonly changes: readonly string[] }
      expect(planAnswer.changes.join(" ")).toContain("off this machine")
      expect(planAnswer.changes.join(" ")).toContain("charge that account")
      expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
      expect(pluginJournal(scenario)).toEqual([])

      const declined = step(first, 1)
      expect(declined.ok).toBe(false)
      expect(declined.code).toBe("PERMISSION_DENIED")
      expect(declined.asks).toContainEqual({
        action: `inference.${item.commitMethod}`,
        resources: expect.any(Array),
        decision: "reject",
      })
      expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
      expect(pluginJournal(scenario)).toEqual([])

      const approved = await runHost(
        {
          options,
          connect: ["work"],
          steps: [{ method: item.commitMethod, planId: plan.planId, ask: "approve" }],
        },
        scenario,
      )
      const approvedStep = step(approved, 0)
      expect(approvedStep.ok).toBe(true)
      expect(approvedStep.asks).toContainEqual({
        action: `inference.${item.commitMethod}`,
        resources: expect.any(Array),
        decision: "approve",
      })
      const committed = approvedStep.output as {
        readonly trust: string
        readonly output: {
          readonly operationId: string
          readonly usage: { readonly charges: readonly { readonly party: string; readonly currency: string; readonly amount: string; readonly basis: string }[]; readonly costStatus: string }
          readonly trace: { readonly providerRequestId?: string; readonly attempts: number; readonly cacheHit: boolean }
        }
      }
      expect(committed.trust).toBe("untrusted")
      expect(committed.output.operationId).toMatch(/^op_[0-9a-f-]{36}$/)
      expect(committed.output.usage).toMatchObject({
        charges: [{ party: "platform", currency: "USD", amount: item.cost, basis: "reported" }],
        costStatus: "known",
      })
      expect(committed.output.trace).toMatchObject({ attempts: 1, cacheHit: false })
      expect(gateway.counts).toEqual({ requests: 1, effects: 1, charges: 1, chargeMicros: item.micros })
      expect(gateway.records).toEqual([{ path: item.path, authorization: "Bearer synthetic-work-key" }])
      const recordsAfterApproval = pluginJournal(scenario)
      expect(recordsAfterApproval).toHaveLength(1)
      expect(recordsAfterApproval[0]).toMatchObject({
        id: committed.output.operationId,
        state: "completed",
        reservation: { status: "settled" },
        costStatus: "known",
      })

      const replayed = await runHost(
        {
          options,
          connect: ["work"],
          steps: [{ method: item.commitMethod, planId: plan.planId, ask: "approve" }],
        },
        scenario,
      )
      const replayedStep = step(replayed, 0)
      expect(replayedStep.ok).toBe(true)
      expect(replayedStep.output).toEqual(approvedStep.output)
      expect(gateway.counts).toEqual({ requests: 1, effects: 1, charges: 1, chargeMicros: item.micros })
      expect(pluginJournal(scenario)).toEqual(recordsAfterApproval)
    })

    test(`${item.commitMethod}: an RPC ask rule rejected and a deny rule both refuse with no gateway request`, async () => {
      gateway.reset()
      gateway.setMode("accept")
      const scenario = makeScenario(`${item.commitMethod}-rpc-confirmation`)
      const options = { access: "all", accounts: { work: {}, personal: {} }, gatewayUrl: gateway.origin }
      const action = `inference.${item.commitMethod}`
      const result = await runHost(
        {
          options,
          connect: ["work"],
          steps: [
            { method: item.planMethod, input: item.input },
            {
              method: item.commitMethod,
              planIdFromStep: 0,
              ask: "reject",
              sessionRules: [{ action, resource: "*", effect: "ask" }],
            },
            {
              method: item.commitMethod,
              planIdFromStep: 0,
              sessionRules: [{ action, resource: "*", effect: "deny" }],
            },
          ],
        },
        scenario,
      )
      expect(result.hostVersion).toBe("2.6.7")
      expect(step(result, 0).ok).toBe(true)
      const rejected = step(result, 1)
      expect(rejected.ok).toBe(false)
      expect(rejected.code).toBe("PERMISSION_DENIED")
      expect(rejected.asks).toContainEqual({ action, resources: expect.any(Array), decision: "reject" })
      const denied = step(result, 2)
      expect(denied.ok).toBe(false)
      expect(denied.code).toBe("PERMISSION_DENIED")
      expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
      expect(pluginJournal(scenario)).toEqual([])
    })

    test(`${item.commitMethod}: a dropped success response stays uncertain and replay after restart sends nothing`, async () => {
      gateway.reset()
      gateway.setMode("drop")
      const scenario = makeScenario(`${item.commitMethod}-dropped-response`)
      const options = { access: "all", accounts: { work: {}, personal: {} }, gatewayUrl: gateway.origin }

      const first = await runHost(
        {
          options,
          connect: ["work"],
          steps: [
            { method: item.planMethod, input: item.input },
            { method: item.commitMethod, planIdFromStep: 0 },
          ],
        },
        scenario,
      )
      expect(step(first, 0).ok).toBe(true)
      const planId = planIdOf(first, 0)
      const uncertain = step(first, 1)
      expect(uncertain.ok).toBe(false)
      expect(uncertain.code).toBe("UNAVAILABLE")
      expect(uncertain.message ?? "").toMatch(/was dispatched, but its outcome could not be confirmed/)
      expect(uncertain.next ?? "").toMatch(/Do not retry automatically/)
      expect(gateway.counts).toEqual({ requests: 1, effects: 1, charges: 1, chargeMicros: item.micros })
      expect(gateway.records).toEqual([{ path: item.path, authorization: "Bearer synthetic-work-key" }])
      const recordsAfterDrop = pluginJournal(scenario)
      expect(recordsAfterDrop).toHaveLength(1)
      expect(recordsAfterDrop[0]).toMatchObject({
        state: "submission_unknown",
        reservation: { status: "retained" },
        costStatus: "unknown",
        error: { code: "SUBMISSION_UNKNOWN" },
      })

      gateway.setMode("accept")
      const replayed = await runHost(
        { options, connect: ["work"], steps: [{ method: item.commitMethod, planId }] },
        scenario,
      )
      const replayStep = step(replayed, 0)
      expect(replayStep.ok).toBe(false)
      expect(replayStep.code).toBe("PLAN_USED")
      expect(replayStep.message ?? "").toMatch(/has an uncertain outcome/)
      expect(gateway.counts).toEqual({ requests: 1, effects: 1, charges: 1, chargeMicros: item.micros })
      expect(pluginJournal(scenario)).toEqual(recordsAfterDrop)
    })

    test(`${item.commitMethod}: changing the account destination or configured spend limit between plan and commit revalidates, and a fresh request works`, async () => {
      gateway.reset()
      gateway.setMode("accept")
      const second = await startGateway()
      try {
        second.reset()
        const scenario = makeScenario(`${item.commitMethod}-account-limit`)
        const original = { access: "all", accounts: { work: { gatewayUrl: gateway.origin }, personal: {} }, gatewayUrl: gateway.origin }
        const plans = await runHost(
          {
            options: original,
            connect: ["work"],
            steps: [
              { method: item.planMethod, input: item.input },
              { method: item.planMethod, input: item.input },
            ],
          },
          scenario,
        )
        expect(step(plans, 0).ok).toBe(true)
        expect(step(plans, 1).ok).toBe(true)
        const firstPlan = planIdOf(plans, 0)
        const secondPlan = planIdOf(plans, 1)
        expect(firstPlan).not.toBe(secondPlan)
        expect((step(plans, 0).output as { readonly output: { readonly origin: string } }).output.origin).toBe(gateway.origin)
        expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
        expect(second.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
        expect(pluginJournal(scenario)).toEqual([])

        const moved = await runHost(
          {
            options: { access: "all", accounts: { work: { gatewayUrl: second.origin }, personal: {} }, gatewayUrl: second.origin },
            connect: ["work"],
            steps: [{ method: item.commitMethod, planId: firstPlan }],
          },
          scenario,
        )
        const movedStep = step(moved, 0)
        expect(movedStep.ok).toBe(false)
        expect(movedStep.code).toBe("PLAN_INVALID")
        expect(movedStep.message ?? "").toMatch(/plan is not the one|preview answered/)
        expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
        expect(second.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
        expect(pluginJournal(scenario)).toEqual([])

        const limited = await runHost(
          {
            options: {
              access: "all",
              accounts: { work: { gatewayUrl: gateway.origin }, personal: {} },
              gatewayUrl: gateway.origin,
              spend: { requestUsd: "0.0000001", sessionUsd: "1.00", rolling24hUsd: "10.00" },
            },
            connect: ["work"],
            steps: [{ method: item.commitMethod, planId: secondPlan }],
          },
          scenario,
        )
        const limitedStep = step(limited, 0)
        expect(limitedStep.ok).toBe(false)
        expect(limitedStep.code).toBe("BUDGET_EXCEEDED")
        expect(limitedStep.message ?? "").toMatch(/estimated bound|per-request budget/)
        expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
        expect(second.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
        expect(pluginJournal(scenario)).toEqual([])

        const fresh = await runHost(
          {
            options: {
              access: "all",
              accounts: { work: { gatewayUrl: second.origin }, personal: {} },
              gatewayUrl: second.origin,
              spend: { requestUsd: "0.10", sessionUsd: "1.00", rolling24hUsd: "10.00" },
            },
            connect: ["work"],
            steps: [
              { method: item.planMethod, input: item.input },
              { method: item.commitMethod, planIdFromStep: 0 },
            ],
          },
          scenario,
        )
        expect(step(fresh, 0).ok).toBe(true)
        expect(step(fresh, 1).ok).toBe(true)
        expect((step(fresh, 0).output as { readonly output: { readonly origin: string } }).output.origin).toBe(second.origin)
        expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
        expect(second.counts).toEqual({ requests: 1, effects: 1, charges: 1, chargeMicros: item.micros })
        expect(second.records).toEqual([{ path: item.path, authorization: "Bearer synthetic-work-key" }])
        expect(pluginJournal(scenario).at(-1)).toMatchObject({ state: "completed", reservation: { status: "settled" }, costStatus: "known" })
      } finally {
        await second.close()
      }
    })

    test(`${item.commitMethod}: removing the planned account between plan and commit refuses the old plan and a fresh account works`, async () => {
      gateway.reset()
      gateway.setMode("accept")
      const scenario = makeScenario(`${item.commitMethod}-account-swap`)
      const original = { access: "all", accounts: { work: {}, personal: {} }, gatewayUrl: gateway.origin }
      const planned = await runHost(
        {
          options: original,
          connect: ["work"],
          steps: [{ method: item.planMethod, input: item.input }],
        },
        scenario,
      )
      expect(step(planned, 0).ok).toBe(true)
      const oldPlan = planIdOf(planned, 0)
      expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })

      const refused = await runHost(
        {
          options: { access: "all", accounts: { personal: {} }, gatewayUrl: gateway.origin },
          connect: ["personal"],
          steps: [{ method: item.commitMethod, planId: oldPlan }],
        },
        scenario,
      )
      expect(step(refused, 0).ok).toBe(false)
      expect(step(refused, 0).code).toBe("ACCOUNT_UNKNOWN")
      expect(gateway.counts).toEqual({ requests: 0, effects: 0, charges: 0, chargeMicros: 0 })
      expect(pluginJournal(scenario)).toEqual([])

      const fresh = await runHost(
        {
          options: { access: "all", accounts: { personal: {} }, gatewayUrl: gateway.origin },
          connect: ["personal"],
          steps: [
            { method: item.planMethod, input: { ...item.input, account: "personal" } },
            { method: item.commitMethod, planIdFromStep: 0 },
          ],
        },
        scenario,
      )
      expect(step(fresh, 0).ok).toBe(true)
      expect(step(fresh, 1).ok).toBe(true)
      expect(gateway.counts).toEqual({ requests: 1, effects: 1, charges: 1, chargeMicros: item.micros })
      expect(gateway.records).toEqual([{ path: item.path, authorization: "Bearer synthetic-personal-key" }])
      expect(pluginJournal(scenario).at(-1)).toMatchObject({ state: "completed", reservation: { status: "settled" }, costStatus: "known" })
    })
  }
})
