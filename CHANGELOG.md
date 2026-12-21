# Changelog

The release line starts at `v0.0.0`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.0.14 (2026-12-21)

Wave 4: both sends become preview-then-commit actions, with host-signed grants and the actions declared in the manifest.

- **Both sends are now preview-then-commit actions.** `extract` and `decide` are replaced by `plan_extract` then
  `commit_extract`, and `plan_decide` then `commit_decide`. A preview writes nothing, opens no file, calls no provider and
  spends nothing; it quotes the call locally and answers the `planId` its commit takes. The commit takes only that
  `planId`, runs on the account the preview was made for, and answers `{ output, trust: "untrusted" }`.
- **`capabilities.actions` declares `inference.extract` and `inference.decide`,** each `effect: "spend"` with a preview
  and a commit whose `output` covers both answers, so every method that writes or spends is owned by an action.
- **The grant verifier is wired:** a host that publishes its Ed25519 action key lets a commit carry a host-signed,
  single-use grant, spent once through OpenCode's durable storage.
- **The conformance fixture records the actions and the grants,** and its suite rebuilds the file from the handlers so it
  cannot drift. `npm run fixtures` records it and `npm run manifest:actions` writes the actions from the handler schemas.
- **The tampered-request test uses a schema-valid field type.** `test/unit/actions.test.ts` now names `type: "text"` in
  its drifted request, so the call passes schema parsing and reaches the task digest check that answers `PLAN_INVALID`.
- **The contract moves to `v0.0.0-beta`.** The plugin pins `plugin-contract` v0.0.0-beta, commit `06404083bb6a9f201e05c95410afefcbee0ca570`, and
  records the claim contract with the four project-scoped `resourceToken` cases that a plugin declaring
  `audiences: ["models"]` needs: bound-project success, an unconfirmed project, a revoked membership, and a call with
  no project. The recording is the recorder's own answer, and the `NOTICE` names the contract's new version.

## 0.0.13 (2026-12-20)

- Export `presentation.v1.json` and the SVG and PNG icons for neutral and branded hosts.
- Pin `plugin-contract` v0.10.0, commit `2b82d278d07186852382fba26b51f974f3529466`.
- Check the connection metadata and exported artwork in the packed plugin.

## 0.0.12 (2026-12-19)

- **OpenCode 2.6.4 and contract pin (`v0.9.0`):** upgrades `@opencode/plugin` and `@opencode/sdk` to `2.6.4`, sets `host.opencode` to `>=2.5.1 <2.7.0` (`tested: ["2.6.4", "2.5.1"]`), and pins `plugin-contract` v0.9.0, commit `d4a0d0db5b48e06d883555ab9fb39ba94e6c692a` over `git+https://`.

## 0.0.11 (2026-12-19)

Routes extraction and decisions through a self-hosted Models gateway, adds `fieldSets`, verifies evidence spans exactly
and applies the exact 95% Clopper-Pearson gate.

- **Models routing.** `extract` and `decide` call the Models gateway at `POST /v1/chat/completions` and
  `POST /v1/systemone`, and resolve one Models credential per account through `resourceToken("models")`. The gateway
  origin comes from `gatewayUrl` (or its `modelsUrl` alias) or a per-alias profile override.
- **`fieldSets`.** Versioned field sets, from inline fields or a JSON data file path, may be named by `extract` in place
  of inline fields.
- **Exact evidence spans.** Every extraction evidence span is verified locally as an exact Unicode code-point
  substring of the source text, and a span that does not match is rejected.
- **Acceptance gate.** An evaluated profile must pass the exact one-sided 95% Clopper-Pearson upper confidence bound,
  and the promoted profile files carry their reviewed thresholds.
- **Release workflow.** `release.yml` pins the organisation's reusable plugin release at the reviewed commit
  `e24594b2ad39df429ae199c3b2afb4ba00d0c217`.
- **Version.** `package.json`, `package-lock.json`, both bundles, the conformance fixture and the install pins in the
  README and the docs move to `0.0.11`.

## 0.0.10 (2026-12-14)

The move to OpenCode 2.5.1 and `plugin-contract` v0.8.0, with Decision 0058's repository standard and multi-account
reconciliation.

- **Tested host.** The tested OpenCode release moves to 2.5.1: `@opencode/plugin` and `@opencode/sdk` are `2.5.1`, and
  the manifest's tested list is `["2.5.1"]`. The supported range moves to `>=2.4.5 <2.6.0`, so a 2.4.5 host stays in
  range and 2.5.1 is the tested release. The conformance, host and pack suites run on 2.5.1.
- **Contract pin.** The pin moves to `plugin-contract` v0.8.0, commit `97fdf34a7deb0aebacf364b94174312a9ed41eff`, over
  `git+https://`. The lockfile carries no `git+ssh:` URL. `dist/index.js`, `NOTICE`, `fixtures/conformance.json` and
  the generated docs are rebuilt from it.
- **Multi-account reconciliation.** Adds `accounts_list` (`accounts: "none"`) returning every configured alias with its
  integration, non-secret connection details and `active` state without mutating active credentials or resolving the key,
  and wires per-alias `revoke` cleanup and disconnect event watching (`integration.updated`, `credential.updated`,
  `credential.switched`) in `src/accounts.ts`.
- **Account telemetry.** `register(...)` is given `{ telemetry: { version: pkg.version } }`, and the status handler
  passes `call.traceparent` and `call.tracestate` to `accountTelemetry.record(...)`, so an account transition continues
  the trace of the call that observed it.
- **Repository standard.** Decision 0058 adds the organisation baseline to `AGENTS.md`, the copyright line to
  `LICENSE`, the repository check to `ci.yml`, and pins `release.yml` to the reviewed `.github` commit
  `df619fa03ec7fcd69cf0c415170edc204c6418b9`.
- **Version.** `package.json`, `package-lock.json`, the bundle, the conformance fixture and the install pins in the
  README and the docs move to `0.0.10`.

## 0.0.9 (2026-12-08)

The move to OpenCode 2.4.5 and `plugin-contract v0.4.3`; nothing the plugin declares changed.

- **Tested host.** The tested OpenCode release moves to 2.4.5: `@opencode/client`, `@opencode/plugin` and
  `@opencode/sdk` are `2.4.5`, and the manifest's tested list is `["2.4.5"]`. The supported range stays
  `>=2.4.1 <2.5.0`, so a 2.4.5 host is tested and 2.4.2 to 2.4.4 stay in range but untested. The conformance, host and
  pack suites run on 2.4.5.
- **Contract pin.** The pin moves to `plugin-contract` v0.4.3, commit `a1c2ddc6f4337d061285081cb70a884ce8891f90`, over
  `git+https://`. `dist/index.js`, `NOTICE`, `fixtures/conformance.json` and the generated docs are rebuilt from it.
- **Reusable workflows.** `ci.yml` and `release.yml` call the organisation's workflows at the reviewed `.github` commit
  `9845d9676dc7424f09171cec82ebefa97e77b88a`, whose install smoke test runs OpenCode 2.4.5.
- **Runner trust.** `ci.yml` and `docs.yml` set `NODE_EXTRA_CA_CERTS` to the runner's CA bundle, so their own Node
  steps and the Pages actions trust the `boxd-public` proxy. The `suite` job no longer runs the Bun setup action, whose
  download that proxy's certificate breaks: it uses the runner's own Bun when that is 1.4.5 or newer, and installs
  1.4.5 from `bun.sh` otherwise.
- **Version.** `package.json`, `package-lock.json`, the bundle, the conformance fixture and the install pins in the
  README and the docs move to `0.0.9`.

## 0.0.8 (2026-12-07)

The first tag above the `v0.0.0` line. It carries the `v0.0.0` wave and the `plugin-contract v0.4.1` pin; nothing the
plugin declares changed.

- **Contract pin.** `plugin-contract` moves to `v0.4.1`, commit `ae5b758c92cc6652d8738ce130b766026cfbbabd`, over
  `git+https://`. It trusts an RPC method's output schema the way it already trusted the input envelope, so a method
  answers over RPC on OpenCode 2.4.1 instead of failing with `rpc.invalid_output`, and it writes `none` rather than an em
  dash in the generated tables. `dist/index.js` is rebuilt from it.
- **The wave, unchanged.** The `status`, `probe`, `capabilities`, `plan`, `extract` and `decide` methods, the one
  `account` bus event, the per-alias OpenCode integrations with their own OpenRouter keys, and the contract's generated
  access rules all stay as `0.0.0` shipped them. The package is private and publishes nothing to npm.

## 0.0.0 (2026-12-06)

The first release of `inference` on plugin-contract v0. It sends supplied text, a local file or an artifact to
OpenRouter's alpha Extractions and Decisions APIs and keeps every nullable value, evidence span, probability, refusal,
coverage and cost in the result.

- **Capability manifest.** `status`, `probe`, `capabilities`, `plan`, `extract` and `decide`; one `account` bus event;
  no sources, actions or pass-through MCP tools. The package has no runtime dependency, and `dist/` is committed so a
  release tag installs with no build.
- **Accounts.** One OpenCode integration per alias (`inference` for the default, `inference-<alias>` otherwise), each
  with its own OpenRouter key, journal and permission resources. `extract`, `decide` and `probe` take `account`; the
  default is one account.
- **Access.** The contract's `access` module generates every agent's rules from each method's class: the four reads
  always run, and `extract` and `decide` follow `all`, `ask-changes` or `read-only`.
- **Doors and bus.** One `contract.register` call wires the agent tool, Code Mode and RPC for every method. Handlers
  live in `src/handlers/`, the provider in `src/provider/`, and `probe` emits the `account` nudge through `call.bus`.
- **Status and probe.** One `statusAnswer`/`STATUS_SCHEMA` answer is shared by the tool, RPC, TUI and `/inference`;
  `probe` proves an alias's sign-in without reading the key and reports an unverified owner.
- **Planning and sends.** `plan` is a local quote and review without a plan id; `extract` and `decide` are plain sends
  with their full input. Each result keeps its cost in `usage`, and `plan` quotes the route before a send.
- **Provider.** One trusted origin and the reviewed alpha Extractions and Decisions paths, a key per alias resolved only
  at the transport boundary, no redirects, a deadline, byte caps and cancellation. A route runs only while its
  compatibility canary matches the adapter's wire revision.
- **Spend and journal.** The operation-keyed reservation and the private journal are kept per account, and a call whose
  cost is unknown keeps its reservation instead of being treated as free.
- **Contract.** Pinned to `plugin-contract` v0.4.1, commit `ae5b758c92cc6652d8738ce130b766026cfbbabd`, over
  `git+https://`. v0.4.1 attaches the Standard Schema validator to RPC output schemas, removes the contract's default
  sign-in brand from the shipped accounts library, and writes `none` instead of an em dash in generated tables. The
  manifest is unchanged: the plugin declares no action, so the additive action metadata needs no field here.
- **Release and checks.** The release workflow calls the organisation's reusable plugin release and publishes the
  committed `dist/` with bare-filename `SHA256SUMS`; nothing is published to npm. CI calls the reusable plugin CI and
  the Bun suites, and its `ci` aggregate is the one required check. The docs site is built with self-hosted Inter and
  OpenMono faces, so no page asks a font host.
- **Documentation and tests.** README, AGENTS.md, the docs site, CONTRIBUTING, all three skills and the generated
  sections are written for this release. Unit, conformance, host and pack suites cover the contract doors, two synthetic
  accounts and the built package; `npx plugin-kit check` is the gate.
