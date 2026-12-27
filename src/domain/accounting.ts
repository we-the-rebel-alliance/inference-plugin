// Shared provider request and token accounting for previews and commits. Both sides count the full serialized provider
// request body: prompts, schema, JSON escaping and envelope included. No tokenizer emits more tokens than UTF-8 bytes,
// so the UTF-8 byte length is the conservative input ceiling and the serialized code-point count gives the lower
// estimate. The enforced output token ceiling is added to every call's maximum. Prices are exact decimal arithmetic,
// rounded UP once to the 12 places money keeps.

import { format, money } from "./money.js"

/** The full serialized provider input and the output ceiling enforced in the request. */
export interface RequestAccounting {
  /** UTF-8 bytes of the complete serialized provider request body. */
  readonly bytes?: number | undefined
  /** Unicode code points of that serialized body, giving the lower token estimate. */
  readonly codePoints?: number | undefined
  /** The output token ceiling sent in the request and counted in the maximum cost. */
  readonly outputTokens?: number | undefined
}

export interface TokenRange {
  readonly min: number
  readonly max: number
}

export interface TokenPricing {
  readonly perRequest?: string | undefined
  readonly perMillionInputTokens?: string | undefined
  readonly perMillionOutputTokens?: string | undefined
}

/** The conservative input token range of a serialized provider request: between one token per 6 code points and one per UTF-8 byte. */
export function inputTokenRange(request: RequestAccounting): TokenRange | undefined {
  if (typeof request.bytes !== "number" || !Number.isFinite(request.bytes) || request.bytes < 0) return undefined
  const max = Math.ceil(request.bytes)
  const min =
    typeof request.codePoints === "number" && Number.isFinite(request.codePoints) && request.codePoints >= 0
      ? Math.min(max, Math.ceil(request.codePoints / 6))
      : max
  return { min, max }
}

/** The accounting of one exact serialized provider request body with its enforced output token ceiling. */
export function serializedRequest(body: Uint8Array, outputTokens: number): RequestAccounting {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(body)
  return { bytes: body.byteLength, codePoints: [...text].length, outputTokens }
}

/** The exact USD string for input and output tokens plus any per-request price, rounded UP once to 12 places. */
export function tokenPrice(pricing: TokenPricing, inputTokens: number, outputTokens = 0): string {
  if (!Number.isFinite(inputTokens) || inputTokens < 0 || !Number.isFinite(outputTokens) || outputTokens < 0)
    throw new RangeError("token counts must be finite and non-negative")
  // money units are 10^-12 USD; per million tokens is a further 10^-6, so a token rate has 10^-18 USD units.
  let at18 = pricing.perRequest === undefined ? 0n : money(pricing.perRequest).units * 1_000_000n
  if (pricing.perMillionInputTokens !== undefined) at18 += money(pricing.perMillionInputTokens).units * BigInt(Math.ceil(inputTokens))
  if (pricing.perMillionOutputTokens !== undefined) at18 += money(pricing.perMillionOutputTokens).units * BigInt(Math.ceil(outputTokens))
  const units = (at18 + 999_999n) / 1_000_000n
  return format({ currency: "USD", units })
}
