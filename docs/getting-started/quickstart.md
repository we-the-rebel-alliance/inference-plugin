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
likely review and the unknowns. `plan` mints no plan id, and it is not a permission: it describes a call, and the two
actions below are what run one. On stock OpenCode an old, unverified or missing price
never refuses a commit: the question says so, and the person decides.

Every send is an action with two steps. A preview quotes the call and answers a `planId`; the commit takes only that
`planId`, and it is the call that spends. Nothing is charged for a preview.

## Preview, then extract

```js
const preview = await tools.inference.plan_extract({
  profile: "extract-typed",
  source: { kind: "text", text: "Invoice 42. Total EUR 1,240.00. Due 14 December 2026." },
  fields: {
    total: { type: "number", decimals: 2, unit: "EUR" },
    due: { type: "date" }
  }
})
```

The preview answers the `planId` to commit, the model, the price, the digest of the task, the expected coverage, the
likely review and every reason the commit would be refused. It reads no file and sends nothing.

```js
await tools.inference.commit_extract({ planId: preview.planId })
```

Each field comes back under `output` with its value, its confidence, the evidence as a Unicode code-point range into the
exact text, the number exactly as written, coverage, review reasons and the call's cost. A field the source does not
state is `null`: a guess never fills it. See [Extraction](../guides/extraction.md).

## Preview, then decide

```js
const preview = await tools.inference.plan_decide({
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

```js
await tools.inference.commit_decide({ planId: preview.planId })
```

Each answer keeps the probability or distribution exactly as reported, and a question the provider refuses is refused
on its own. The default acceptance profile, `review-first-v1`, reviews every answer; an accepted label is never a
permission. See [Decisions](../guides/decisions.md).

## Reads and sends

| Level | Reads and previews | Commits |
|---|---|---|
| `all` (the default) | run | run |
| `ask-changes` | run | ask first |
| `read-only` | run | are refused |

The reads are `status`, `accounts_list`, `probe`, `capabilities` and `plan`; the two previews, `plan_extract` and
`plan_decide`, run at every level too, because they send nothing. The two commits are `commit_extract` and
`commit_decide`. Under the default `all` level a commit runs without a forced prompt; user OpenCode `ask` or `deny`
rules always apply. See [Configuration](../configuration.md) for the level and the spend caps.

## Next

- [Extraction](../guides/extraction.md): every field type, the evidence and the coverage.
- [Decisions](../guides/decisions.md): the three question kinds and the acceptance.
- [Errors](../reference/errors.md): what a failure says and what to do next.
