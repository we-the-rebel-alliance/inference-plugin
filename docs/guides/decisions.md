# Decisions

`plan_decide` then `commit_decide` takes a source and bounded questions, and returns one answer for each question. The
commit sends the source to the Models gateway at `POST /v1/systemone` and can be charged. The preview is local: quote
the call with `plan` or `plan_decide` first, then commit the `planId`.

## The request

```json
{
  "profile": "decide-text",
  "source": { "kind": "text", "text": "Thanks for the quick fix. Could you also send the invoice?" },
  "questions": {
    "refund": { "type": "noul", "prompt": "The customer asks for a refund." },
    "tone": {
      "type": "choice",
      "prompt": "The tone of the message.",
      "options": [
        { "id": "friendly", "description": "Warm and appreciative" },
        { "id": "formal", "description": "Neutral and businesslike" }
      ]
    }
  }
}
```

Pass exactly one of `profile` and `model`. The built-in profile `decide-text` names `jev-1.14`; setting
`profiles` in the plugin's options replaces the built-in set.

Pass either `questions` or `questionSet`, never both. A question set is declared once in the plugin's options, carries
its version in its name (`document-kind-v1`), and its name and the canonical `questionSetDigest` of its exact wire
questions are kept in every result, matching Models' `question_set_digest`.

## Question kinds

- **`noul`** is the probability that a proposition is true. It is not a Boolean.
- **`choice`** selects among 2 to 32 defined options, each with an `id` and an optional `description`.
- **`score`** gives the expected zero-based position on an ordered rubric of 2 to 11 levels, from low to high. The
  expectation can be fractional, and it is not a measurement.

`box` is not adopted in this version. A call names at most `limits.maxFields` questions, 32 by default and never more
than the schema's 64. The enabled route reads text and refuses a request whose state and questions exceed the reviewed
64,000-token context of the model; the end of the source is never truncated silently.

## The answer

Each answer holds:

- **`probability`**, for `noul`, as a plain decimal string exactly as reported. Compare it as a decimal, never as a
  float.
- **`choice`**, for `choice`, and **`expectedIndex`**, for `score`, with the rubric's level ids low to high.
- **`distribution`**, per label, exactly as reported and never renormalised, rounded or completed. A label the provider
  did not report is absent, not 0. A midpoint expectation can hide mass at both extremes, so the distribution sits next
  to it.
- **`confidence`**, derived from the provider's distribution. It is never independent corroboration of it.
- **`refusal`**, when the provider declined the question. A refusal is not false and not zero.
- **`acceptance`**, the deterministic acceptance: its disposition, the outcome when accepted, and its reasons.

## Acceptance

`review-first-v1` is built in and accepts nothing: every judgement is reviewed. An `automatic` profile accepts an answer
only when it carries a held-out report for the same profile, model, question set (by digest), adapter wire revision and
thresholds. The report must pass the exact one-sided 95% Clopper-Pearson upper confidence bound, so certifying a 1%
false-accept ceiling needs at least 299 zero-error held-out accepts, and 473 cases at one error. A promoted, digest-bound
report file from the external dbt calibration mart may be read with `reportFile`; raw point estimates over tiny samples
are refused.

A disposition is `accepted`, `review` or `refused`. Its reasons are `REFUSED`, `CONFIDENCE_MISSING`, `LOW_PROBABILITY`,
`AMBIGUOUS`, `INCONSISTENT`, `CALIBRATION_UNAVAILABLE`, `CALIBRATION_MISMATCH` or `PROVIDER_TRUNCATED`.

**An accepted label is never a permission.** It is information for the caller, and a separately permitted tool does any
write.

## Cost and limits

On stock OpenCode an old, unverified or missing price never refuses a commit: the preview and confirmation question say
so, and a finite spend cap still holds when a positive estimate exists. On a hosted or signed-grant path, only a
verified, current, exact upper bound or provider-documented ceiling with a positive USD amount can authorise a charge;
stale, unverified, estimate-only, non-positive and unavailable prices are refused with `PRICE_UNKNOWN` before reading,
sending or charging. The commit requires the exact same price revision and bound as the preview on a hosted path, checks
the request cap before reading a file and every cap before sending, reserves that bound, and settles the journal only
on consistent reported USD usage within it. `usage.charges` and `usage.costStatus` carry the measured cost; missing,
contradictory or over-bound usage is uncertain and keeps its reservation, and a second call is a second charge. Finite
caps are set by default. This plugin exposes no operation-status lookup. See [Configuration](../configuration.md) for the caps.

## Next

- [Extraction](extraction.md): the other send.
- [Capabilities](../capabilities.md): the routes and the fixture.
- [Errors](../reference/errors.md): a refusal and its next step.
