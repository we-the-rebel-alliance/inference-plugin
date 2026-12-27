import { createHash } from "node:crypto"
import { canonicalJson } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type * as z from "zod"
import { acceptanceProfileOf, fieldSetOf, profileModel, questionSetOf, type Config } from "./config.js"
import { inputTokenRange, serializedRequest, tokenPrice } from "./accounting.js"
import { REVIEW_PROFILE } from "./acceptance.js"
import { FIELD_TYPES, type DecideInput, type Exclusion, type ExtractInput, type Operation, type PlanInput, type PlanResult, type ReadInput, type SourceInput } from "./contracts.js"
import { gatewayOriginFor, hostOf } from "./egress.js"
import { IMPLEMENTED_QUESTION_TYPES } from "./question-wire.js"
import { OPERATION_MODULE } from "./registry.js"
import { PLUGIN_NAME } from "./ids.js"
import { fixtureAgeDays, priceProblems, STALE_AFTER_DAYS, unhostedPriceProblems, type CapabilityFixture, type RouteCapability } from "../provider/capabilities.js"
import { decisionsAdapter } from "../provider/decisions.js"
import { extractionsAdapter } from "../provider/extractions.js"
import type { SpendAuthority } from "./spend.js"
import type { Snapshot } from "../runtime/sources.js"

// Deterministic eligibility and the local plan (handoff §5, §15.2). Pure: no file system, no network, no clock except
// the `now` passed in. Routing is explicit: the requested profile or model is the only candidate; every other reviewed
// route is listed as an alternative with its reasons and is never chosen automatically.

/** What the planner needs to know about the current process. */
export interface PlanContext {
  readonly config: Config
  readonly fixture: CapabilityFixture
  /** Whether the operation's tool is registered and implemented in this version. */
  readonly implemented: (operation: Operation) => boolean
  readonly now: Date
  /** The account alias whose gateway origin is quoted; a preview and its commit use the same plan alias. */
  readonly account?: string | undefined
  /** Stock OpenCode allows a fresh unverified price through an unknown-price disclosure; host paths stay strict. */
  readonly authority?: SpendAuthority | undefined
}

const authorityOf = (context: PlanContext): SpendAuthority => context.authority ?? "host"

type Modality = "text" | "image" | "pdf" | "unknown"
type PlanRequest = z.infer<typeof PlanInput>
type Input = z.infer<typeof ExtractInput> | z.infer<typeof DecideInput> | z.infer<typeof ReadInput>
type Source = z.infer<typeof SourceInput>

// Maps, not records: a key from a file name is looked up without reaching a prototype.
const EXTENSIONS: ReadonlyMap<string, Modality> = new Map(Object.entries({ txt: "text", md: "text", csv: "text", json: "text", pdf: "pdf", png: "image", jpg: "image", jpeg: "image", webp: "image" } as const))
const IMAGE_MIME: ReadonlyMap<string, string> = new Map(Object.entries({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" }))

/** The source's modality, from supplied facts only: the kind, an artifact's declaration, or a file name's extension. */
export function modalityOf(source: Source): { modality: Modality; mimeType?: string; fromName: boolean } {
  switch (source.kind) {
    case "text":
      return { modality: "text", mimeType: "text/plain", fromName: false }
    case "path": {
      const extension = /\.([A-Za-z0-9]+)$/.exec(source.path)?.[1]?.toLowerCase() ?? ""
      const modality = EXTENSIONS.get(extension) ?? "unknown"
      const image = IMAGE_MIME.get(extension)
      return { modality, fromName: true, ...(modality === "pdf" ? { mimeType: "application/pdf" } : image ? { mimeType: image } : {}) }
    }
    case "artifact": {
      const { kind, mimeType } = source.artifact
      const modality: Modality = kind === "text" || kind === "json" ? "text" : kind === "image" ? "image" : kind === "pdf" ? "pdf" : "unknown"
      return { modality, mimeType, fromName: false }
    }
    case "bundle":
      return { modality: "unknown", fromName: false }
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")
const canonical = (value: unknown) => canonicalJson(value)

/** The task's digest: everything but source content, plus the plan's bound destination when one is supplied. */
export function taskDigest(request: PlanRequest, destination?: string) {
  const { source, ...rest } = request.input as Input
  return `sha256:${sha256(canonical({ task: request.task, source: { kind: source.kind }, ...(destination === undefined ? {} : { destination }), ...rest }))}`
}

function sourceDescriptor(source: Source): PlanResult["source"] {
  const { mimeType, fromName } = modalityOf(source)
  switch (source.kind) {
    case "text":
      return {
        kind: "text",
        representation: "provided-text",
        bytes: Buffer.byteLength(source.text, "utf8"),
        codePoints: [...source.text].length,
        sha256: sha256(source.text),
        declared: false,
        mimeType: "text/plain",
        unknowns: [],
      }
    case "path":
      return {
        kind: "path",
        representation: "local-file",
        declared: false,
        ...(mimeType ? { mimeType } : {}),
        unknowns: ["bytes", "sha256", fromName ? "mimeType (only guessed from the file name)" : "mimeType"],
      }
    case "artifact":
      return {
        kind: "artifact",
        representation: "artifact",
        bytes: source.artifact.bytes,
        sha256: source.artifact.sha256,
        declared: true,
        mimeType: source.artifact.mimeType,
        unknowns: ["whether the file still matches its declared hash"],
      }
    case "bundle":
      return { kind: "bundle", representation: "bundle", declared: false, unknowns: ["member sizes and hashes"] }
  }
}

/** The documented field kinds a route accepts that this version also accepts. */
const fieldTypesOf = (route: RouteCapability) => route.fieldTypes.filter((type) => (FIELD_TYPES as readonly string[]).includes(type))

/** Every reason `route` cannot serve `request`, in a stable order. Empty means eligible. */
export function exclusions(request: PlanRequest, route: RouteCapability, context: PlanContext): Exclusion[] {
  const { config } = context
  const reasons = new Set<Exclusion>()
  const input = request.input as Input
  if (route.operation !== request.task) reasons.add("OPERATION_MISMATCH")
  if (route.status === "unconfirmed") reasons.add("ROUTE_UNCONFIRMED")
  if (!route.enabled) reasons.add("ROUTE_DISABLED")
  if (!context.implemented(request.task)) reasons.add("NOT_IMPLEMENTED")
  if (!config.modules[OPERATION_MODULE[request.task]]) reasons.add("MODULE_DISABLED")

  if (input.source.kind === "bundle") reasons.add("BUNDLE_UNSUPPORTED")
  else {
    const { modality, mimeType } = modalityOf(input.source)
    const supported =
      modality === "text" ? route.inputs.text === true
      : modality === "pdf" ? route.inputs.pdf !== null
      : modality === "image" ? route.inputs.images !== null && (mimeType === undefined || route.inputs.images.mimeTypes.includes(mimeType))
      : true // unknown until execution reads the bytes
    if (!supported) reasons.add("MODALITY_UNSUPPORTED")
  }

  if (request.task === "extract") {
    const set = request.input.fieldSet !== undefined ? fieldSetOf(config, request.input.fieldSet) : undefined
    if (request.input.fieldSet !== undefined && !set) reasons.add("FIELD_SET_UNKNOWN")
    const fields = Object.values(set?.fields ?? request.input.fields ?? {})
    const types = fieldTypesOf(route)
    if (fields.some((field) => !types.includes(field.type) || (field.type === "list" && !route.listItemTypes.includes(field.items)))) reasons.add("FIELD_TYPE_UNSUPPORTED")
    if (fields.length > config.limits.maxFields) reasons.add("FIELD_LIMIT")
    // A null threshold only where the route documents it, and never on a kind it refuses: an unknown is a refusal.
    const thresholds = route.nullThreshold
    if (fields.some((field) => field.nullThreshold !== undefined && (thresholds.supported !== true || thresholds.unsupportedOn.includes(field.type)))) reasons.add("NULL_THRESHOLD_UNSUPPORTED")
  }
  if (request.task === "decide") {
    // A versioned question set comes only from the trusted options.
    const set = request.input.questionSet !== undefined ? questionSetOf(config, request.input.questionSet) : undefined
    if (request.input.questionSet !== undefined && !set) reasons.add("QUESTION_SET_UNKNOWN")
    const questions = Object.values(set?.questions ?? request.input.questions ?? {})
    // Box answers need an image-region representation and capability tests this version does not have: refused here,
    // before anything is uploaded, whatever the route documents.
    if (questions.some((question) => !route.questionTypes.includes(question.type) || !IMPLEMENTED_QUESTION_TYPES.includes(question.type))) reasons.add("QUESTION_TYPE_UNSUPPORTED")
    if (questions.length > config.limits.maxFields) reasons.add("FIELD_LIMIT")
  }

  const priceBlocked =
    authorityOf(context) === "plugin-local" ? unhostedPriceProblems(route, context.fixture, context.now).length > 0 : priceProblems(route, context.fixture, context.now).length > 0
  if (priceBlocked) reasons.add("PRICE_UNKNOWN")
  if (config.data.requireZdr && route.zdr !== "supported") reasons.add("ZDR_UNKNOWN")
  return [...reasons]
}

const routeRef = (route: RouteCapability, fixture: CapabilityFixture) => ({
  provider: route.provider,
  model: route.model,
  apiRoute: route.apiRoute,
  endpointProfile: route.endpointProfile,
  capabilityRevision: fixture.revision,
})

function textSnapshot(text: string): Snapshot {
  const bytes = new TextEncoder().encode(text)
  return {
    origin: "text",
    modality: "text",
    mimeType: "text/plain",
    bytes: bytes.byteLength,
    sha256: sha256(text),
    codePoints: [...text].length,
    content: () => Uint8Array.from(bytes),
    text: () => text,
  }
}

/** A quote from the fixture's price, if any. A token estimate is an estimate, never a ceiling. */
export function quoteFor(route: RouteCapability | undefined, input: Input, context: PlanContext): PlanResult["quote"] {
  const ageDays = fixtureAgeDays(context.fixture, context.now)
  const freshness = { reviewedOn: context.fixture.reviewedOn, ageDays, stale: ageDays > STALE_AFTER_DAYS }
  const pricing = route?.pricing
  const priceNotes = [
    ...(context.fixture.verified !== true ? ["the fixture price is documentation-derived and not verified against the provider"] : []),
    ...(freshness.stale ? [`the fixture price is stale: last reviewed on ${freshness.reviewedOn}, ${ageDays} days ago`] : []),
  ]
  if (!route || !pricing) {
    return { kind: "unavailable", basis: "none", freshness, unknowns: [route ? `no price for ${route.model} in the reviewed sources` : "no route is selected", ...priceNotes] }
  }
  const rates = [pricing.perRequest, pricing.perMillionInputTokens, pricing.perMillionOutputTokens].filter((value): value is string => value !== undefined)
  const positiveAmount = (value: string) => /^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/.test(value) && !/^0(?:\.0+)?$/.test(value)
  if (rates.length === 0 || !rates.some(positiveAmount) || (pricing.ceiling !== undefined && !positiveAmount(pricing.ceiling.amount))) {
    return { kind: "unavailable", basis: "none", freshness, unknowns: ["the recorded price is not a positive USD amount", ...priceNotes] }
  }
  const unknowns: string[] = [...priceNotes]
  const perToken = pricing.perMillionInputTokens !== undefined || pricing.perMillionOutputTokens !== undefined
  // A per-token price is a ceiling only through a ceiling the provider documents (see RouteCapability.pricing.ceiling).
  if (perToken && pricing.ceiling !== undefined)
    return { kind: "upper_bound", currency: "USD", amount: pricing.ceiling.amount, basis: "fixture", priceRevision: pricing.revision, freshness, unknowns }
  if (!perToken) {
    const amount = tokenPrice(pricing, 0)
    return pricing.upperBound
      ? { kind: "upper_bound", currency: "USD", amount, basis: "fixture", priceRevision: pricing.revision, freshness, unknowns }
      : { kind: "estimate", currency: "USD", amount, basis: "fixture", priceRevision: pricing.revision, freshness, unknowns: ["the provider may charge differently", ...unknowns] }
  }
  // The same full serialized provider input and enforced output ceiling the commit's quote counts: prompts, schema,
  // escaping and envelope included. Non-text sources have no known bytes until execution reads them.
  const source = input.source
  const adapter = route.operation === "extract" ? extractionsAdapter : route.operation === "decide" ? decisionsAdapter : undefined
  if (source.kind !== "text" || adapter === undefined)
    return { kind: "unavailable", basis: "none", freshness, unknowns: ["input size is unknown until execution reads the source", ...priceNotes] }
  let built: { readonly body: Uint8Array }
  try {
    const prepared = adapter.prepare?.(input, context.config) ?? input
    built = adapter.request(prepared, textSnapshot(source.text), route)
  } catch {
    return { kind: "unavailable", basis: "none", freshness, unknowns: ["the provider request cannot be built for this route", ...priceNotes] }
  }
  const accounting = serializedRequest(built.body, route.maxOutputTokens)
  const tokens = inputTokenRange(accounting)
  if (tokens === undefined) return { kind: "unavailable", basis: "none", freshness, unknowns: ["input size is unknown until execution reads the source", ...priceNotes] }
  unknowns.push("server-side prompt template tokens", "provider passes")
  return {
    kind: "estimate",
    currency: "USD",
    range: {
      min: tokenPrice(pricing, pricing.perMillionInputTokens === undefined ? 0 : tokens.min, 0),
      max: tokenPrice(pricing, pricing.perMillionInputTokens === undefined ? 0 : tokens.max, pricing.perMillionOutputTokens === undefined ? 0 : route.maxOutputTokens),
    },
    basis: "fixture",
    priceRevision: pricing.revision,
    freshness,
    unknowns,
  }
}

const TOOL_OF: { readonly [O in Operation]: string } = { extract: `${PLUGIN_NAME}.commit_extract`, decide: `${PLUGIN_NAME}.commit_decide`, read: `${PLUGIN_NAME}.read` }
/** What the plan says the key scope is: the base integration, then the account's own for a call. */
export const CREDENTIAL_SCOPE = `${PLUGIN_NAME} (per-account: ${PLUGIN_NAME}-<alias>)`

/** The local plan. It never opens a file, calls a provider, refreshes a catalog or reads a key. */
export function plan(request: PlanRequest, context: PlanContext): PlanResult {
  const { config, fixture } = context
  const input = request.input as Input
  const requested = { ...(input.profile === undefined ? {} : { profile: input.profile }), ...(input.model === undefined ? {} : { model: input.model }) }
  const reasons: Exclusion[] = []
  let model = input.model
  if (input.profile !== undefined) {
    model = profileModel(config, input.profile)
    if (model === undefined) reasons.push("PROFILE_UNKNOWN")
  }
  const candidates = fixture.routes.filter((route) => route.operation === request.task)
  const chosen = model === undefined ? undefined : fixture.routes.find((route) => route.model === model && route.operation === request.task) ?? fixture.routes.find((route) => route.model === model)
  if (model !== undefined && chosen === undefined) reasons.push("MODEL_UNKNOWN")
  const assess = (route: RouteCapability) => {
    const found = exclusions(request, route, context)
    return { route: routeRef(route, fixture), eligible: found.length === 0, exclusions: found }
  }
  const selected = chosen === undefined ? undefined : assess(chosen)
  const alternatives = candidates.filter((route) => route !== chosen).map(assess)
  const source = sourceDescriptor(input.source)
  const { modality } = input.source.kind === "bundle" ? { modality: "unknown" as const } : modalityOf(input.source)

  const preparation: PlanResult["preparation"] = []
  if (input.source.kind === "path")
    preparation.push({ step: "authorise-and-snapshot", owner: "inference execution", reason: "Execution asks the host before reading the file, then snapshots, hashes and sniffs it. Plan does not open it." })
  if (input.source.kind === "artifact")
    preparation.push({ step: "verify-artifact", owner: "inference execution", reason: "Execution asserts file access, then checks the file against the artifact's declared size and hash." })
  if (input.source.kind === "bundle") preparation.push({ step: "bundle", owner: "not supported", reason: "No route in this version accepts a bundle of prepared evidence." })
  if (modality === "pdf" && chosen && chosen.inputs.pdf === null)
    preparation.push({ step: "pdf-text or pdf-render", owner: "a media preparation tool (planned)", reason: `${chosen.model} takes no PDF: send its text layer or rendered page images instead.` })

  const coverage: PlanResult["coverage"] =
    modality === "text" && input.source.kind === "text" ? { expected: "complete", basis: "provided-text", notes: ["The supplied text is the whole source representation."] }
    : modality === "pdf" ? { expected: "unknown", basis: "native-file", notes: ["A provider's native PDF reading may skip scanned pages; coverage is reported after execution."] }
    : { expected: "unknown", notes: ["Coverage is known only after execution reads the source."] }

  const review: PlanResult["review"] = {
    likely: true,
    reasons: [
      ...(acceptanceProfileOf(config, input.acceptanceProfile ?? REVIEW_PROFILE)?.mode === "automatic" ? [] : ["CALIBRATION_UNAVAILABLE"]),
      ...(input.acceptanceProfile !== undefined && input.acceptanceProfile !== REVIEW_PROFILE && !acceptanceProfileOf(config, input.acceptanceProfile) ? ["ACCEPTANCE_PROFILE_UNKNOWN"] : []),
    ],
    profileVersion: REVIEW_PROFILE,
  }
  const tool = TOOL_OF[request.task]
  const priceNotes =
    chosen !== undefined && selected?.exclusions.includes("PRICE_UNKNOWN")
      ? authorityOf(context) === "plugin-local"
        ? unhostedPriceProblems(chosen, fixture, context.now)
        : priceProblems(chosen, fixture, context.now)
      : []
  const executionReasons = [
    ...(context.implemented(request.task) ? [] : [`${tool} is not implemented in this version, so nothing can be sent.`]),
    ...(selected && !selected.eligible ? [`The selected route is not eligible: ${selected.exclusions.join(", ")}.`] : []),
    ...(priceNotes.length > 0 ? [`The price cannot authorise a charge: ${priceNotes.join("; ")}.`] : []),
    ...(reasons.length ? [`The request has no route: ${reasons.join(", ")}.`] : []),
  ]
  const origin = gatewayOriginFor(config, context.account ?? "default")
  const host = hostOf(origin)
  return {
    schemaVersion: 1,
    task: request.task,
    digest: taskDigest(request, origin),
    source,
    route: {
      status: reasons.length === 0 && selected?.eligible ? "eligible" : "ineligible",
      requested,
      reasons,
      ...(selected ? { selected } : {}),
      alternatives,
    },
    preparation,
    transmission: chosen
      ? { provider: chosen.provider, apiRoute: chosen.apiRoute, representation: modality === "text" ? "text" : modality === "unknown" ? "unknown until execution" : modality, credentialScope: CREDENTIAL_SCOPE, origin, host }
      : null,
    limits: {
      maxFields: config.limits.maxFields,
      deadlineMs: Math.min(config.limits.deadlineMs, input.limits?.deadlineMs ?? Number.POSITIVE_INFINITY),
      concurrency: config.limits.concurrency,
      route: chosen
        ? {
            maxRequestBytes: chosen.maxRequestBytes,
            effectiveContextTokens: chosen.effectiveContextTokens,
            maxImages: chosen.inputs.images?.maxCount ?? null,
            maxImageBytes: chosen.inputs.images?.maxBytesEach ?? null,
            maxImageBytesTotal: chosen.inputs.images?.maxBytesTotal ?? null,
            maxPdfFiles: chosen.inputs.pdf?.maxCount ?? null,
          }
        : {},
    },
    quote: quoteFor(chosen, input, context),
    coverage,
    review,
    execution: { available: executionReasons.length === 0, tool, reasons: executionReasons },
    unknowns: [
      "the capability fixture is documentation-derived and not verified against the live API",
      ...(chosen?.effectiveContextTokens === null ? ["the endpoint's effective context limit"] : []),
      "whether a failed or timed-out call is charged",
    ],
  }
}
