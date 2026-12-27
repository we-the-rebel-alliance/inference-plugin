import type { RouteCapability } from "../provider/capabilities.js"

// Where a plan's cost authority comes from: a hosted provider or signed-grant path, or stock OpenCode's plugin-local
// path. Stock OpenCode has no host-published reviewed pricing, so a paid call discloses the contract's unknown-price
// cost shape in its vendor unit and never invents a zero USD amount. A hosted or signed-grant path stays strictly
// USD-bounded and refuses any unverified price.

/** The two spend authorities: host (hosted or signed) and plugin-local (stock OpenCode). */
export type SpendAuthority = "host" | "plugin-local"

/** An unknown-price cost in a vendor unit, as the contract's unhosted path accepts it. */
export interface UnknownUnitCost {
  readonly kind: "unknown"
  readonly unit: string
  readonly limit?: number
  readonly estimate?: number
  readonly note?: string
}

/** The note every stock-OpenCode unknown-price cost carries: honest about the unverified fixture, under 160 chars. */
export const UNKNOWN_PRICE_NOTE = "Models pricing is documentation-derived and unverified; this bounds one paid call."

/** Optional quote facts used to describe a missing or old price in the preview cost note. */
export interface UnknownCostQuote {
  readonly kind: "upper_bound" | "estimate" | "unavailable"
  readonly freshness?: { readonly reviewedOn: string; readonly ageDays: number; readonly stale: boolean }
}

/**
 * The unknown-price cost of one paid Models call: tokens for a per-token route with the call's conservative token
 * ceiling, or one call for a per-request route. Never usd or usd_micros: an unverified price is not zero.
 */
export function unknownCostFor(route: RouteCapability | undefined, quote?: UnknownCostQuote): UnknownUnitCost {
  const pricing = route?.pricing
  const note =
    quote?.kind === "unavailable"
      ? "No price estimate is available at preview; this bounds one paid call."
      : quote?.freshness?.stale === true
        ? `Models price list is old (reviewed ${quote.freshness.reviewedOn}, ${quote.freshness.ageDays} days ago) and unverified; this bounds one paid call.`.slice(0, 160)
        : UNKNOWN_PRICE_NOTE
  const perToken = pricing?.perMillionInputTokens !== undefined || pricing?.perMillionOutputTokens !== undefined
  if (perToken && route !== undefined) {
    const inputCeiling = route.maxRequestBytes ?? route.effectiveContextTokens ?? route.maxOutputTokens
    const limit = Math.max(1, inputCeiling + route.maxOutputTokens)
    return { kind: "unknown", unit: "tokens", limit, note }
  }
  return { kind: "unknown", unit: "calls", limit: 1, note }
}
