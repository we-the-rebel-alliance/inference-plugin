# Changelog

The release line starts at `v0.0.0`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
