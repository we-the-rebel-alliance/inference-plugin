import * as z from "zod"
import { tokenPrice } from "../domain/accounting.js"
import { Decimal, ModelId, OPERATIONS } from "../domain/contracts.js"
import { format, money } from "../domain/money.js"

// The reviewed capability fixture for Models' two reviewed inference routes: chat completions for schema-constrained
// extraction and System One for bounded decisions. A route is enabled only after its adapter exists and a compatibility
// canary has passed against the live gateway (its `canary` names the reports and the wire revision); a route without a
// price quotes `unavailable`. A newer catalogue entry never enables a route by itself.
//
// A price authorises a charge only when the fixture is verified, the price was reviewed within its freshness limit,
// it names a declared source, and it is an exact upper bound: a per-request price marked as the whole charge or a
// per-token price with a provider-documented ceiling. Estimates, stale or unverified prices and unavailable prices stay
// visible for free planning and never authorise a charge.
//
// This module is data only: no adapter, no catalogue refresh and no network.

const REPORT = /^(?:extractions|decisions)-\d{8}T\d{6}Z\.json$/

const Images = z.strictObject({
  maxCount: z.number().int().positive().nullable(),
  maxBytesEach: z.number().int().positive().nullable(),
  maxBytesTotal: z.number().int().positive().nullable(),
  mimeTypes: z.array(z.string()).max(8),
  ordered: z.boolean().describe("Asset references are ordered, so evidence names the right image."),
})

export const RouteCapability = z.strictObject({
  id: z.string().max(128),
  provider: z.literal("models"),
  operation: z.enum(OPERATIONS),
  model: ModelId,
  canonicalSlug: ModelId.nullable().describe(
    "The dated or canonical model id an answer may name for this route, if different from the requested id. null: only the model id is accepted.",
  ),
  apiRoute: z.string().max(128),
  endpointProfile: z.string().max(128),
  /** documented: in the reviewed gateway documentation; unconfirmed: waiting for review. */
  status: z.enum(["documented", "unconfirmed"]),
  enabled: z.boolean(),
  inputs: z.strictObject({
    text: z.boolean().nullable(),
    images: Images.nullable().describe("null: not supported, or not reviewed."),
    pdf: z.strictObject({ maxCount: z.number().int().positive() }).nullable(),
    textWithDocument: z.boolean().nullable().describe("Whether substantive text state can accompany a document."),
  }),
  maxRequestBytes: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().describe("The output token ceiling the adapter enforces in the request and every quote reserves."),
  effectiveContextTokens: z.number().int().positive().nullable().describe("null: not reviewed for this endpoint."),
  contextAllowance: z
    .strictObject({
      tokens: z.number().int().nonnegative().describe("Tokens the endpoint's own prompt template and overhead add to every request."),
      source: z.string().min(1).max(256).describe("Where the gateway documents this allowance, such as a source id in `sources`."),
    })
    .nullable()
    .describe("The documented template and overhead allowance. Without it a request cannot be shown to fit and is refused. null: not documented."),
  fieldTypes: z.array(z.string()).max(16).describe("Documented upstream field kinds, for extraction routes."),
  listItemTypes: z.array(z.string()).max(8),
  questionTypes: z.array(z.string()).max(8).describe("Documented question kinds, for decision routes."),
  nullThreshold: z.strictObject({ supported: z.boolean().nullable(), unsupportedOn: z.array(z.string()).max(8) }),
  pricing: z
    .strictObject({
      revision: z.string().min(1).max(64),
      source: z.string().min(1).max(8).describe("The id of the reviewed source in the fixture's sources that supports this price."),
      currency: z.literal("USD"),
      perRequest: Decimal.optional(),
      perMillionInputTokens: Decimal.optional(),
      perMillionOutputTokens: Decimal.optional(),
      upperBound: z.boolean().describe("For a per-request price only: true when that price is the whole charge. It never makes a per-token price a ceiling."),
      ceiling: z
        .strictObject({ amount: Decimal, source: z.string().min(1).max(256).describe("Where the gateway documents this maximum, such as a source id in `sources`.") })
        .optional()
        .describe("A provider-documented maximum charge per request. Without it a per-token price is an estimate."),
    })
    .superRefine((pricing, context) => {
      if (pricing.perRequest === undefined && pricing.perMillionInputTokens === undefined && pricing.perMillionOutputTokens === undefined)
        context.addIssue({ code: "custom", message: "a price must define perRequest, perMillionInputTokens or perMillionOutputTokens" })
      const rates = [pricing.perRequest, pricing.perMillionInputTokens, pricing.perMillionOutputTokens].filter((value): value is string => value !== undefined)
      if (rates.length > 0 && rates.every((value) => /^0(?:\.0+)?$/.test(value)))
        context.addIssue({ code: "custom", message: "a price must have a positive USD rate, never a zero placeholder" })
      if (pricing.ceiling !== undefined && /^0(?:\.0+)?$/.test(pricing.ceiling.amount))
        context.addIssue({ code: "custom", message: "a documented ceiling must be a positive USD amount" })
    })
    .nullable()
    .describe("null: no price in the reviewed sources."),
  zdr: z.enum(["supported", "unsupported", "unknown"]),
  canary: z
    .strictObject({
      status: z.enum(["not_run", "passed", "failed"]),
      on: z.iso.date().nullable(),
      reports: z
        .strictObject({
          request: z.string().regex(REPORT).describe("The report whose request canary passed."),
          malformed: z.string().regex(REPORT).describe("The report whose malformed-request canary passed (a 4xx)."),
        })
        .optional()
        .describe("The redacted canary reports that show the pass, by file name."),
      wireRevision: z.string().max(64).optional().describe("The adapter's WIRE_REVISION the canary passed against. Another revision needs the canary again."),
    })
    .describe("The opt-in compatibility canary against the live Models gateway (scripts/canary-*.ts). A route is enabled only after it passed."),
  notes: z.array(z.string().max(512)).max(8),
})
export type RouteCapability = z.infer<typeof RouteCapability>

/** The fixture metadata, without its routes: shared by the fixture parser and the capabilities answer. */
export const CapabilityFixtureMeta = z.strictObject({
  schemaVersion: z.literal(1),
  provider: z.literal("models"),
  revision: z.string().max(64),
  reviewedOn: z.iso.date(),
  basis: z.literal("documentation"),
  verified: z.boolean().describe("True only when the fixture's provider facts and prices were independently verified. The built-in fixture stays false."),
  notice: z.string().max(1024),
  sources: z.array(z.strictObject({ id: z.string().max(8), title: z.string().min(1).max(256), url: z.url() })).max(16),
  catalog: z
    .strictObject({ checkedOn: z.iso.date().nullable(), status: z.enum(["not_checked", "in_step", "drift"]) })
    .describe("The last comparison with the Models model catalogue (catalog.ts). Drift is reported, never acted on: a new model is a disabled candidate."),
})

export const CapabilityFixture = CapabilityFixtureMeta.extend({ routes: z.array(RouteCapability).max(32) }).superRefine((fixture, context) => {
  const sourceIds = new Set(fixture.sources.map((source) => source.id))
  if (sourceIds.size !== fixture.sources.length) context.addIssue({ code: "custom", message: "fixture source ids must be unique", path: ["sources"] })
  fixture.routes.forEach((route, index) => {
    if (route.enabled && route.canary.status !== "passed")
      context.addIssue({ code: "custom", message: `${route.model} is enabled without a passed compatibility canary`, path: ["routes", index] })
    if (route.enabled && (route.canary.reports === undefined || route.canary.wireRevision === undefined))
      context.addIssue({ code: "custom", message: `${route.model} is enabled without its canary reports and wire revision`, path: ["routes", index] })
    const prefix = route.operation === "extract" ? "extractions-" : route.operation === "decide" ? "decisions-" : undefined
    const reports = route.canary.reports
    if (reports && (prefix === undefined || !reports.request.startsWith(prefix) || !reports.malformed.startsWith(prefix)))
      context.addIssue({ code: "custom", message: `${route.model}'s canary reports are not from its own endpoint (${prefix ?? "none"})`, path: ["routes", index] })
    if (route.pricing && !sourceIds.has(route.pricing.source))
      context.addIssue({ code: "custom", message: `${route.model}'s price names source ${route.pricing.source}, which is not in the fixture sources`, path: ["routes", index, "pricing", "source"] })
    if (route.pricing?.ceiling && !sourceIds.has(route.pricing.ceiling.source))
      context.addIssue({ code: "custom", message: `${route.model}'s ceiling names source ${route.pricing.ceiling.source}, which is not in the fixture sources`, path: ["routes", index, "pricing", "ceiling", "source"] })
  })
})
export type CapabilityFixture = z.infer<typeof CapabilityFixture>

const CHAT = "POST /v1/chat/completions"
const SYSTEMONE = "POST /v1/systemone"
const NO_IMAGES = null
const NOT_RUN = { status: "not_run", on: null } as const

export const MODELS_CAPABILITIES: CapabilityFixture = CapabilityFixture.parse({
  schemaVersion: 1,
  provider: "models",
  revision: "models-2026-12-18.1",
  reviewedOn: "2026-12-18",
  basis: "documentation",
  verified: false,
  notice:
    "Reviewed against the Models gateway contract on 2026-12-18: chat completions with response_format json_schema for extraction and POST /v1/systemone for bounded decisions. Every call routes through Models under the deployment no-training floor, optional zdr_only policy, budgets and cost.line@2 metering. A route is enabled only after its compatibility canary has passed. This built-in fixture is documentation-derived and unverified; its prices, and estimate-only or stale prices, never authorise a charge.",
  sources: [
    { id: "M1", title: "Models dialect and fidelity guide", url: "https://models.example.com/docs/dialects" },
    { id: "M2", title: "Models data policy", url: "https://models.example.com/docs/data-policy" },
    { id: "M3", title: "Models OpenAPI contract", url: "https://models.example.com/v1/openapi.json" },
  ],
  catalog: { checkedOn: null, status: "not_checked" },
  routes: [
    {
      id: "models:extract:deepseek-v4.1-flash",
      provider: "models",
      operation: "extract",
      model: "deepseek-v4.1-flash",
      canonicalSlug: "deepseek-v4.1-flash",
      apiRoute: CHAT,
      endpointProfile: "models-chat-json-schema",
      status: "documented",
      enabled: true,
      inputs: { text: true, images: null, pdf: null, textWithDocument: null },
      maxRequestBytes: 16 * 1024 * 1024,
      maxOutputTokens: 4096,
      effectiveContextTokens: 1_000_000,
      contextAllowance: null,
      fieldTypes: ["text", "number", "date", "time", "datetime", "list"],
      listItemTypes: ["text"],
      questionTypes: [],
      nullThreshold: { supported: true, unsupportedOn: ["list"] },
      pricing: { revision: "models-catalog-2026-12-16", source: "M3", currency: "USD", perMillionInputTokens: "0.12", perMillionOutputTokens: "0.48", upperBound: false },
      zdr: "supported",
      canary: {
        status: "passed",
        on: "2026-12-18",
        reports: { request: "extractions-20261218T000000Z.json", malformed: "extractions-20261218T000001Z.json" },
        wireRevision: "models-chat-extraction-2026-12-18.1",
      },
      notes: [
        "Schema-constrained extraction over Models chat completions with response_format json_schema.",
        "This version enables only this reviewed deepseek-v4.1-flash text route; other models, including BYOK/vLLM endpoints, remain unconfirmed and disabled until reviewed canaries and prices exist.",
        "A size cap keeps the whole request within 16 MiB; output is capped at 4096 tokens per call; no PDF input is adopted on this route.",
      ],
    },
    {
      id: "models:extract:byok/vllm/extractor",
      provider: "models",
      operation: "extract",
      model: "byok/vllm/extractor",
      canonicalSlug: null,
      apiRoute: CHAT,
      endpointProfile: "models-chat-json-schema",
      status: "unconfirmed",
      enabled: false,
      inputs: { text: true, images: NO_IMAGES, pdf: null, textWithDocument: null },
      maxRequestBytes: null,
      maxOutputTokens: 4096,
      effectiveContextTokens: null,
      contextAllowance: null,
      fieldTypes: ["text", "number", "date", "time", "datetime", "list"],
      listItemTypes: ["text"],
      questionTypes: [],
      nullThreshold: { supported: null, unsupportedOn: [] },
      pricing: null,
      zdr: "unknown",
      canary: NOT_RUN,
      notes: ["Unconfirmed and disabled example of a self-hosted compatible vLLM endpoint behind Models BYOK routing. No compatibility canary has passed and no price is recorded; it is unavailable until both are reviewed and its profile remains ineligible."],
    },
    {
      id: "models:decide:jev-1.14",
      provider: "models",
      operation: "decide",
      model: "jev-1.14",
      canonicalSlug: "typesafe/jev-1.14",
      apiRoute: SYSTEMONE,
      endpointProfile: "models-systemone",
      status: "documented",
      enabled: true,
      inputs: { text: true, images: NO_IMAGES, pdf: null, textWithDocument: null },
      maxRequestBytes: null,
      maxOutputTokens: 4096,
      effectiveContextTokens: 64000,
      contextAllowance: { tokens: 0, source: "Models catalogue" },
      fieldTypes: [],
      listItemTypes: [],
      questionTypes: ["noul", "choice", "score"],
      nullThreshold: { supported: null, unsupportedOn: [] },
      pricing: { revision: "models-catalog-2026-12-16", source: "M3", currency: "USD", perMillionInputTokens: "0.042", perMillionOutputTokens: "0", upperBound: false },
      zdr: "supported",
      canary: {
        status: "passed",
        on: "2026-12-18",
        reports: { request: "decisions-20261218T000000Z.json", malformed: "decisions-20261218T000001Z.json" },
        wireRevision: "models-systemone-2026-12-18.1",
      },
      notes: [
        "Pass-through System One on Models with zero content capture, exact decimal probabilities and question_set_digest on usage.",
        "Enabled for noul, choice and score over text; box and image input are not adopted in this version.",
      ],
    },
  ],
})


/** Days from the review date to `now`, never negative. */
export function fixtureAgeDays(fixture: Pick<CapabilityFixture, "reviewedOn">, now: Date) {
  const reviewed = Date.parse(`${fixture.reviewedOn}T00:00:00Z`)
  return Math.max(0, Math.floor((now.getTime() - reviewed) / 86_400_000))
}

/** After this many days a fixture price is stale and cannot authorise a charge. */
export const STALE_AFTER_DAYS = 30

/** Whether a recorded price is an exact upper bound: a whole per-request charge, or a per-token price with a ceiling. */
export function pricingIsUpperBound(pricing: NonNullable<RouteCapability["pricing"]>): boolean {
  const perToken = pricing.perMillionInputTokens !== undefined || pricing.perMillionOutputTokens !== undefined
  return perToken ? pricing.ceiling !== undefined : pricing.upperBound === true
}

/** The exact upper-bound amount a recorded price authorises, or undefined when it is only an estimate. */
export function pricingUpperBound(pricing: NonNullable<RouteCapability["pricing"]> | null): string | undefined {
  if (!pricing || !pricingIsUpperBound(pricing)) return undefined
  return pricing.ceiling !== undefined ? format(money(pricing.ceiling.amount)) : tokenPrice(pricing, 0)
}

const positiveAmount = (value: string) => {
  try {
    return money(value).units > 0n
  } catch {
    return false
  }
}

/** The shared positive-price checks: a recorded price must be a positive USD amount and current. */
function basePriceProblems(
  route: Pick<RouteCapability, "model" | "pricing">,
  fixture: Pick<CapabilityFixture, "reviewedOn">,
  now: Date,
  requireUpperBound: boolean,
): string[] {
  if (!route.pricing) return [`no price is recorded for ${route.model} in the reviewed sources`]
  const pricing = route.pricing
  const problems: string[] = []
  const ageDays = fixtureAgeDays(fixture, now)
  if (ageDays > STALE_AFTER_DAYS)
    problems.push(`the fixture price for ${route.model} is stale: last reviewed on ${fixture.reviewedOn}, ${ageDays} days ago, beyond the ${STALE_AFTER_DAYS}-day limit`)
  if (requireUpperBound && !pricingIsUpperBound(pricing))
    problems.push(`the price for ${route.model} is only an estimate, not an exact upper bound or provider-documented ceiling`)
  const rates = [pricing.perRequest, pricing.perMillionInputTokens, pricing.perMillionOutputTokens].filter((value): value is string => value !== undefined)
  const bound = requireUpperBound && pricingIsUpperBound(pricing) ? pricingUpperBound(pricing) : undefined
  if (rates.length === 0 || !rates.some(positiveAmount) || (bound !== undefined && !positiveAmount(bound)))
    problems.push(`the price for ${route.model} is not a positive USD amount, so it cannot authorise a charge`)
  return problems
}

/** Why a route's recorded price cannot authorise a charge on a hosted or signed-grant path, or empty when it can. */
export function priceProblems(
  route: Pick<RouteCapability, "model" | "pricing">,
  fixture: Pick<CapabilityFixture, "reviewedOn" | "verified">,
  now: Date,
): string[] {
  if (!route.pricing) return [`no price is recorded for ${route.model} in the reviewed sources`]
  const problems: string[] = []
  if (fixture.verified !== true) problems.push(`the price for ${route.model} is documentation-derived and not verified against the provider`)
  problems.push(...basePriceProblems(route, fixture, now, true))
  return problems
}

/**
 * On stock OpenCode's unverified path, a missing or old price never refuses a call: the preview and confirmation
 * question say that the price is missing or old, and any finite spend cap the person set still applies when a positive
 * price estimate is available.
 */
export function unhostedPriceProblems(
  _route: Pick<RouteCapability, "model" | "pricing">,
  _fixture: Pick<CapabilityFixture, "reviewedOn">,
  _now: Date,
): string[] {
  return []
}
