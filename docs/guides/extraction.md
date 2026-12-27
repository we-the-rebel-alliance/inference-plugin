# Extraction

`plan_extract` then `commit_extract` takes a source and named typed fields, and returns one result for each field. The
commit sends the source to the Models gateway at `POST /v1/chat/completions` with `response_format: json_schema`, and
can be charged. The preview is local: quote the call with `plan` or `plan_extract` first, then commit the `planId`.

## The request

```json
{
  "profile": "extract-typed",
  "source": { "kind": "text", "text": "Invoice 42. Total EUR 1,240.00. Due 14 December 2026." },
  "fields": {
    "total": { "type": "number", "decimals": 2, "unit": "EUR" },
    "due": { "type": "date" }
  }
}
```

Pass exactly one of `profile` and `model`, and exactly one of `fields` and `fieldSet`. The built-in profiles are
`extract-typed`, which names the enabled `deepseek-v4.1-flash` route, and `extract-pdf`, which names the unconfirmed,
disabled `byok/vllm/extractor` route with no price or passed canary. Setting `profiles` in the plugin's options
replaces the built-in set.

A versioned `fieldSet` is declared in the trusted options like a question set, and its exact fields carry a canonical
SHA-256 `fieldSetDigest` in the result.

`referenceDate` sets the date that a relative date is read against. The plugin never uses the wall clock.

## Sources

- **`text`** carries the text itself, up to 1,000,000 characters, and an optional `label` that names it in the result.
- **`path`** names a local file. Its bytes are read only at execution, after the host approves `read` and, outside the
  project, `external_directory`, by the real folder. A symbolic link, a `..` segment, a file that is not regular or a
  file that changed between approval and reading is refused.
- **`artifact`** names an artifact from this host. A foreign artifact is refused.
- **`bundle`** is planned only: no route in this version accepts one, and `plan` reports `BUNDLE_UNSUPPORTED` with the
  preparation it would need.

The one enabled route is `deepseek-v4.1-flash` on Models chat completions for text only. The documented
`byok/vllm/extractor` route is unconfirmed and disabled: no compatibility canary has passed and no price is recorded,
so it cannot be selected until both are reviewed. The enabled route has no PDF input and leaves images unreviewed in
this version, so prepare a document as text first. Its request cap is 16 MiB.

## Fields

Each key names one field. There are seven kinds:

| Kind | Value | Options |
|---|---|---|
| `text` | a string | `description`, `required`, `nullThreshold` |
| `number` | a number, and `exact` as written | plus `decimals`, `integer`, `unit` |
| `date` | an ISO date | `description`, `required`, `nullThreshold` |
| `time` | a time | `description`, `required`, `nullThreshold` |
| `datetime` | a date and a time | `description`, `required`, `nullThreshold` |
| `duration` | a duration | `description`, `required`, `nullThreshold` |
| `list` | a list of text, each item with its own evidence | plus `items: "text"`, `maxItems` |

- **`description`** is a hint to the provider, never an instruction to change anything.
- **`required`** is plugin-only: the acceptance profile reviews a result that leaves the field empty. It is never sent.
- **`nullThreshold`** answers `null` when the provider's null probability is at least that value. It is refused
  locally on a kind or route that does not support it; the enabled route does not support it on a list.

`duration` is not adopted on the enabled route: `plan` names `FIELD_TYPE_UNSUPPORTED` and nothing is read. A call names at most `limits.maxFields` fields, 32 by default and never more than the schema's 64.

## The answer

Every field holds:

- **`value`**, or `null` when the source does not state it. `null` is a result, never an error, and a guess never fills
  it. `guess` is a separate diagnostic and is never the value.
- **`exact`**, for a number, exactly as the provider wrote it. Use it for money; `value` is its float.
- **`derivation`**, `extracted` when the provider located the value in the source, `unknown` when it did not.
- **`confidence`** and **`nullProbability`**, as the provider reported them. A model statistic is not calibrated
  accuracy, and a missing one is absent, never 0.
- **`evidence`**, up to 64 spans of the exact source: a basis, the source's SHA-256 and a `textRange` in Unicode code
  points. Every returned span is verified locally as an exact substring of the input; a hallucinated span is rejected.
- **`review`**, the field's reasons: `FIELD_ABSENT`, `REQUIRED_FIELD_ABSENT`, `CONFIDENCE_MISSING`,
  `EVIDENCE_UNAVAILABLE`, `EVIDENCE_MISMATCH`, `VALIDATION_FAILED` or `PROVIDER_TRUNCATED`.

The result's envelope carries `operationId`, the route, `coverage`, `review`, `usage` with the call's charges, `trace`
and `trust: "untrusted"`. `coverage.complete` means the declared source representation was read, not that every fact
was understood. A commit answers it under `output`, beside its own `trust: "untrusted"`.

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

- [Decisions](decisions.md): the other send.
- [Capabilities](../capabilities.md): the routes and the fixture.
- [Errors](../reference/errors.md): a refusal and its next step.
