import { InferenceError } from "../domain/errors.js"
import { add, compare, format, min, money, sum, zero, type Money } from "../domain/money.js"
import type { OperationRecord } from "./journal.js"

// Budgets (handoff §11.2, §12). Finite caps are set by default and every call reports what it measured; options refuse
// an all-null uncapped configuration, and an explicit null may unset one scope only while another cap remains.
// Operation-keyed reservations, never a session's "last estimate":
//
// - Before dispatch, each operation reserves an exact upper bound and the journal persists it, under the journal's
//   process mutex and cross-process lock, after checking committed plus pending spend at every scope that has a cap:
//   the request, the session and the rolling 24 hours. Two processes cannot both admit reservations that together pass
//   a scope.
// - Only a verified, current, exact upper bound or documented ceiling authorises a charge. An estimate is not a
//   ceiling, and an unavailable or unverified price is not free: all are refused before dispatch and reserve nothing.
// - Settlement replaces the reservation with the independently reported charges. A call whose cost is missing,
//   contradictory or otherwise cannot be verified keeps its reservation ("retained"): failure does not mean zero cost.
//   Only a call that certainly never left releases it.
//
// The caps are trusted options and budgets, not prices. Their scope is this machine's journal for one Models
// connection: not an account-wide limit across machines or other clients, and Models' own workspace budgets and caps
// remain the stronger, independent boundary.

/** The spend options. A cap that is `null` is not set: that scope has no limit. */
export interface SpendLimits {
  readonly requestUsd: string | null
  readonly sessionUsd: string | null
  readonly rolling24hUsd: string | null
}

/** What the adapter can say about a call's price before sending it. */
export interface Quote {
  readonly kind: "upper_bound" | "estimate" | "unavailable"
  /** The exact upper bound, or an estimate's top. USD. */
  readonly amount?: string
}

export interface Reservation {
  readonly amount: Money
  /** `upper_bound`: the route's exact verified ceiling on a hosted path; `estimate`: stock OpenCode's local bound. */
  readonly basis: "upper_bound" | "estimate"
}

export interface SpendContext {
  readonly records: readonly OperationRecord[]
  readonly sessionId: string
  readonly now: Date
}

export const ROLLING_WINDOW_MS = 24 * 60 * 60 * 1000

interface ScopeState {
  readonly name: string
  readonly limit: Money
  readonly used: Money
  readonly remaining: Money
}

function scopeStates(limits: SpendLimits, context?: SpendContext): ScopeState[] {
  const since = context === undefined ? 0 : context.now.getTime() - ROLLING_WINDOW_MS
  const definitions = [
    {
      name: "session",
      limit: limits.sessionUsd,
      records: (records: readonly OperationRecord[]) =>
        context === undefined ? [] : records.filter((record) => record.initiatedBy.sessionId === context.sessionId),
    },
    {
      name: "rolling 24-hour",
      limit: limits.rolling24hUsd,
      records: (records: readonly OperationRecord[]) =>
        context === undefined ? [] : records.filter((record) => Date.parse(record.createdAt) >= since),
    },
  ]
  return definitions.flatMap((definition) => {
    if (definition.limit === null) return []
    const limit = money(definition.limit)
    const used = context === undefined ? zero() : sum(definition.records(context.records).map(counted))
    const remaining = { currency: "USD", units: limit.units > used.units ? limit.units - used.units : 0n }
    return [{ name: definition.name, limit, used, remaining }]
  })
}

const smallest = (values: readonly Money[]): Money | undefined => (values.length === 0 ? undefined : values.reduce((left, right) => min(left, right)))

/** The exact per-request reservation, or the refusal: PRICE_UNKNOWN without an exact upper bound, BUDGET_EXCEEDED over a cap. */
export function reservationFor(quote: Quote, limits: SpendLimits, requested?: string): Reservation {
  // A tool input can lower the trusted per-request budget, never raise it; with none set, the input's is the budget.
  const caps = [limits.requestUsd, requested].filter((value): value is string => value !== undefined && value !== null).map((value) => money(value))
  const requestCap = smallest(caps)
  if (quote.kind !== "upper_bound" || quote.amount === undefined)
    throw new InferenceError(
      "PRICE_UNKNOWN",
      `This route's price is ${quote.kind === "estimate" ? "only an estimate, not an exact upper bound or provider-documented ceiling" : "unavailable"}; only a verified, current, exact upper bound can authorise a charge.`,
    )
  const quoted = money(quote.amount)
  if (quoted.units <= 0n)
    throw new InferenceError("PRICE_UNKNOWN", "A zero-dollar price is not an exact paid-call bound; only a positive verified, current upper bound can authorise a charge.")
  if (requestCap !== undefined && compare(quoted, requestCap) > 0)
    throw new InferenceError("BUDGET_EXCEEDED", `This call's exact upper bound of USD ${format(quoted)} is over the per-request budget of USD ${format(requestCap)}.`)
  return { amount: quoted, basis: "upper_bound" }
}

/**
 * The local reservation for stock OpenCode's unverified price: the call's conservative estimate bounds every configured
 * per-request, session and rolling cap, and is reserved in USD under the journal's own amount so the configured spend
 * limits still refuse overspend. It is recorded as an estimate, never labelled a verified upper bound.
 */
export function localReservationFor(quote: Quote, limits: SpendLimits, requested?: string): Reservation {
  const caps = [limits.requestUsd, requested].filter((value): value is string => value !== undefined && value !== null).map((value) => money(value))
  const requestCap = smallest(caps)
  if (quote.kind === "unavailable" || quote.amount === undefined) return { amount: zero(), basis: "estimate" }
  const quoted = money(quote.amount)
  if (quoted.units <= 0n) return { amount: zero(), basis: "estimate" }
  if (requestCap !== undefined && compare(quoted, requestCap) > 0)
    throw new InferenceError("BUDGET_EXCEEDED", `This call's estimated bound of USD ${format(quoted)} is over the per-request budget of USD ${format(requestCap)}.`)
  return { amount: quoted, basis: "estimate" }
}

/** What one record counts against a scope, in USD. */
export function counted(record: OperationRecord): Money {
  const reserved = money(record.reservation.amount)
  switch (record.reservation.status) {
    case "released":
      return zero()
    case "held":
    case "retained":
      return reserved
    case "settled":
      return sum(record.charges.filter((charge) => charge.currency === "USD").map((charge) => money(charge.amount)))
  }
}

export interface SpendTotals {
  /** Settled, reported charges. */
  readonly committed: string
  /** Held for operations in flight. */
  readonly reserved: string
  /** Retained for operations whose cost is unknown. */
  readonly unknown: string
}

export function totals(records: readonly OperationRecord[]): SpendTotals {
  const of = (status: OperationRecord["reservation"]["status"]) => format(sum(records.filter((record) => record.reservation.status === status).map(counted)))
  return { committed: of("settled"), reserved: of("held"), unknown: of("retained") }
}

/**
 * Admission: throws BUDGET_EXCEEDED, naming the scope, when the new reservation plus everything already counted would
 * pass the session or the rolling 24-hour budget, for each one that is set; with neither set it admits every call. Called inside the journal's lock, so the check and the write are one
 * step for every process sharing the journal.
 */
export function admit(records: readonly OperationRecord[], draft: { readonly sessionId: string; readonly amount: Money }, limits: SpendLimits, now: Date) {
  for (const scope of scopeStates(limits, { records, sessionId: draft.sessionId, now })) {
    if (compare(add(scope.used, draft.amount), scope.limit) > 0)
      throw new InferenceError(
        "BUDGET_EXCEEDED",
        `This call would reserve USD ${format(draft.amount)}, but USD ${format(scope.used)} of the ${scope.name} budget of USD ${format(scope.limit)} is already committed, reserved or unknown.`,
      )
  }
}
