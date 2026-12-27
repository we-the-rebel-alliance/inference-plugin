// Writes `capabilities.methods` metadata into package.json from the installed handlers, so a declared method's
// description and live tool input cannot drift from the code that answers it.
//
//   npm run manifest:methods
//
// It edits exactly one key of the manifest, `capabilities.methods`; every other byte of package.json is preserved.
// The register adds `account` to a method declared `accounts: optional`, and commits accept only `{ planId }`; this
// mirrors those two shapes from the contract's own register helpers.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import { loadConfig } from "../src/domain/config.js"
import type { HandlerDeps } from "../src/handlers/deps.js"
import { createHandlers } from "../src/handlers/index.js"
import { MODELS_CAPABILITIES } from "../src/provider/capabilities.js"

interface MethodMetadata {
  readonly class: string
  readonly description?: string
  readonly input?: JsonSchema
  readonly accounts?: "optional" | "none"
  readonly operations?: readonly string[]
  readonly plans?: true
  readonly commits?: string
  readonly effect?: "ask" | "deny"
  readonly pinned?: true
  readonly intent?: true
}

const root = fileURLToPath(new URL("../", import.meta.url))
const path = join(root, "package.json")
const pkg = JSON.parse(readFileSync(path, "utf8")) as { version: string; capabilities: { methods: Record<string, MethodMetadata> } }

const deps = {
  manifest: pkg.capabilities,
  version: pkg.version,
  hostVersion: "2.6.7",
  config: loadConfig({}),
  fixture: MODELS_CAPABILITIES,
  profiles: [{ alias: "default", profile: {} }],
  accountProblems: [],
  integration: { connection: { active: async () => undefined } },
  operation: {},
} as unknown as HandlerDeps
const handlers = createHandlers(deps)

const ACCOUNT_PROPERTY: JsonSchema = {
  type: "string",
  description: "The account alias, such as work; omit it when the plugin has one account.",
}

/** The live tool input the contract's register builds: account added for optional, planId only for a commit. */
function toolInput(item: MethodMetadata, handlerInput: JsonSchema | undefined): JsonSchema | undefined {
  if (item.commits !== undefined) return COMMIT_INPUT
  if (handlerInput === undefined) return undefined
  const properties = typeof handlerInput["properties"] === "object" && handlerInput["properties"] !== null ? { ...(handlerInput["properties"] as Record<string, JsonSchema>) } : {}
  const required = Array.isArray(handlerInput["required"]) ? [...(handlerInput["required"] as unknown[])] : []
  if (item.accounts === "optional") properties["account"] = ACCOUNT_PROPERTY
  return { ...handlerInput, type: "object", properties, ...(required.length === 0 ? {} : { required }) }
}

const methods: Record<string, MethodMetadata> = {}
for (const [name, item] of Object.entries(pkg.capabilities.methods)) {
  const handler = handlers[name]
  if (handler === undefined) throw new Error(`no handler for ${name}`)
  const input = toolInput(item, handler.input)
  methods[name] = {
    class: item.class,
    description: handler.description,
    ...(input === undefined ? {} : { input }),
    ...(item.accounts === undefined ? {} : { accounts: item.accounts }),
    ...(item.operations === undefined ? {} : { operations: item.operations }),
    ...(item.plans === undefined ? {} : { plans: item.plans }),
    ...(item.commits === undefined ? {} : { commits: item.commits }),
    ...(item.effect === undefined ? {} : { effect: item.effect }),
    ...(item.pinned === undefined ? {} : { pinned: item.pinned }),
    ...(item.intent === undefined ? {} : { intent: item.intent }),
  }
}

pkg.capabilities.methods = methods
writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`)
console.log(`wrote ${Object.keys(methods).length} methods into package.json`)
