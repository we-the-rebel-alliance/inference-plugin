# Testing

You need Node 24 and [Bun](https://bun.sh): 1.4.4, the Bun inside stock OpenCode 2.6.7, or newer. CI uses the runner's
own Bun, 1.4.5 or newer.

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` is the whole gate, in the order CI runs it:

| Step | What it proves |
|---|---|
| `npm run lint` | Biome finds no lint error, with the formatter off and the recommended rules on |
| `npm run typecheck` | the sources, tests and scripts typecheck under strict settings |
| `npm run bundle` | `dist/index.js` and `dist/tui.js` are built, and the committed bundle is the built one |
| `npm run test:unit` | the unit tests on Bun |
| `npm run test:conformance` | the recorded two-account behaviour, the status answer and the bus nudge |
| `npm run test:host` | the built plugin in the embedded OpenCode 2.6.7 SDK host |
| `npm run test:pack` | `npm pack`, an offline install, and the installed package in the embedded 2.6.7 host |
| `npm run check:brand` | no file names another product, and the guard fails on a planted name and passes an ordinary word that ends in the same letters |
| `npm run check:kit` | `node scripts/check-contract.mjs`: conformance T0 and T1 with the trusted synthetic provider fixture, accounts, bus, status, docs, the forbidden scan and no bundled kit |
| `npx plugin-kit docs --check` | every generated doc section is current |

The `npm run check` line runs these in that order. In CI, the reusable `plugin` job runs lint, typecheck, the committed
bundle, `npm test`, `npx plugin-kit check`, the generated docs check, the site build, actionlint and an install smoke
test; the `suite` job runs the four Bun suites; the `docs` job builds the site strictly and proves its faces; the `brand`
job runs the brand guard; and the required `ci` check needs all four. `npm test` is the Node smoke test of both committed
entries (`node --test "test/node/**/*.test.mjs"`), because the reusable plugin CI sets up no Bun.

## The suites

| Suite | Proves |
|---|---|
| `test/node` | the committed bundle on Node alone: both entries are this version's build and import without the host |
| `test/unit` | the manifest, the routes and their fixture, the two wire adapters, the operation pipeline, the budget and journal, planning, acceptance, status, accounts, presentation screens, the skills loader, synthetic fake-gateway extraction and decision doubles, and every refusal's shape |
| `test/conformance` | the real handlers over a fake transport for the two synthetic aliases `work` and `personal`, and the fixture they record |
| `test/host` | the built bundle in the embedded OpenCode 2.6.7 host: id, namespace, tools, RPC, status, the access rules and the skills; the release probes drive confirmation and replay for both commits, restart the host around a repeated plan, and revalidate account and spend-limit changes against a local counted gateway |
| `test/pack` | the tarball `npm pack` builds, that it holds only the declared files, and that its entries load |

The unit tests spy every fetch; the transport tests talk only to loopback servers they start; the host tests run the
embedded SDK offline. No check calls Models or any other network service. These tests use synthetic service doubles
and are not stock binary host qualification or provider compatibility claims.

## Fixtures

`fixtures/conformance.json` is the plugin's evidence of two-account behaviour, recorded for the synthetic aliases
`work` and `personal`. Record it again with:

```sh
npx plugin-kit record --account work
```

The command redacts credentials, emails, phone numbers and home directories. Read the diff before committing it: the
fixture carries no credential and no person's data.

`fixtures/screens/` holds the synthetic connection screen fixtures: the neutral page, two alternate host brands and a
wrong-account callback. They use invented aliases, targets and scopes only, and the production sidecar stays neutral.
`test/unit/beta-synthetic.test.ts` uses a loopback fake Models gateway with an independent request count. The host release
probes in `test/host/release-probes.test.ts` load the built package through the embedded OpenCode 2.6.7 SDK host, start
each host step in its own process with throwaway state, and count every request and charge at a loopback gateway; they
cover a declined and approved confirmation, replay after restart, a dropped success response as an uncertain outcome,
and account and spend-limit changes before commit. No test calls a real provider, model, credential or stock OpenCode
binary. The built-in capability fixture stays unverified and its
per-token prices are estimates; on stock OpenCode an old, unverified or missing price is disclosed and never refuses,
while hosted paths refuse with `PRICE_UNKNOWN`. Any bare HTTPS gateway origin configured in plugin options is accepted;
loopback is accepted over HTTP or HTTPS for local self-hosting and isolated synthetic tests.

### The programmatic synthetic provider fixture

`test/conformance/synthetic-fixture.ts` exports `createFixture(factory = syntheticProviderFixture)` for
plugin-contract issue 236. A caller can inject the public factory from its own contract copy, so the fixture and
`runConformance` share one trusted identity. The fixture captures an immutable reference of its plugin identity,
accounts, options, state, inputs, expected effects, complete payloads and responses before invoking the supplied
factory, then checks every field of the returned fixture against that reference. It checks exact own data descriptors
and recursively frozen public contents: hidden symbols, non-enumerable or accessor fields, extra or undefined fields,
hidden uncertainty, mutable nested data and altered values are refused. The pinned shape is accepted; the newer shape
is accepted only with both `options` and `mcpStatus` equal to the expected default empty objects. `createFixture`
validates only this public data and invokes the supplied factory once with one argument. The caller verifies trust with
the matching factory's public `isTrustedSyntheticFixture`, and the matching module's test harness observes the private
adapters and MCP declarations because each contract module keeps them in its own WeakMap.

The fixture supplies synthetic profiles, synthetic credentials, both aliases `work` and `personal`, the two plan
inputs, exact `expectedEffects` with independent per-alias billing state transitions, and a fetch bridge for the two
reviewed Models paths on the loopback origin. The bridge validates the exact request envelope, all three headers, the
credential, the account and the full wire payload with no extra or null arguments, then advances only that alias's
billing entry before recording one effect. Malformed calls, wrong aliases, foreign origins, substituted text,
contradictory state and extra arguments are refused without changing state or recording an effect.

`test/conformance/synthetic-fixture.test.ts` obtains the actual returned fetch adapter through a disposable copy of the
exact pinned contract distribution with a test-only export of its own `serializeSyntheticFixture`, which keeps its own
WeakMap and trust checks. It compares the original callbacks and full serialised fixture with independent references
captured before the factory ran, verifies that the fixture declares no MCP tools, answer handler or uncertain method,
and drives every request through that actual returned adapter using requests built by the real extraction and decision
adapters. It proves both aliases and their sibling isolation, rejects factory tampering with the plugin identity,
inputs, accounts, state, expected effects, descriptors, hidden fields and newer options or status, records attempts
separately from application for refusals before and after a success, mutates a result, account, state and effect count
as negative controls, and verifies that the state changes before an uncertain effect record. Its combined process
rejects substituted or missing callbacks, unconditional success callbacks, substituted MCP tools, uncertainty,
cloned ownership and foreign ownership while the independent original spec stays intact.

`test/host/synthetic-fixture.test.ts` packs the checkout offline, checks the packed `dist/index.js` byte for byte
against the built one, and loads the extracted package in the embedded OpenCode 2.6.7 SDK host with model-free
non-resumable activation. Its child also loads the instrumented exact contract copy, validates the public fixture and
the matching kit's observed adapter identity, and routes the host's fetch through that actual returned adapter rather
than importing the bridge directly. It observes the exact full plugin and pre-connect account registration identity
before any reconnect on startup and restarts, and after connecting it checks the complete account list including its
labels, active state and credential identities without accepting extra accounts or fields. It proves both registered
plan and commit pairs with full independently expected outputs, complete journal records including account scope,
charges and reservation amounts, exact fresh permission actions and resources ordered before dispatch, two aliases
with whole-state sibling isolation, refused wrong and unconnected accounts, every attempted request captured at entry
including foreign and malformed refusals before success and after an applied call, dropped success as an uncertain
outcome for both aliases with the complete exact `UNAVAILABLE` response and safe reconciliation next step, and replay
with no second attempt. The child records the exact startup and shutdown attempts, closes the host before taking the
final complete state and propagated shutdown attempts, and never suppresses a close error. It preserves the complete
original RPC error shape and data before any projection, including an own `__proto__` field, and the tests compare it
with independent exact expectations for declined, unknown-account, denied-rule, unconnected, lost-reply and replay
refusals on both paths and aliases, including the exact `PLAN_USED` plan identity and reconciliation next step.
Negative controls reject wrong next and message wording, wrong plan identity and extra fields, including injecting
`retryAfterSec`, extra fields and own `__proto__` fields into the raw RPC error before projection. Its JSON gateway
requests stay inside the fixture
bridge; no model, provider, API key, network socket, user account, generic conformance worker, stock binary or release
is used. Inference has no cursor methods, so cursor continuation is not applicable. Under the pinned v0.8.3 contract
and the current host wrapper, spend actions need a host cost ceiling and measurement that the generic conformance host
does not provide; the fixture is compatible with newer fixture options and status defaults, but generic
`runConformance` qualification and release evidence remain separate.

## The contract pin

`package.json` pins `@we-the-rebel-alliance/plugin-contract` to `git+https://github.com/we-the-rebel-alliance/plugin-contract.git#v0.8.3`, commit `cccf84a31421717b335bde9f7d06bf86e5a863ec`. Move the pin to the contract's next release tag;
never follow a branch, and never copy a contract module into this repository. The lock records the contract's repository
over `git+https://`, which is public and needs no key on a runner or on a laptop.

## The canaries

`npm run canary:extractions` and `npm run canary:decisions` are the only code that spends money on the live API. They
read a key only from `MODELS_CANARY_KEY`, refuse in CI and without a budget, a per-call worst case and
`--yes-spend`, and a pass is evidence for one adapter wire revision only. A route is enabled only after its canary has
passed.

## Contributing

[CONTRIBUTING.md](https://github.com/we-the-rebel-alliance/inference-plugin/blob/master/CONTRIBUTING.md) has the pull
request rules, the manifest-first order for a new capability and the release steps.
