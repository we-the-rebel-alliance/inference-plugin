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

Inference is an OpenCode plugin on [plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract) v0. It
sends text, a local file or an artifact that a call supplies to a self-hosted Models gateway, through chat completions
with `response_format: json_schema` for extraction and `POST /v1/systemone` for bounded decisions, and keeps every
nullable value, verified evidence span, probability, refusal, coverage and cost in the result. It is for a person who
works in OpenCode and needs one field, one label or one probability out of a document, an email or a page, with the
evidence and the price in front of them. Several Models accounts, or host resource-token sessions, can be used at once, one per alias.

## What it does

- Extract named typed fields from supplied text, a local file or an artifact: a value or a null, the provider's
  confidence and null probability when reported, evidence as spans of the exact source, and the number as written.
- Decide bounded questions of three kinds, noul (the probability that a proposition is true), choice among named
  options, and score on an ordered rubric, each with the probability or distribution exactly as reported.
- Quote a call before it is sent: `plan` names the route and its exclusions, what would be sent and where, the price,
  the expected coverage and the unknowns, and reads nothing.
- Check what the installed version implements and what each reviewed route documents, with `capabilities`.
- Keep several Models accounts apart, each with its own journal and spend ledger, authenticated through `resourceToken("models")` or an account sign-in.
- Cap spend per request, per session or over a rolling 24 hours, and read the actual cost in every result.

## Contract

- **For:** typed extraction and bounded decisions over content a call supplies, for a person or agent in OpenCode
  that needs one field, label or probability with its evidence and its price.
- **Not for:** general chat, media generation, model catalogues or publishing results: `model-plugin` holds the model
  catalogue and endpoint choice, and `artifacts-plugin` publishes pages, dashboards, decks and apps.
- **Publishes:** a GitHub Release at tag `vX.Y.Z`, not an npm package: the tarball
  `we-the-rebel-alliance-inference-plugin-X.Y.Z.tgz` for `@we-the-rebel-alliance/inference-plugin`, with capability
  manifest version 1 and result `schemaVersion` 1; `conformance.json`, the plugin-contract v0 conformance report; and
  `SHA256SUMS`, the checksums of both files.
- **Consumes:** plugin-contract v0.0.0-beta at commit `06404083bb6a9f201e05c95410afefcbee0ca570`, pinned in
  `package-lock.json`; the OpenCode 2.6.4 plugin API, tested at 2.5.1 within `>=2.5.1 <2.7.0`; and the Models gateway
  at `POST /v1/chat/completions` and `POST /v1/systemone`, at wire revisions `models-chat-extraction-2026-12-18.1` and
  `models-systemone-2026-12-18.1`.
- **Run by:** the OpenCode hosts that install it: the hosted OpenCode that `deploy` provisions, and a person's
  OpenCode.

### Connection display

Hosts can load `./package.json` and `./presentation.v1.json` from the installed package without starting the plugin.
Use `./icon.svg`, `./icon-128.png` or `./icon-256.png` for the plugin. Supply your own product name, logo and theme through
[the presentation API](https://github.com/we-the-rebel-alliance/plugin-contract/blob/v0.0.0-beta/docs/reference/presentation.md).
The host chooses an available account method and verifies the selected account after approval.
The package includes an original plugin mark and two PNG sizes rendered from that SVG.

## Highlights

- **A nullable value stays null.** A guess never fills it, and the provider's null probability is kept when it reports
  one.
- **Evidence is the source, not a paraphrase.** Every returned span is verified locally as an exact Unicode code-point
  substring of the input text, and a hallucinated span is rejected.
- **A route runs only on evidence.** It is enabled by a reviewed fixture and a passed canary for the adapter's wire
  revision; anything else refuses before a file is read, a key is resolved or a byte is sent.
- **Cost is truthful.** Every result reports its own charge, and a call whose outcome is unknown keeps its reservation
  instead of being counted as free.
- **Reads are local.** `status`, `accounts_list`, `probe`, `capabilities` and `plan` resolve no key and send nothing.
- **Two accounts, two journals.** The integration `inference` serves the default account and `inference-<alias>` the
  others, each signed in with `/connect`.
- **No runtime dependency.** The built entry is committed, so an install needs no build step.
- **Results are data.** Provider text is untrusted, and an accepted label is never a permission.

## 30-second start

```sh
# install the plugin from its release tag
opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.14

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
`commit_decide` send and can be charged. The table below is generated from the manifest.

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

| Source | Kind | Reads or output | Method | Cost |
|---|---|---|---|---|

### Actions

| Action | Effect | Preview | Commit |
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
suites, the brand guard, `npx plugin-kit check`, and the generated docs. CI runs the gate in the `plugin` and `suite`
jobs, a `docs` job builds this site strictly and proves it carries its self-hosted faces, and a `brand` job proves no
file names another product; the required `ci` check needs all four. [CONTRIBUTING.md](CONTRIBUTING.md) has the pull
request rules, the manifest-first order for a new capability and the release steps.

## Release

Releases are tags, not npm packages. A release is prepared in one pull request with the version in `package.json`,
`package-lock.json` and the `CHANGELOG.md` section; the owner pushes the tag after `master`'s CI passed. The release
workflow checks that the tag names the version, writes the conformance report from the committed `dist/`, and publishes
a GitHub Release with the package tarball, `conformance.json` and bare-filename `SHA256SUMS`. A consumer pins
`github:we-the-rebel-alliance/inference-plugin#vX.Y.Z`.

## Licence

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for the code bundled into `dist/`.

Unofficial plugin: not affiliated with or endorsed by OpenCode or Models.
