import * as z from "zod"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { CapabilitiesResult } from "../domain/capabilities.js"
import { CapabilitiesInput, DecideInput, DecideResult, ExtractInput, ExtractResult, OPERATIONS, PlanResult } from "../domain/contracts.js"
import { commitAnswer, PLAN_ANSWER, PLAN_HANDLER_ANSWER, PlannedSend } from "./actions.js"

// The JSON Schemas the register checks inputs and answers against. They come from the plugin's own zod contracts, so a
// contract and the door that validates it cannot drift; the manifest's actions are built from the same schemas, so a
// declared action and the code that answers it cannot drift either.

/** One zod schema as plain JSON Schema, for the register and the agent tool. */
export const schemaOf = (schema: z.ZodType, io: "input" | "output"): JsonSchema => z.toJSONSchema(schema, { io, unrepresentable: "any" }) as JsonSchema

const LABELS: Readonly<Record<string, string>> = {
  id: "ID",
  mimeType: "MIME type",
  apiRoute: "API route",
  maxEstimatedCostUsd: "Maximum estimated cost",
  deadlineMs: "Deadline milliseconds",
  maxItems: "Maximum items",
  fieldSet: "Field set",
  questionSet: "Question set",
  nullThreshold: "Null threshold",
  referenceDate: "Reference date",
  acceptanceProfile: "Acceptance profile",
  sourceHash: "Source hash",
  textRange: "Text range",
  textHash: "Text hash",
  timeRangeMs: "Time range milliseconds",
  transformId: "Transform ID",
  parentIds: "Parent IDs",
  ownerPluginId: "Owner plugin ID",
  projectId: "Project ID",
  operationId: "Operation ID",
  schemaVersion: "Schema version",
  createdAt: "Created at",
  expiresAt: "Expires at",
  iconIndex: "Icon index",
}

const LABELS_MAP = new Map(Object.entries(LABELS))

const labelOf = (key: string): string => {
  const known = LABELS_MAP.get(key)
  if (known !== undefined) return known
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .split(/\s+/)
  const text = words.join(" ")
  return text === "" ? key : text[0]!.toUpperCase() + text.slice(1)
}

/**
 * Title every object property a form can render, including nested fields. A title is display copy only: validation
 * and the wire schema are unchanged. Descriptions already set by the domain contracts stay as they are.
 */
export function titled(schema: JsonSchema): JsonSchema {
  const walk = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((item) => walk(item))
    if (typeof value !== "object" || value === null) return value
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(record).map(([name, child]) => {
        if (name === "properties" && typeof child === "object" && child !== null && !Array.isArray(child)) {
          const properties = Object.fromEntries(
            Object.entries(child as Record<string, unknown>).map(([property, propertySchema]) => {
              const walked = walk(propertySchema, property) as Record<string, unknown>
              const withTitle = typeof walked.title === "string" ? walked : { ...walked, title: labelOf(property) }
              return [property, withTitle]
            }),
          )
          return [name, properties]
        }
        return [name, walk(child, name === "items" || name === "additionalProperties" ? key : name)]
      }),
    )
  }
  return walk(schema) as JsonSchema
}

/** The same schema without its `$schema` keyword, for a place where it is a subschema rather than a document. */
const inline = (schema: JsonSchema): JsonSchema => {
  const { $schema: _document, ...rest } = schema
  return rest
}

/** A method that takes no input. */
export const EMPTY_INPUT: JsonSchema = { type: "object", properties: {}, additionalProperties: false }

/** The plan method's input: a task and the input it would run with. The handler checks the pairing against PlanInput. */
export const PLAN_INPUT: JsonSchema = titled(schemaOf(z.strictObject({ task: z.enum(OPERATIONS), input: z.unknown() }), "input"))

export const CAPABILITIES_INPUT: JsonSchema = titled(schemaOf(CapabilitiesInput, "input"))
export const CAPABILITIES_OUTPUT: JsonSchema = titled(schemaOf(CapabilitiesResult, "output"))
export const PLAN_OUTPUT_SCHEMA: JsonSchema = titled(schemaOf(PlanResult, "output"))
export const EXTRACT_INPUT: JsonSchema = titled(schemaOf(ExtractInput, "input"))
export const EXTRACT_OUTPUT: JsonSchema = titled(schemaOf(ExtractResult, "output"))
export const DECIDE_INPUT: JsonSchema = titled(schemaOf(DecideInput, "input"))
export const DECIDE_OUTPUT: JsonSchema = titled(schemaOf(DecideResult, "output"))

/** The account selector the register adds to a method declared `accounts: optional`. An action's input states it too. */
export const ACCOUNT_PROPERTY: JsonSchema = {
  type: "string",
  minLength: 1,
  maxLength: 320,
  title: "Account",
  description: "The account alias, such as work; omit it when the plugin has one account.",
}

/** A method input with the account selector its action accepts beside it. */
export const withAccount = (input: JsonSchema): JsonSchema => {
  const properties = typeof input.properties === "object" && input.properties !== null ? (input.properties as Record<string, JsonSchema>) : {}
  const required = Array.isArray(input.required) ? (input.required as string[]) : []
  return { ...inline(input), type: "object", properties: { ...properties, account: ACCOUNT_PROPERTY }, ...(required.length === 0 ? {} : { required }), additionalProperties: false }
}

/** A commit takes only the planId its preview answered; the register checks it against the contract's own schema. */
export const COMMIT_INPUT: JsonSchema = {
  type: "object",
  properties: { planId: { type: "string", minLength: 1, title: "Plan", description: "The planId the preview answered." } },
  required: ["planId"],
  additionalProperties: false,
}

/** The public plan answer: a minted planId and preview fields, never the private request. */
export const PLAN_ANSWER_OUTPUT: JsonSchema = titled(schemaOf(PLAN_ANSWER, "output"))
/** The preview handler's private answer, which keeps the request for its commit. */
export const PLAN_HANDLER_OUTPUT: JsonSchema = titled(schemaOf(PLAN_HANDLER_ANSWER, "output"))

/** The commit's answer: the result under `output`, and the contract's untrusted mark. */
export const COMMIT_EXTRACT_OUTPUT: JsonSchema = titled(schemaOf(commitAnswer(ExtractResult), "output"))
export const COMMIT_DECIDE_OUTPUT: JsonSchema = titled(schemaOf(commitAnswer(DecideResult), "output"))

/** The preview's output alone, as the action declares it. */
export const PLANNED_SEND: JsonSchema = titled(schemaOf(PlannedSend, "output"))

/**
 * An action's output is the one value its preview and its commit both answer under `output`: the local plan for a
 * preview, and the result for a commit. `act` checks whichever it receives against exactly this schema, so the two
 * branches are the two answers themselves, never a wrapper around them.
 */
export const actionOutput = (preview: JsonSchema, result: JsonSchema): JsonSchema => ({
  anyOf: [inline(preview), inline(result)],
  title: "Planned or produced",
  description: "A preview answers the local plan; the commit answers the result the send produced. Both are untrusted data.",
})

export const ACTION_EXTRACT_INPUT: JsonSchema = withAccount(EXTRACT_INPUT)
export const ACTION_EXTRACT_OUTPUT: JsonSchema = actionOutput(PLANNED_SEND, EXTRACT_OUTPUT)
export const ACTION_DECIDE_INPUT: JsonSchema = withAccount(DECIDE_INPUT)
export const ACTION_DECIDE_OUTPUT: JsonSchema = actionOutput(PLANNED_SEND, DECIDE_OUTPUT)
