// Synthetic verified fixtures for positive paid-path tests. The committed production fixture stays documentation-derived
// and unverified; these helpers only mark a test fixture verified and give it an exact upper bound so tests can prove
// the positive path without claiming a live provider price or calling any provider.
import { MODELS_CAPABILITIES, type CapabilityFixture, type RouteCapability } from "../../src/provider/capabilities.js"

/** A verified, current copy of the committed fixture, with the given routes. */
export const verifiedFixture = (routes: readonly RouteCapability[] = MODELS_CAPABILITIES.routes): CapabilityFixture => ({
  ...MODELS_CAPABILITIES,
  verified: true,
  routes: [...routes],
})

/** A verified test route with an exact per-request upper bound. */
export const boundedRoute = (route: RouteCapability, amount = "0.05", revision = route.pricing?.revision ?? "test-1"): RouteCapability => ({
  ...route,
  pricing: { revision, source: "M3", currency: "USD", perRequest: amount, upperBound: true },
})
