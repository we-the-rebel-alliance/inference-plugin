# Inference plugin for OpenCode

<!-- header:start -->
<!-- header:meta {"title":"Inference","tagline_1":"Typed extraction and decisions in OpenCode.","tagline_2":"Evidence-tracked fields and calibrated scoring.","strip":"plugin-contract \u00b7 Models \u00b7 OpenMono docs","licence":"MIT","lang":"TypeScript","has_release":true} -->

<div align="center">

[![ci](https://github.com/we-the-rebel-alliance/inference-plugin/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/we-the-rebel-alliance/inference-plugin/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-mkdocs%20material-blue.svg)](https://we-the-rebel-alliance.github.io/inference-plugin/)
[![release](https://img.shields.io/github/v/release/we-the-rebel-alliance/inference-plugin?include_prereleases&label=release&logo=github)](https://github.com/we-the-rebel-alliance/inference-plugin/releases)
[![licence](https://img.shields.io/badge/licence-MIT-yellow.svg)](LICENSE)
[![runtime](https://img.shields.io/badge/runtime-TypeScript-orange.svg)](#development)

</div>

```text
 ___        __
|_ _|_ __  / _| ___ _ __ ___ _ __   ___ ___
 | || '_ \| |_ / _ \ '__/ _ \ '_ \ / __/ _ \
 | || | | |  _|  __/ | |  __/ | | | (_|  __/
|___|_| |_|_|  \___|_|  \___|_| |_|\___\___|

   Typed extraction and decisions in OpenCode.
   Evidence-tracked fields and calibrated scoring.
```

<div align="center">

**Typed extraction and decisions in OpenCode. Evidence-tracked fields and calibrated scoring.**
plugin-contract · Models · OpenMono docs

[Docs](https://we-the-rebel-alliance.github.io/inference-plugin/) · [Quickstart](#30-second-start) · [Contract](docs/reference/contract.md) · [Development](#development) · [Security](https://github.com/we-the-rebel-alliance/inference-plugin/security/policy)

</div>

<!-- header:end -->

Inference is an OpenCode plugin on [plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract) v0.8.3. A
confirmed commit transfers supplied text, a local file or an artifact off this machine to a self-hosted Models gateway,
through chat completions with `response_format: json_schema` for extraction and `POST /v1/systemone` for bounded
decisions, and keeps every nullable value, verified evidence span, probability, refusal, coverage and cost in the
result. It is for a person who works in OpenCode and needs one field, one label or one probability out of a document, an
email or a page, with the evidence and the price in front of them. Several Models accounts, or host resource-token
sessions, can be used at once, one per alias.

## What it does

- Extract named typed fields from supplied text, a local file or an artifact: a value or a null, the provider's
  confidence and null probability when reported, evidence as spans of the exact source, and the number as written.
- Decide bounded questions of three kinds, noul (the probability that a proposition is true), choice among named
  options, and score on an ordered rubric, each with the probability or distribution exactly as reported.
- Quote a call before it is sent: `plan` names the route and its exclusions, the configured gateway host and origin it
  would call, the actual transfer, the price, the expected coverage and the unknowns, and reads nothing. On stock
  OpenCode an unverified documentation-derived price is disclosed as `{ kind: "unknown", unit: "tokens" | "calls",
  limit, note }`, never `usd_micros: 0`. Under `access: "all"` commits run by default, `ask-changes` asks before them,
  and `read-only` denies them; user OpenCode rules still apply. A hosted or signed-grant path keeps the strict verified
  exact USD bound and refuses unverified pricing. Nothing ever moves to another destination.
- Check what the installed version implements and what each reviewed route documents, with `capabilities`.
- Keep several Models accounts apart, each with its own journal and spend ledger, authenticated through `resourceToken("models")` or an account sign-in.
- Finite spend caps are set per request, per session and over a rolling 24 hours by default. User-configured option
  limits (`spend.requestUsd`, `spend.sessionUsd`, `spend.rolling24hUsd`, `limits.maxFields`, `limits.deadlineMs` and a
  call's own lower `limits`) still refuse over-limit calls on stock OpenCode, and a hosted or signed-grant path also
  refuses unless the price is a verified, current exact upper bound or documented ceiling. On stock OpenCode an old or
  missing price is disclosed in the preview and confirmation question and never refuses; every result carries its
  measured cost.

## Contract

- **For:** typed extraction and bounded decisions over content a call supplies, for a person or agent in OpenCode
  that needs one field, label or probability with its evidence and its price.
- **Not for:** general chat, media generation, provider or model routing, model catalogues or publishing results: the
  `openrouter` tools handle general model calls and routing, the `model` tools hold the gateway catalogue, providers
  and administration, and the `artifacts` tools publish pages, dashboards, decks and apps. Inference only runs its two
  reviewed Models actions; "route" means a reviewed endpoint profile, not a general router.
- **Publishes:** a GitHub Release for each release tag, not an npm package: the tarball
  `we-the-rebel-alliance-inference-plugin-<version>.tgz` for `@we-the-rebel-alliance/inference-plugin`, with capability
  manifest version 2 and result `schemaVersion` 1; `conformance.json`, the plugin-contract v0 conformance report; and
  `SHA256SUMS`, the checksums of both files. `v0.0.15` is the release for OpenCode 2.6.7.
- **Consumes:** plugin-contract v0.8.3 at commit `cccf84a31421717b335bde9f7d06bf86e5a863ec`, pinned in
  `package.json` to `git+https://github.com/we-the-rebel-alliance/plugin-contract.git#v0.8.3` and in
  `package-lock.json` to that commit; OpenCode's `@opencode/plugin` 2.6.7 API (other versions start and `status`
  reports them as untested; only a missing host API refuses); and the Models gateway at
  `POST /v1/chat/completions` and `POST /v1/systemone`, at wire revisions `models-chat-extraction-2026-12-18.1` and
  `models-systemone-2026-12-18.1`.
- **Run by:** the OpenCode hosts that install it: the hosted OpenCode that `deploy` provisions, and a person's
  OpenCode.

### Connection display

Hosts can load `./package.json` and `./presentation.v1.json` from the installed package without starting the plugin.
Use `./icon.svg`, `./icon-128.png` or `./icon-256.png` for the plugin. Supply your own product name, logo and theme through
[the presentation API](https://github.com/we-the-rebel-alliance/plugin-contract/blob/v0.8.3/docs/reference/presentation.md).
The host chooses an available account method and verifies the selected account after approval.
The package includes an original plugin mark and two PNG sizes rendered from that SVG.

## Highlights

- **A nullable value stays null.** A guess never fills it, and the provider's null probability is kept when it reports
  one.
- **Evidence is the source, not a paraphrase.** Every returned span is verified locally as an exact Unicode code-point
  substring of the input text, and a hallucinated span is rejected.
- **A route runs only on evidence.** It is enabled by a reviewed fixture and a passed canary for the adapter's wire
  revision; anything else refuses before a file is read, a key is resolved or a byte is sent.
- **Cost is truthful.** The built-in fixture keeps `verified: false` and is never relabelled verified. On stock OpenCode
  a paid preview carries the contract's unknown-price cost in tokens or calls, never `usd_micros: 0`, and the change
  discloses the unknown price; a hosted or signed-grant path requires a verified, current exact upper bound or
  documented ceiling before charging. Every result reports its measured usage within its bound; missing, contradictory
  or unknown usage keeps the reservation instead of being counted as free, and a paid call is never retried blindly.
- **What works on stock OpenCode.** `status`, `accounts_list`, `probe`, `capabilities`, `plan`, `plan_extract`,
  `plan_decide`, `commit_extract` and `commit_decide` work on stock OpenCode through the contract's allow-by-default
  access rules and plugin-local journal: `all` allows every non-denied method, `ask-changes` asks before commits, and
  `read-only` denies them. User OpenCode rules still apply.
- **Reads and previews are local.** `status`, `accounts_list`, `probe`, `capabilities`, `plan`, `plan_extract` and
  `plan_decide` send nothing and spend nothing; previews resolve no credential secret. Only a commit transfers content
  off this machine to Models and can charge the account, when access rules allow it (ask-changes asks first; read-only
  refuses) and a hosted path has a verified bound.
- **Two accounts, two journals.** The integration `inference` serves the default account and `inference-<alias>` the
  others, each signed in with `/connect`.
- **No runtime dependency.** The built entry is committed, so an install needs no build step.
- **Results are data.** Provider text is untrusted, and an accepted label is never a permission.

## 30-second start

```sh
opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.15

# open OpenCode, run /connect, choose Inference, and sign in or paste a Models gateway
# credential (or configure a host resource-token bridge); then ask for a field, for example:
# "Extract the total and the due date from this invoice text."
opencode
```

## Documentation

- **Getting started**: [installation](docs/getting-started/installation.md),
  [quickstart](docs/getting-started/quickstart.md), [configuration](docs/configuration.md).
- **Guides**: [accounts](docs/accounts.md), [extraction](docs/guides/extraction.md),
  [decisions](docs/guides/decisions.md), [automations](docs/automations.md), [security](docs/security.md).
- **Reference**: [contract](docs/reference/contract.md), [capabilities](docs/capabilities.md),
  [errors](docs/reference/errors.md).
- **Development**: [architecture](docs/architecture.md), [testing](docs/development/testing.md),
  [CI](docs/development/ci.md), [release](docs/development/release.md).

The docs site is <https://we-the-rebel-alliance.github.io/inference-plugin/>.

## Capabilities

Every capability is declared in the manifest in `package.json`. The seven reads spend nothing; `commit_extract` and
`commit_decide` transfer the supplied source content off this machine to Models and can be charged. The preview's
`changes` disclose the provider, model, API route, account and charge before anything is sent. The table below is
generated from the manifest.

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | none |
| `accounts_list` | read | none | none |
| `probe` | read | optional | none |
| `capabilities` | read | none | none |
| `plan` | read | none | none |
| `plan_extract` | read | optional | none |
| `commit_extract` | send | none | `models.chat` |
| `plan_decide` | read | optional | none |
| `commit_decide` | send | none | `models.systemone` |

### Sources

| Source | Kind | Reads or output | Method | Category | Private | Operations | Cost |
|---|---|---|---|---|---|---|---|

### Actions

| Action | Effects | Preview | Commit |
|---|---|---|---|
| `inference.extract` | spend | `plan_extract` | `commit_extract` |
| `inference.decide` | spend | `plan_decide` | `commit_decide` |

### Bus events

`rpc.inference.account`
<!-- /generated:capabilities -->

## Errors

Every failure reads `CODE: What happened. Next step: What to do.` The codes are stable, and
[errors](docs/reference/errors.md) has the common ones with their next steps.

<!-- generated:errors -->
| Code | Meaning |
|---|---|
| `NEEDS_SIGN_IN` | the account is not signed in |
| `SCOPE_MISSING` | the call needs a scope the person has not confirmed |
| `ACCOUNT_REQUIRED` | the plugin serves several accounts and the call names none |
| `ACCOUNT_UNKNOWN` | the call names an alias the plugin does not serve |
| `ACCOUNT_MISMATCH` | the item belongs to another account |
| `CURSOR_INVALID` | the cursor is malformed, or belongs to another source, account or scope |
| `CURSOR_EXPIRED` | the provider no longer keeps the history the cursor names |
| `RATE_LIMITED` | the provider asked the plugin to slow down |
| `BUDGET_EXCEEDED` | the read would cost more than the person allows |
| `SOURCE_DISABLED` | the person turned this source or action off |
| `TOO_LARGE` | the answer is larger than the source's maxBytes |
| `INPUT_INVALID` | the input does not match the method's schema |
| `SOURCE_UNKNOWN` | the plugin declares no such source |
| `NOT_FOUND` | the requested item does not exist |
| `SCHEMA_VIOLATION` | an answer does not keep the contract's shape |
| `PERMISSION_DENIED` | the person's grant does not cover the call, or the person declined the change |
| `PLAN_INVALID` | the plan is missing, or belongs to another method |
| `PLAN_USED` | the plan is already in flight or failed after starting |
| `GRANT_INVALID` | the action grant did not verify, or was already spent |
| `HOST_UNTESTED` | OpenCode is outside the plugin's tested range |
| `OPTIONS_INVALID` | the plugin's options do not match their schema |
| `UNAVAILABLE` | the provider could not be reached |
<!-- /generated:errors -->

## Development

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` is the whole gate: lint, typecheck, build the committed bundle, the unit, conformance, host and pack
suites, the brand guard, `npm run check:kit` and the generated docs. CI runs the gate in the `plugin` and `suite`
jobs, a `docs` job builds this site strictly and proves it carries its self-hosted faces, and a `brand` job proves no
file names another product; the required `ci` check needs all four. [CONTRIBUTING.md](CONTRIBUTING.md) has the pull
request rules, the manifest-first order for a new capability and the release steps.

## Release

Releases are tags, not npm packages. An annotated tag `v<version>` on a green commit of `master` starts `release.yml`,
which checks that the tag names the version, writes the conformance report from the committed `dist/`, and publishes a
GitHub Release with the package tarball, `conformance.json` and bare-filename `SHA256SUMS`.

## Licence

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for the code bundled into `dist/`.

Unofficial plugin: not affiliated with or endorsed by OpenCode or Models.
