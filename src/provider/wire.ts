import type { InferenceError } from "../domain/errors.js"
import { inputTokenRange, tokenPrice, type RequestAccounting } from "../domain/accounting.js"
import { isPlain, ONE, units } from "../domain/decimal.js"
import { decimalOf, JsonNumber, type Json } from "../domain/json.js"
import { format, money, roundUp } from "../domain/money.js"
import type { Adapter, AdapterResult } from "../runtime/operation.js"
import type { RouteCapability } from "./capabilities.js"

// What every Models gateway adapter reads the same way: JSON values from the exact reader (json.ts), the usage block
// and the price. Each adapter passes its own `fail`, so a contract failure names its endpoint and wire revision.

export type Fail = (what: string) => InferenceError
export type JsonObject = { [key: string]: Json }

export const isObject = (value: Json | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof JsonNumber)
/** An object's own entries as a Map: keys are looked up without reaching a prototype. */
export const entries = (object: JsonObject) => new Map(Object.entries(object))
export const REQUEST_ID = /^[A-Za-z0-9._:-]{1,256}$/

/**
 * Whether an answer's `model` is this route's: exactly the model id or its reviewed canonical slug (the dated model the
 * catalog names), never a prefix, a pattern or a newer slug. No fallback was allowed, so any other model's answer is not
 * this route's. Both API references require `model` (A4, D1): an answer without one is not shown to be this route's.
 */
export const answeredBy = (model: Json | undefined, route: Pick<RouteCapability, "model" | "canonicalSlug">) => {
  if (typeof model !== "string") return false
  if (model === route.model || (route.canonicalSlug !== null && model === route.canonicalSlug)) return true
  // Models may rewrite the request model id to an endpoint's upstream model for pass-through dialects (for example
  // `jev-1.14` behind `typesafe/jev-1.14`); the upstream spelling of the same reviewed model is accepted.
  const tail = (value: string) => value.slice(value.lastIndexOf("/") + 1)
  return model === tail(route.model) || (route.canonicalSlug !== null && model === tail(route.canonicalSlug))
}

/** A probability in 0..1 exactly as reported, or undefined when absent. Never invented, never clamped. */
export function probabilityOf(value: Json | undefined, what: string, fail: Fail) {
  if (value === undefined || value === null) return undefined
  if (!(value instanceof JsonNumber) || !Number.isFinite(value.value) || value.value < 0 || value.value > 1) throw fail(`${what} is not a probability`)
  return value.value
}

/**
 * A probability in 0..1 exactly as reported, as a plain decimal string ("1.5e-7" becomes "0.00000015"), or undefined
 * when absent. Never converted to a binary float, clamped or rounded; more than 64 fractional digits is refused.
 */
export function exactProbabilityOf(value: Json | undefined, what: string, fail: Fail) {
  if (value === undefined || value === null) return undefined
  const text = value instanceof JsonNumber ? decimalOf(value) : undefined
  if (text === undefined || !isPlain(text) || units(text) > ONE) throw fail(`${what} is not a probability`)
  return text
}

export function countOf(value: Json | undefined, what: string, fail: Fail) {
  if (value === undefined || value === null) return undefined
  if (!(value instanceof JsonNumber) || !/^(?:0|[1-9]\d{0,15})$/.test(value.text) || !Number.isSafeInteger(value.value)) throw fail(`${what} is not a count`)
  return value.value
}

/** An exact, non-negative USD amount from a JSON number, rounded up to the 12 places money keeps. */
export function amountOf(value: Json | undefined, what: string, fail: Fail) {
  if (value === undefined || value === null) return undefined
  const decimal = value instanceof JsonNumber ? decimalOf(value) : undefined
  if (decimal === undefined || !/^\d{1,12}(?:\.\d+)?$/.test(decimal)) throw fail(`${what} is not a non-negative amount`)
  return format(roundUp(decimal, 12))
}

/**
 * The usage block, as both alpha endpoints document it (A4 ExtractionsUsage, D1 DecisionsResponse.usage): `cost`,
 * `input_tokens`, `output_tokens`, and on BYOK `is_byok` and `cost_details`. usage.cost is Models' whole charge; its upstream component is a breakdown, never added to it.
 * Only under BYOK is the upstream amount billed separately, by the upstream provider, and recorded as its own charge.
 */
export function usageOf(raw: Json | undefined, fail: Fail): AdapterResult["usage"] {
  if (raw === undefined || raw === null) return { charges: [], costStatus: "unknown" }
  if (!isObject(raw)) throw fail("usage is not an object")
  const usage = entries(raw)
  const cost = amountOf(usage.get("cost"), "usage.cost", fail)
  // Models annotates usage with cost and router; provider token names stay beside them (input_tokens or prompt_tokens).
  // Both spellings may appear; contradictory counts are a contract failure, never silently one of them.
  const inputTokens = countOf(usage.get("input_tokens"), "usage.input_tokens", fail)
  const promptTokens = countOf(usage.get("prompt_tokens"), "usage.prompt_tokens", fail)
  if (inputTokens !== undefined && promptTokens !== undefined && inputTokens !== promptTokens) throw fail("usage has contradictory input token counts")
  const outputTokens = countOf(usage.get("output_tokens"), "usage.output_tokens", fail)
  const completionTokens = countOf(usage.get("completion_tokens"), "usage.completion_tokens", fail)
  if (outputTokens !== undefined && completionTokens !== undefined && outputTokens !== completionTokens) throw fail("usage has contradictory output token counts")
  const measuredInput = inputTokens ?? promptTokens
  const measuredOutput = outputTokens ?? completionTokens
  for (const name of ["state_tokens", "image_tokens", "schema_tokens", "passes"]) countOf(usage.get(name), `usage.${name}`, fail)
  const byok = usage.get("is_byok")
  if (byok !== undefined && byok !== null && typeof byok !== "boolean") throw fail("usage.is_byok is not a boolean")
  const router = usage.get("router")
  if (router !== undefined && router !== null && !isObject(router)) throw fail("usage.router is not an object")
  if (isObject(router)) {
    const routerValue = entries(router)
    const tokens = routerValue.get("tokens")
    if (tokens !== undefined && tokens !== null) {
      if (!isObject(tokens)) throw fail("usage.router.tokens is not an object")
      const routerTokens = entries(tokens)
      const routerInput = countOf(routerTokens.get("input"), "usage.router.tokens.input", fail)
      const routerOutput = countOf(routerTokens.get("output"), "usage.router.tokens.output", fail)
      if (routerInput !== undefined && measuredInput !== undefined && routerInput !== measuredInput) throw fail("usage.router.tokens.input contradicts usage input tokens")
      if (routerOutput !== undefined && measuredOutput !== undefined && routerOutput !== measuredOutput) throw fail("usage.router.tokens.output contradicts usage output tokens")
    }
  }
  const details = usage.get("cost_details")
  if (details !== undefined && details !== null && !isObject(details)) throw fail("usage.cost_details is not an object")
  const upstream = isObject(details) ? amountOf(entries(details).get("upstream_inference_cost"), "usage.cost_details.upstream_inference_cost", fail) : undefined
  const charges: AdapterResult["usage"]["charges"] = [
    ...(cost !== undefined ? [{ party: "platform" as const, currency: "USD", amount: cost, basis: "reported" as const }] : []),
    ...(byok === true && upstream !== undefined ? [{ party: "upstream" as const, currency: "USD", amount: upstream, basis: "reported" as const }] : []),
  ]
  return {
    charges,
    ...(measuredInput !== undefined ? { inputTokens: measuredInput } : {}),
    ...(measuredOutput !== undefined ? { outputTokens: measuredOutput } : {}),
    // Under BYOK without a reported upstream amount, part of the cost is unknown.
    costStatus: cost === undefined || (byok === true && upstream === undefined) ? "unknown" : "known",
  }
}

/**
 * The price before sending. A per-request price alone, marked as the whole charge, is an exact upper bound. A per-token
 * price is never bounded locally: a provider's server-side prompt template can add tokens the request body does not
 * contain, so it is an upper bound only through a ceiling the provider documents (`pricing.ceiling`, with its source);
 * otherwise it is an estimate over the full serialized provider input (prompts, schema, escaping and envelope included,
 * with no more tokens than its UTF-8 bytes) plus the output token ceiling enforced in the request. The amount is exact
 * and rounded UP once to 12 places.
 */
export function quoteOf(route: RouteCapability, input: RequestAccounting): ReturnType<Adapter["quote"]> {
  const pricing = route.pricing
  if (!pricing) return { kind: "unavailable" }
  const hasInput = pricing.perMillionInputTokens !== undefined
  const hasOutput = pricing.perMillionOutputTokens !== undefined
  const perToken = hasInput || hasOutput
  if (perToken && pricing.ceiling !== undefined) return { kind: "upper_bound", amount: format(money(pricing.ceiling.amount)) }
  if (perToken) {
    const tokens = inputTokenRange(input)
    const output = input.outputTokens
    if ((hasInput && tokens === undefined) || (hasOutput && (typeof output !== "number" || !Number.isFinite(output) || output < 0)))
      return { kind: "unavailable" }
    return {
      kind: "estimate",
      amount: tokenPrice(pricing, hasInput ? tokens!.max : 0, hasOutput ? Math.ceil(output!) : 0),
    }
  }
  return {
    kind: pricing.upperBound ? "upper_bound" : "estimate",
    amount: tokenPrice(pricing, 0),
  }
}
