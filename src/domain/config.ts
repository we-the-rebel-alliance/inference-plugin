import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import * as z from "zod"
import { ACCESS_LEVELS, DEFAULT_ACCESS, type AccessLevel } from "@we-the-rebel-alliance/plugin-contract/access"
import { canonicalJson } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { AcceptanceProfile, automaticProblem, HeldOutReport, QuestionSet } from "./acceptance.js"
import { Decimal, MAX_KEYS, ModelId, ProfileName, VersionedName } from "./contracts.js"
import { originProblem } from "./egress.js"
import { FieldSet } from "./fields.js"
import { InferenceError } from "./errors.js"
import { MODULES, type Module } from "./ids.js"

// The trusted plugin options, strict. Secrets are never options: a key is added through an account sign-in and read
// only at the transport boundary. A method input can narrow these limits, never widen them.

/** The profiles used when `profiles` is not set. Setting `profiles` replaces them. */
export const DEFAULT_PROFILES = {
  "extract-typed": { model: "deepseek-v4.1-flash" },
  "extract-pdf": { model: "byok/vllm/extractor" },
  "decide-text": { model: "jev-1.14" },
} as const satisfies Record<string, { model: string }>

/** The default Models gateway origin: the self-hosted bare-metal default; a deployment sets gatewayUrl. */
export const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8080"

export const DEFAULTS = {
  access: DEFAULT_ACCESS,
  modules: { extractions: true, decisions: true, understanding: false },
  limits: { concurrency: 2, maxFields: 32, deadlineMs: 60_000 },
  // Conservative finite defaults so no call is uncapped unless the operator deliberately unsets a scope while leaving
  // another cap in place. Only a verified, current, exact upper bound or documented ceiling can authorise a charge.
  spend: { requestUsd: "0.10", sessionUsd: "1.00", rolling24hUsd: "10.00" },
  data: { requireZdr: false },
  allowUntestedHost: false,
  gatewayUrl: DEFAULT_GATEWAY_URL,
  questionSets: {} as Record<string, never>,
  fieldSets: {} as Record<string, never>,
  acceptanceProfiles: {} as Record<string, never>,
} as const

/** Option names that look like a secret are refused with a pointer to sign-in, never echoed. */
const SECRET_KEY = /(?:api[_-]?key|token|secret|password|credential|authorization|authorisation|bearer)/i

/** The account profile: credentials belong to the sign-in; a profile may override the Models gateway address. */
export const AccountProfileSchema = z.strictObject({
  gatewayUrl: z.url().meta({ title: "Gateway URL" }).describe("The Models gateway origin for this alias; must be https or loopback.").optional(),
})

/** Every option the plugin reads, including the accounts map the contract module owns. */
export const Options = z.strictObject({
  access: z.enum(ACCESS_LEVELS).default(DEFAULTS.access).meta({ title: "Access" }).describe("How much the plugin's methods may do without asking: all allows every non-denied method, ask-changes asks before mutating methods, and read-only denies mutating methods. User OpenCode rules still apply."),
  accounts: z
    .record(z.string(), AccountProfileSchema)
    .meta({ title: "Accounts" })
    .describe("One profile per account alias; the sign-in or host resource token holds the Models credential for that alias.")
    .optional(),
  allowUntestedHost: z.boolean().default(DEFAULTS.allowUntestedHost).meta({ title: "Allow untested host" }).describe("Accepted and has no effect. The plugin starts on any OpenCode version; status reports versions other than 2.6.7 as untested."),
  gatewayUrl: z.url().meta({ title: "Gateway URL" }).describe("The Models gateway origin: any https origin, or a loopback http or https address for local self-hosting and tests. Defaults to the local bare-metal Models address.").optional(),
  modelsUrl: z.url().meta({ title: "Models URL" }).describe("Alias of gatewayUrl: any https origin or a loopback origin.").optional(),
  resourceTokenEndpoint: z.url().meta({ title: "Resource token endpoint" }).describe("Optional neutral host resource-token broker URL; normally OPENCODE_RESOURCE_TOKEN_URL.").optional(),
  modules: z
    .strictObject({
      extractions: z.boolean().default(true).meta({ title: "Extractions" }).describe("Allow extraction previews and commits."),
      decisions: z.boolean().default(true).meta({ title: "Decisions" }).describe("Allow decision previews and commits."),
      understanding: z.boolean().default(false).meta({ title: "Understanding" }).describe("Reserved for a later version; no method uses it."),
    })
    .meta({ title: "Modules" })
    .describe("Which operations are on. understanding is reserved and has no method in this version.")
    .optional(),
  profiles: z
    .record(ProfileName, z.strictObject({ model: ModelId.meta({ title: "Model" }).describe("The reviewed model id this profile names.") }))
    .refine((value) => Object.keys(value).length <= 32, "at most 32 profiles")
    .meta({ title: "Profiles" })
    .describe("Task profiles, each naming a reviewed model. Setting it replaces the built-in profiles.")
    .optional(),
  limits: z
    .strictObject({
      concurrency: z.number().int().min(1).max(8).meta({ title: "Concurrency" }).describe("Requests in flight at once, from 1 to 8."),
      maxFields: z.number().int().min(1).max(64).meta({ title: "Maximum fields" }).describe("The most fields or questions one call may name, up to 64."),
      deadlineMs: z.number().int().min(1000).max(600_000).meta({ title: "Deadline milliseconds" }).describe("The deadline for one provider call, from one second to ten minutes."),
    })
    .partial()
    .meta({ title: "Limits" })
    .describe("The trusted limits a method input can only lower.")
    .optional(),
  spend: z
    .strictObject({
      requestUsd: Decimal.nullable().default(DEFAULTS.spend.requestUsd).meta({ title: "Per-request limit" }).describe("The most one call may reserve, in USD; null for no limit on this scope."),
      sessionUsd: Decimal.nullable().default(DEFAULTS.spend.sessionUsd).meta({ title: "Session limit" }).describe("The most one session may spend, in USD; null for no limit on this scope."),
      rolling24hUsd: Decimal.nullable().default(DEFAULTS.spend.rolling24hUsd).meta({ title: "Rolling 24 hour limit" }).describe("The most any rolling 24 hours may spend, in USD; null for no limit on this scope."),
      requirePricedRoute: z.boolean().meta({ title: "Require priced route" }).describe("Accepted for compatibility; hosted paths require a verified exact price bound.").optional(),
      requireUpperBound: z.boolean().meta({ title: "Require upper bound" }).describe("Accepted for compatibility; hosted paths require a verified exact price bound.").optional(),
    })
    .partial()
    .meta({ title: "Spend" })
    .describe("The spend caps. Finite defaults apply unless set to null; setting all three to null removes the local caps. Commits follow the access level and these caps.")
    .optional(),
  data: z
    .strictObject({
      requireZdr: z.boolean().meta({ title: "Require zero data retention" }).describe("Refuse a route that does not document zero data retention (opt-in zdr_only)."),
      zdrOnly: z.boolean().meta({ title: "Zero data retention only" }).describe("Alias of requireZdr: enforce opt-in zero data retention on the selected route."),
    })
    .partial()
    .meta({ title: "Data" })
    .describe("Data-handling options. The Models deployment enforces the allow_training: false floor for every call.")
    .optional(),
  questionSets: z
    .record(VersionedName, QuestionSet)
    .refine((value) => Object.keys(value).length <= 32, "at most 32 question sets")
    .refine((value) => Object.values(value).every((set) => Object.keys(set.questions).length >= 1 && Object.keys(set.questions).length <= MAX_KEYS), `each question set has 1 to ${MAX_KEYS} questions`)
    .meta({ title: "Question sets" })
    .describe("Versioned question sets, by name, that decide may use instead of inline questions.")
    .optional(),
  fieldSets: z
    .record(VersionedName, z.union([FieldSet, z.string().min(1).max(4096)]))
    .refine((value) => Object.keys(value).length <= 32, "at most 32 field sets")
    .meta({ title: "Field sets" })
    .describe("Versioned field sets, by name, from inline fields or a JSON data file path, that extract may use instead of inline fields.")
    .optional(),
  acceptanceProfiles: z
    .record(VersionedName, AcceptanceProfile)
    .refine((value) => Object.keys(value).length <= 32, "at most 32 acceptance profiles")
    .refine((value) => !Object.keys(value).includes("review-first-v1"), "review-first-v1 is built in and cannot be redefined")
    .meta({ title: "Acceptance profiles" })
    .describe("Versioned acceptance profiles, by name. review-first-v1 is built in.")
    .optional(),
})

export type Options = z.input<typeof Options>

export interface Config {
  readonly access: AccessLevel
  readonly modules: { readonly [M in Module]: boolean }
  readonly profiles: Readonly<Record<string, { readonly model: string }>>
  readonly limits: { readonly concurrency: number; readonly maxFields: number; readonly deadlineMs: number }
  /** The spend caps: finite defaults; `null` unsets one scope only while another cap remains. */
  readonly spend: {
    readonly requestUsd: string | null
    readonly sessionUsd: string | null
    readonly rolling24hUsd: string | null
  }
  readonly data: { readonly requireZdr: boolean }
  readonly allowUntestedHost: boolean
  /** The Models gateway origin, https or loopback, without a trailing slash. */
  readonly gatewayUrl: string
  /** Per-alias gateway origins, from the trusted accounts profiles. */
  readonly accountGatewayUrls: Readonly<Record<string, string>>
  /** Versioned question sets, by name. */
  readonly questionSets: Readonly<Record<string, QuestionSet>>
  /** Versioned field sets, by name. */
  readonly fieldSets: Readonly<Record<string, FieldSet>>
  /** Versioned acceptance profiles, by name; review-first-v1 is built in. */
  readonly acceptanceProfiles: Readonly<Record<string, AcceptanceProfile>>
}

/** A configured question set by name, or undefined. */
export const questionSetOf = (config: Pick<Config, "questionSets">, name: string) => new Map(Object.entries(config.questionSets)).get(name)
/** A configured field set by name, or undefined. */
export const fieldSetOf = (config: Pick<Config, "fieldSets">, name: string) => new Map(Object.entries(config.fieldSets)).get(name)
/** A configured acceptance profile by name, or undefined. */
export const acceptanceProfileOf = (config: Pick<Config, "acceptanceProfiles">, name: string) => new Map(Object.entries(config.acceptanceProfiles)).get(name)

/** The model a configured profile names, or undefined. Looked up without reaching a prototype. */
export const profileModel = (config: Pick<Config, "profiles">, name: string) => new Map(Object.entries(config.profiles)).get(name)?.model

/** The keys of a value, at any depth, that look like secrets. Only key paths are reported, never values. */
const JSON_SAFE_OPTION_KEYS = new Set(["resourceTokenEndpoint"])
function secretPaths(value: unknown, path: string[] = []): string[] {
  if (typeof value !== "object" || value === null) return []
  return Object.entries(value).flatMap(([key, child]) => {
    const joined = [...path, key].join(".")
    const isSecret = SECRET_KEY.test(key) && !(path.length === 0 && JSON_SAFE_OPTION_KEYS.has(key))
    return [...(isSecret ? [[...path, key].join(".")] : []), ...secretPaths(child, [...path, key])]
  })
}

/** Validates the plugin options. An invalid option fails setup with every offending key named, never its value. */
export function loadConfig(options: unknown): Config {
  const secrets = secretPaths(options)
  if (secrets.length > 0)
    throw new InferenceError(
      "OPTIONS_INVALID",
      `The plugin options contain ${secrets.map((path) => `options.${path}`).join(", ")}, which look like secrets; keys are never plugin options.`,
      "Remove them from opencode.json and sign the account in with /connect, then restart OpenCode.",
    )
  const parsed = Options.safeParse(options ?? {})
  if (!parsed.success) {
    const problems = parsed.error.issues.flatMap((issue) => {
      const path = ["options", ...issue.path.map(String)].join(".")
      return issue.code === "unrecognized_keys"
        ? issue.keys.map((key) => `${path}.${key} is not an Inference option`)
        : [`${path} ${issue.message.replace(/^Invalid input: /, "is invalid: ")}`]
    })
    throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: ${problems.join("; ")}.`)
  }
  const value = parsed.data
  const questionSets = value.questionSets ?? {}
  const fieldSets = resolveFieldSets(value.fieldSets ?? {})
  const loaded = Object.entries(value.acceptanceProfiles ?? {}).map(([name, profile]) => {
    const resolved = resolveAcceptedProfile(name, profile)
    return [name, resolved] as const
  })
  const acceptanceProfiles = Object.fromEntries(loaded)
  const untrusted = Object.entries(acceptanceProfiles).flatMap(([name, profile]) => {
    const problem = automaticProblem(name, profile, questionSets)
    return problem ? [`options.acceptanceProfiles.${name}: ${problem}`] : []
  })
  if (untrusted.length)
    throw new InferenceError(
      "OPTIONS_INVALID",
      `The plugin options are invalid: ${untrusted.join("; ")}.`,
      "Evaluate the profile on held-out data with the exact one-sided 95% Clopper-Pearson gate, put its promoted report in the profile, or set its mode to review.",
    )
  const gatewayUrl = checkGatewayUrl(value.gatewayUrl ?? value.modelsUrl ?? DEFAULTS.gatewayUrl, "options.gatewayUrl")
  const accountGatewayUrls = Object.fromEntries(
    Object.entries(value.accounts ?? {}).flatMap(([alias, profile]) => (profile.gatewayUrl === undefined ? [] : [[alias, checkGatewayUrl(profile.gatewayUrl, `options.accounts.${alias}.gatewayUrl`)]] as const)),
  )
  const data = { ...DEFAULTS.data, ...value.data }
  const spend = {
    requestUsd: value.spend?.requestUsd === undefined ? DEFAULTS.spend.requestUsd : value.spend.requestUsd,
    sessionUsd: value.spend?.sessionUsd === undefined ? DEFAULTS.spend.sessionUsd : value.spend.sessionUsd,
    rolling24hUsd: value.spend?.rolling24hUsd === undefined ? DEFAULTS.spend.rolling24hUsd : value.spend.rolling24hUsd,
  }
  return {
    access: value.access,
    modules: Object.fromEntries(MODULES.map((name) => [name, value.modules?.[name] ?? DEFAULTS.modules[name]])) as Config["modules"],
    profiles: value.profiles ?? DEFAULT_PROFILES,
    limits: { ...DEFAULTS.limits, ...value.limits },
    spend,
    data: { requireZdr: data.requireZdr === true || data.zdrOnly === true },
    allowUntestedHost: value.allowUntestedHost,
    gatewayUrl,
    accountGatewayUrls,
    questionSets,
    fieldSets,
    acceptanceProfiles,
  }
}

function resolveFieldSets(raw: Readonly<Record<string, z.infer<typeof FieldSet> | string>>): Record<string, FieldSet> {
  const sets = new Map<string, FieldSet>()
  for (const [name, entry] of Object.entries(raw)) {
    let value: unknown = entry
    if (typeof entry === "string") {
      let parsed: unknown
      try {
        parsed = JSON.parse(readFileSync(isAbsolute(entry) ? entry : resolve(process.cwd(), entry), "utf8")) as unknown
      } catch {
        throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.fieldSets.${name} is not a readable JSON field set file.`, "Check the field set file path and permissions, or inline the fields in the options.")
      }
      value = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "fields" in parsed ? parsed : { fields: parsed }
    }
    const checked = FieldSet.safeParse(value)
    if (!checked.success || Object.keys(checked.data.fields).length < 1 || Object.keys(checked.data.fields).length > MAX_KEYS)
      throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.fieldSets.${name} is not a valid field set of 1 to ${MAX_KEYS} fields.`, "Fix the field set fields or its data file.")
    sets.set(name, checked.data)
  }
  return Object.fromEntries(sets)
}
const trimOrigin = (url: string) => url.replace(/\/+$/, "")
function checkGatewayUrl(url: string, where: string): string {
  const origin = trimOrigin(url)
  const problem = originProblem(origin)
  if (problem !== undefined) {
    throw new InferenceError(
      "OPTIONS_INVALID",
      `The plugin options are invalid: ${where} ${problem}.`,
      "Set the Models gateway origin to an https origin, or a loopback address for local self-hosting or tests.",
    )
  }
  return origin
}

const sha256 = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex")
const DIGEST_KEY = /^(?:digest|sha256|report[_-]?digest|profile[_-]?digest|content[_-]?digest)$/i

/**
 * Read the promoted, digest-bound report file a calibration mart writes, or accept an inline report object. A wrapper
 * may carry `report`, an optional digest over its canonical content (or the report's), and a promotion stage; a
 * non-promoted or digest-mismatched file is refused.
 */
function promotedReport(path: string, profile: string): HeldOutReport {
  let text: string
  try {
    text = readFileSync(isAbsolute(path) ? path : resolve(process.cwd(), path), "utf8")
  } catch {
    throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${profile} report file could not be read.`, "Check the promoted profile file path and permissions, or set its mode to review.")
  }
  let raw: unknown
  try {
    raw = JSON.parse(text) as unknown
  } catch {
    throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${profile} report file is not JSON.`, "Write a valid promoted HeldOutReport JSON file, or set its mode to review.")
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${profile} report file is not an object.`)
  const object = raw as Record<string, unknown>
  const stage = object["stage"] ?? object["status"] ?? object["promotion"]
  if (typeof stage === "string" && !["promote", "promoted", "production"].includes(stage.toLowerCase()))
    throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${profile} report file is at stage ${stage}, not promoted.`, "Only a promoted profile file from the calibration mart may load with mode automatic; otherwise set its mode to review.")
  if (object["promoted"] === false)
    throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${profile} report file is not promoted.`, "Only a promoted profile file from the calibration mart may load with mode automatic; otherwise set its mode to review.")
  const direct = object["report"] ?? object["heldOutReport"] ?? object["held_out_report"]
  const nested = typeof direct === "object" && direct !== null && !Array.isArray(direct) ? direct : object["profile"] && typeof object["profile"] === "object" && ((object["profile"] as Record<string, unknown>)["report"] ?? (object["profile"] as Record<string, unknown>)["heldOutReport"])
  const reportRaw = nested === undefined ? object : nested
  const report = HeldOutReport.safeParse(reportRaw)
  if (!report.success) throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${profile} report file is not a HeldOutReport.`, "Write a valid promoted HeldOutReport JSON file, or set its mode to review.")
  const digestEntry = Object.entries(object).find(([key, value]) => DIGEST_KEY.test(key) && typeof value === "string")
  if (digestEntry) {
    const claimed = String(digestEntry[1]).replace(/^sha256:/i, "").toLowerCase()
    const withoutDigest = Object.fromEntries(Object.entries(object).filter(([key]) => !DIGEST_KEY.test(key)))
    const candidates = [sha256(reportRaw), sha256(withoutDigest), sha256(object), createHash("sha256").update(text).digest("hex")]
    if (!candidates.includes(claimed))
      throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${profile} report file digest does not match its content.`, "Promote the profile again from the calibration mart so its digest and report match.")
  }
  return report.data
}

function resolveAcceptedProfile(name: string, profile: z.infer<typeof AcceptanceProfile>): AcceptanceProfile {
  const file = profile.reportFile ?? profile.profileFile ?? profile.promotedFile
  if (file !== undefined) {
    if (profile.report !== undefined)
      throw new InferenceError("OPTIONS_INVALID", `The plugin options are invalid: options.acceptanceProfiles.${name} has both report and a report file.`, "Pass either an inline report or a promoted file path.")
    return { ...profile, report: promotedReport(file, name) }
  }
  if (typeof profile.report === "string") return { ...profile, report: promotedReport(profile.report, name) }
  return profile as AcceptanceProfile
}

/** The options as JSON Schema: the manifest carries exactly this, and a test keeps the two equal. */
export const OPTIONS_JSON_SCHEMA = z.toJSONSchema(Options, { io: "input", unrepresentable: "any" }) as Record<string, unknown>
