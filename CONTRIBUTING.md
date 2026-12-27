# Contributing

This repository builds `@we-the-rebel-alliance/inference-plugin`, an OpenCode plugin on
[plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract) v0. Read
[the plugin standard](https://github.com/we-the-rebel-alliance/plugin-contract/blob/master/docs/reference/plugin-standard.md) and
[the contract](https://github.com/we-the-rebel-alliance/plugin-contract/blob/master/docs/reference/contract.md) before changing
anything. The manifest in `package.json` is the source of truth; the plugin's code is written around it.

## Setup

You need Node.js 24 or later, npm, and [Bun](https://bun.sh) 1.4.4 or newer.

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` is the whole gate. CI runs it as four jobs: the reusable `plugin` job runs lint, typecheck, the
committed bundle, `npm test`, plugin-kit's checks, the docs site, actionlint and an install smoke test; the `suite` job
runs the four Bun suites; the `docs` job builds the site strictly and proves its faces; the `brand` job runs the brand
guard; and the required `ci` check needs all four. `npm test` is the Node smoke test of both committed entries, because
the reusable plugin CI sets up no Bun; the unit suite is `npm run test:unit`.

1. `lint`: `biome check .` over the repository, with the formatter off and the recommended linter rules on.
2. `typecheck`: `tsc --noEmit` over `src`, `test` and the scripts.
3. `bundle`: esbuild writes exactly `dist/index.js` (server, with the plugin's own code, the contract modules it imports
   and zod bundled) and `dist/tui.js` (the TUI, no zod). `NOTICE` holds the licence of every package inlined; the build
   fails when it no longer matches, and `node scripts/build.mjs --notice` rewrites it.
4. `test:unit`: the unit tests (`bun test test/unit`). `test` is the Node smoke test of the two committed entries
   (`node --test "test/node/**/*.test.mjs"`).
5. `test:conformance`: the recorded two-account behaviour and the recorded status and bus nudge
   (`bun test test/conformance`).
6. `test:host`: the built plugin in the embedded OpenCode 2.6.7 SDK host (`bun test test/host`).
7. `test:pack`: `npm pack`, an offline install, and the installed package in the embedded host (`bun test test/pack`).
8. `check:brand`: `bash ./scripts/check-brand.sh`, which proves no file names another product and that the guard fails
   on a planted name.
9. `npm run check:kit`: T0 and T1 on the embedded 2.6.7 host with the trusted synthetic provider fixture, the host check (starts on untested versions, refuses only when a required host API is missing), the accounts, bus,
   status, the actions, the grants, the required doc files, the generated sections, the forbidden scan and the
   bundled-kit check.

`npx plugin-kit docs` regenerates the sections between `<!-- generated:… -->` markers from `package.json`; never edit a
generated section by hand. `npm run manifest:actions` writes `capabilities.actions` from the handler schemas,
`npm run manifest:methods` writes the method descriptions and live tool inputs, and `npm run manifest:options` writes
the options schema from the domain Options schema. `npm run fixtures` records `fixtures/conformance.json` from the
handlers; the conformance suite fails when the committed fixture has drifted. `npx plugin-kit record --account <alias>`
records and redacts a conformance fixture from a real account; the committed fixture is synthetic and both aliases are
invented.

## The docs site

The site is MkDocs on the Material theme. Its requirements are pinned in `docs/requirements.txt`:

```sh
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

`mkdocs.yml` names every page in its `nav`, and the `docs` job builds the site strictly on every pull request. A push
to `master` publishes it to GitHub Pages. Code is set in OpenMono 1.001 and normal text in Inter 4.1, both self-hosted
in `docs/fonts/` with their licences and a SHA-256 pin for each face, so no page asks a font host. The `docs` job proves
that the built site carries the faces and names no font host.

## Layout

- `src/index.ts`: the one `Plugin.define`, the host gate, and one `register` call.
- `src/handlers/`: one file per method. A handler returns its answer; the register checks it against the schema.
- `src/provider/`: the one origin, the API paths and the two wire adapters. This is the only place a URL is named.
- `src/runtime/`: the ordered operation pipeline, the budget, the journal, and source handling.
- `src/domain/`: the pure rules: options, contracts, planning, capabilities, acceptance, money and errors.
- `src/accounts.ts`, `src/authorize.ts`: the account wiring and the file-effect asserts.
- `fixtures/conformance.json`: what the plugin's own tests recorded, replayed by the kit.
- `skills/`: `inference` (always), and `inference-extract` and `inference-decide` while their module is on.
- `scripts/check-brand.sh`: the brand guard and its self-test, run by `npm run check` and CI.

## Adding or changing a method

1. Declare it in `package.json` `capabilities.methods` with its class and `accounts`, and in `options` if it needs a
   new option. Run `npm run manifest:methods` and `npm run manifest:options` after the handler and option schemas
   change.
2. Add its handler in `src/handlers/`, its provider call in `src/provider/`, and its input/output schemas from the zod
   contracts. Every rendered form input carries a title; a method that sends or spends discloses the provider transfer
   and cost in its preview `changes`.
3. Add unit tests, then record the two-account behaviour with `npx plugin-kit record`.
4. Run `npx plugin-kit docs`, then `npx plugin-kit check` and `npm run check`.
5. Describe it in `docs/capabilities.md` and, if agents should use it, in the skill.
6. A method that writes or spends is not finished without its action: a preview method with `plans: true`, a commit that
   names it, and both generated into `capabilities.actions` by `npm run manifest:actions`.

No method is pinned by default, no per-request hook is allowed, and no runtime dependency may be added. Do not edit
`dist/` by hand.

## The network and the canaries

No check calls Models or any other network service. The unit tests spy every fetch; the transport tests talk only to
loopback servers they start; the host tests run the embedded SDK offline. The opt-in canaries
(`npm run canary:extractions`, `npm run canary:decisions`) are the only code that spends money: they read a key only from
`MODELS_CANARY_KEY`, refuse in CI and without a budget, a per-call worst case and `--yes-spend`, and a pass is
evidence for one adapter wire revision only.

## Releasing

An annotated tag `v<version>` on a green commit of `master` starts `release.yml`, which publishes the package tarball
(`release/*.tgz`), `release/conformance.json` and `release/SHA256SUMS`, never a bare `release/*` glob, since a directory
there fails the upload. Each sum names its file by bare name, so `sha256sum -c SHA256SUMS` passes in the folder a
person downloads. Nothing is published to npm: the package is private.
