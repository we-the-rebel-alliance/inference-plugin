import { createHash } from "node:crypto"
import type * as z from "zod"
import { serializedRequest } from "../domain/accounting.js"
import { fieldSetDigest, type FieldSet } from "../domain/fields.js"
import { fieldSetOf, type Config } from "../domain/config.js"
import { MAX_LITERAL, MAX_TEXT, type EvidenceRef, type ExtractField, type ExtractInput, type ExtractedField, type FIELD_REVIEW } from "../domain/contracts.js"
import { InferenceError } from "../domain/errors.js"
import { JsonNumber, parseJson, type Json } from "../domain/json.js"
import { REVIEW_PROFILE } from "../domain/acceptance.js"
import type { Adapter, AdapterResult } from "../runtime/operation.js"
import type { Snapshot } from "../runtime/sources.js"
import type { RouteCapability } from "./capabilities.js"
import type { TransportResponse } from "./http.js"
import { answeredBy, countOf, entries, isObject, probabilityOf as sharedProbability, quoteOf, REQUEST_ID, usageOf as sharedUsage, type JsonObject } from "./wire.js"

// The Models chat extraction adapter (POST /v1/chat/completions, ADR 0064).
//
// Extraction is schema-constrained through the standard OpenAI-compatible chat wire with
// `response_format: { type: "json_schema", json_schema: { ... } }`. Only the reviewed deepseek-v4.1-flash route is
// enabled; other Models text models, including BYOK/vLLM endpoints, remain unconfirmed and disabled until reviewed
// canaries and prices exist. The model returns JSON as the assistant message content; every typed value, exact number
// literal, confidence, null probability and Unicode code-point evidence span is checked here.
// A hallucinated span (out of range, or a slice that does not quote its value), a changed required field or a malformed
// answer is PROVIDER_CONTRACT_CHANGED, never silently repaired. Money is read from the answer's literal text and rounded
// UP to 12 places; Models' `usage.cost` is the reported platform charge.

export const EXTRACTIONS_PATH = "/v1/chat/completions"
/** The reviewed wire contract's revision. Part of every request fingerprint. */
export const WIRE_REVISION = "models-chat-extraction-2026-12-18.1"

type Field = z.infer<typeof ExtractField>
type Input = z.infer<typeof ExtractInput>
type Extracted = z.infer<typeof ExtractedField>
type Evidence = z.infer<typeof EvidenceRef>
type Reason = (typeof FIELD_REVIEW)[number]

/** The input with its field set resolved. */
export interface PreparedExtraction extends Input {
  readonly fields: Readonly<Record<string, Field>>
  readonly resolvedSet?: { readonly name: string; readonly digest: string }
}

const changed = (what: string) => new InferenceError("PROVIDER_CONTRACT_CHANGED", `Models' extraction answer does not match the reviewed contract (${WIRE_REVISION}): ${what}.`)
const unsupported = (what: string) => new InferenceError("CAPABILITY_UNSUPPORTED", what)
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

// --- Prepare --------------------------------------------------------------------------------------------------------

function prepare(raw: unknown, config: Config): PreparedExtraction {
  const input = raw as Input
  if (input.fieldSet !== undefined) {
    const set = fieldSetOf(config, input.fieldSet)
    if (!set) throw unsupported(`There is no field set named ${input.fieldSet} in the trusted options.`)
    const fields = (set as FieldSet).fields
    return { ...input, fields, resolvedSet: { name: input.fieldSet, digest: fieldSetDigest(set) } }
  }
  return { ...input, fields: input.fields ?? {} }
}

// --- Request ----------------------------------------------------------------------------------------------------------

const spanSchema = { type: "array", items: { type: "integer", minimum: 0 }, minItems: 2, maxItems: 2 }
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] })

/** The JSON Schema one field answer must match in the model's JSON content. */
function fieldAnswerSchema(field: Field): Record<string, unknown> {
  const scalar =
    field.type === "number" ? { type: "number" }
    : field.type === "list" ? { type: "array", items: { type: "string" }, maxItems: 256 }
    : { type: "string" }
  const properties: Record<string, unknown> = {
    value: nullable(scalar),
    confidence: nullable({ type: "number", minimum: 0, maximum: 1 }),
    nullProbability: nullable({ type: "number", minimum: 0, maximum: 1 }),
    spellingConfidence: nullable({ type: "number", minimum: 0, maximum: 1 }),
    guess: nullable(scalar),
    span: nullable(field.type === "list" ? { type: "null" } : spanSchema),
    spans: nullable(field.type === "list" ? { type: "array", items: nullable(spanSchema), maxItems: 256 } : { type: "null" }),
  }
  if (field.type === "number") properties["exact"] = nullable({ type: "string" })
  return { type: "object", additionalProperties: false, properties, required: ["value", "confidence", "nullProbability", "span"] }
}

/** The documented format of a file asset (A2: png, jpg, jpeg, webp), or undefined for any other type. */
function imageMime(mimeType: string) {
  return mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/webp" ? mimeType : undefined
}

function checkConstraints(input: PreparedExtraction, source: Snapshot, route: RouteCapability) {
  for (const [key, field] of Object.entries(input.fields)) {
    if (field.nullThreshold !== undefined && (route.nullThreshold.supported !== true || route.nullThreshold.unsupportedOn.includes(field.type)))
      throw unsupported(`${route.model} does not take a null threshold on the ${field.type} field ${key}.`)
    if (field.type === "duration") throw unsupported(`The duration field ${key} is not supported on ${route.model} in this version: its answer is a number in a unit the result cannot carry yet.`)
    if (field.type === "number" && field.decimals !== undefined && field.decimals > 6) throw unsupported(`${route.model} keeps at most 6 decimal places; the field ${key} asks for ${field.decimals}.`)
  }
  if (source.modality === "image") {
    const images = route.inputs.images
    if (!images) throw unsupported(`${route.model} takes no image.`)
    if (!images.mimeTypes.includes(source.mimeType)) throw unsupported(`${route.model} does not take ${source.mimeType} images.`)
    if (images.maxCount !== null && images.maxCount < 1) throw unsupported(`${route.model} takes no image.`)
    if (images.maxBytesEach !== null && source.bytes > images.maxBytesEach) throw new InferenceError("SOURCE_LIMIT", `The image is larger than the ${images.maxBytesEach} bytes ${route.model} takes per image.`)
    if (images.maxBytesTotal !== null && source.bytes > images.maxBytesTotal) throw new InferenceError("SOURCE_LIMIT", `The image is larger than the ${images.maxBytesTotal} decoded bytes ${route.model} takes in total.`)
  } else if (source.modality === "pdf") {
    if (!route.inputs.pdf) throw unsupported(`${route.model} takes no PDF; prepare its text first.`)
    throw unsupported(`${route.model} does not take a PDF on the chat extraction dialect in this version; prepare its text first.`)
  } else if (route.inputs.text !== true) throw unsupported(`${route.model} takes no text.`)
}

function request(raw: unknown, source: Snapshot, route: RouteCapability) {
  const input = raw as PreparedExtraction
  checkConstraints(input, source, route)
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["fields"],
    properties: {
      fields: {
        type: "object",
        additionalProperties: false,
        required: Object.keys(input.fields),
        properties: Object.fromEntries(Object.entries(input.fields).map(([key, field]) => [key, fieldAnswerSchema(field)])),
      },
    },
  }
  const system = [
    "Extract the requested fields from the source. Reply with only a JSON object that matches the response schema.",
    "Use null when the source does not state a field. Never invent a value.",
    "Copy values from the source; a span is a [start, end] pair of Unicode code point offsets into the source text and its slice must quote the value.",
    ...(input.referenceDate === undefined ? [] : [`Interpret relative dates against ${input.referenceDate}.`]),
  ].join(" ")
  const messages: Record<string, unknown>[] = [{ role: "system", content: system }]
  if (source.modality === "text") messages.push({ role: "user", content: source.text() })
  else {
    const mime = imageMime(source.mimeType)
    if (mime === undefined) throw unsupported(`${route.model} does not take ${source.mimeType} files.`)
    const data = Buffer.from(source.content()).toString("base64")
    messages.push({
      role: "user",
      content: [
        { type: "text", text: "Extract the requested fields from this image." },
        { type: "image_url", image_url: { url: `data:${mime};base64,${data}` } },
      ],
    })
  }
  const body = {
    model: route.model,
    messages,
    max_tokens: route.maxOutputTokens,
    response_format: { type: "json_schema", json_schema: { name: "inference_extraction", strict: true, schema } },
  }
  const bytes = new TextEncoder().encode(JSON.stringify(body))
  if (route.maxRequestBytes !== null && bytes.byteLength > route.maxRequestBytes) throw new InferenceError("CONTEXT_LIMIT", `The request is larger than the ${route.maxRequestBytes} bytes ${route.model} takes.`)
  return { path: EXTRACTIONS_PATH, body: bytes }
}

const quote = (route: RouteCapability, source: Snapshot, input: unknown) => {
  const built = request(input, source, route)
  return quoteOf(route, serializedRequest(built.body, route.maxOutputTokens))
}

// --- Response -----------------------------------------------------------------------------------------------------------

const MAX_UNKNOWN = 32
const probabilityOf = (value: Json | undefined, what: string) => sharedProbability(value, what, changed)
const count = (value: Json | undefined, what: string) => countOf(value, what, changed)

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const validDate = (text: string) => {
  const match = DATE.exec(text)
  if (!match) return false
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3])
}
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?$/
const DATETIME = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/
const DURATION = /^P(?!$)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/

/** The source text as Unicode code points: offsets index this, never UTF-16 units, bytes or graphemes. */
interface Text {
  readonly points: readonly string[]
  readonly sha256: string
  readonly artifactId?: string
}

const quotedText = (text: Text, evidence: Evidence) => text.points.slice(evidence.textRange!.start, evidence.textRange!.end).join("")

/**
 * One reported span, `[start, end)` in Unicode code points of exactly the source text, or null. A span on an answer
 * to a file is refused: the file was not text, and an offset into it would be invented.
 */
function spanOf(raw: Json | undefined, what: string, text: Text | undefined): Evidence | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!text) throw changed(`${what} is a text span, but the source was a file`)
  let startRaw: Json | undefined
  let endRaw: Json | undefined
  if (Array.isArray(raw)) {
    if (raw.length !== 2) throw changed(`${what} is not a [start, end] pair`)
    startRaw = raw[0]
    endRaw = raw[1]
  } else if (isObject(raw)) {
    const range = raw["textRange"] ?? raw["range"]
    if (range !== undefined && range !== null) return spanOf(range, what, text)
    startRaw = raw["start"]
    endRaw = raw["end"]
  } else throw changed(`${what} is not a [start, end] pair`)
  const start = count(startRaw, `${what} start`)
  const end = count(endRaw, `${what} end`)
  if (start === undefined || end === undefined || end < start || end > text.points.length) throw changed(`${what} is not a span of the source text`)
  const slice = text.points.slice(start, end).join("")
  return { ...(text.artifactId ? { artifactId: text.artifactId } : {}), sourceHash: text.sha256, basis: "exact-text", textRange: { start, end, unit: "unicode-code-point", textHash: sha256(slice) } }
}

/** Verify a reported span quotes what the answer claims: a hallucinated span is refused, never kept. */
function verifySpan(text: Text, evidence: Evidence, claimed: { readonly kind: "text"; readonly value: string } | { readonly kind: "number"; readonly digits: string | undefined } | { readonly kind: "none" }, what: string) {
  const quote = quotedText(text, evidence)
  if (claimed.kind === "none") return
  if (claimed.kind === "text") {
    if (!quote.includes(claimed.value)) throw changed(`${what} span does not quote the value in the source text`)
  } else if (claimed.digits !== undefined && claimed.digits !== "" && !quote.replace(/[^0-9]/g, "").replace(/^0+/, "").includes(claimed.digits)) {
    throw changed(`${what} span does not quote the number in the source text`)
  }
}

/** Text the result can carry: anything longer is refused here, before settling, never later as an invalid output. */
function text(value: string, what: string) {
  if (value.length > MAX_TEXT) throw changed(`${what} is longer than ${MAX_TEXT} characters`)
  return value
}

/** The significant digits of a plain number literal: "120.00" and "120" both give "12". Undefined with an exponent. */
const digitsOf = (literal: string) => (/[eE]/.test(literal) ? undefined : literal.replace(/^-/, "").replace(".", "").replace(/^0+/, "").replace(/0+$/, ""))

/** The typed value of one answer, or null. A JSON type the field cannot have is a contract failure. */
function typedValue(field: Field, answer: Map<string, Json>, what: string, reasons: Set<Reason>): { value: Extracted["value"]; exact?: string } {
  if (!answer.has("value")) throw changed(`${what} has no value`)
  const value = answer.get("value")
  if (value === null) return { value: null }
  switch (field.type) {
    case "number": {
      if (!(value instanceof JsonNumber) || !Number.isFinite(value.value)) throw changed(`${what} is not a number`)
      if (value.text.length > MAX_LITERAL) throw changed(`${what} is a number literal longer than ${MAX_LITERAL} characters`)
      let exact = value.text
      const provided = answer.get("exact")
      if (provided !== undefined && provided !== null) {
        if (typeof provided !== "string" || provided.length > MAX_LITERAL || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(provided)) throw changed(`${what}.exact is not a number literal`)
        if (Number(provided) !== value.value) throw changed(`${what}.exact does not equal its value`)
        exact = provided
      }
      const fraction = /\.(\d+)/.exec(exact.replace(/[eE].*$/, ""))?.[1] ?? ""
      const exponent = /[eE]/.test(exact)
      if (field.integer === true && (exponent ? !Number.isInteger(value.value) : /[1-9]/.test(fraction))) reasons.add("VALIDATION_FAILED")
      if (field.decimals !== undefined && !exponent && fraction.replace(/0+$/, "").length > field.decimals) reasons.add("VALIDATION_FAILED")
      return { value: value.value, exact }
    }
    case "list": {
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw changed(`${what} is not a list of text`)
      if (field.maxItems !== undefined && value.length > field.maxItems) reasons.add("VALIDATION_FAILED")
      if (value.length > 256) throw changed(`${what} has more than 256 items`)
      return { value: (value as string[]).map((item) => text(item, `${what} item`)) }
    }
    default: {
      if (typeof value !== "string") throw changed(`${what} is not text`)
      text(value, what)
      const valid =
        field.type === "date" ? validDate(value)
        : field.type === "time" ? TIME.test(value)
        : field.type === "datetime" ? DATETIME.test(value) && validDate(DATETIME.exec(value)![1]!)
        : field.type === "duration" ? DURATION.test(value)
        : true
      if (!valid) reasons.add("VALIDATION_FAILED")
      return { value }
    }
  }
}

function guessOf(field: Field, value: Json | undefined, what: string): Extracted["guess"] {
  if (value === undefined || value === null) return undefined
  if (field.type === "number") {
    if (!(value instanceof JsonNumber) || !Number.isFinite(value.value)) throw changed(`${what}.guess is not a number`)
    return value.value
  }
  if (field.type === "list") {
    if (!Array.isArray(value) || value.length > 256 || value.some((item) => typeof item !== "string")) throw changed(`${what}.guess is not a list of text`)
    return (value as string[]).map((item) => text(item, `${what}.guess item`))
  }
  if (typeof value !== "string") throw changed(`${what}.guess is not text`)
  return text(value, `${what}.guess`)
}

function evidenceOf(answer: Map<string, Json>, what: string, text: Text | undefined, list: boolean): { evidence: Evidence[]; spans?: (Evidence | undefined)[] } {
  if (list) {
    if (answer.get("span") !== undefined && answer.get("span") !== null) throw changed(`${what}.span on a list, which has spans`)
    const raw = answer.get("spans")
    if (raw === undefined || raw === null) return { evidence: [], spans: [] }
    if (!Array.isArray(raw)) throw changed(`${what}.spans is not an array`)
    const spans = raw.map((entry) => spanOf(entry, `${what}.spans entry`, text))
    return { evidence: [], spans }
  }
  if (answer.get("spans") !== undefined && answer.get("spans") !== null) throw changed(`${what}.spans on a field that is not a list`)
  const collected: Evidence[] = []
  const single = spanOf(answer.get("span"), `${what}.span`, text)
  if (single) collected.push(single)
  const rawEvidence = answer.get("evidence")
  if (rawEvidence !== undefined && rawEvidence !== null) {
    if (Array.isArray(rawEvidence)) {
      for (const item of rawEvidence) {
        const span = spanOf(item, `${what}.evidence entry`, text)
        if (span) collected.push(span)
      }
    } else {
      const span = spanOf(rawEvidence, `${what}.evidence`, text)
      if (span) collected.push(span)
    }
  }
  if (collected.length > 64) throw changed(`${what} has more than 64 evidence spans`)
  return { evidence: collected }
}

const ANSWER_KEYS = new Set([
  "type", "value", "exact", "guess", "p_null", "nullProbability", "confidence", "spell_confidence", "spellingConfidence",
  "source", "span", "spans", "evidence", "confidences", "truncated", "null_probability", "spell_confidence",
])

function answerOf(key: string, field: Field, raw: Json | undefined, source: Snapshot, sourceText: Text | undefined, warnings: string[]): { field: Extracted; truncated: boolean } {
  const what = `fields.${key}`
  if (!isObject(raw)) throw changed(`${what} is missing or not an object`)
  const answer = entries(raw)
  const unknown = [...answer.keys()].filter((name) => !ANSWER_KEYS.has(name))
  if (unknown.length > 8) throw changed(`${what} has too many unknown keys`)
  if (unknown.length) warnings.push(`${what}: ${unknown.length} unknown key(s) ignored`)
  if (answer.has("type") && answer.get("type") !== null && answer.get("type") !== field.type) throw changed(`${what}.type is not ${field.type}`)
  const reasons = new Set<Reason>()
  const { value, exact } = typedValue(field, answer, what, reasons)
  const confidence = probabilityOf(answer.get("confidence"), `${what}.confidence`)
  const nullProbability = probabilityOf(answer.get("nullProbability") ?? answer.get("null_probability") ?? answer.get("p_null"), `${what}.nullProbability`)
  const spellingConfidence = probabilityOf(answer.get("spellingConfidence") ?? answer.get("spell_confidence"), `${what}.spellingConfidence`)
  const guess = guessOf(field, answer.get("guess"), what)
  const read = answer.get("source")
  const expectedSource = source.modality === "text" ? ["state", "text", "user", "state_text"] : source.modality === "pdf" ? ["document", "state"] : ["image", "state"]
  if (read !== undefined && read !== null && (typeof read !== "string" || !expectedSource.includes(read))) throw changed(`${what}.source is not ${expectedSource[0]}`)
  const truncatedRaw = answer.get("truncated")
  if (truncatedRaw !== undefined && truncatedRaw !== null && typeof truncatedRaw !== "boolean") throw changed(`${what}.truncated is not a boolean`)
  const truncated = truncatedRaw === true

  let evidence: Evidence[] = []
  let items: Extracted["items"]
  if (field.type === "list") {
    const values = Array.isArray(value) ? (value as string[]) : undefined
    const found = evidenceOf(answer, what, sourceText, true)
    const spans = found.spans ?? []
    if (spans.length > 0 && (!values || spans.length !== values.length)) throw changed(`${what}.spans does not match the list's values`)
    const confidences = answer.get("confidences")
    if (confidences !== undefined && confidences !== null) {
      if (!Array.isArray(confidences) || !values || confidences.length !== values.length) throw changed(`${what}.confidences does not match the list's values`)
      confidences.forEach((item) => {
        probabilityOf(item, `${what}.confidences entry`)
      })
    }
    if (values) {
      items = values.map((item, index) => {
        const span = spans[index]
        if (span && sourceText) verifySpan(sourceText, span, { kind: "text", value: item }, `${what}.spans entry`)
        if (!span) reasons.add("EVIDENCE_UNAVAILABLE")
        return { value: item, evidence: span ? [span] : [] }
      })
    }
  } else {
    const found = evidenceOf(answer, what, sourceText, false)
    evidence = found.evidence
    if (sourceText && evidence.length > 0) {
      if (typeof value === "string") for (const span of evidence) verifySpan(sourceText, span, { kind: "text", value }, `${what}.span`)
      else if (field.type === "number" && exact !== undefined) for (const span of evidence) verifySpan(sourceText, span, { kind: "number", digits: digitsOf(exact) }, `${what}.span`)
    }
  }

  let finalValue = value
  if (field.nullThreshold !== undefined && nullProbability !== undefined && finalValue !== null && nullProbability >= field.nullThreshold) {
    finalValue = null
    evidence = []
    items = undefined
  }
  if (finalValue === null) reasons.add("FIELD_ABSENT")
  if (finalValue === null && field.required === true) reasons.add("REQUIRED_FIELD_ABSENT")
  if (confidence === undefined) reasons.add("CONFIDENCE_MISSING")
  if (finalValue !== null && evidence.length === 0 && !(items && items.some((item) => item.evidence.length > 0))) reasons.add("EVIDENCE_UNAVAILABLE")
  if (truncated) reasons.add("PROVIDER_TRUNCATED")
  return {
    truncated,
    field: {
      type: field.type,
      value: finalValue,
      ...(finalValue !== null && exact !== undefined ? { exact } : {}),
      derivation: finalValue === null ? "unknown" : "extracted",
      ...(confidence !== undefined ? { confidence } : {}),
      ...(nullProbability !== undefined ? { nullProbability } : {}),
      ...(spellingConfidence !== undefined ? { spellingConfidence } : {}),
      ...(guess !== undefined ? { guess } : {}),
      evidence,
      ...(items ? { items } : {}),
      review: [...reasons].sort(),
    },
  }
}

const TOP_KEYS = new Set(["id", "object", "created", "model", "choices", "usage", "system_fingerprint", "service_tier", "truncated", "field_set_digest", "question_set_digest"])
const usageOf = (raw: Json | undefined) => sharedUsage(raw, changed)

/** The assistant message text from a chat completion choice. */
function contentOf(choice: JsonObject, what: string): { content: string; truncated: boolean } {
  const choiceMap = entries(choice)
  const message = choiceMap.get("message")
  if (!isObject(message)) throw changed(`${what}.message is missing or not an object`)
  const messageMap = entries(message)
  if (messageMap.get("refusal") !== undefined && messageMap.get("refusal") !== null) throw changed(`${what}.message is a refusal`)
  const raw = messageMap.get("content")
  let content: string
  if (typeof raw === "string") content = raw
  else if (Array.isArray(raw)) {
    const parts = raw.filter((part): part is JsonObject => isObject(part))
    if (parts.length !== raw.length || parts.some((part) => entries(part).get("type") !== "text" || typeof entries(part).get("text") !== "string")) throw changed(`${what}.message.content is not text`)
    content = parts.map((part) => entries(part).get("text") as string).join("")
  } else throw changed(`${what}.message.content is not text`)
  const reason = choiceMap.get("finish_reason")
  if (reason !== undefined && reason !== null && typeof reason !== "string") throw changed(`${what}.finish_reason is not text`)
  return { content, truncated: reason === "length" }
}

function parse(response: TransportResponse, context: { readonly source: Snapshot; readonly route: RouteCapability; readonly input: unknown }): AdapterResult {
  const input = context.input as PreparedExtraction
  const { source, route } = context
  if (!/^application\/json\b/i.test(response.contentType ?? "")) throw changed("the answer is not application/json")
  let document: Json
  try {
    document = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(response.body))
  } catch (error) {
    if (error instanceof InferenceError) throw error
    throw changed("the answer is not UTF-8")
  }
  if (!isObject(document)) throw changed("the answer is not an object")
  const top = entries(document)
  const warnings: string[] = []
  const unknown = [...top.keys()].filter((key) => !TOP_KEYS.has(key))
  if (unknown.length > MAX_UNKNOWN) throw changed("too many unknown top-level keys")
  if (unknown.length) warnings.push(`${unknown.length} unknown response key(s) ignored`)

  const model = top.get("model")
  if (model === undefined || model === null) throw changed("model is missing")
  if (!answeredBy(model, route)) throw changed("the answer came from another model")
  const id = top.get("id")
  if (id !== undefined && (typeof id !== "string" || !REQUEST_ID.test(id))) throw changed("id is not a request id")
  const truncatedTop = top.get("truncated")
  if (truncatedTop !== undefined && truncatedTop !== null && typeof truncatedTop !== "boolean") throw changed("truncated is not a boolean")
  const choices = top.get("choices")
  if (!Array.isArray(choices) || choices.length === 0 || choices.length > 8) throw changed("choices is missing or not a list")
  const first = choices[0]
  if (!isObject(first)) throw changed("choices[0] is not an object")
  const firstMap = entries(first)
  const indexRaw = firstMap.get("index")
  if (indexRaw !== undefined && indexRaw !== null && (!(indexRaw instanceof JsonNumber) || !Number.isInteger(indexRaw.value))) throw changed("choices[0].index is not a number")
  const { content, truncated: choiceTruncated } = contentOf(first, "choices[0]")

  let decoded: Json
  try {
    decoded = parseJson(content)
  } catch (error) {
    if (error instanceof InferenceError) throw error
    throw changed("the message content is not JSON")
  }
  if (!isObject(decoded)) throw changed("the message content is not a JSON object")
  const decodedEntries = entries(decoded)

  const computedDigest = fieldSetDigest({ fields: input.fields as FieldSet["fields"] })
  const answerDigest = top.get("field_set_digest")
  if (answerDigest !== undefined && answerDigest !== null && (typeof answerDigest !== "string" || answerDigest !== computedDigest)) throw changed("field_set_digest is not the digest of the fields sent")

  let fieldsRaw: Json | undefined
  if (decodedEntries.has("fields")) fieldsRaw = decodedEntries.get("fields")
  else if (decodedEntries.has("answers")) fieldsRaw = decodedEntries.get("answers")
  else fieldsRaw = decoded as unknown as Json
  if (!isObject(fieldsRaw)) throw changed("fields is missing or not an object")
  const fieldAnswers = entries(fieldsRaw)
  const requested = Object.keys(input.fields)
  const extra = [...fieldAnswers.keys()].filter((key) => !requested.includes(key))
  if (extra.length) throw changed("fields has keys that were not requested")

  const textValue: Text | undefined =
    source.modality === "text" ? { points: Array.from(source.text()), sha256: source.sha256, ...(source.artifactId ? { artifactId: source.artifactId } : {}) } : undefined
  const fieldsOut = new Map<string, Extracted>()
  let truncated = truncatedTop === true || choiceTruncated
  for (const [key, field] of Object.entries(input.fields)) {
    const answer = answerOf(key, field, fieldAnswers.get(key), source, textValue, warnings)
    fieldsOut.set(key, answer.field)
    truncated ||= answer.truncated
  }
  const reasons = new Set<string>(["CALIBRATION_UNAVAILABLE"])
  for (const field of fieldsOut.values()) for (const reason of field.review) reasons.add(reason)
  if (truncated) reasons.add("PROVIDER_TRUNCATED")
  return {
    data: {
      fields: Object.fromEntries(fieldsOut),
      ...(input.resolvedSet ? { fieldSet: { ...input.resolvedSet, digest: computedDigest } } : {}),
      fieldSetDigest: computedDigest,
    },
    usage: usageOf(top.get("usage")),
    coverage: {
      status: textValue ? (truncated ? "partial" : "complete") : "unknown",
      basis: textValue ? "provided-text" : "native-file",
      sourceTruncated: false,
      providerTruncated: truncated,
      warnings: [...(textValue ? [] : ["The provider read the file natively; which parts it covered is not reported."]), ...warnings].slice(0, 32),
    },
    review: { required: true, reasons: [...reasons].sort().slice(0, 64), profileVersion: REVIEW_PROFILE },
    ...(typeof id === "string" ? { providerRequestId: id } : {}),
  }
}

/** The adapter the dispatcher runs for `extract`. */
export const extractionsAdapter: Adapter = { operation: "extract", revision: WIRE_REVISION, prepare, quote, request, parse }
