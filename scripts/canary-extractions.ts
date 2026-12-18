#!/usr/bin/env bun
// The opt-in compatibility canary for Models' chat extraction route. It SPENDS money and is never run by `npm run
// check` or CI. It refuses to start unless every one of these is given:
//
//   MODELS_CANARY_KEY=<key>       a Models key in the environment, used only for this run
//   --budget-usd <amount>         the most this run may spend, at most 0.10
//   --per-call-usd <amount>       the most one call may cost (its worst case), at most the budget
//   --yes-spend                   an explicit acknowledgement that the run sends requests that are charged
//
// and it refuses in CI (CI set). Separate canaries, chosen with --only (default: all):
//   catalog    GET /v1/models, without the key, and report drift (catalog.ts)
//   text       one tiny DeepSeek text extraction, validated by the adapter's strict response schema
//   image      one 1x1 PNG extraction on a route that documents images
//   malformed  a malformed chat request (canary-malformed.ts): Models must refuse it with a 4xx
//
// At most four POSTs, each through the plugin's own transport and adapter. Before each POST the spend so far plus the
// call's worst case must fit the budget, so the run cannot overshoot it by its own accounting; after it, the reported
// charge is counted whatever the HTTP status, or the worst case when none is reported (canary-budget.ts). --dry-run prints what would be sent and sends nothing. It prints a JSON report with the suggested canary
// status per route; it never edits the fixture or enables a route: a person reviews the report and changes the fixture.
// --shape adds, for each answer, its structure (paths, types, lengths; never a value or the source text) and, when the
// adapter refuses it, the exact refusal: the path, what the contract expects and the type found (canary-shape.ts). It
// reads only answers already paid for, so the budget rules are unchanged.
import { ExtractInput } from "../src/domain/contracts.js"
import { InferenceError } from "../src/domain/errors.js"
import { format } from "../src/domain/money.js"
import { catalogDrift, catalogModels } from "../src/provider/catalog.js"
import { MODELS_CAPABILITIES, type RouteCapability } from "../src/provider/capabilities.js"
import { extractionsAdapter } from "../src/provider/extractions.js"
import { createTransport, MODELS_ORIGIN, TransportError } from "../src/provider/http.js"
import { snapshot, type FileAccess, type Snapshot } from "../src/runtime/sources.js"
import { canaryArgs, provenance } from "./canary-cli.js"
import { BREAKS, malformedRequest } from "./canary-malformed.js"
import { failureOf, shapeOf } from "./canary-shape.js"

const CANARIES = ["catalog", "text", "image", "malformed"] as const
type Canary = (typeof CANARIES)[number]
const { key, budget, perCall, spend, selected, dryRun, shape } = canaryArgs("canary-extractions", CANARIES, process.argv.slice(2), process.env)

const route = (model: string): RouteCapability => {
  const found = MODELS_CAPABILITIES.routes.find((item) => item.model === model && item.operation === "extract")
  if (!found) throw new Error(`${model} is not in the fixture`)
  return found
}
const noFiles = {} as FileAccess
const signal = new AbortController().signal
const image = (mimeType: string, bytes: Uint8Array, modality: "image" | "pdf"): Snapshot => ({
  origin: "path",
  modality,
  mimeType,
  bytes: bytes.byteLength,
  sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  content: () => bytes.slice(),
  text: () => {
    throw new Error("not text")
  },
})
// A 1x1 transparent PNG and a minimal one-page PDF, built here: no file is read.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"))

interface Case {
  readonly canary: Exclude<Canary, "catalog">
  readonly route: RouteCapability
  readonly input: unknown
  readonly source: () => Promise<Snapshot>
  /** True when Models is expected to refuse the request. */
  readonly refused?: boolean
}
const EXTRACT_MODEL = "deepseek-v4.1-flash"
const imageRoute: RouteCapability = { ...route(EXTRACT_MODEL), inputs: { ...route(EXTRACT_MODEL).inputs, images: { maxCount: 1, maxBytesEach: 4 * 1024 * 1024, maxBytesTotal: 4 * 1024 * 1024, mimeTypes: ["image/png"], ordered: true } } }
const cases: Case[] = [
  { canary: "text", route: route(EXTRACT_MODEL), input: { model: EXTRACT_MODEL, source: { kind: "text", text: "Total EUR 1.00" }, fields: { total: { type: "number", decimals: 2 } } }, source: () => snapshot({ kind: "text", text: "Total EUR 1.00" }, noFiles, route(EXTRACT_MODEL), signal) },
  { canary: "image", route: imageRoute, input: { model: EXTRACT_MODEL, source: { kind: "text", text: "-" }, fields: { caption: { type: "text" } } }, source: async () => image("image/png", PNG, "image") },
  { canary: "malformed", route: route(EXTRACT_MODEL), input: { model: EXTRACT_MODEL, source: { kind: "text", text: "a, b" }, fields: { names: { type: "list", items: "text" } } }, source: () => snapshot({ kind: "text", text: "a, b" }, noFiles, route(EXTRACT_MODEL), signal), refused: true },
]

// Every report names the wire revision it checks and the commit it ran from: a pass is evidence for those only.
const report: Record<string, unknown> = { at: new Date().toISOString(), wireRevision: extractionsAdapter.revision, ...provenance(), origin: MODELS_ORIGIN, budgetUsd: format(budget), perCallUsd: format(perCall), dryRun, shape }

if (selected.has("catalog")) {
  if (dryRun) report["catalog"] = { would: "GET /v1/models (no key)" }
  else {
    const response = await fetch(`${MODELS_ORIGIN}/v1/models`, { redirect: "error", signal: AbortSignal.timeout(20_000) })
    report["catalog"] = catalogDrift(MODELS_CAPABILITIES, "extract", catalogModels(await response.json()))
  }
}

const integration = {
  connection: {
    active: async () => ({ type: "credential", id: "canary", label: "canary", method: "key" }) as never,
    resolve: async () => ({ type: "key", key }) as never,
    status: async () => undefined,
  },
}
const transport = createTransport(integration as never, process.env.MODELS_URL ?? MODELS_ORIGIN)
const results: Record<string, unknown>[] = []
for (const item of cases) {
  if (!selected.has(item.canary)) continue
  const source = await item.source()
  const input = ExtractInput.parse(item.input)
  let request: { path: string; body: Uint8Array }
  // Built by hand: the adapter cannot build a request its own contract and the API reference call invalid.
  if (item.refused) request = malformedRequest("extractions", item.route.model, source.text())
  else request = extractionsAdapter.request(input, source, item.route)
  // The worst case must fit BEFORE the call, in a dry run too, so the report shows what a real run would skip.
  if (!spend.canAfford()) {
    results.push({ canary: item.canary, model: item.route.model, skipped: "the remaining budget cannot cover this call's worst case" })
    continue
  }
  if (dryRun) {
    spend.record(undefined)
    results.push({ canary: item.canary, model: item.route.model, would: `POST ${request.path}`, bytes: request.body.byteLength, counted: format(perCall), ...(item.refused ? { breaks: BREAKS.extractions } : {}), ...(shape ? { shape: "would record the answer's structure" } : {}) })
    continue
  }
  const account = await transport.account("default")
  if (account === undefined || account === "needs_auth") throw new Error("the canary key is not usable")
  let answer: Uint8Array | undefined
  let structure: ReturnType<typeof shapeOf> | undefined
  try {
    const response = await transport.post({ ...request, account, deadlineMs: 30_000, maxRequestBytes: 16 * 1024 * 1024, maxResponseBytes: 1024 * 1024, signal })
    answer = response.body
    // --shape: the answer's structure, never its values (canary-shape.ts). Read from the answer already paid for.
    if (shape) structure = shapeOf(response)
    const ok = response.status >= 200 && response.status <= 299
    if (item.refused || !ok) {
      // An error answer can still be charged: count what it reports, or the worst case.
      const counted = spend.recordAnswer(answer)
      results.push({ canary: item.canary, model: item.route.model, status: response.status, passed: item.refused ? response.status >= 400 && response.status < 500 : false, counted, ...(item.refused ? { breaks: BREAKS.extractions } : {}), ...(structure ? { shape: structure } : {}) })
      continue
    }
    const parsed = extractionsAdapter.parse(response, { source, route: item.route, input })
    const usd = parsed.usage.charges.filter((charge) => charge.currency === "USD")
    const counted = parsed.usage.costStatus !== "known" || usd.length === 0 ? spend.record(undefined) : usd.map((charge) => spend.record(charge.amount)).join(" + ")
    results.push({ canary: item.canary, model: item.route.model, status: response.status, passed: true, usage: parsed.usage, review: parsed.review.reasons, counted, ...(structure ? { shape: structure } : {}) })
  } catch (error) {
    // A request that may have left is counted: what its answer reports, or the worst case. One that did not, is not.
    const sent = !(error instanceof TransportError) || error.sent
    const counted = sent ? spend.recordAnswer(answer) : "0"
    const reason = error instanceof InferenceError ? error.code : error instanceof TransportError ? `transport ${error.kind}` : "error"
    results.push({ canary: item.canary, model: item.route.model, passed: false, reason, counted, ...(shape ? { failure: failureOf(error, answer), ...(structure ? { shape: structure } : {}) } : {}) })
  }
}
report["results"] = results
report["spentUsd"] = spend.total
report["next"] = dryRun
  ? "Dry run: nothing was sent."
  : "Review the results. Record a passed canary in src/provider/capabilities.ts (route.canary and a new revision) in its own reviewed change; the canary never edits the fixture or enables a route."
console.log(JSON.stringify(report, null, 2))
