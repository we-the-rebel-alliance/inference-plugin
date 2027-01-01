/**
 * Test-only observation of a separately loaded copy of the exact pinned plugin-contract distribution.
 *
 * The public synthetic fixture result omits its adapters because each contract module keeps them in a private
 * WeakMap. Copying the exact distribution into a disposable directory and appending one test-only export of its own
 * `serializeSyntheticFixture` exposes the adapters and MCP declarations for the matching module without changing
 * dependencies, production exports or trust. The copied module keeps its own WeakMap and trust checks.
 */
import { appendFileSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { fileURLToPath, pathToFileURL } from "node:url"
import type {
  SyntheticFetchRequest,
  SyntheticFetchResponse,
  SyntheticProviderContext,
} from "@we-the-rebel-alliance/plugin-contract/conformance"

type ConformanceModule = typeof import("@we-the-rebel-alliance/plugin-contract/conformance")

export interface ObservedSyntheticFixture {
  readonly serialized: Readonly<Record<string, unknown>>
  readonly adapters: Readonly<Record<string, unknown>>
}

export interface SyntheticKitCopy {
  readonly conformance: ConformanceModule
  readonly observe: ((fixture: unknown) => ObservedSyntheticFixture) | undefined
  readonly cleanup: () => void
}

export interface InstrumentedSyntheticKit extends SyntheticKitCopy {
  readonly observe: (fixture: unknown) => ObservedSyntheticFixture
}

export interface ObservedFixtureExpectation {
  readonly plugin: string
  readonly accounts: readonly unknown[]
  readonly state: unknown
  readonly inputs: unknown
  readonly expectedEffects: unknown
  readonly fetch: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Load a disposable copy of the exact installed contract distribution, optionally with the test-only observer. */
export async function loadSyntheticKitCopy(instrument: boolean): Promise<SyntheticKitCopy> {
  const resolved = import.meta.resolve("@we-the-rebel-alliance/plugin-contract/conformance")
  const packageRoot = dirname(dirname(fileURLToPath(resolved)))
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "inference-synthetic-kit-"))
  const cleanup = (): void => rmSync(root, { recursive: true, force: true })
  try {
    cpSync(join(packageRoot, "dist"), join(root, "dist"), { recursive: true })
    cpSync(join(packageRoot, "package.json"), join(root, "package.json"))
    const chunkDirectory = join(root, "dist", "chunks")
    const chunkFiles = readdirSync(chunkDirectory)
      .filter((name) => name.endsWith(".js"))
      .map((name) => join(chunkDirectory, name))
    const holders = chunkFiles.filter((file) => readFileSync(file, "utf8").includes("function serializeSyntheticFixture("))
    if (holders.length !== 1) throw new Error(`the contract distribution has ${holders.length} synthetic serializers, not one`)
    const chunk = holders[0]
    if (chunk === undefined) throw new Error("the contract distribution has no synthetic serializer chunk")
    let observe: ((fixture: unknown) => ObservedSyntheticFixture) | undefined
    if (instrument) {
      appendFileSync(chunk, "\nexport { serializeSyntheticFixture as observeSyntheticFixture }\n")
      const observer = (await import(pathToFileURL(chunk).href)) as {
        readonly observeSyntheticFixture: (fixture: unknown) => ObservedSyntheticFixture
      }
      observe = observer.observeSyntheticFixture
    }
    const conformance = (await import(pathToFileURL(join(root, "dist", "conformance.js")).href)) as ConformanceModule
    return { conformance, observe, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

/** Load the instrumented copy used to prove the actual returned adapters and MCP declarations. */
export async function loadInstrumentedSyntheticKit(): Promise<InstrumentedSyntheticKit> {
  const copy = await loadSyntheticKitCopy(true)
  if (copy.observe === undefined) {
    copy.cleanup()
    throw new Error("the instrumented contract copy did not export its synthetic fixture observer")
  }
  return { ...copy, observe: copy.observe }
}

/**
 * Compare the canonical serialized fixture and actual returned adapters with independent references captured before
 * the supplied factory ran. The exact key set allows the pinned shape or the newer shape with default empty options
 * and status, rejects hidden uncertainty and MCP declarations, and requires the returned fetch adapter to be the
 * original callback by identity.
 */
export function verifyObservedSyntheticFixture(
  observed: ObservedSyntheticFixture,
  expected: ObservedFixtureExpectation,
): { readonly fetch: (request: SyntheticFetchRequest, context: SyntheticProviderContext) => SyntheticFetchResponse } {
  const fail = (what: string): never => {
    throw new Error(`SYNTHETIC_FIXTURE_OBSERVATION_INVALID: ${what}`)
  }
  if (!isRecord(observed.serialized) || !isRecord(observed.adapters)) fail("the observer returned a malformed fixture")
  const serialized = observed.serialized
  const serializedKeys = Reflect.ownKeys(serialized)
  if (serializedKeys.some((key) => typeof key !== "string")) fail("the serialized fixture has a hidden symbol field")
  const legacyKeys = [
    "accounts",
    "expectedEffects",
    "hasAnswerAsk",
    "hasFetch",
    "hasMcp",
    "hasMcpCall",
    "inputs",
    "mcpTools",
    "plugin",
    "state",
  ].sort()
  const newerKeys = [...legacyKeys, "mcpStatus", "options"].sort()
  const sortedKeys = (serializedKeys as string[]).slice().sort()
  const newer = isDeepStrictEqual(sortedKeys, newerKeys)
  if (!newer && !isDeepStrictEqual(sortedKeys, legacyKeys)) fail(`unexpected serialized fields ${sortedKeys.join(",")}`)
  if (newer) {
    if (!isDeepStrictEqual(serialized.options, {})) fail("the serialized options are not the expected default empty object")
    if (!isDeepStrictEqual(serialized.mcpStatus, {})) fail("the serialized mcpStatus is not the expected default empty object")
  }
  if (!isDeepStrictEqual(serialized.plugin, expected.plugin)) fail("the serialized plugin identity differs")
  if (!isDeepStrictEqual(serialized.accounts, expected.accounts)) fail("the serialized accounts differ")
  if (!isDeepStrictEqual(serialized.state, expected.state)) fail("the serialized state differs")
  if (!isDeepStrictEqual(serialized.inputs, expected.inputs)) fail("the serialized inputs differ")
  if (!isDeepStrictEqual(serialized.expectedEffects, expected.expectedEffects)) fail("the serialized expected effects differ")
  if (!isDeepStrictEqual(serialized.mcpTools, [])) fail("the fixture declares unexpected MCP tools")
  if (serialized.hasFetch !== true) fail("the fixture has no fetch adapter")
  if (serialized.hasAnswerAsk !== false) fail("the fixture has an unexpected answerAsk adapter")
  if (serialized.hasMcp !== false) fail("the fixture has unexpected MCP declarations")
  if (serialized.hasMcpCall !== false) fail("the fixture has an unexpected MCP call adapter")
  const adapterKeys = Reflect.ownKeys(observed.adapters)
  if (adapterKeys.length !== 1 || adapterKeys[0] !== "fetch") fail(`the returned adapters are not only fetch: ${adapterKeys.map(String).join(",")}`)
  const adapter = observed.adapters.fetch
  if (typeof adapter !== "function") fail("the returned fetch adapter is missing or not callable")
  if (typeof expected.fetch !== "function") fail("the independent original fetch reference is missing")
  if (adapter !== expected.fetch) fail("the returned fetch adapter is not the original callback by identity")
  return {
    fetch: adapter as (request: SyntheticFetchRequest, context: SyntheticProviderContext) => SyntheticFetchResponse,
  }
}
