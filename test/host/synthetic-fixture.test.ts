/**
 * The synthetic provider fixture through a byte-checked packed entry in the embedded OpenCode 2.6.7 SDK host.
 *
 * The test packs this checkout offline, extracts the tarball, compares the packed `dist/index.js` byte for byte with
 * the checked-in bundle, and loads that extracted package in a model-free SDK host child. The child replaces `fetch`
 * with the fixture bridge and records every attempted request at entry, every permission ask and reply, and the
 * ordered events inside each step. No provider, model, paid API, sign-in, socket, account, cursor or release is
 * touched; the fixture has no cursors because Inference declares none. Each scenario uses fresh disposable XDG roots,
 * and restarts reuse them to prove persisted replay.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import * as z from "zod"
import {
  captureRpcFailure,
  type SyntheticHostAsk,
  type SyntheticHostEvent,
  type SyntheticHostJob,
  type SyntheticHostRequestRecord,
  type SyntheticHostResult,
  type SyntheticHostStepResult,
} from "../support/synthetic-sdk-host.js"
import { manifestOf, packageOf } from "../support/manifest.js"
import { tempRoot } from "../support/temp.js"
import { COMMIT_DECIDE_OUTPUT, COMMIT_EXTRACT_OUTPUT, PLAN_ANSWER_OUTPUT } from "../../src/handlers/schemas.js"
import {
  SYNTHETIC_CREDENTIALS,
  SYNTHETIC_DECIDE_MICROS,
  SYNTHETIC_DECIDE_PATH,
  SYNTHETIC_DECISION_TEXT,
  SYNTHETIC_EXPECTED_DECIDE_BODY,
  SYNTHETIC_EXPECTED_EFFECTS,
  SYNTHETIC_EXPECTED_EXTRACT_BODY,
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

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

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

interface JournalDocumentView {
  readonly file: string
  readonly scope: string
  readonly records: readonly Record<string, unknown>[]
}

function journalDocuments(scenario: Scenario): JournalDocumentView[] {
  const base = join(scenario.envRoot, "state", "inference-plugin", "journals")
  if (!existsSync(base)) return []
  const documents: JournalDocumentView[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name === "journal.json") {
        const document = JSON.parse(readFileSync(path, "utf8")) as { readonly accountScope?: unknown; readonly records?: unknown }
        if (typeof document.accountScope !== "string" || !Array.isArray(document.records)) throw new Error("the journal document is malformed")
        documents.push({ file: path, scope: document.accountScope, records: document.records as Record<string, unknown>[] })
      }
    }
  }
  walk(base)
  return documents.sort((left, right) => left.scope.localeCompare(right.scope))
}

function step(result: SyntheticHostResult, index: number): SyntheticHostStepResult {
  const found = result.steps[index]
  if (found === undefined) throw new Error(`missing host step ${index}`)
  return found
}

interface ExpectedAccount {
  readonly account: SyntheticAlias
  readonly active: boolean
}

function assertAccountsList(value: unknown, expected: readonly ExpectedAccount[]): Partial<Record<SyntheticAlias, string>> {
  if (!plain(value)) throw new Error("accounts_list did not answer an object")
  expect(Object.keys(value).sort()).toEqual(["accounts", "trust"])
  expect(value["trust"]).toBe("untrusted")
  const accounts = value["accounts"]
  if (!Array.isArray(accounts)) throw new Error("accounts_list answered no accounts array")
  expect(accounts).toHaveLength(expected.length)
  const ids: Partial<Record<SyntheticAlias, string>> = {}
  for (const [index, wanted] of expected.entries()) {
    const entry = accounts[index]
    if (!plain(entry)) throw new Error(`accounts_list entry ${index} is not an object`)
    const integration = `inference-${wanted.account}`
    if (wanted.active) {
      expect(Object.keys(entry).sort()).toEqual(["account", "active", "credentialID", "integration", "label"])
      expect(entry["account"]).toBe(wanted.account)
      expect(entry["integration"]).toBe(integration)
      expect(entry["label"]).toBe(`Inference (${wanted.account})`)
      expect(entry["active"]).toBe(true)
      const credentialID = entry["credentialID"]
      if (typeof credentialID !== "string") throw new Error(`accounts_list has no credential id for ${wanted.account}`)
      expect(credentialID).toMatch(/^cred_[A-Za-z0-9]+$/)
      ids[wanted.account] = credentialID
    } else {
      expect(entry).toEqual({ account: wanted.account, integration, active: false })
    }
  }
  const activeIDs = Object.values(ids)
  expect(new Set(activeIDs).size).toBe(activeIDs.length)
  return ids
}

function expectedPreConnectStatus(): Record<string, unknown> {
  return {
    name: "inference",
    version,
    host: {
      version: "2.6.7",
      range: "2.6.7",
      tested: [],
      note: "OpenCode 2.6.7 is the supported target for inference, and has not been recorded as tested yet.",
    },
    state: "needs_sign_in",
    accounts: [
      { alias: "work", state: "needs_sign_in", reason: "Not signed in yet." },
      { alias: "personal", state: "needs_sign_in", reason: "Not signed in yet." },
    ],
    unguardedAgents: [],
    nextStep: "Open /connect, choose Inference (work) and sign in, or run: opencode auth login inference-work",
  }
}

function expectedRegisteredPlugin(): Record<string, unknown> {
  return {
    id: "inference",
    source: { type: "local", path: packedPackageDir },
    features: { server: true, tui: true },
    state: { status: "active" },
  }
}

function assertRegistrationIdentity(result: SyntheticHostResult): void {
  expect(Object.keys(result.registration).sort()).toEqual(["accountsList", "plugin", "plugins", "status"])
  const plugin = expectedRegisteredPlugin()
  expect(result.plugin).toEqual(plugin)
  expect(result.registration.plugin).toEqual(plugin)
  const registeredPlugins = result.registration.plugins
  if (!Array.isArray(registeredPlugins)) throw new Error("the host registration list is not an array")
  expect(registeredPlugins.filter((entry) => plain(entry) && entry["id"] === "inference")).toEqual([plugin])
  assertAccountsList(result.registration.accountsList, [
    { account: "work", active: false },
    { account: "personal", active: false },
  ])
  expect(result.registration.status).toEqual(expectedPreConnectStatus())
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

function assertWholeState(actual: unknown, expected: Record<string, unknown>, label: string): void {
  expect(actual, label).toEqual(expected)
}

const OPTIONS = { access: "all", accounts: { work: {}, personal: {} }, gatewayUrl: SYNTHETIC_GATEWAY_URL }
const JOURNAL_CONSTRAINTS = "sha256:76b5751bef3072f87b150c1cda220d2bb032f013962829c3d70a00ed5ede96e9"
const RECONCILIATION_NEXT =
  "Do not retry automatically. Reconcile the outcome from the provider, then use an authorised status lookup before deciding."
const DECLINED_NEXT =
  "The person declined this change, or cannot be asked in this run. Do not ask again, do not try another tool for the same change, and do not look for another way. Tell the person it was not done."
const NEEDS_SIGN_IN_NEXT =
  "Run /connect and choose the Inference account, then enter a Models gateway key or sign in through the host."

interface HostFailureExpectation {
  readonly code: string
  readonly message: string
  readonly next: string
}

function expectedRawRpcError(expectation: HostFailureExpectation): Record<string, unknown> {
  return {
    name: "RpcError",
    message: expectation.message,
    _tag: "RpcError",
    type: "failed",
    data: { code: expectation.code, next: expectation.next },
  }
}

function expectedProjectedFailure(expectation: HostFailureExpectation): {
  readonly ok: false
  readonly code: string
  readonly message: string
  readonly next: string
} {
  return { ok: false, code: expectation.code, message: expectation.message, next: expectation.next }
}

const FAILED_STEP_KEYS = [
  "asks",
  "code",
  "effects",
  "events",
  "index",
  "message",
  "method",
  "next",
  "ok",
  "rawRpcError",
  "requests",
  "stateAfter",
  "stateBefore",
].sort()

function rawRpcErrorOf(stepResult: SyntheticHostStepResult): Record<string, unknown> {
  const raw = stepResult.rawRpcError
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("the step carries no raw RPC error object")
  return raw as Record<string, unknown>
}

function assertHostFailure(stepResult: SyntheticHostStepResult, expectation: HostFailureExpectation): void {
  expect(Object.keys(stepResult).sort()).toEqual(FAILED_STEP_KEYS)
  expect({
    ok: stepResult.ok,
    code: stepResult.code,
    message: stepResult.message,
    next: stepResult.next,
  }).toEqual(expectedProjectedFailure(expectation))
  expect(stepResult.rawRpcError).toEqual(expectedRawRpcError(expectation))
  expect(captureRpcFailure(stepResult.rawRpcError)).toEqual({
    rawRpcError: expectedRawRpcError(expectation),
    code: expectation.code,
    message: expectation.message,
    next: expectation.next,
  })
}

function assertRawInjectionBeforeProjectionRejected(
  stepResult: SyntheticHostStepResult,
  expectation: HostFailureExpectation,
  mutate: (raw: Record<string, unknown>) => void,
  options: { readonly preserveProjection?: boolean } = {},
): void {
  const rawBeforeProjection = clone(rawRpcErrorOf(stepResult))
  mutate(rawBeforeProjection)
  expect(rawBeforeProjection).not.toEqual(expectedRawRpcError(expectation))
  const captured = captureRpcFailure(rawBeforeProjection)
  if (options.preserveProjection !== false) {
    expect({
      ok: false,
      code: captured.code,
      message: captured.message,
      next: captured.next,
    }).toEqual(expectedProjectedFailure(expectation))
  }
  expect(() => assertHostFailure({ ...stepResult, ...captured }, expectation)).toThrow()
}

function assertUnsafeFailureControlsRejected(stepResult: SyntheticHostStepResult, expectation: HostFailureExpectation): void {
  expect(() => assertHostFailure({ ...stepResult, next: "Resubmit immediately." }, expectation)).toThrow()
  expect(() =>
    assertHostFailure(
      {
        ...stepResult,
        message: stepResult.message?.replace(expectation.next, "Resubmit immediately."),
      },
      expectation,
    ),
  ).toThrow()
  expect(() =>
    assertHostFailure({ ...stepResult, retryAfterSec: 0 } as unknown as SyntheticHostStepResult, expectation),
  ).toThrow()
  assertRawInjectionBeforeProjectionRejected(stepResult, expectation, (raw) => {
    const data = raw["data"] as Record<string, unknown>
    data["retryAfterSec"] = 0
  })
  assertRawInjectionBeforeProjectionRejected(stepResult, expectation, (raw) => {
    raw["unexpected"] = "field"
  })
  assertRawInjectionBeforeProjectionRejected(stepResult, expectation, (raw) => {
    Object.defineProperty(raw, "__proto__", { value: { unexpected: true }, enumerable: true, writable: true, configurable: true })
  })
  assertRawInjectionBeforeProjectionRejected(stepResult, expectation, (raw) => {
    const data = raw["data"] as Record<string, unknown>
    Object.defineProperty(data, "__proto__", { value: "extra", enumerable: true, writable: true, configurable: true })
  })
  assertRawInjectionBeforeProjectionRejected(
    stepResult,
    expectation,
    (raw) => {
      const data = raw["data"] as Record<string, unknown>
      data["next"] = "Resubmit immediately."
    },
    { preserveProjection: false },
  )
}

function expectedUncertainFailure(item: Item, operationId: string): HostFailureExpectation {
  const dispatched = `${item.commitMethod} was dispatched, but its outcome could not be confirmed`
  const reason = `The connection failed after the request may have reached Models. Operation ${operationId} keeps its reservation.`
  const what = `${dispatched}: ${reason}`.slice(0, 160).replace(/[.\s]+$/, "")
  return {
    code: "UNAVAILABLE",
    message: `UNAVAILABLE: ${what}. Next step: ${RECONCILIATION_NEXT}`,
    next: RECONCILIATION_NEXT,
  }
}

function assertUncertainFailure(stepResult: SyntheticHostStepResult, item: Item, operationId: string): void {
  assertHostFailure(stepResult, expectedUncertainFailure(item, operationId))
}

function assertUnsafeUncertainWrongAnswersRejected(stepResult: SyntheticHostStepResult, item: Item, operationId: string): void {
  assertUnsafeFailureControlsRejected(stepResult, expectedUncertainFailure(item, operationId))
}

function expectedPlanUsedFailure(planId: string): HostFailureExpectation {
  return {
    code: "PLAN_USED",
    message: `PLAN_USED: the plan '${planId}' has an uncertain outcome; do not retry or replace it automatically. Next step: ${RECONCILIATION_NEXT}`,
    next: RECONCILIATION_NEXT,
  }
}

function assertPlanUsedFailure(stepResult: SyntheticHostStepResult, planId: string): void {
  assertHostFailure(stepResult, expectedPlanUsedFailure(planId))
}

function assertUnsafePlanUsedWrongAnswersRejected(stepResult: SyntheticHostStepResult, planId: string): void {
  const expectation = expectedPlanUsedFailure(planId)
  assertUnsafeFailureControlsRejected(stepResult, expectation)
  expect(() => assertPlanUsedFailure(stepResult, `${planId}-other`)).toThrow()
}

function expectedDeclinedFailure(item: Item): HostFailureExpectation {
  return {
    code: "PERMISSION_DENIED",
    message: `PERMISSION_DENIED: inference.${item.commitMethod} was refused: synthetic decline. Next step: ${DECLINED_NEXT}`,
    next: DECLINED_NEXT,
  }
}

function expectedDeniedRuleFailure(item: Item): HostFailureExpectation {
  return {
    code: "PERMISSION_DENIED",
    message: `PERMISSION_DENIED: inference.${item.commitMethod} is denied for this session's agent. Next step: ${DECLINED_NEXT}`,
    next: DECLINED_NEXT,
  }
}

function expectedUnknownAccountFailure(): HostFailureExpectation {
  return {
    code: "ACCOUNT_UNKNOWN",
    message: 'ACCOUNT_UNKNOWN: this plugin has no account "nobody". Next step: Pass account, one of: work, personal.',
    next: "Pass account, one of: work, personal.",
  }
}

function expectedNeedsSignInFailure(): HostFailureExpectation {
  return {
    code: "NEEDS_SIGN_IN",
    message: `NEEDS_SIGN_IN: No Models gateway credential is connected for this account. Next step: ${NEEDS_SIGN_IN_NEXT}`,
    next: NEEDS_SIGN_IN_NEXT,
  }
}

const ITEMS = [
  {
    task: "extract" as const,
    action: "inference.commit_extract",
    operation: "models.chat",
    planMethod: "plan_extract",
    commitMethod: "commit_extract",
    path: SYNTHETIC_EXTRACT_PATH,
    cost: "0.000012",
    micros: SYNTHETIC_EXTRACT_MICROS,
    reservationAmount: "0.00214464",
    inputTokens: 20,
    outputTokens: 10,
    model: "deepseek-v4.1-flash",
    apiRoute: "POST /v1/chat/completions",
    providerPrefix: "chatcmpl-synthetic",
    sourceHash: "f19cd5c4c947cc61d81ed58525209dda8521b15c13520c28e3341bfd345d7c84",
    sourceBytes: 32,
    keysWord: "field",
    planMin: "0.00002976",
    planMax: "0.00214464",
    planDigest: "sha256:256e31fd7cf02ad93cd02deddb6657cd7cf31721d8fa7d96627a40a20bca83a4",
    costLimit: 16781312,
    expectedText: SYNTHETIC_EXTRACT_TEXT,
    expectedBody: SYNTHETIC_EXPECTED_EXTRACT_BODY,
    input: SYNTHETIC_INPUTS.plan_extract,
    expected: SYNTHETIC_EXPECTED_EFFECTS.commit_extract,
    expectedRoute: {
      provider: "models",
      model: "deepseek-v4.1-flash",
      apiRoute: "POST /v1/chat/completions",
      endpointProfile: "models-chat-json-schema",
      capabilityRevision: "models-2026-12-18.1",
    },
    commitData: {
      fields: {
        total: {
          type: "number",
          value: 120,
          exact: "120.00",
          derivation: "extracted",
          confidence: 0.88,
          nullProbability: 0.01,
          evidence: [
            {
              sourceHash: "f19cd5c4c947cc61d81ed58525209dda8521b15c13520c28e3341bfd345d7c84",
              basis: "exact-text",
              textRange: {
                start: 25,
                end: 31,
                unit: "unicode-code-point",
                textHash: "5e0de86a2a25df2c147714d064da7b24926eeff47c9142fe1cae1a71c7eb0cab",
              },
            },
          ],
          review: [],
        },
      },
      fieldSetDigest: "sha256:550cab97478b842cb4ab1c0c56e74b788a758f93e68d11fd5ce167dae5c7f59d",
    },
  },
  {
    task: "decide" as const,
    action: "inference.commit_decide",
    operation: "models.systemone",
    planMethod: "plan_decide",
    commitMethod: "commit_decide",
    path: SYNTHETIC_DECIDE_PATH,
    cost: "0.000004",
    micros: SYNTHETIC_DECIDE_MICROS,
    reservationAmount: "0.00000609",
    inputTokens: 12,
    outputTokens: 4,
    model: "jev-1.14",
    apiRoute: "POST /v1/systemone",
    providerPrefix: "sys1-synthetic",
    sourceHash: "716154e6dbc02704459658131854c10253d08b03326ccbb20d4077a3e3d2b021",
    sourceBytes: 13,
    keysWord: "question",
    planMin: "0.00000105",
    planMax: "0.00000609",
    planDigest: "sha256:d6300c4bb49d630990972e41451bcc7588825663d5ac8eb31508258a24366dc2",
    costLimit: 68096,
    expectedText: SYNTHETIC_DECISION_TEXT,
    expectedBody: SYNTHETIC_EXPECTED_DECIDE_BODY,
    input: SYNTHETIC_INPUTS.plan_decide,
    expected: SYNTHETIC_EXPECTED_EFFECTS.commit_decide,
    expectedRoute: {
      provider: "models",
      model: "jev-1.14",
      apiRoute: "POST /v1/systemone",
      endpointProfile: "models-systemone",
      capabilityRevision: "models-2026-12-18.1",
    },
    commitData: {
      answers: {
        paid: {
          type: "noul",
          probability: "0.12",
          acceptance: { disposition: "review", reasons: ["CALIBRATION_UNAVAILABLE"] },
        },
      },
      questionSetDigest: "sha256:9e9481bd51c88e5b47eeb4717bea291fdf1a670d56f3762f8243507478e9e12c",
      acceptanceProfile: { name: "review-first-v1", mode: "review" },
    },
  },
] as const

type Item = (typeof ITEMS)[number]

function expectedPlanAnswer(item: Item, account: SyntheticAlias, now: Date): Record<string, unknown> {
  const reviewedOn = "2026-12-18"
  const ageDays = Math.max(0, Math.floor((now.getTime() - Date.parse(`${reviewedOn}T00:00:00Z`)) / 86_400_000))
  const stale = ageDays > 30
  return {
    method: item.commitMethod,
    output: {
      state: "planned",
      account,
      task: item.task,
      provider: "models",
      model: item.model,
      apiRoute: item.apiRoute,
      origin: SYNTHETIC_GATEWAY_URL,
      host: "127.0.0.1",
      quote: {
        kind: "estimate",
        currency: "USD",
        range: { min: item.planMin, max: item.planMax },
        basis: "fixture",
        priceRevision: "models-catalog-2026-12-16",
        freshness: { reviewedOn, ageDays, stale },
        unknowns: [
          "the fixture price is documentation-derived and not verified against the provider",
          ...(stale ? [`the fixture price is stale: last reviewed on ${reviewedOn}, ${ageDays} days ago`] : []),
          "server-side prompt template tokens",
          "provider passes",
        ],
      },
      digest: item.planDigest,
      coverage: { expected: "complete", basis: "provided-text", notes: ["The supplied text is the whole source representation."] },
      review: { likely: true, reasons: ["CALIBRATION_UNAVAILABLE"], profileVersion: "review-first-v1" },
      execution: { available: true, tool: item.action, reasons: [] },
    },
    changes: [
      `The text source of ${item.sourceBytes} bytes.`,
      `Transfer the supplied source content off this machine to the configured gateway host 127.0.0.1 (${SYNTHETIC_GATEWAY_URL}) using models ${item.apiRoute} for ${item.model}, as ${account}, and charge that account.`,
      `Ask for 1 ${item.keysWord}.`,
      stale
        ? `The price is unknown (price list is old: last reviewed ${reviewedOn}, ${ageDays} days ago, and unverified), so a commit may charge ${account} an unquoted amount and follows the access level before it runs.`
        : `The price is unknown: Models pricing is documentation-derived and unverified, so a commit may charge ${account} an unquoted amount and follows the access level before it runs.`,
      "Under review-first-v1 the result is likely reviewed (CALIBRATION_UNAVAILABLE).",
    ],
    cost: {
      kind: "unknown",
      unit: "tokens",
      limit: item.costLimit,
      note: stale
        ? `Models price list is old (reviewed ${reviewedOn}, ${ageDays} days ago) and unverified; this bounds one paid call.`.slice(0, 160)
        : "Models pricing is documentation-derived and unverified; this bounds one paid call.",
    },
    trust: "untrusted",
  }
}

function assertPlanValue(planId: string | undefined, output: unknown, item: Item, account: SyntheticAlias, now: Date): string {
  expect(planId).toMatch(/^[A-Za-z0-9_-]+$/)
  if (planId === undefined) throw new Error(`${item.planMethod} answered no planId`)
  expect(output).toEqual({ planId, ...expectedPlanAnswer(item, account, now) })
  expect(PLAN_SCHEMA.safeParse(output).success).toBe(true)
  return planId
}

function assertPlan(stepResult: SyntheticHostStepResult, item: Item, account: SyntheticAlias, now: Date): string {
  expect(stepResult.ok, stepResult.ok ? "" : `${item.planMethod}: ${stepResult.code} ${stepResult.message}`).toBe(true)
  const planId = assertPlanValue(stepResult.planId, stepResult.output, item, account, now)
  expect(stepResult.asks).toEqual([])
  expect(stepResult.requests).toEqual([])
  expect(stepResult.effects).toEqual([])
  expect(stepResult.events).toEqual([])
  expect(stepResult.stateAfter).toEqual(stepResult.stateBefore)
  return planId
}

function expectedCommitEnvelope(
  item: Item,
  account: SyntheticAlias,
  operationId = "op_00000000-0000-4000-8000-000000000001",
  elapsedMs = 0,
): Record<string, unknown> {
  return {
    output: {
      schemaVersion: 1,
      operationId,
      data: clone(item.commitData),
      route: clone(item.expectedRoute),
      coverage: { status: "complete", basis: "provided-text", sourceTruncated: false, providerTruncated: false, warnings: [] },
      review: { required: true, reasons: ["CALIBRATION_UNAVAILABLE"], profileVersion: "review-first-v1" },
      usage: {
        charges: [{ party: "platform", currency: "USD", amount: item.cost, basis: "reported" }],
        inputTokens: item.inputTokens,
        outputTokens: item.outputTokens,
        costStatus: "known",
      },
      trace: { providerRequestId: `${item.providerPrefix}-${account}`, elapsedMs, attempts: 1, cacheHit: false },
      trust: "untrusted",
    },
    trust: "untrusted",
  }
}

function assertCommitOutputValue(output: unknown, item: Item, account: SyntheticAlias): Record<string, unknown> {
  expect(COMMIT_SCHEMAS[item.task].safeParse(output).success).toBe(true)
  if (!plain(output)) throw new Error("the commit answer is not an object")
  expect(Object.keys(output).sort()).toEqual(["output", "trust"])
  expect(output["trust"]).toBe("untrusted")
  const result = output["output"]
  if (!plain(result)) throw new Error("the commit result is not an object")
  expect(Object.keys(result).sort()).toEqual(["coverage", "data", "operationId", "review", "route", "schemaVersion", "trace", "trust", "usage"])
  expect(result["schemaVersion"]).toBe(1)
  expect(result["trust"]).toBe("untrusted")
  expect(result["operationId"]).toMatch(/^op_[0-9a-f-]{36}$/)
  expect(result["data"]).toEqual(clone(item.commitData))
  expect(result["route"]).toEqual(clone(item.expectedRoute))
  expect(result["coverage"]).toEqual({ status: "complete", basis: "provided-text", sourceTruncated: false, providerTruncated: false, warnings: [] })
  expect(result["review"]).toEqual({ required: true, reasons: ["CALIBRATION_UNAVAILABLE"], profileVersion: "review-first-v1" })
  expect(result["usage"]).toEqual({
    charges: [{ party: "platform", currency: "USD", amount: item.cost, basis: "reported" }],
    inputTokens: item.inputTokens,
    outputTokens: item.outputTokens,
    costStatus: "known",
  })
  const trace = result["trace"]
  if (!plain(trace)) throw new Error("the commit trace is not an object")
  expect(Object.keys(trace).sort()).toEqual(["attempts", "cacheHit", "elapsedMs", "providerRequestId"])
  expect(typeof trace["elapsedMs"]).toBe("number")
  expect(Number.isInteger(trace["elapsedMs"])).toBe(true)
  expect(trace["elapsedMs"] as number).toBeGreaterThanOrEqual(0)
  expect({ ...trace, elapsedMs: 0 } as Record<string, unknown>).toEqual({
    providerRequestId: `${item.providerPrefix}-${account}`,
    elapsedMs: 0,
    attempts: 1,
    cacheHit: false,
  })
  return output
}

function expectedRequestRecord(
  item: Item,
  account: SyntheticAlias,
  seq: number,
  stepIndex: number | null,
  options: { readonly fetchMode?: "accept" | "drop-after-effect"; readonly dropped?: boolean } = {},
): SyntheticHostRequestRecord {
  const fetchMode = options.fetchMode ?? "accept"
  const dropped = options.dropped === true
  return {
    seq,
    stepIndex,
    url: SYNTHETIC_GATEWAY_URL + item.path,
    method: "POST",
    path: item.path,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${SYNTHETIC_CREDENTIALS[account]}`,
      "content-type": "application/json",
    },
    account,
    body: JSON.stringify(item.expectedBody),
    json: item.expectedBody,
    embeddedSdk: false,
    gateway: true,
    model: item.model,
    contractMethod: item.commitMethod,
    fetchMode,
    ok: !dropped,
    status: 200,
    recordedEffects: 1,
    ...(dropped
      ? { dropped: true, error: "the synthetic connection dropped after the provider accepted the request" }
      : {}),
  }
}

function assertAskStep(
  stepResult: SyntheticHostStepResult,
  item: Item,
  account: SyntheticAlias,
  decision: "approve" | "reject",
  expectedRequestSeq?: number,
): string {
  expect(stepResult.asks).toHaveLength(1)
  const ask = stepResult.asks[0]
  if (ask === undefined) throw new Error("the step recorded no ask")
  expect(Object.keys(ask).sort()).toEqual(["action", "decision", "requestId", "resources"])
  expect(ask.action).toBe(item.action)
  expect(ask.resources).toEqual([`${account}:${item.operation}`])
  expect(ask.decision).toBe(decision)
  expect(typeof ask.requestId).toBe("string")
  expect(ask.requestId.length).toBeGreaterThan(0)
  const expectedEvents: Omit<SyntheticHostEvent, "seq">[] = [
    { stepIndex: stepResult.index, kind: "ask-request", requestId: ask.requestId, action: item.action, resources: [`${account}:${item.operation}`] },
    { stepIndex: stepResult.index, kind: "ask-replied", requestId: ask.requestId, action: item.action, resources: [`${account}:${item.operation}`], decision },
  ]
  if (decision === "approve") {
    expect(expectedRequestSeq).toBeDefined()
    expectedEvents.push(
      { stepIndex: stepResult.index, kind: "fetch-attempt", url: SYNTHETIC_GATEWAY_URL + item.path, requestSeq: expectedRequestSeq },
      {
        stepIndex: stepResult.index,
        kind: "effect-recorded",
        requestSeq: expectedRequestSeq,
        operation: item.expected.operation,
        account,
        target: item.expected.target,
      },
    )
  }
  expect(stepResult.events.map(({ seq: _seq, ...rest }) => rest)).toEqual(expectedEvents)
  for (let index = 1; index < stepResult.events.length; index += 1) {
    const previous = stepResult.events[index - 1]
    const current = stepResult.events[index]
    if (previous === undefined || current === undefined) throw new Error("missing step event")
    expect(current.seq).toBeGreaterThan(previous.seq)
  }
  return ask.requestId
}

function assertCommitStep(
  stepResult: SyntheticHostStepResult,
  item: Item,
  account: SyntheticAlias,
  requestSeq: number,
): { readonly output: Record<string, unknown>; readonly requestId: string } {
  expect(stepResult.ok, stepResult.ok ? "" : `${item.commitMethod}: ${stepResult.code} ${stepResult.message}`).toBe(true)
  const output = assertCommitOutputValue(stepResult.output, item, account)
  const requestId = assertAskStep(stepResult, item, account, "approve", requestSeq)
  expect(stepResult.requests).toHaveLength(1)
  expect(stepResult.requests[0]).toEqual(expectedRequestRecord(item, account, requestSeq, stepResult.index))
  expect(stepResult.effects).toEqual([
    {
      operation: item.expected.operation,
      account,
      target: item.expected.target,
      detail: { path: item.path, calls: 1, micros: item.micros },
      contractMethod: item.commitMethod,
    },
  ])
  return { output, requestId }
}

function expectedScopes(result: SyntheticHostResult): Record<SyntheticAlias, string> {
  const ids = assertAccountsList(result.accountsList, [
    { account: "work", active: true },
    { account: "personal", active: true },
  ])
  return {
    work: `models:${createHash("sha256").update(`credential:${ids.work ?? ""}`).digest("hex").slice(0, 16)}`,
    personal: `models:${createHash("sha256").update(`credential:${ids.personal ?? ""}`).digest("hex").slice(0, 16)}`,
  }
}

function assertJournalIdentity(record: Record<string, unknown>, scope: string, item: Item): void {
  expect(record["accountScope"]).toBe(scope)
  expect(record["projectId"]).toMatch(/^[0-9a-f]{40}$/)
  expect(record["capability"]).toBe(item.commitMethod)
  expect(record["route"]).toEqual(clone(item.expectedRoute))
  expect(record["sourceRefs"]).toEqual([{ sha256: item.sourceHash }])
  expect(record["constraintsDigest"]).toBe(JOURNAL_CONSTRAINTS)
  expect(record["requestFingerprint"]).toMatch(/^sha256:[0-9a-f]{64}$/)
  expect(record["intentId"]).toMatch(/^ses_[^:]+:msg_rpc:rpc:[0-9a-f-]{36}$/)
  const intentId = record["intentId"] as string
  expect(record["initiatedBy"]).toEqual({ sessionId: intentId.split(":")[0], agentRef: "build" })
  const owner = record["owner"]
  if (!plain(owner)) throw new Error("the journal owner is not an object")
  expect(Object.keys(owner).sort()).toEqual(["host", "instance", "pid"])
  expect(typeof owner["pid"]).toBe("number")
  expect(Number.isInteger(owner["pid"])).toBe(true)
  expect(owner["pid"] as number).toBeGreaterThan(0)
  expect(owner["host"]).toMatch(/^[0-9a-f]{16}$/)
  expect(owner["instance"]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  for (const field of ["createdAt", "updatedAt", "dispatchedAt", "settledAt"]) {
    const value = record[field]
    expect(typeof value).toBe("string")
    expect(Number.isFinite(Date.parse(value as string))).toBe(true)
  }
  expect(record["updatedAt"]).toBe(record["settledAt"])
  expect(Date.parse(record["createdAt"] as string)).toBeLessThanOrEqual(Date.parse(record["dispatchedAt"] as string))
  expect(Date.parse(record["dispatchedAt"] as string)).toBeLessThanOrEqual(Date.parse(record["settledAt"] as string))
  expect(record["cancel"]).toEqual({ requested: false, upstream: "unsupported" })
}

function assertCompletedJournalRecord(
  record: Record<string, unknown>,
  info: { readonly scope: string; readonly item: Item; readonly alias: SyntheticAlias; readonly operationId: string },
): void {
  expect(Object.keys(record).sort()).toEqual([
    "accountScope",
    "attempts",
    "cancel",
    "capability",
    "charges",
    "constraintsDigest",
    "costStatus",
    "createdAt",
    "dispatchedAt",
    "id",
    "initiatedBy",
    "intentId",
    "owner",
    "projectId",
    "providerRequestId",
    "requestFingerprint",
    "reservation",
    "route",
    "schemaVersion",
    "settledAt",
    "sourceRefs",
    "state",
    "updatedAt",
  ])
  expect(record["schemaVersion"]).toBe(1)
  expect(record["id"]).toBe(info.operationId)
  assertJournalIdentity(record, info.scope, info.item)
  expect(record["state"]).toBe("completed")
  expect(record["providerRequestId"]).toBe(`${info.item.providerPrefix}-${info.alias}`)
  expect(record["reservation"]).toEqual({
    amount: info.item.reservationAmount,
    currency: "USD",
    basis: "estimate",
    status: "settled",
  })
  expect(record["charges"]).toEqual([{ party: "platform", currency: "USD", amount: info.item.cost, basis: "reported" }])
  expect(record["costStatus"]).toBe("known")
  expect(record["attempts"]).toEqual([{ kind: "submit", at: record["dispatchedAt"], result: "completed" }])
}

function assertUnknownJournalRecord(record: Record<string, unknown>, scope: string, item: Item): void {
  expect(Object.keys(record).sort()).toEqual([
    "accountScope",
    "attempts",
    "cancel",
    "capability",
    "charges",
    "constraintsDigest",
    "costStatus",
    "createdAt",
    "dispatchedAt",
    "error",
    "id",
    "initiatedBy",
    "intentId",
    "owner",
    "projectId",
    "requestFingerprint",
    "reservation",
    "route",
    "schemaVersion",
    "settledAt",
    "sourceRefs",
    "state",
    "updatedAt",
  ])
  expect(record["schemaVersion"]).toBe(1)
  expect(record["id"]).toMatch(/^op_[0-9a-f-]{36}$/)
  assertJournalIdentity(record, scope, item)
  expect(record["state"]).toBe("submission_unknown")
  expect(record["reservation"]).toEqual({
    amount: item.reservationAmount,
    currency: "USD",
    basis: "estimate",
    status: "retained",
  })
  expect(record["charges"]).toEqual([])
  expect(record["costStatus"]).toBe("unknown")
  expect(record["error"]).toEqual({ code: "SUBMISSION_UNKNOWN" })
  expect(record["attempts"]).toEqual([{ kind: "submit", at: record["dispatchedAt"], result: "submission_unknown" }])
}

function assertCompletedJournal(
  scenario: Scenario,
  result: SyntheticHostResult,
  item: Item,
  outputs: Readonly<Record<SyntheticAlias, Record<string, unknown>>>,
  expectedAliases: readonly SyntheticAlias[] = ["work", "personal"],
): Record<SyntheticAlias, Record<string, unknown>> {
  const scopes = expectedScopes(result)
  expect(scopes.work).not.toBe(scopes.personal)
  const documents = journalDocuments(scenario)
  expect(documents).toHaveLength(expectedAliases.length)
  expect(documents.map((document) => document.scope).sort()).toEqual(expectedAliases.map((alias) => scopes[alias]).sort())
  const records = {} as Record<SyntheticAlias, Record<string, unknown>>
  for (const document of documents) {
    expect(basename(join(document.file, ".."))).toBe(document.scope.replace(/[^a-z0-9]/g, "-"))
    expect(document.records).toHaveLength(1)
    const record = document.records[0]
    if (record === undefined) throw new Error("the journal document has no record")
    const alias = document.scope === scopes.work ? "work" : "personal"
    if (!expectedAliases.includes(alias)) throw new Error(`unexpected journal account scope ${document.scope}`)
    const output = outputs[alias]
    const operationId = ((output["output"] as { readonly operationId: string }).operationId)
    assertCompletedJournalRecord(record, { scope: document.scope, item, alias, operationId })
    records[alias] = record
  }
  return records
}

function assertUnknownJournal(scenario: Scenario, result: SyntheticHostResult, item: Item): Record<SyntheticAlias, Record<string, unknown>> {
  const scopes = expectedScopes(result)
  expect(scopes.work).not.toBe(scopes.personal)
  const documents = journalDocuments(scenario)
  expect(documents).toHaveLength(2)
  expect(documents.map((document) => document.scope).sort()).toEqual([scopes.work, scopes.personal].sort())
  const records = {} as Record<SyntheticAlias, Record<string, unknown>>
  for (const document of documents) {
    expect(basename(join(document.file, ".."))).toBe(document.scope.replace(/[^a-z0-9]/g, "-"))
    expect(document.records).toHaveLength(1)
    const record = document.records[0]
    if (record === undefined) throw new Error("the journal document has no record")
    const alias = document.scope === scopes.work ? "work" : "personal"
    assertUnknownJournalRecord(record, document.scope, item)
    records[alias] = record
  }
  return records
}

function assertNoDispatch(stepResult: SyntheticHostStepResult): void {
  expect(stepResult.requests).toEqual([])
  expect(stepResult.effects).toEqual([])
  expect(stepResult.events).toEqual([])
  expect(stepResult.asks).toEqual([])
}

function assertFreshIds(ids: readonly string[]): void {
  expect(ids.length).toBeGreaterThan(0)
  for (const id of ids) expect(id.length).toBeGreaterThan(0)
  expect(new Set(ids).size).toBe(ids.length)
}

function assertEmbeddedAttempts(result: SyntheticHostResult): number {
  assertRegistrationIdentity(result)
  const embedded = result.requests.filter((request) => request.embeddedSdk)
  expect(embedded).toHaveLength(4)
  expect(result.startupRequests).toHaveLength(4)
  expect(result.startupRequests).toEqual(embedded)
  expect(result.requests.slice(0, 4)).toEqual([...result.startupRequests])
  expect(embedded.map((request) => request.seq)).toEqual([1, 2, 3, 4])
  expect(embedded.map((request) => request.url).sort()).toEqual(
    [
      "http://127.0.0.1:11434/api/tags",
      "http://127.0.0.1:1234/api/v1/models",
      "http://127.0.0.1:8000/health",
      "https://models.opencode.ai/experimental/v2.0/api.json?type=chat,decision,image,video,realtime,embedding,transcription,speech&include=openai-codex,openai-chatgpt",
    ].sort(),
  )
  for (const record of embedded) {
    expect(Object.keys(record).sort()).toEqual([
      "body",
      "embeddedSdk",
      "error",
      "fetchMode",
      "gateway",
      "headers",
      "method",
      "ok",
      "path",
      "recordedEffects",
      "seq",
      "status",
      "stepIndex",
      "url",
    ])
    expect(record).toMatchObject({
      stepIndex: null,
      method: "GET",
      body: "",
      embeddedSdk: true,
      gateway: false,
      fetchMode: "accept",
      ok: false,
      status: 404,
      error: "embedded SDK model catalogue and probes are disabled",
      recordedEffects: 0,
    })
    expect(typeof record.path).toBe("string")
    expect(plain(record.headers)).toBe(true)
    for (const value of Object.values(record.headers)) expect(typeof value).toBe("string")
  }
  expect(result.shutdown).toEqual({ requests: [], effects: [], events: [] })
  return embedded.length
}

function pluginRequests(result: SyntheticHostResult): readonly SyntheticHostRequestRecord[] {
  return result.requests.filter((request) => !request.embeddedSdk)
}

function stepEvents(result: SyntheticHostResult): readonly SyntheticHostEvent[] {
  return result.events.filter((event) => event.stepIndex !== null)
}

describe("the synthetic fixture on the packed plugin in OpenCode 2.6.7", () => {
  for (const item of ITEMS) {
    test(`${item.commitMethod}: declined ask, approved ask, two aliases, attempted calls and restart replay`, async () => {
      const now = new Date()
      const scenario = makeScenario(`${item.task}-confirm-replay`)
      const askRule = [{ action: item.action, resource: "*", effect: "ask" as const }]
      const denyRule = [{ action: item.action, resource: "*", effect: "deny" as const }]
      const expectedAsk = (account: SyntheticAlias) => ({ action: item.action, resources: [`${account}:${item.operation}`] })
      const first = await runHost(
        {
          options: OPTIONS,
          connect: ["work", "personal"],
          steps: [
            { method: item.planMethod, input: { account: "work", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 0, sessionRules: askRule, ask: "reject", expectedAsk: expectedAsk("work") },
            { method: item.planMethod, input: { account: "work", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 2, sessionRules: askRule, ask: "approve", expectedAsk: expectedAsk("work") },
            { method: item.commitMethod, planIdFromStep: 2 },
            { method: item.planMethod, input: { account: "personal", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 5, sessionRules: askRule, ask: "approve", expectedAsk: expectedAsk("personal") },
            { method: item.commitMethod, planIdFromStep: 5 },
            { method: item.planMethod, input: { account: "nobody", ...item.input } },
            { method: item.planMethod, input: { account: "work", ...item.input } },
            { method: item.commitMethod, planIdFromStep: 9, sessionRules: denyRule },
          ],
        },
        scenario,
      )
      expect(first.hostVersion).toBe("2.6.7")
      expect(first.activation.assistantMessages).toBe(0)
      expect(first.activation.messageTypes).not.toContain("assistant")
      const embeddedCount = assertEmbeddedAttempts(first)
      assertAccountsList(first.accountsList, [
        { account: "work", active: true },
        { account: "personal", active: true },
      ])
      expect(first.status).toMatchObject({
        host: { version: "2.6.7", range: "2.6.7" },
        accounts: expect.arrayContaining([{ alias: "work", state: "ready" }, { alias: "personal", state: "ready" }]),
      })

      const planWorkDenied = step(first, 0)
      assertPlan(planWorkDenied, item, "work", now)
      assertWholeState(planWorkDenied.stateAfter, billingState(), "initial state after plan")

      const declined = step(first, 1)
      const declinedExpectation = expectedDeclinedFailure(item)
      assertHostFailure(declined, declinedExpectation)
      assertUnsafeFailureControlsRejected(declined, declinedExpectation)
      const declinedRequestId = assertAskStep(declined, item, "work", "reject")
      expect(declined.requests).toEqual([])
      expect(declined.effects).toEqual([])
      assertWholeState(declined.stateAfter, billingState(), "state after declined ask")

      const planWork = step(first, 2)
      const planIdWork = assertPlan(planWork, item, "work", now)

      const approvedWork = step(first, 3)
      const workCommit = assertCommitStep(approvedWork, item, "work", embeddedCount + 1)
      expect(approvedWork.stateAfter).toEqual(billingState({ [item.task]: { work: { calls: 1, micros: item.micros } } }))
      const workOutput = workCommit.output

      const replayWork = step(first, 4)
      expect(replayWork.ok).toBe(true)
      expect(replayWork.output).toEqual(workOutput)
      assertNoDispatch(replayWork)
      expect(replayWork.stateAfter).toEqual(replayWork.stateBefore)

      const planPersonal = step(first, 5)
      const planIdPersonal = assertPlan(planPersonal, item, "personal", now)

      const approvedPersonal = step(first, 6)
      const personalCommit = assertCommitStep(approvedPersonal, item, "personal", embeddedCount + 2)
      expect(personalCommit.output).not.toEqual(workOutput)
      expect(approvedPersonal.stateAfter).toEqual(
        billingState({ [item.task]: { work: { calls: 1, micros: item.micros }, personal: { calls: 1, micros: item.micros } } }),
      )
      const personalOutput = personalCommit.output

      const replayPersonal = step(first, 7)
      expect(replayPersonal.ok).toBe(true)
      expect(replayPersonal.output).toEqual(personalOutput)
      assertNoDispatch(replayPersonal)
      expect(replayPersonal.stateAfter).toEqual(replayPersonal.stateBefore)

      const unknownAccount = step(first, 8)
      const unknownAccountExpectation = expectedUnknownAccountFailure()
      assertHostFailure(unknownAccount, unknownAccountExpectation)
      assertUnsafeFailureControlsRejected(unknownAccount, unknownAccountExpectation)
      assertNoDispatch(unknownAccount)
      expect(unknownAccount.stateAfter).toEqual(unknownAccount.stateBefore)
      assertWholeState(unknownAccount.stateAfter, billingState({ [item.task]: { work: { calls: 1, micros: item.micros }, personal: { calls: 1, micros: item.micros } } }), "state after unknown account")

      const planWorkForDeny = step(first, 9)
      assertPlan(planWorkForDeny, item, "work", now)

      const deniedRule = step(first, 10)
      const deniedRuleExpectation = expectedDeniedRuleFailure(item)
      assertHostFailure(deniedRule, deniedRuleExpectation)
      assertUnsafeFailureControlsRejected(deniedRule, deniedRuleExpectation)
      assertNoDispatch(deniedRule)
      expect(deniedRule.stateAfter).toEqual(deniedRule.stateBefore)
      assertWholeState(deniedRule.stateAfter, billingState({ [item.task]: { work: { calls: 1, micros: item.micros }, personal: { calls: 1, micros: item.micros } } }), "state after deny rule")

      assertFreshIds([declinedRequestId, workCommit.requestId, personalCommit.requestId])
      expect(pluginRequests(first)).toEqual([
        expectedRequestRecord(item, "work", embeddedCount + 1, 3),
        expectedRequestRecord(item, "personal", embeddedCount + 2, 6),
      ])
      expect(first.events.map((event) => event.seq)).toEqual(first.events.map((_, index) => index + 1))
      expect(first.effects).toEqual([
        {
          operation: item.expected.operation,
          account: "work",
          target: item.expected.target,
          detail: { path: item.path, calls: 1, micros: item.micros },
          contractMethod: item.commitMethod,
        },
        {
          operation: item.expected.operation,
          account: "personal",
          target: item.expected.target,
          detail: { path: item.path, calls: 1, micros: item.micros },
          contractMethod: item.commitMethod,
        },
      ])
      expect(first.stateFinal).toEqual(
        billingState({ [item.task]: { work: { calls: 1, micros: item.micros }, personal: { calls: 1, micros: item.micros } } }),
      )
      const outputs = { work: workOutput, personal: personalOutput }
      const journalBefore = journalDocuments(scenario)
      const records = assertCompletedJournal(scenario, first, item, outputs)
      const journalText = JSON.stringify(records)
      expect(journalText).not.toContain(SYNTHETIC_EXTRACT_TEXT)
      expect(journalText).not.toContain(SYNTHETIC_DECISION_TEXT)

      // Wrong-answer controls: these fail if the checks accept a changed result, account, resource, state or journal.
      const tamperedPlan = clone(planWork.output) as { readonly output: { readonly account: string } }
      expect(() => assertPlanValue(planWork.planId, { ...tamperedPlan, output: { ...tamperedPlan.output, account: "personal" } }, item, "work", now)).toThrow()
      const tamperedCommit = clone(workOutput) as unknown as { output: { usage: { charges: { amount: string }[] } } }
      const tamperedWorkCharge = tamperedCommit.output.usage.charges[0]
      if (tamperedWorkCharge === undefined) throw new Error("the work commit has no charge")
      tamperedWorkCharge.amount = "0.999999"
      expect(() => assertCommitOutputValue(tamperedCommit, item, "work")).toThrow()
      const actualWorkRequest = approvedWork.requests[0]
      if (actualWorkRequest === undefined) throw new Error("the work commit recorded no request")
      const tamperedRequest = clone(actualWorkRequest)
      expect(() => expect(tamperedRequest).toEqual(expectedRequestRecord(item, "work", embeddedCount + 1, 3))).not.toThrow()
      expect(() => expect({ ...tamperedRequest, recordedEffects: 2 }).toEqual(expectedRequestRecord(item, "work", embeddedCount + 1, 3))).toThrow()
      const firstDeclinedAsk = declined.asks[0]
      if (firstDeclinedAsk === undefined) throw new Error("the declined ask recorded no ask")
      expect(() =>
        assertAskStep(
          { ...declined, asks: [{ ...firstDeclinedAsk, resources: [`personal:${item.operation}`] } as SyntheticHostAsk] },
          item,
          "work",
          "reject",
        ),
      ).toThrow()
      const tamperedRecord = clone(records.work)
      ;(tamperedRecord["reservation"] as { amount: string }).amount = "0.00000001"
      expect(() =>
        assertCompletedJournalRecord(tamperedRecord, {
          scope: records.work["accountScope"] as string,
          item,
          alias: "work",
          operationId: (workOutput["output"] as { operationId: string }).operationId,
        }),
      ).toThrow()
      const tamperedCharge = clone(records.personal)
      const chargeEntry = (tamperedCharge["charges"] as { amount: string }[])[0]
      if (chargeEntry === undefined) throw new Error("the personal journal has no charge")
      chargeEntry.amount = "0.999999"
      expect(() =>
        assertCompletedJournalRecord(tamperedCharge, {
          scope: records.personal["accountScope"] as string,
          item,
          alias: "personal",
          operationId: (personalOutput["output"] as { operationId: string }).operationId,
        }),
      ).toThrow()
      expect(() => assertWholeState({ ...billingState(), extra: null }, billingState(), "tampered")).toThrow()

      const activeAccounts = clone(first.accountsList) as { accounts: Record<string, unknown>[]; trust: string }
      const expectedActiveAccounts = [
        { account: "work", active: true },
        { account: "personal", active: true },
      ] as const
      expect(() => assertAccountsList(activeAccounts, expectedActiveAccounts)).not.toThrow()
      expect(() => assertAccountsList({ ...activeAccounts, extra: null }, expectedActiveAccounts)).toThrow()
      const extraAccountList = clone(activeAccounts)
      extraAccountList.accounts.push({ account: "other", integration: "inference-other", active: false })
      expect(() => assertAccountsList(extraAccountList, expectedActiveAccounts)).toThrow()
      const extraEntryField = clone(activeAccounts)
      const firstAccountEntry = extraEntryField.accounts[0]
      if (firstAccountEntry === undefined) throw new Error("accounts_list has no work entry")
      extraEntryField.accounts[0] = { ...firstAccountEntry, extra: null }
      expect(() => assertAccountsList(extraEntryField, expectedActiveAccounts)).toThrow()
      const extraRegistrationPlugin = clone(first.registration) as unknown as Record<string, unknown>
      const registeredPlugin = extraRegistrationPlugin["plugin"]
      if (!plain(registeredPlugin)) throw new Error("the registration plugin is not an object")
      extraRegistrationPlugin["plugin"] = { ...registeredPlugin, extra: null }
      expect(() =>
        assertRegistrationIdentity({ ...first, registration: extraRegistrationPlugin } as unknown as SyntheticHostResult),
      ).toThrow()
      const extraRegistrationField = clone(first.registration) as unknown as Record<string, unknown>
      extraRegistrationField["extra"] = null
      expect(() =>
        assertRegistrationIdentity({ ...first, registration: extraRegistrationField } as unknown as SyntheticHostResult),
      ).toThrow()
      const firstStartupAttempt = first.startupRequests[0]
      if (firstStartupAttempt === undefined) throw new Error("startup recorded no request")
      expect(() => assertEmbeddedAttempts({ ...first, startupRequests: [...first.startupRequests, firstStartupAttempt] })).toThrow()
      expect(() =>
        assertEmbeddedAttempts({ ...first, shutdown: { ...first.shutdown, requests: [firstStartupAttempt] } }),
      ).toThrow()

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
      assertRegistrationIdentity(restarted)
      expect(restarted.registration).toEqual(first.registration)
      assertAccountsList(restarted.accountsList, [
        { account: "work", active: true },
        { account: "personal", active: true },
      ])
      expect(restarted.stateInitial).toEqual(first.stateFinal)
      const replayedWork = step(restarted, 0)
      expect(replayedWork.ok).toBe(true)
      expect(replayedWork.output).toEqual(workOutput)
      assertNoDispatch(replayedWork)
      expect(replayedWork.stateAfter).toEqual(replayedWork.stateBefore)
      const replayedPersonal = step(restarted, 1)
      expect(replayedPersonal.ok).toBe(true)
      expect(replayedPersonal.output).toEqual(personalOutput)
      assertNoDispatch(replayedPersonal)
      expect(replayedPersonal.stateAfter).toEqual(replayedPersonal.stateBefore)
      assertEmbeddedAttempts(restarted)
      expect(pluginRequests(restarted)).toEqual([])
      expect(restarted.effects).toEqual([])
      expect(stepEvents(restarted)).toEqual([])
      expect(restarted.stateFinal).toEqual(first.stateFinal)
      expect(journalDocuments(scenario)).toEqual(journalBefore)
    })

    test(`${item.commitMethod}: a dropped success stays ambiguous for both aliases and restart replay sends nothing`, async () => {
      const now = new Date()
      const scenario = makeScenario(`${item.task}-ambiguous-replay`)
      const askRule = [{ action: item.action, resource: "*", effect: "ask" as const }]
      const expectedAsk = (account: SyntheticAlias) => ({ action: item.action, resources: [`${account}:${item.operation}`] })
      const first = await runHost(
        {
          options: OPTIONS,
          connect: ["work", "personal"],
          steps: [
            { method: item.planMethod, input: { account: "work", ...item.input } },
            {
              method: item.commitMethod,
              planIdFromStep: 0,
              sessionRules: askRule,
              ask: "approve",
              expectedAsk: expectedAsk("work"),
              fetchMode: "drop-after-effect",
            },
            { method: item.planMethod, input: { account: "personal", ...item.input } },
            {
              method: item.commitMethod,
              planIdFromStep: 2,
              sessionRules: askRule,
              ask: "approve",
              expectedAsk: expectedAsk("personal"),
              fetchMode: "drop-after-effect",
            },
          ],
        },
        scenario,
      )
      expect(first.hostVersion).toBe("2.6.7")
      expect(first.activation.assistantMessages).toBe(0)
      const embeddedCount = assertEmbeddedAttempts(first)
      const records = assertUnknownJournal(scenario, first, item)
      expect(records.work["id"]).not.toBe(records.personal["id"])
      const workOperationId = records.work["id"]
      const personalOperationId = records.personal["id"]
      if (typeof workOperationId !== "string" || typeof personalOperationId !== "string") {
        throw new Error("the unknown journal records carry no operation ids")
      }
      const planWork = step(first, 0)
      const planIdWork = assertPlan(planWork, item, "work", now)
      const uncertainWork = step(first, 1)
      assertUncertainFailure(uncertainWork, item, workOperationId)
      assertUnsafeUncertainWrongAnswersRejected(uncertainWork, item, workOperationId)
      const workRequestId = assertAskStep(uncertainWork, item, "work", "approve", embeddedCount + 1)
      expect(uncertainWork.requests).toEqual([expectedRequestRecord(item, "work", embeddedCount + 1, 1, { fetchMode: "drop-after-effect", dropped: true })])
      expect(uncertainWork.effects).toEqual([
        {
          operation: item.expected.operation,
          account: "work",
          target: item.expected.target,
          detail: { path: item.path, calls: 1, micros: item.micros },
          contractMethod: item.commitMethod,
        },
      ])
      expect(uncertainWork.stateBefore).toEqual(billingState())
      assertWholeState(uncertainWork.stateAfter, billingState({ [item.task]: { work: { calls: 1, micros: item.micros } } }), "state after work uncertainty")

      const planPersonal = step(first, 2)
      const planIdPersonal = assertPlan(planPersonal, item, "personal", now)
      const uncertainPersonal = step(first, 3)
      assertUncertainFailure(uncertainPersonal, item, personalOperationId)
      assertUnsafeUncertainWrongAnswersRejected(uncertainPersonal, item, personalOperationId)
      const personalRequestId = assertAskStep(uncertainPersonal, item, "personal", "approve", embeddedCount + 2)
      expect(uncertainPersonal.requests).toEqual([expectedRequestRecord(item, "personal", embeddedCount + 2, 3, { fetchMode: "drop-after-effect", dropped: true })])
      expect(uncertainPersonal.effects).toEqual([
        {
          operation: item.expected.operation,
          account: "personal",
          target: item.expected.target,
          detail: { path: item.path, calls: 1, micros: item.micros },
          contractMethod: item.commitMethod,
        },
      ])
      assertWholeState(uncertainPersonal.stateBefore, billingState({ [item.task]: { work: { calls: 1, micros: item.micros } } }), "state before personal uncertainty")
      const afterBoth = billingState({ [item.task]: { work: { calls: 1, micros: item.micros }, personal: { calls: 1, micros: item.micros } } })
      assertWholeState(uncertainPersonal.stateAfter, afterBoth, "state after both uncertainties")
      assertFreshIds([workRequestId, personalRequestId])
      expect(pluginRequests(first)).toEqual([
        expectedRequestRecord(item, "work", embeddedCount + 1, 1, { fetchMode: "drop-after-effect", dropped: true }),
        expectedRequestRecord(item, "personal", embeddedCount + 2, 3, { fetchMode: "drop-after-effect", dropped: true }),
      ])
      expect(first.effects).toEqual([
        {
          operation: item.expected.operation,
          account: "work",
          target: item.expected.target,
          detail: { path: item.path, calls: 1, micros: item.micros },
          contractMethod: item.commitMethod,
        },
        {
          operation: item.expected.operation,
          account: "personal",
          target: item.expected.target,
          detail: { path: item.path, calls: 1, micros: item.micros },
          contractMethod: item.commitMethod,
        },
      ])
      expect(first.stateFinal).toEqual(afterBoth)

      const restarted = await runHost(
        {
          options: OPTIONS,
          connect: ["work", "personal"],
          initialState: afterBoth,
          steps: [
            { method: item.commitMethod, planId: planIdWork },
            { method: item.commitMethod, planId: planIdPersonal },
          ],
        },
        scenario,
      )
      expect(restarted.hostVersion).toBe("2.6.7")
      expect(restarted.activation.assistantMessages).toBe(0)
      assertRegistrationIdentity(restarted)
      expect(restarted.registration).toEqual(first.registration)
      assertAccountsList(restarted.accountsList, [
        { account: "work", active: true },
        { account: "personal", active: true },
      ])
      expect(restarted.stateInitial).toEqual(afterBoth)
      expect(planIdWork).not.toBe(planIdPersonal)
      const replayWork = step(restarted, 0)
      assertPlanUsedFailure(replayWork, planIdWork)
      assertUnsafePlanUsedWrongAnswersRejected(replayWork, planIdWork)
      assertNoDispatch(replayWork)
      expect(replayWork.stateBefore).toEqual(afterBoth)
      expect(replayWork.stateAfter).toEqual(afterBoth)
      const replayPersonal = step(restarted, 1)
      assertPlanUsedFailure(replayPersonal, planIdPersonal)
      assertUnsafePlanUsedWrongAnswersRejected(replayPersonal, planIdPersonal)
      assertNoDispatch(replayPersonal)
      expect(replayPersonal.stateBefore).toEqual(afterBoth)
      expect(replayPersonal.stateAfter).toEqual(afterBoth)
      assertEmbeddedAttempts(restarted)
      expect(pluginRequests(restarted)).toEqual([])
      expect(restarted.effects).toEqual([])
      expect(stepEvents(restarted)).toEqual([])
      expect(restarted.stateFinal).toEqual(afterBoth)
      expect(journalDocuments(scenario).map((document) => document.records)).toEqual(
        Object.values(records).map((record) => [record]),
      )
    })
  }

  test("records every attempted request at entry, ordered, including foreign and malformed refusals before success and after an applied call", async () => {
    for (const item of ITEMS) {
      const now = new Date()
      const scenario = makeScenario(`${item.task}-request-boundary`)
      const validHeaders = {
        accept: "application/json",
        authorization: `Bearer ${SYNTHETIC_CREDENTIALS.work}`,
        "content-type": "application/json",
      }
      const beforeForeign = {
        url: `https://models.example.test${item.path}`,
        method: "POST",
        headers: validHeaders,
        body: "{}",
      }
      const beforeMalformed = {
        url: SYNTHETIC_GATEWAY_URL + item.path,
        method: "POST",
        headers: validHeaders,
        body: "{",
      }
      const afterUnexpectedNull = {
        url: SYNTHETIC_GATEWAY_URL + item.path,
        method: "POST",
        headers: validHeaders,
        body: '{"unexpected":null}',
      }
      const result = await runHost(
        {
          options: OPTIONS,
          connect: ["work", "personal"],
          probeAttempts: { before: [beforeForeign, beforeMalformed], after: [afterUnexpectedNull] },
          steps: [
            { method: item.planMethod, input: { account: "work", ...item.input } },
            {
              method: item.commitMethod,
              planIdFromStep: 0,
              sessionRules: [{ action: item.action, resource: "*", effect: "ask" }],
              ask: "approve",
              expectedAsk: { action: item.action, resources: [`work:${item.operation}`] },
            },
          ],
        },
        scenario,
      )
      expect(result.hostVersion).toBe("2.6.7")
      expect(result.activation.assistantMessages).toBe(0)
      const embeddedCount = assertEmbeddedAttempts(result)
      assertPlan(step(result, 0), item, "work", now)
      const committed = assertCommitStep(step(result, 1), item, "work", embeddedCount + 3)
      expect(pluginRequests(result)).toEqual([
        {
          seq: embeddedCount + 1,
          stepIndex: null,
          url: `https://models.example.test${item.path}`,
          method: "POST",
          path: item.path,
          headers: validHeaders,
          account: "work",
          body: "{}",
          json: {},
          embeddedSdk: false,
          gateway: false,
          fetchMode: "accept",
          ok: false,
          status: 404,
          error: "foreign origin refused",
          recordedEffects: 0,
        },
        {
          seq: embeddedCount + 2,
          stepIndex: null,
          url: SYNTHETIC_GATEWAY_URL + item.path,
          method: "POST",
          path: item.path,
          headers: validHeaders,
          account: "work",
          body: "{",
          jsonError: "the body is not valid JSON",
          embeddedSdk: false,
          gateway: true,
          fetchMode: "accept",
          ok: false,
          status: 400,
          error: "SYNTHETIC_BODY_INVALID",
          recordedEffects: 0,
        },
        expectedRequestRecord(item, "work", embeddedCount + 3, 1),
        {
          seq: embeddedCount + 4,
          stepIndex: null,
          url: SYNTHETIC_GATEWAY_URL + item.path,
          method: "POST",
          path: item.path,
          headers: validHeaders,
          account: "work",
          body: '{"unexpected":null}',
          json: { unexpected: null },
          embeddedSdk: false,
          gateway: true,
          fetchMode: "accept",
          ok: false,
          status: 400,
          error: "SYNTHETIC_PAYLOAD_REFUSED",
          recordedEffects: 0,
        },
      ])
      expect(result.effects).toHaveLength(1)
      assertWholeState(result.stateFinal, billingState({ [item.task]: { work: { calls: 1, micros: item.micros } } }), "state after request refusals")
      const resultScopes = expectedScopes(result)
      const probeDocuments = journalDocuments(scenario)
      expect(probeDocuments).toHaveLength(1)
      expect(probeDocuments[0]?.scope).toBe(resultScopes.work)
      const probeRecord = probeDocuments[0]?.records[0]
      if (probeRecord === undefined) throw new Error("the probe scenario wrote no journal record")
      assertCompletedJournalRecord(probeRecord, {
        scope: resultScopes.work,
        item,
        alias: "work",
        operationId: (committed.output["output"] as { operationId: string }).operationId,
      })

      // Wrong-answer controls for the recorded attempts: wrong status, foreign flag or effect count must fail.
      const firstRecord = pluginRequests(result)[0]
      if (firstRecord === undefined) throw new Error("the probe scenario recorded no request")
      const wrongRequest = clone(firstRecord)
      expect(() => expect(wrongRequest).toEqual(firstRecord)).not.toThrow()
      expect(() => expect({ ...wrongRequest, gateway: true }).toEqual(firstRecord)).toThrow()
      expect(() => expect({ ...wrongRequest, recordedEffects: 1 }).toEqual(firstRecord)).toThrow()
    }
  })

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
    assertEmbeddedAttempts(result)
    assertAccountsList(result.accountsList, [
      { account: "work", active: true },
      { account: "personal", active: false },
    ])
    for (const index of [0, 2]) {
      const plan = step(result, index)
      expect(plan.ok).toBe(true)
      expect(plan.requests).toEqual([])
      expect(plan.effects).toEqual([])
      expect(plan.events).toEqual([])
      expect(plan.stateAfter).toEqual(plan.stateBefore)
    }
    for (const index of [1, 3]) {
      const refused = step(result, index)
      const refusedExpectation = expectedNeedsSignInFailure()
      assertHostFailure(refused, refusedExpectation)
      assertUnsafeFailureControlsRejected(refused, refusedExpectation)
      assertNoDispatch(refused)
      expect(refused.stateAfter).toEqual(refused.stateBefore)
      assertWholeState(refused.stateAfter, billingState(), "state after unconnected refusal")
    }
    expect(pluginRequests(result)).toEqual([])
    expect(result.effects).toEqual([])
    expect(stepEvents(result)).toEqual([])
    expect(result.stateFinal).toEqual(billingState())
    expect(journalDocuments(scenario)).toEqual([])
  })

  test("permission ask mismatches fail closed before any dispatch", async () => {
    const item = ITEMS[0]
    const scenario = makeScenario("ask-mismatch")
    await expect(
      runHost(
        {
          options: OPTIONS,
          connect: ["work"],
          steps: [
            { method: item.planMethod, input: { account: "work", ...item.input } },
            {
              method: item.commitMethod,
              planIdFromStep: 0,
              sessionRules: [{ action: item.action, resource: "*", effect: "ask" }],
              ask: "approve",
              expectedAsk: { action: item.action, resources: ["personal:models.chat"] },
            },
          ],
        },
        scenario,
      ),
    ).rejects.toThrow(/did not match expected/)
    expect(journalDocuments(scenario)).toEqual([])
  })

  test("wrong-answer controls fail on altered plan and commit expectations", () => {
    const now = new Date()
    for (const item of ITEMS) {
      const expectedPlan: Record<string, unknown> = { planId: "plan_fixture", ...expectedPlanAnswer(item, "work", now) }
      expect(() => assertPlanValue("plan_fixture", expectedPlan, item, "work", now)).not.toThrow()
      expect(() => assertPlanValue("plan_fixture", { ...expectedPlan, output: { ...(expectedPlan["output"] as object), account: "personal" } }, item, "work", now)).toThrow()
      expect(() => assertPlanValue("plan_fixture", { ...expectedPlan, cost: { kind: "unknown", unit: "tokens", limit: 1 } }, item, "work", now)).toThrow()
      const commit: Record<string, unknown> = expectedCommitEnvelope(item, "work")
      expect(() => assertCommitOutputValue(commit, item, "work")).not.toThrow()
      type MutableCommit = {
        output: { data: Record<string, unknown>; usage: { charges: { amount: string }[] }; trace: { providerRequestId: string } }
        trust?: string
      }
      const wrongData = clone(commit) as unknown as MutableCommit
      wrongData.output.data = { ...wrongData.output.data, altered: true }
      expect(() => assertCommitOutputValue(wrongData, item, "work")).toThrow()
      const wrongCharge = clone(commit) as unknown as MutableCommit
      const wrongChargeEntry = wrongCharge.output.usage.charges[0]
      if (wrongChargeEntry === undefined) throw new Error("the expected commit has no charge")
      wrongChargeEntry.amount = "0.999999"
      expect(() => assertCommitOutputValue(wrongCharge, item, "work")).toThrow()
      const wrongAccount = clone(commit) as unknown as MutableCommit
      wrongAccount.output.trace.providerRequestId = `${item.providerPrefix}-personal`
      expect(() => assertCommitOutputValue(wrongAccount, item, "work")).toThrow()
      const wrongTrust = clone(commit) as unknown as MutableCommit
      wrongTrust.trust = "trusted"
      expect(() => assertCommitOutputValue(wrongTrust, item, "work")).toThrow()
    }
  })

  test("the packed fixture entry is the checked-in bundle and its manifest identity matches", () => {
    expect(packedDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(readFileSync(packedEntry).equals(readFileSync(join(REPO, "dist", "index.js")))).toBe(true)
    expect(existsSync(join(packedPackageDir, "package.json"))).toBe(true)
  })
})
