# Quickstart

After [installation](installation.md) and a sign-in, quote a call first. `plan` reads nothing, sends nothing and
spends nothing:

```js
await tools.inference.plan({
  task: "extract",
  input: {
    profile: "extract-typed",
    source: { kind: "text", text: "Invoice 42. Total EUR 1,240.00. Due 14 December 2026." },
    fields: {
      total: { type: "number", decimals: 2, unit: "EUR" },
      due: { type: "date" }
    }
  }
})
```

The answer names the route and its exclusions, what would be sent and where, the price, the expected coverage, the
likely review and the unknowns. A plan is not a permission and it mints no plan id: `extract` takes its full input and
asks the host itself.

## Extract a field

```js
await tools.inference.extract({
  profile: "extract-typed",
  source: { kind: "text", text: "Invoice 42. Total EUR 1,240.00. Due 14 December 2026." },
  fields: {
    total: { type: "number", decimals: 2, unit: "EUR" },
    due: { type: "date" }
  }
})
```

Each field comes back with its value, its confidence, the evidence as a Unicode code-point range into the exact text,
the number exactly as written, coverage, review reasons and the call's cost. A field the source does not state is
`null`: a guess never fills it. See [Extraction](../guides/extraction.md).

## Decide a question

```js
await tools.inference.decide({
  profile: "decide-text",
  source: { kind: "text", text: "Thanks for the quick fix. Could you also send the invoice?" },
  questions: {
    refund: { type: "noul", prompt: "The customer asks for a refund." },
    tone: {
      type: "choice",
      prompt: "The tone of the message.",
      options: [
        { id: "friendly", description: "Warm and appreciative" },
        { id: "formal", description: "Neutral and businesslike" },
        { id: "angry", description: "Hostile or complaining" }
      ]
    }
  }
})
```

Each answer keeps the probability or distribution exactly as reported, and a question the provider refuses is refused
on its own. The default acceptance profile, `review-first-v1`, reviews every answer; an accepted label is never a
permission. See [Decisions](../guides/decisions.md).

## Reads and sends

| Level | Reads | Sends |
|---|---|---|
| `all` (the default) | run | run |
| `ask-changes` | run | ask first |
| `read-only` | run | are refused |

The four reads are `status`, `probe`, `capabilities` and `plan`. The two sends are `extract` and `decide`. See
[Configuration](../configuration.md) for the level and the spend caps.

## Next

- [Extraction](../guides/extraction.md): every field type, the evidence and the coverage.
- [Decisions](../guides/decisions.md): the three question kinds and the acceptance.
- [Errors](../reference/errors.md): what a failure says and what to do next.
