import * as z from "zod"
import { Decimal, ModelId, OPERATIONS } from "../domain/contracts.js"

// The reviewed capability fixture for Models' two reviewed inference routes: chat completions for schema-constrained
// extraction and System One for bounded decisions. A route is enabled only after its adapter exists and a compatibility
// canary has passed against the live gateway (its `canary` names the reports and the wire revision); a route without a
// price quotes `unavailable`. A newer catalogue entry never enables a route by itself.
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
      revision: z.string().max(64),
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

export const CapabilityFixture = z.strictObject({
  schemaVersion: z.literal(1),
  provider: z.literal("models"),
  revision: z.string().max(64),
  reviewedOn: z.iso.date(),
  basis: z.literal("documentation"),
  verified: z.literal(false),
  notice: z.string().max(1024),
  sources: z.array(z.strictObject({ id: z.string().max(8), title: z.string().max(256), url: z.url() })).max(16),
  catalog: z
    .strictObject({ checkedOn: z.iso.date().nullable(), status: z.enum(["not_checked", "in_step", "drift"]) })
    .describe("The last comparison with the Models model catalogue (catalog.ts). Drift is reported, never acted on: a new model is a disabled candidate."),
  routes: z
    .array(RouteCapability)
    .max(32)
    .superRefine((routes, context) => {
      for (const route of routes) {
        if (route.enabled && route.canary.status !== "passed") context.addIssue({ code: "custom", message: `${route.model} is enabled without a passed compatibility canary` })
        if (route.enabled && (route.canary.reports === undefined || route.canary.wireRevision === undefined))
          context.addIssue({ code: "custom", message: `${route.model} is enabled without its canary reports and wire revision` })
        const prefix = route.operation === "extract" ? "extractions-" : route.operation === "decide" ? "decisions-" : undefined
        const reports = route.canary.reports
        if (reports && (prefix === undefined || !reports.request.startsWith(prefix) || !reports.malformed.startsWith(prefix)))
          context.addIssue({ code: "custom", message: `${route.model}'s canary reports are not from its own endpoint (${prefix ?? "none"})` })
      }
    }),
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
    "Reviewed against the Models gateway contract on 2026-12-18: chat completions with response_format json_schema for extraction and POST /v1/systemone for bounded decisions. Every call routes through Models under the deployment no-training floor, optional zdr_only policy, budgets and cost.line@2 metering. A route is enabled only after its compatibility canary has passed.",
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
      effectiveContextTokens: 1_000_000,
      contextAllowance: null,
      fieldTypes: ["text", "number", "date", "time", "datetime", "list"],
      listItemTypes: ["text"],
      questionTypes: [],
      nullThreshold: { supported: true, unsupportedOn: ["list"] },
      pricing: { revision: "models-catalog-2026-12-16", currency: "USD", perMillionInputTokens: "0.12", perMillionOutputTokens: "0.48", upperBound: false },
      zdr: "supported",
      canary: {
        status: "passed",
        on: "2026-12-18",
        reports: { request: "extractions-20261218T000000Z.json", malformed: "extractions-20261218T000001Z.json" },
        wireRevision: "models-chat-extraction-2026-12-18.1",
      },
      notes: [
        "Schema-constrained extraction over Models chat completions with response_format json_schema.",
        "Works with any Models text model, including self-hosted compatible vLLM endpoints behind Models routing.",
        "A size cap keeps the whole request within 16 MiB; no PDF input is adopted on this route.",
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
      effectiveContextTokens: null,
      contextAllowance: null,
      fieldTypes: ["text", "number", "date", "time", "datetime", "list"],
      listItemTypes: ["text"],
      questionTypes: [],
      nullThreshold: { supported: null, unsupportedOn: [] },
      pricing: null,
      zdr: "unknown",
      canary: NOT_RUN,
      notes: ["A self-hosted compatible vLLM endpoint example behind Models BYOK routing. Enable it after a compatible canary passes."],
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
      effectiveContextTokens: 64000,
      contextAllowance: { tokens: 0, source: "Models catalogue" },
      fieldTypes: [],
      listItemTypes: [],
      questionTypes: ["noul", "choice", "score"],
      nullThreshold: { supported: null, unsupportedOn: [] },
      pricing: { revision: "models-catalog-2026-12-16", currency: "USD", perMillionInputTokens: "0.042", perMillionOutputTokens: "0", upperBound: false },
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

/** After this many days a fixture is reported stale. */
export const STALE_AFTER_DAYS = 30
