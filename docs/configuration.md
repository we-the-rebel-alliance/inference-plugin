# Configuration

The plugin's options live under the plugin's entry in `opencode.json`. Every option is validated when the plugin starts;
an invalid option is refused with `OPTIONS_INVALID` and every offending key named, never its value.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much the plugin's methods may do without asking. |
| `accounts` | object | none | One profile per account alias; the sign-in or host resource token holds the Models credential for that alias. |
| `allowUntestedHost` | boolean | `false` | Start outside the tested OpenCode range. |
| `gatewayUrl` | string | none | The Models gateway origin (https, or http on loopback). Defaults to the local bare-metal Models address. |
| `modelsUrl` | string | none | Alias of gatewayUrl: the Models gateway origin. |
| `resourceTokenEndpoint` | string | none | Optional neutral host resource-token broker URL; normally OPENCODE_RESOURCE_TOKEN_URL. |
| `modules` | object | none | Which operations are on. understanding is reserved and has no method in this version. |
| `profiles` | object | none | Task profiles, each naming a reviewed model. Setting it replaces the built-in profiles. |
| `limits` | object | none | The trusted limits a method input can only lower. |
| `spend` | object | none | The spend caps and the truthful-cost guards. |
| `data` | object | none | Data-handling options. The Models deployment enforces the allow_training: false floor for every call. |
| `questionSets` | object | none | Versioned question sets, by name, that decide may use instead of inline questions. |
| `fieldSets` | object | none | Versioned field sets, by name, from inline fields or a JSON data file path, that extract may use instead of inline fields. |
| `acceptanceProfiles` | object | none | Versioned acceptance profiles, by name. review-first-v1 is built in. |
<!-- /generated:configuration -->

## Examples

One account, the defaults:

```json
{ "plugins": ["github:we-the-rebel-alliance/inference-plugin#v0.0.13"] }
```

Two accounts, asking before each send, with a per-call cap:

```json
{
  "plugins": [
    [
      "github:we-the-rebel-alliance/inference-plugin#v0.0.13",
      {
        "access": "ask-changes",
        "accounts": { "work": {}, "personal": {} },
        "spend": { "requestUsd": "0.05" }
      }
    ]
  ]
}
```

A task profile of your own, replacing the built-in profiles:

```json
{
  "profiles": {
    "invoice-text": { "model": "deepseek-v4.1-flash" },
    "contract-text": { "model": "byok/vllm/extractor" }
  }
}
```

## `access`

`all` (the default) runs reads and sends without asking. `ask-changes` runs every read and asks before each send.
`read-only` runs every read and refuses every send. The reads (`status`, `accounts_list`, `probe`, `capabilities`, `plan`, `plan_extract`
and `plan_decide`) always run; `commit_extract` and `commit_decide` follow the level. The rules are generated into every agent's own permissions after
its base allow, so a later rule of your own still decides one method.

## `accounts`

A map of alias to profile. See [accounts](accounts.md). With no `accounts` option there is one `default` account.

## `modules`

`extractions` and `decisions` (both on) turn their preview and their commit on or off. A send whose module is off is refused
with `SOURCE_DISABLED` before a file is read or anything is sent. `understanding` is reserved: it changes what
`capabilities` and `plan` describe, and has no method in this version.

## `profiles`

A task profile names a reviewed model. `extract-typed`, `extract-pdf` and `decide-text` are built in; setting
`profiles` replaces them. A preview, the `plan` method and the commit all name a profile or a model, never both.

## `limits`

- `concurrency` (2): provider calls in flight at once, 1 to 8.
- `maxFields` (32): the most fields or questions one call may name, up to the schema's 64.
- `deadlineMs` (60000): the deadline for one provider call, 1 second to 10 minutes.

A method input may lower `deadlineMs` and `maxEstimatedCostUsd`; it can never raise a trusted limit.

## `spend`

Every cap is opt-in and `null` by default, so no cap is set: each call still reports its cost.

- `requestUsd`: the most one call may reserve. An upper bound is reserved exactly; an estimate reserves the cap, which
  is then an admission limit, not a ceiling.
- `sessionUsd`: the most one session may spend, across settled, reserved and unknown-cost calls.
- `rolling24hUsd`: the most any rolling 24 hours may spend.
- `requirePricedRoute` (on): refuse a route with no price. This is a truthful-cost guard, not a cap.
- `requireUpperBound` (off): refuse a route whose price is only an estimate.

## `gatewayUrl` and `data`

`gatewayUrl` names the Models gateway origin, such as `https://models.example.com` or the local default
`http://127.0.0.1:8080`. `modelsUrl` is an alias. Each account profile may override it. Authentication goes through the
neutral `resourceToken("models")` accessor, which uses a host bridge, a broker at `resourceTokenEndpoint` or
`OPENCODE_RESOURCE_TOKEN_URL`, or the account's `/connect` sign-in.

`data.requireZdr: true` (or its alias `zdrOnly: true`) enforces opt-in zero data retention on the selected route and
refuses a route that does not document it. It is off by default. The Models deployment enforces the `allow_training: false`
floor for every call.

## `questionSets`, `fieldSets` and `acceptanceProfiles`

A versioned question set names questions once, in the trusted options, and a decision may pass `questionSet` instead of
inline `questions`. Its name carries its version (`document-kind-v1`), and its exact wire questions are digested into
every result as `questionSetDigest`, matching Models' `question_set_digest`. A versioned field set mirrors it for
An extraction: pass `fieldSet` instead of `fields`, and the canonical `fieldSetDigest` is kept in the result.

An acceptance profile is `review` or `automatic`. `review-first-v1` is built in and accepts nothing: every answer is
reviewed. An `automatic` profile accepts an answer only when it carries a held-out report for the same profile, model,
question set (by digest), adapter wire revision and thresholds. The report must pass the exact one-sided 95%
Clopper-Pearson upper confidence bound: 299 zero-error held-out accepts certify a 1% ceiling, and 473 cases certify it at
one error. A promoted, digest-bound profile file from the external dbt calibration mart may be named with `reportFile`
(or `profileFile` or `promotedFile`). Anything else turns the answer back to review. A label is never a permission.

## Secrets

No key is a plugin option. An option whose name looks like a secret is refused with a pointer to `/connect`, and the
value is never echoed. Add Models gateway credentials as account sign-ins or through a host resource-token bridge, not
as configuration.
