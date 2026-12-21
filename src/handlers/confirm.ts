import type { PlanResult } from "../domain/contracts.js"

// The sentences a person reads before a send commits. They describe what leaves the machine, where it goes, what it asks
// for and what it costs, in the plan's own words; none of them repeats the source text, a file's bytes or a key. The
// contract allows at most 20 sentences of at most 500 characters each.

const QUOTE: Readonly<Record<PlanResult["quote"]["kind"], (quote: PlanResult["quote"]) => string>> = {
  upper_bound: (quote) => `The price is an upper bound of ${quote.currency} ${quote.amount}, from the reviewed fixture, revision ${quote.priceRevision}.`,
  estimate: (quote) =>
    quote.range === undefined
      ? `The price is an estimate of ${quote.currency} ${quote.amount}, never a ceiling; the provider may charge more.`
      : `The price is an estimate of ${quote.currency} ${quote.range.min} to ${quote.range.max}, never a ceiling; the provider may charge more.`,
  unavailable: () => "No price is known for this route, so the call may cost an amount nobody has quoted; unavailable is not free.",
}

const one = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 500)

/** What the commit would send, in order: the source, the transmission, the request, the quote and the review. */
export function confirmSentences(plan: PlanResult, account: string, kind: "field" | "question", keys: number): readonly string[] {
  const source = plan.source
  const model = plan.route.selected?.route.model
  const sentences = [
    one(`The ${source.kind} source${source.bytes === undefined ? "" : ` of ${source.bytes} bytes`}${plan.preparation.length === 0 ? "" : `, after ${plan.preparation.map((step) => step.step).join(" and ")}`}.`),
    one(
      model === undefined
        ? "Nothing would be sent: this request has no route, so the commit is refused before anything is read."
        : `Send it to ${model}${plan.transmission === null ? "" : ` at ${plan.transmission.provider} ${plan.transmission.apiRoute}`}, as ${account}, and charge that account.`,
    ),
    one(`Ask for ${keys} ${kind}${keys === 1 ? "" : "s"}.`),
    one(QUOTE[plan.quote.kind](plan.quote)),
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
