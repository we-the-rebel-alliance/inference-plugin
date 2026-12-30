import type { PlanResult } from "../domain/contracts.js"
import type { SpendAuthority } from "../domain/spend.js"

// The sentences a person reads before a send commits. They describe what leaves the machine, where it goes, what it asks
// for and what it costs, in the plan's own words; none of them repeats the source text, a file's bytes or a key. The
// contract allows at most 20 sentences of at most 500 characters each.

const QUOTE: Readonly<Record<PlanResult["quote"]["kind"], (quote: PlanResult["quote"]) => string>> = {
  upper_bound: (quote) =>
    `The price is an exact upper bound of ${quote.currency} ${quote.amount}, from the reviewed fixture, revision ${quote.priceRevision}, reviewed ${quote.freshness.reviewedOn}; it authorises a charge only while verified and current.`,
  estimate: (quote) =>
    quote.range === undefined
      ? `The price is an estimate of ${quote.currency} ${quote.amount}, never a ceiling, so it cannot authorise a charge; the provider may charge more.`
      : `The price is an estimate of ${quote.currency} ${quote.range.min} to ${quote.range.max}, never a ceiling, so it cannot authorise a charge; the provider may charge more.`,
  unavailable: () => "No price is known for this route, so the call may cost an amount nobody has quoted; unavailable is not free and cannot authorise a charge.",
}

const one = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 500)

/** What the commit would send, in order: the source (with path first for files/artifacts), the transmission, the request, the quote and the review. */
export function confirmSentences(
  plan: PlanResult,
  account: string,
  kind: "field" | "question",
  keys: number,
  authority: SpendAuthority = "plugin-local",
  sourcePath?: string,
): readonly string[] {
  const source = plan.source
  const model = plan.route.selected?.route.model
  const prep = plan.preparation.length === 0 ? "" : `, after ${plan.preparation.map((step) => step.step).join(" and ")}`
  const sourceSentence =
    source.kind === "path" && sourcePath !== undefined
      ? one(`${sourcePath} (local file${prep}).`)
      : source.kind === "artifact" && sourcePath !== undefined
        ? one(`${sourcePath} (artifact${source.bytes === undefined ? "" : ` of ${source.bytes} bytes`}${prep}).`)
        : one(`The ${source.kind} source${source.bytes === undefined ? "" : ` of ${source.bytes} bytes`}${prep}.`)
  const quoteSentence =
    authority === "plugin-local"
      ? plan.quote.kind === "unavailable"
        ? one(`The price is unknown (no price estimate is available at preview), so a commit may charge ${account} an unquoted amount and follows the access level before it runs.`)
        : plan.quote.freshness.stale
          ? one(`The price is unknown (price list is old: last reviewed ${plan.quote.freshness.reviewedOn}, ${plan.quote.freshness.ageDays} days ago, and unverified), so a commit may charge ${account} an unquoted amount and follows the access level before it runs.`)
          : one(`The price is unknown: Models pricing is documentation-derived and unverified, so a commit may charge ${account} an unquoted amount and follows the access level before it runs.`)
      : one(QUOTE[plan.quote.kind](plan.quote))
  const sentences = [
    sourceSentence,
    one(
      model === undefined || plan.transmission === null
        ? "Nothing would be sent: this request has no route, so the commit is refused before anything is read."
        : `Transfer the supplied source content off this machine to the configured gateway host ${plan.transmission.host} (${plan.transmission.origin}) using ${plan.transmission.provider} ${plan.transmission.apiRoute} for ${model}, as ${account}, and charge that account.`,
    ),
    one(`Ask for ${keys} ${kind}${keys === 1 ? "" : "s"}.`),
    quoteSentence,
    one(
      plan.review.likely
        ? `Under ${plan.review.profileVersion} the result is likely reviewed${plan.review.reasons.length === 0 ? "" : ` (${plan.review.reasons.join(", ")})`}.`
        : `Under ${plan.review.profileVersion} the result may be accepted without review${plan.review.reasons.length === 0 ? "" : ` (${plan.review.reasons.join(", ")})`}.`,
    ),
  ]
  if (plan.execution.reasons.length > 0) sentences.push(one(`The commit would be refused now: ${plan.execution.reasons.join(" ")}`))
  return sentences
}

/** The number of field or question keys a task names: an inline map's own keys, or the resolved set's. */
export function keyCount(found: unknown, resolved: number): number {
  if (typeof found === "object" && found !== null && !Array.isArray(found)) return Object.keys(found).length
  return resolved
}
