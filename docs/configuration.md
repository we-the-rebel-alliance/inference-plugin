# Configuration

The plugin's options live under the plugin's entry in `opencode.json`. Every option is validated when the plugin starts;
an invalid option is refused with `OPTIONS_INVALID` and every offending key named, never its value.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much the plugin's methods may do without asking: all allows every non-denied method, ask-changes asks before mutating methods, and read-only denies mutating methods. User OpenCode rules still apply. |
| `accounts` | object | none | One profile per account alias; the sign-in or host resource token holds the Models credential for that alias. |
| `allowUntestedHost` | boolean | `false` | Accepted and has no effect. The plugin starts on any OpenCode version; status reports versions other than 2.6.7 as untested. |
| `gatewayUrl` | string | none | The Models gateway origin: any https origin, or a loopback http or https address for local self-hosting and tests. Defaults to the local bare-metal Models address. |
| `modelsUrl` | string | none | Alias of gatewayUrl: any https origin or a loopback origin. |
| `resourceTokenEndpoint` | string | none | Optional neutral host resource-token broker URL; normally OPENCODE_RESOURCE_TOKEN_URL. |
| `modules` | object | none | Which operations are on. understanding is reserved and has no method in this version. |
| `profiles` | object | none | Task profiles, each naming a reviewed model. Setting it replaces the built-in profiles. |
| `limits` | object | none | The trusted limits a method input can only lower. |
| `spend` | object | none | The spend caps. Finite defaults apply unless set to null; setting all three to null removes the local caps. Commits follow the access level and these caps. |
| `data` | object | none | Data-handling options. The Models deployment enforces the allow_training: false floor for every call. |
| `questionSets` | object | none | Versioned question sets, by name, that decide may use instead of inline questions. |
| `fieldSets` | object | none | Versioned field sets, by name, from inline fields or a JSON data file path, that extract may use instead of inline fields. |
| `acceptanceProfiles` | object | none | Versioned acceptance profiles, by name. review-first-v1 is built in. |
<!-- /generated:configuration -->

## Examples

One account, the defaults:

```json
{ "plugins": ["github:we-the-rebel-alliance/inference-plugin#v0.0.15"] }
```

`v0.0.15` is the current release for OpenCode 2.6.7.

Two accounts, asking before each send, with a per-call cap:

```json
{
  "plugins": [
    [
      "github:we-the-rebel-alliance/inference-plugin#v0.0.15",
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
    "invoice-text": { "model": "deepseek-v4.1-flash" }
  }
}
```

The enabled extraction route is `deepseek-v4.1-flash`. The documented `byok/vllm/extractor` model is unconfirmed and
disabled, with no reviewed canary or price, so a profile naming it remains ineligible until a reviewed release changes
that fixture.

## `access`

`all` (the default) allows every non-denied method without asking, including `commit_extract` and `commit_decide`.
`ask-changes` runs every read and asks before each mutating method (the two commits). `read-only` runs every read and
denies every mutating method. The free reads (`status`, `accounts_list`, `probe`, `capabilities`, `plan`,
`plan_extract` and `plan_decide`) always run; `commit_extract` and `commit_decide` are the only methods that transfer
content off this machine or charge. The rules are generated into every agent's own permissions, and user OpenCode
`ask` or `deny` rules and a declared `effect: "deny"` always apply. A declined confirmation is final for that run, and
a refusal never falls back to another route or account.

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

Finite caps are set by default: `requestUsd` `0.10`, `sessionUsd` `1.00` and `rolling24hUsd` `10.00`. A scope may be
set to `null` for no limit; setting all three to `null` removes the local caps.

- `requestUsd`: the most one call may reserve. A verified, current, exact upper bound or provider-documented ceiling
  is reserved exactly; a tool input's `maxEstimatedCostUsd` can lower this cap for one call but never raise it.
- `sessionUsd`: the most one session may spend, across settled, reserved and unknown-cost calls.
- `rolling24hUsd`: the most any rolling 24 hours may spend.

On stock OpenCode an old, unverified or missing price never refuses a commit: the question says so, and the person
decides. When an estimate exists, a finite cap that it exceeds refuses the commit with `BUDGET_EXCEEDED` before anything
is sent; when no estimate exists, the caps cannot stop that call. A hosted path needs a verified, current, exact upper
bound or documented ceiling and otherwise refuses with `PRICE_UNKNOWN`.

## `gatewayUrl` and `data`

`gatewayUrl` names the Models gateway origin: any https origin, or an exact loopback host (`127.0.0.1`, `localhost` or
`[::1]`) over HTTP or HTTPS, such as the local default `http://127.0.0.1:8080`. Other http hosts and origins carrying
credentials, a path or a query are refused, and no caller or method input can change the origin. `modelsUrl` is an alias. Each account profile may override it with the same policy.
Authentication goes through the
neutral `resourceToken("models")` accessor, which uses a host bridge, a broker at `resourceTokenEndpoint` or
`OPENCODE_RESOURCE_TOKEN_URL`, or the account's `/connect` sign-in.

`data.requireZdr: true` (or its alias `zdrOnly: true`) enforces opt-in zero data retention on the selected route and
refuses a route that does not document it. It is off by default. The Models deployment enforces the `allow_training: false`
floor for every call.

## `questionSets`, `fieldSets` and `acceptanceProfiles`

A versioned question set names questions once, in the trusted options, and a decision may pass `questionSet` instead of
inline `questions`. Its name carries its version (`document-kind-v1`), and its exact wire questions are digested into
every result as `questionSetDigest`, matching Models' `question_set_digest`. A versioned field set mirrors it for
an extraction: pass `fieldSet` instead of `fields`, and the canonical `fieldSetDigest` is kept in the result.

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
