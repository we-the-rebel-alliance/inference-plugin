# Changelog

## 0.0.8 (2026-12-02)

The plugin's code is unchanged: this release brings the repository onto the organisation's reusable workflows and the
template baseline.

- **CI:** `ci.yml` calls the organisation's reusable plugin CI, which runs lint, typecheck, the committed bundle, the Node
  smoke test of both entries, plugin-kit's checks, the docs site and actionlint. The unit, conformance, host and pack
  suites run in the `suite` job, and the required `ci` check needs both.
- **Release and docs:** the release and docs workflows call the reusable workflows, so the release publishes the committed
  `dist/` instead of rebuilding it, and `SHA256SUMS` names its files by bare name.
- **Organisation defaults:** the issue forms, the pull request template and the security policy live once in the
  organisation's `.github` repository; the copies here are gone, and the docs link to the organisation's policy.
- **Contract pin:** the lockfile resolves plugin-contract over `git+https://`, so a runner needs no SSH rewrite.
- **Docs and version:** the contract links point at `docs/reference/`, the site builds with `strict: true`, and every
  install line names this release's tag.

## 0.0.2 (2026-12-01)

Account events move to plugin-contract v0.1.1; the methods, options and their answers are unchanged.

- **Events:** `status` records an account that signs in, signs out or newly needs a sign-in with the contract's account
  telemetry. One event reaches the local log, and a repeated read writes none.
- **Security:** the lockfile resolves `cross-spawn` 7.1.2, past GHSA-ghv9-86vm-4v8m. The plugin ships no runtime
  dependency.
- **Release:** each release's `SHA256SUMS` names its files by bare name, so `sha256sum -c SHA256SUMS` passes in the
  folder a person downloads.

## 0.0.1 (2026-12-01)

The code is unchanged: this release carries the README that ships in the tarball.

- **README.** It now reads with the repository style: what the plugin does, the highlights, a 30-second start and where
  the rest of the documentation lives.
- **Contract.** The README states the five contract lines: what the plugin is for and not for, what it publishes and
  consumes, and who runs it.

## 0.0.0 (2026-11-25)

The first release of `inference` on plugin-contract v0.0.0.

- **Capability manifest.** `status`, `probe`, `capabilities`, `plan`, `extract` and `decide`; one `account` bus event;
  no sources, actions or pass-through MCP tools. The package has no runtime dependencies, and `dist/` is committed so
  a release tag installs with no build.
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
- **Documentation and tests.** README, AGENTS.md, the five docs, CONTRIBUTING, SECURITY, all three skills and the generated
  sections are written for this release. Unit, conformance, host and pack suites cover the contract doors, two
  synthetic accounts and the built package; `npx plugin-kit check` is the gate.
