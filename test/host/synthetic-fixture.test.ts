/**
 * The synthetic provider fixture through a byte-checked packed entry in the embedded OpenCode 2.6.7 SDK host.
 *
 * The test packs this checkout offline, extracts the tarball, compares the packed `dist/index.js` byte for byte with
 * the checked-in bundle, and loads that extracted package in a model-free SDK host child. The child replaces `fetch`
 * with the fixture bridge, so the real plugin callbacks and transport build the requests the fixture validates. No
 * provider, model, paid API, sign-in, socket, account, cursor or release is touched; the fixture has no cursors because
 * Inference declares none. Each scenario uses fresh disposable XDG roots, and restarts reuse them to prove persisted
 * replay.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import * as z from "zod"
import type { SyntheticHostJob, SyntheticHostResult, SyntheticHostStepResult } from "../support/synthetic-sdk-host.js"
import { manifestOf, packageOf } from "../support/manifest.js"
import { tempRoot } from "../support/temp.js"
import { COMMIT_DECIDE_OUTPUT, COMMIT_EXTRACT_OUTPUT, PLAN_ANSWER_OUTPUT } from "../../src/handlers/schemas.js"
import {
  SYNTHETIC_CREDENTIALS,
  SYNTHETIC_DECIDE_MICROS,
  SYNTHETIC_DECIDE_PATH,
  SYNTHETIC_DECISION_TEXT,
  SYNTHETIC_EXPECTED_EFFECTS,
  SYNTHETIC_EXTRACT_MICROS,
  SYNTHETIC_EXTRACT_PATH,
  SYNTHETIC_EXTRACT_TEXT,
  SYNTHETIC_GATEWAY_URL,
  SYNTHETIC_INPUTS,
  createSyntheticBillingState,
  type SyntheticAlias,
  type SyntheticOperation,
} from "../conformance/synthetic-fixture.js"

setDefaultTimeout(300_000)
const REPO = fileURLToPath(new URL("../../", import.meta.url))
const CHILD = fileURLToPath(new URL("../support/synthetic-sdk-host.ts", import.meta.url))
const manifest = manifestOf()
const { version } = packageOf()
const PLAN_SCHEMA = z.fromJSONSchema(PLAN_ANSWER_OUTPUT)
const COMMIT_SCHEMAS = {
  extract: z.fromJSONSchema(COMMIT_EXTRACT_OUTPUT),
  decide: z.fromJSONSchema(COMMIT_DECIDE_OUTPUT),
} as const

const PACK_ROOT = tempRoot("synthetic-fixture-pack")
let packedPackageDir = ""
let packedEntry = ""
let packedDigest = ""

async function command(args: string[], cwd: string): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const run = Bun.spawn(args, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" },
  })
  const [stdout, stderr, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited])
  if (code !== 0) throw new Error(`${args.join(" ")} failed (${code}): ${stderr}`)
  return { stdout, stderr }
}

beforeAll(async () => {
  mkdirSync(PACK_ROOT, { recursive: true })
  const packed = JSON.parse((await command(["npm", "pack", "--ignore-scripts", "--json", "--pack-destination", PACK_ROOT], REPO)).stdout) as [{ readonly filename: string }]
  const tarball = join(PACK_ROOT, packed[0].filename)
  const extractRoot = join(PACK_ROOT, "extract")
  mkdirSync(extractRoot, { recursive: true })
  await command(["tar", "-xzf", tarball, "-C", extractRoot], REPO)
  packedPackageDir = join(extractRoot, "package")
  packedEntry = join(packedPackageDir, "dist", "index.js")
  const packedBytes = readFileSync(packedEntry)
  const repoBytes = readFileSync(join(REPO, "dist", "index.js"))
  if (!packedBytes.equals(repoBytes)) throw new Error("the packed server entry is not byte-identical to the checked-in dist/index.js")
  packedDigest = `sha256:${createHash("sha256").update(packedBytes).digest("hex")}`
  const packedManifest = JSON.parse(readFileSync(join(packedPackageDir, "package.json"), "utf8")) as {
    readonly version: string
    readonly exports: Record<string, string>
    readonly capabilities: { readonly plugin: { readonly name: string } }
  }
  if (packedManifest.version !== version) throw new Error("the packed package version differs from the checkout")
  if (packedManifest.exports["./server"] !== "./dist/index.js") throw new Error("the packed server export differs")
  if (packedManifest.capabilities.plugin.name !== manifest.plugin.name) throw new Error("the packed plugin name differs")
  // Host modules are read from the existing checkout, read-only; the tarball itself holds no node_modules.
  symlinkSync(join(REPO, "node_modules"), join(packedPackageDir, "node_modules"), "dir")
})

afterAll(() => {
  rmSync(PACK_ROOT, { recursive: true, force: true })
  for (const scenario of SCENARIOS) rmSync(scenario.root, { recursive: true, force: true })
})

interface Scenario {
  readonly root: string
  readonly project: string
  readonly envRoot: string
  readonly env: NodeJS.ProcessEnv
}

const SCENARIOS: Scenario[] = []

function makeScenario(name: string): Scenario {
  const root = tempRoot(`synthetic-fixture-${name}`)
  const project = join(root, "project")
  const envRoot = join(root, "env")
  mkdirSync(project, { recursive: true })
  for (const directory of ["home", "state", "data", "config", "cache", "tmp"]) mkdirSync(join(envRoot, directory), { recursive: true })
  const scenario: Scenario = {
    root,
    project,
    envRoot,
    env: {
      ...process.env,
      HOME: join(envRoot, "home"),
      TMPDIR: join(envRoot, "tmp"),
      TMP: join(envRoot, "tmp"),
      XDG_STATE_HOME: join(envRoot, "state"),
      XDG_DATA_HOME: join(envRoot, "data"),
      XDG_CONFIG_HOME: join(envRoot, "config"),
      XDG_CACHE_HOME: join(envRoot, "cache"),
      OPENCODE_DISABLE_MODELS_FETCH: "1",
    },
  }
  SCENARIOS.push(scenario)
  return scenario
}

async function runHost(job: Omit<SyntheticHostJob, "packageDir" | "project">, scenario: Scenario): Promise<SyntheticHostResult> {
  const child = Bun.spawn([process.execPath, CHILD, JSON.stringify({ ...job, packageDir: packedPackageDir, project: scenario.project })], {
    cwd: REPO,
    env: scenario.env,
    stdout: "pipe",
    stderr: "pipe",
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill()
  }, 90_000)
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  clearTimeout(timer)
  if (timedOut) throw new Error("the synthetic SDK host child did not finish within 90 seconds")
  if (code !== 0) throw new Error(`the synthetic SDK host child failed (${code}):\n${stderr}\n${stdout}`)
  const line = stdout.split("\n").find((entry) => entry.startsWith("SYNTHETIC_HOST_RESULT "))
  if (line === undefined) throw new Error(`the synthetic SDK host child printed no result:\n${stdout}\n${stderr}`)
  return JSON.parse(line.slice("SYNTHETIC_HOST_RESULT ".length)) as SyntheticHostResult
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

function step(result: SyntheticHostResult, index: number): SyntheticHostStepResult {
  const found = result.steps[index]
  if (found === undefined) throw new Error(`missing host step ${index}`)
  return found
}

function billingState(
  calls: Partial<Record<SyntheticOperation, Partial<Record<SyntheticAlias, { readonly calls: number; readonly micros: number }>>>> = {},
): Record<string, unknown> {
  const base = createSyntheticBillingState() as unknown as {
    extract: Record<SyntheticAlias, { calls: number; micros: number }>
    decide: Record<SyntheticAlias, { calls: number; micros: number }>
  }
  for (const operation of ["extract", "decide"] as const) {
    for (const alias of ["work", "personal"] as const) {
      const override = calls[operation]?.[alias]
      if (override !== undefined) base[operation][alias] = { ...override }
    }
  }
  return base as unknown as Record<string, unknown>
}

const OPTIONS = { access: "all", accounts: { work: {}, personal: {} }, gatewayUrl: SYNTHETIC_GATEWAY_URL }

const ITEMS = [
  {
    task: "extract" as const,
    action: "inference.commit_extract",
    planMethod: "plan_extract",
    commitMethod: "commit_extract",
    path: SYNTHETIC_EXTRACT_PATH,
    cost: "0.000012",
    micros: SYNTHETIC_EXTRACT_MICROS,
    model: "deepseek-v4.1-flash",
    apiRoute: "POST /v1/chat/completions",
    providerPrefix: "chatcmpl-synthetic",
    input: SYNTHETIC_INPUTS.plan_extract,
    expected: SYNTHETIC_EXPECTED_EFFECTS.commit_extract,
    expectedText: SYNTHETIC_EXTRACT_TEXT,
  },
  {
    task: "decide" as const,
    action: "inference.commit_decide",
    planMethod: "plan_decide",
    commitMethod: "commit_decide",
    path: SYNTHETIC_DECIDE_PATH,
    cost: "0.000004",
    micros: SYNTHETIC_DECIDE_MICROS,
    model: "jev-1.14",
    apiRoute: "POST /v1/systemone",
    providerPrefix: "sys1-synthetic",
    input: SYNTHETIC_INPUTS.plan_decide,
    expected: SYNTHETIC_EXPECTED_EFFECTS.commit_decide,
    expectedText: SYNTHETIC_DECISION_TEXT,
  },
] as const

function assertPlan(stepResult: SyntheticHostStepResult, item: (typeof ITEMS)[number], account: SyntheticAlias): string {
  expect(stepResult.ok, stepResult.ok ? "" : `${item.planMethod}: ${stepResult.code} ${stepResult.message}`).toBe(true)
  const planId = stepResult.planId
  expect(planId).toMatch(/^[A-Za-z0-9_-]+$/)
  const output = stepResult.output as Record<string, unknown>
  expect(PLAN_SCHEMA.safeParse(output).success).toBe(true)
  expect(output["method"]).toBe(item.commitMethod)
  expect(output["trust"]).toBe("untrusted")
  expect(output["output"]).toMatchObject({
    state: "planned",
    account,
    task: item.task,
    provider: "models",
    model: item.model,
    apiRoute: item.apiRoute,
    origin: SYNTHETIC_GATEWAY_URL,
    host: "127.0.0.1",
  })
  expect((output["changes"] as string[]).join(" ")).toContain("off this machine")
  expect((output["changes"] as string[]).join(" ")).toContain("charge that account")
  expect(stepResult.requests).toEqual([])
  expect(stepResult.effects).toEqual([])
  expect(stepResult.stateAfter).toEqual(stepResult.stateBefore)
  if (planId === undefined) throw new Error(`${item.planMethod} answered no planId`)
  return planId
}

function assertCommit(stepResult: SyntheticHostStepResult, item: (typeof ITEMS)[number], account: SyntheticAlias): Record<string, unknown> {
  expect(stepResult.ok, stepResult.ok ? "" : `${item.commitMethod}: ${stepResult.code} ${stepResult.message}`).toBe(true)
  const output = stepResult.output as Record<string, unknown>
  expect(COMMIT_SCHEMAS[item.task].safeParse(output).success).toBe(true)
  expect(output["trust"]).toBe("untrusted")
  const result = output["output"] as {
    readonly schemaVersion: number
    readonly operationId: string
    readonly data: Record<string, unknown>
    readonly route: Record<string, unknown>
    readonly usage: { readonly charges: readonly Record<string, unknown>[]; readonly costStatus: string }
    readonly trace: { readonly providerRequestId?: string; readonly attempts: number; readonly cacheHit: boolean }
    readonly trust: string
  }
  expect(result.schemaVersion).toBe(1)
  expect(result.trust).toBe("untrusted")
  expect(result.operationId).toMatch(/^op_[0-9a-f-]{36}$/)
  expect(result.route).toMatchObject({ provider: "models", model: item.model, apiRoute: item.apiRoute })
  expect(result.usage).toMatchObject({
    charges: [{ party: "platform", currency: "USD", amount: item.cost, basis: "reported" }],
    costStatus: "known",
  })
  expect(result.trace).toMatchObject({ providerRequestId: `${item.providerPrefix}-${account}`, attempts: 1, cacheHit: false })
  if (item.task === "extract") {
    const data = result.data as { readonly fields: { readonly total: { readonly value: number; readonly exact: string; readonly confidence: number; readonly evidence: readonly { readonly textRange?: { readonly start: number; readonly end: number; readonly unit: string } }[]; readonly derivation: string } } }
    expect(data.fields.total).toMatchObject({ value: 120, exact: "120.00", confidence: 0.88, derivation: "extracted" })
    expect(data.fields.total.evidence).toHaveLength(1)
    const points = [...SYNTHETIC_EXTRACT_TEXT]
    const range = data.fields.total.evidence[0]?.textRange
    expect(range).toMatchObject({ unit: "unicode-code-point" })
    if (range !== undefined) expect(points.slice(range.start, range.end).join("")).toBe("120.00")
  } else {
    const data = result.data as { readonly answers: { readonly paid: { readonly type: string; readonly probability: string; readonly acceptance: unknown } }; readonly acceptanceProfile: unknown }
    expect(data.answers.paid).toMatchObject({ type: "noul", probability: "0.12" })
    expect(data.answers.paid.acceptance).toEqual({ disposition: "review", reasons: ["CALIBRATION_UNAVAILABLE"] })
    expect(data.acceptanceProfile).toMatchObject({ name: "review-first-v1", mode: "review" })
  }
  expect(stepResult.requests).toHaveLength(1)
  const request = stepResult.requests[0]
  if (request === undefined) throw new Error(`${item.commitMethod} recorded no request`)
  expect(request).toMatchObject({
    url: SYNTHETIC_GATEWAY_URL + item.path,
    method: "POST",
    path: item.path,
    account,
    model: item.model,
    contractMethod: item.commitMethod,
    fetchMode: "accept",
    ok: true,
    status: 200,
    headers: { authorization: `Bearer ${SYNTHETIC_CREDENTIALS[account]}`, "content-type": "application/json" },
  })
  expect(request.body).toContain(item.expectedText)
  if (item.task === "extract") {
    expect(request.json).toMatchObject({
      model: "deepseek-v4.1-flash",
      messages: [{ role: "system" }, { role: "user", content: SYNTHETIC_EXTRACT_TEXT }],
      response_format: { type: "json_schema", json_schema: { name: "inference_extraction", strict: true } },
    })
  } else {
    expect(request.json).toMatchObject({
      model: "jev-1.14",
      state: SYNTHETIC_DECISION_TEXT,
      questions: { paid: { type: "noul", instructions: "Is the invoice paid in full?" } },
    })
  }
  expect(stepResult.effects).toEqual([
    {
      operation: item.expected.operation,
      account,
      target: item.expected.target,
      detail: { path: item.path, calls: 1, micros: item.micros },
      contractMethod: item.commitMethod,
    },
  ])
  return output
}

describe("the synthetic fixture on the packed plugin in OpenCode 2.6.7", () => {
  for (const item of ITEMS) {
    test(`${item.commitMethod}: declined ask, approved ask, two aliases, attempted calls and restart replay`, async () => {
      const scenario = makeScenario(`${item.task}-confirm-replay`)
      const askRule = [{ action: item.action, resource: "*", effect: "ask" as const }]
      const denyRule = [{ action: item.action, resource: "*", effect: "deny" as const }]
      const first = await runHost(
        {
          options: OPTIONS,
          connect: ["work", "personal"],
          steps: [
            { method: item.planMethod, input: { account: "work", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 0, sessionRules: askRule, ask: "reject" },
            { method: item.planMethod, input: { account: "work", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 2, sessionRules: askRule, ask: "approve" },
            { method: item.commitMethod, planIdFromStep: 2 },
            { method: item.planMethod, input: { account: "personal", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 5, sessionRules: askRule, ask: "approve" },
            { method: item.commitMethod, planIdFromStep: 5 },
            { method: item.planMethod, input: { account: "nobody", ...item.input } },
            { method: item.planMethod, input: { account: "work", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 9, sessionRules: denyRule },
          ],
        },
        scenario,
      )
      expect(first.hostVersion).toBe("2.6.7")
      expect(first.plugin).toMatchObject({ id: "inference", state: { status: "active" } })
      expect(first.activation.assistantMessages).toBe(0)
      expect(first.activation.messageTypes).not.toContain("assistant")
      expect(first.otherRequests.every((entry) => entry.embeddedSdk)).toBe(true)
      expect(first.status).toMatchObject({
        host: { version: "2.6.7", range: "2.6.7" },
        accounts: expect.arrayContaining([{ alias: "work", state: "ready" }, { alias: "personal", state: "ready" }]),
      })

      const planWorkDenied = step(first, 0)
      assertPlan(planWorkDenied, item, "work")
      expect(planWorkDenied.stateAfter).toEqual(billingState())

      const declined = step(first, 1)
      expect(declined.ok).toBe(false)
      expect(declined.code).toBe("PERMISSION_DENIED")
      expect(declined.asks).toContainEqual({ action: item.action, resources: expect.any(Array), decision: "reject" })
      expect(declined.requests).toEqual([])
      expect(declined.effects).toEqual([])
      expect(declined.stateAfter).toEqual(declined.stateBefore)

      const planWork = step(first, 2)
      const planIdWork = assertPlan(planWork, item, "work")

      const approvedWork = step(first, 3)
      expect(approvedWork.asks).toContainEqual({ action: item.action, resources: expect.any(Array), decision: "approve" })
      const workOutput = assertCommit(approvedWork, item, "work")
      expect(approvedWork.stateAfter).toEqual(billingState({ [item.task]: { work: { calls: 1, micros: item.micros } } }))

      const replayWork = step(first, 4)
      expect(replayWork.ok).toBe(true)
      expect(replayWork.output).toEqual(workOutput)
      expect(replayWork.asks).toEqual([])
      expect(replayWork.requests).toEqual([])
      expect(replayWork.effects).toEqual([])
      expect(replayWork.stateAfter).toEqual(replayWork.stateBefore)

      const planPersonal = step(first, 5)
      const planIdPersonal = assertPlan(planPersonal, item, "personal")

      const approvedPersonal = step(first, 6)
      expect(approvedPersonal.asks).toContainEqual({ action: item.action, resources: expect.any(Array), decision: "approve" })
      const personalOutput = assertCommit(approvedPersonal, item, "personal")
      expect(personalOutput).not.toEqual(workOutput)
      expect(approvedPersonal.stateAfter).toEqual(
        billingState({ [item.task]: { work: { calls: 1, micros: item.micros }, personal: { calls: 1, micros: item.micros } } }),
      )

      const replayPersonal = step(first, 7)
      expect(replayPersonal.ok).toBe(true)
      expect(replayPersonal.output).toEqual(personalOutput)
      expect(replayPersonal.requests).toEqual([])
      expect(replayPersonal.effects).toEqual([])
      expect(replayPersonal.stateAfter).toEqual(replayPersonal.stateBefore)

      const unknownAccount = step(first, 8)
      expect(unknownAccount.ok).toBe(false)
      expect(unknownAccount.code).toBe("ACCOUNT_UNKNOWN")
      expect(unknownAccount.requests).toEqual([])
      expect(unknownAccount.effects).toEqual([])
      expect(unknownAccount.stateAfter).toEqual(unknownAccount.stateBefore)

      const planWorkForDeny = step(first, 9)
      assertPlan(planWorkForDeny, item, "work")

      const deniedRule = step(first, 10)
      expect(deniedRule.ok).toBe(false)
      expect(deniedRule.code).toBe("PERMISSION_DENIED")
      expect(deniedRule.asks).toEqual([])
      expect(deniedRule.requests).toEqual([])
      expect(deniedRule.effects).toEqual([])
      expect(deniedRule.stateAfter).toEqual(deniedRule.stateBefore)

      expect(first.requests).toHaveLength(2)
      expect(first.effects).toHaveLength(2)
      expect(first.stateFinal).toEqual(
        billingState({ [item.task]: { work: { calls: 1, micros: item.micros }, personal: { calls: 1, micros: item.micros } } }),
      )
      const records = pluginJournal(scenario)
      expect(records).toHaveLength(2)
      expect(records.map((record) => record["id"]).sort()).toEqual(
        [(workOutput["output"] as { operationId: string }).operationId, (personalOutput["output"] as { operationId: string }).operationId].sort(),
      )
      for (const record of records) {
        expect(record).toMatchObject({ state: "completed", reservation: { status: "settled" }, costStatus: "known" })
      }
      const journalText = JSON.stringify(records)
      expect(journalText).not.toContain(SYNTHETIC_EXTRACT_TEXT)
      expect(journalText).not.toContain(SYNTHETIC_DECISION_TEXT)

      const restarted = await runHost(
        {
          options: OPTIONS,
          connect: ["work", "personal"],
          initialState: first.stateFinal,
          steps: [
            { method: item.commitMethod, planId: planIdWork },
            { method: item.commitMethod, planId: planIdPersonal },
          ],
        },
        scenario,
      )
      expect(restarted.hostVersion).toBe("2.6.7")
      expect(restarted.activation.assistantMessages).toBe(0)
      expect(restarted.stateInitial).toEqual(first.stateFinal)
      const replayedWork = step(restarted, 0)
      expect(replayedWork.ok).toBe(true)
      expect(replayedWork.output).toEqual(workOutput)
      expect(replayedWork.requests).toEqual([])
      expect(replayedWork.effects).toEqual([])
      expect(replayedWork.stateAfter).toEqual(replayedWork.stateBefore)
      const replayedPersonal = step(restarted, 1)
      expect(replayedPersonal.ok).toBe(true)
      expect(replayedPersonal.output).toEqual(personalOutput)
      expect(replayedPersonal.requests).toEqual([])
      expect(replayedPersonal.effects).toEqual([])
      expect(replayedPersonal.stateAfter).toEqual(replayedPersonal.stateBefore)
      expect(restarted.requests).toEqual([])
      expect(restarted.effects).toEqual([])
      expect(restarted.stateFinal).toEqual(first.stateFinal)
      expect(pluginJournal(scenario)).toEqual(records)
    })

    test(`${item.commitMethod}: a dropped success stays ambiguous and restart replay sends nothing`, async () => {
      const scenario = makeScenario(`${item.task}-ambiguous-replay`)
      const first = await runHost(
        {
          options: OPTIONS,
          connect: ["work"],
          steps: [
            { method: item.planMethod, input: { account: "work", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 0, fetchMode: "drop-after-effect" },
          ],
        },
        scenario,
      )
      expect(first.hostVersion).toBe("2.6.7")
      expect(first.activation.assistantMessages).toBe(0)
      const plan = step(first, 0)
      const planId = assertPlan(plan, item, "work")
      const uncertain = step(first, 1)
      expect(uncertain.ok).toBe(false)
      expect(uncertain.code).toBe("UNAVAILABLE")
      expect(uncertain.message ?? "").toMatch(/outcome|reservation|reached Models|could not be confirmed/i)
      expect(uncertain.next ?? "").toMatch(/retry|resubmit|reconcile|reservation/i)
      expect(uncertain.requests).toHaveLength(1)
      expect(uncertain.requests[0]).toMatchObject({
        url: SYNTHETIC_GATEWAY_URL + item.path,
        account: "work",
        fetchMode: "drop-after-effect",
        dropped: true,
        ok: false,
      })
      expect(uncertain.effects).toEqual([
        {
          operation: item.expected.operation,
          account: "work",
          target: item.expected.target,
          detail: { path: item.path, calls: 1, micros: item.micros },
          contractMethod: item.commitMethod,
        },
      ])
      const afterUncertain = billingState({ [item.task]: { work: { calls: 1, micros: item.micros } } })
      expect(uncertain.stateBefore).toEqual(billingState())
      expect(uncertain.stateAfter).toEqual(afterUncertain)
      expect(first.stateFinal).toEqual(afterUncertain)
      const records = pluginJournal(scenario)
      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({
        state: "submission_unknown",
        reservation: { status: "retained" },
        costStatus: "unknown",
        error: { code: "SUBMISSION_UNKNOWN" },
      })

      const restarted = await runHost(
        {
          options: OPTIONS,
          connect: ["work"],
          initialState: afterUncertain,
          steps: [{ method: item.commitMethod, planId }],
        },
        scenario,
      )
      expect(restarted.hostVersion).toBe("2.6.7")
      expect(restarted.activation.assistantMessages).toBe(0)
      const replay = step(restarted, 0)
      expect(replay.ok).toBe(false)
      expect(replay.code).toBe("PLAN_USED")
      expect(replay.message ?? "").toMatch(/uncertain outcome/i)
      expect(replay.requests).toEqual([])
      expect(replay.effects).toEqual([])
      expect(replay.stateBefore).toEqual(afterUncertain)
      expect(replay.stateAfter).toEqual(afterUncertain)
      expect(restarted.requests).toEqual([])
      expect(restarted.effects).toEqual([])
      expect(restarted.stateFinal).toEqual(afterUncertain)
      expect(pluginJournal(scenario)).toEqual(records)
    })
  }

  test("an unconnected alias refuses both commits without falling back to the work credential", async () => {
    const scenario = makeScenario("unconnected-alias")
    const result = await runHost(
      {
        options: OPTIONS,
        connect: ["work"],
        steps: [
          { method: "plan_extract", input: { account: "personal", ...SYNTHETIC_INPUTS.plan_extract } },
          { method: "commit_extract", planIdFromStep: 0 },
          { method: "plan_decide", input: { account: "personal", ...SYNTHETIC_INPUTS.plan_decide } },
          { method: "commit_decide", planIdFromStep: 2 },
        ],
      },
      scenario,
    )
    expect(result.hostVersion).toBe("2.6.7")
    expect(result.activation.assistantMessages).toBe(0)
    for (const index of [1, 3]) {
      const refused = step(result, index)
      expect(refused.ok).toBe(false)
      expect(refused.code).toBe("NEEDS_SIGN_IN")
      expect(refused.requests).toEqual([])
      expect(refused.effects).toEqual([])
      expect(refused.stateAfter).toEqual(refused.stateBefore)
      expect(refused.stateAfter).toEqual(billingState())
    }
    expect(result.requests).toEqual([])
    expect(result.effects).toEqual([])
    expect(result.stateFinal).toEqual(billingState())
    expect(pluginJournal(scenario)).toEqual([])
  })

  test("the packed fixture entry is the checked-in bundle and its manifest identity matches", () => {
    expect(packedDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(readFileSync(packedEntry).equals(readFileSync(join(REPO, "dist", "index.js")))).toBe(true)
    expect(existsSync(join(packedPackageDir, "package.json"))).toBe(true)
  })
})
