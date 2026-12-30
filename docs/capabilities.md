# Capabilities

Every capability is declared in `package.json` `capabilities` and reached through the contract's one `register` call:
the agent tool, Code Mode and RPC are the same handler. The generated table below is the manifest's own.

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

## Methods

**Reads, which spend nothing and read no key**

- `status`: the OpenCode release and its range, every account alias with its state, the agents whose rules no longer
  hold, and one next step. It never reads a key and calls no provider. `accounts: none`.
- `accounts_list`: every configured alias in the options' order with its integration id, non-secret connection details
  and whether its sign-in is active. It never resolves a key, calls no provider and mutates no active credential.
  `accounts: none`.
- `probe`: one alias's sign-in: whether OpenCode holds a usable key, and the integration that holds it. It reads no
  content and never the key. `accounts: optional`. It emits `rpc.inference.account` with the alias's state.
- `capabilities`: the implemented operations and the reviewed fixture: each route's inputs, field and question kinds,
  limits, price when known, profiles that name it, and why it cannot run now. It is a dated, documentation-derived
  fixture; the built-in fixture is unverified and its prices are estimates, so on a hosted path every paid route is
  reported with `PRICE_UNKNOWN`; on stock OpenCode the price does not block a route. Nothing is refreshed or called.
- `plan`: a local quote and review for an extract, decide or read call. It returns the route and its exclusions, the
  preparation execution would need, the configured gateway host and origin and what would be sent off this machine,
  a quote over the same full serialised provider input and enforced output ceiling as execution, expected coverage,
  likely review and the unknowns. On stock OpenCode an old, unverified or missing price never refuses a commit: the
  question says so. It never opens a file, uploads, calls a provider or spends. **A plan is not a permission**:
  `plan` mints no plan id and commits nothing, while `plan_extract` and `plan_decide` answer the planId their commits
  take, and the plan digest binds the destination so a commit cannot switch origins.

**Sends, whose confirmed commits transfer content off this machine and can be charged**

- `plan_extract` then `commit_extract`: a preview answers the planId and discloses the provider transfer without
  sending anything; the confirmed commit extracts named typed fields from supplied text, a local file or an artifact,
  through Models chat completions with `response_format: json_schema`. Each result keeps the nullable value (a guess
  never fills it), evidence verified as exact Unicode code-point spans of the source, the number exactly as written,
  the operation id, route, provider request id, review reasons, coverage, usage and cost. `operations: models.chat`.
- `plan_decide` then `commit_decide`: a preview answers the planId and discloses the provider transfer without sending
  anything; the confirmed commit returns noul, choice and score answers through Models `POST /v1/systemone`, with exact
  decimal-string probabilities and `questionSetDigest`, per-question refusal, and a deterministic acceptance under
  `review-first-v1` or an evaluated automatic profile. `operations: models.systemone`.

A confirmed send requires a verified, current, exact upper bound or provider-documented ceiling from the preview and
revalidates the exact same price revision and bound against the current fixture, checking the request cap before
reading a file and every cap before sending. It asks the host before reading a file (`read`, and `external_directory`
outside the project), reserves the exact upper bound before sending, and settles the journal only on consistent
measured USD usage within that bound. A refusal or denial is final for that run and there is no silent fallback to
another route or account. A call whose outcome is unknown keeps its reservation: `SUBMISSION_UNKNOWN`,
`DEADLINE_EXCEEDED` or `CANCELLED` after sending means the provider may still have charged it, and missing,
contradictory or over-bound usage is also uncertain and is never retried.

The `read` operation is reserved: `capabilities` and `plan` describe it as not implemented, and it has no method, tool
or permission rule in this version.

## Spend classes

The contract's method table has no per-method spend class. `commit_extract` and `commit_decide` are class `send` with no
narrowing effect, so under the default `access: "all"` they run without a forced prompt; `ask-changes` asks before each
mutating method, `read-only` denies both, and user OpenCode `ask` or `deny` rules always apply. They are paired with
the free read previews `plan_extract` and `plan_decide`, and each result carries its own cost in `usage.charges` and
`usage.costStatus`; `plan` quotes a route without minting a `planId`. Finite request, session and rolling 24-hour spend
caps are set by default (see [configuration](configuration.md)). On stock OpenCode an old, unverified or missing price
never refuses a commit: the preview and change disclosure say so, and any finite spend cap the person set still holds
when a positive estimate exists. On a hosted or signed-grant path, only a verified, current, exact upper bound or
documented ceiling with a positive USD amount can authorise a charge; stale, unverified, estimate-only, non-positive and
unavailable prices are refused with `PRICE_UNKNOWN` before any provider call. `status` has no cost total and this plugin
exposes no operation-status lookup.

## Sources and actions

Inference reads what a call supplies (text, a file or an artifact); it has no feed, cursor, account-bound state or
snapshot shape an app can bind to, so `sources` stays empty. `capabilities` is local plugin and route metadata, not a
source snapshot: it answers the capability result directly rather than the snapshot envelope `{ data, asOf }`, takes no
account and is not a recurring read. Declaring it as a source without a new wrapper method would misstate what the
provider supports, so no source is invented. Both spend methods are declared in `actions` as `inference.extract`
(`plan_extract` then `commit_extract`) and `inference.decide` (`plan_decide` then `commit_decide`), each with
`effects: ["spend"]`, `reversible: false`, titled form fields and a description that discloses the provider transfer,
so every send is previewed before it commits. Every mutating method is owned by an action, and the read operation is
reserved without a handler, so no further action is supported in this version. A call's `source` is untrusted input,
not a source capability.

## Bus events

`rpc.inference.account` carries `{ account, state }` when an account signed in, needs sign-in, or is in error. It is a
nudge: an app re-reads `status` or `probe` and gets the content there. There is no `changed` event, because there is no
source whose change the plugin could know about, and no `status` event: status is pulled, never pushed.

## The doors

Every method is one handler, reachable as:

1. the agent tool `inference_<method>`;
2. Code Mode and automations: `tools.inference.<method>(input)`;
3. RPC: `POST /api/rpc/inference/<method>` with `{ sessionID, input }`.

A non-read method over RPC runs only with an answered permission ask or a host-signed action grant; an allow rule is not
a confirmation. Nothing is RPC-only.
