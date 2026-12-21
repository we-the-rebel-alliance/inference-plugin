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
  fixture; nothing is refreshed or called.
- `plan`: a local quote and review for an extract, decide or read call. It returns the route and its exclusions, the
  preparation execution would need, what would be sent and where, a quote, expected coverage, likely review and the
  unknowns. It never opens a file, uploads, calls a provider or spends. **A plan is not a permission**: `plan` mints no plan id and commits nothing, while `plan_extract` and `plan_decide` answer the planId their
  commits take.

**Sends, which reach the provider and can be charged**

- `plan_extract` then `commit_extract`: a preview answers the planId, then the commit extracts named typed fields from supplied text, a local file or
  an artifact, through Models chat completions with `response_format: json_schema`. Each
  result keeps the nullable value (a guess never fills it), evidence verified as exact Unicode code-point spans of the
  source,
  the number exactly as written, review reasons, coverage, usage and cost. `operations: models.chat`.
- `plan_decide` then `commit_decide`: a preview answers the planId, then the commit returns noul, choice and score answers through Models
  `POST /v1/systemone`, with exact decimal-string probabilities
  and `questionSetDigest`, per-question refusal, and a deterministic acceptance under `review-first-v1` or an evaluated
  automatic profile. `operations: models.systemone`.

A send asks the host before reading a file (`read`, and `external_directory` outside the project), reserves the budget
before sending, and settles the journal with the reported cost. A call whose outcome is unknown keeps its reservation:
`SUBMISSION_UNKNOWN`, `DEADLINE_EXCEEDED` or `CANCELLED` after sending means the provider may still have charged it.

The `read` operation is reserved: `capabilities` and `plan` describe it as not implemented, and it has no method, tool
or permission rule in this version.

## Spend classes

The contract's method table has no per-method spend class. `commit_extract` and `commit_decide` are class `send`, paired
with `plan_extract` and `plan_decide`, and each result carries its own cost in `usage.charges` and `usage.costStatus`;
`plan` quotes a route without minting a `planId`. The `spend` options are the caps (see [configuration](configuration.md)).
`status` has no cost total: the contract's status shape has no cost field.

## Sources and actions

Inference reads what a call supplies (text, a file or an artifact); it has no feed, no cursor, no scope and no snapshot
an app can bind to, so `sources` is empty. Both spend methods are declared in `actions` as `inference.extract`
(`plan_extract` then `commit_extract`) and `inference.decide` (`plan_decide` then `commit_decide`), each `effect: spend`,
so every send is previewed before it commits. A call's `source` is untrusted input, not a source capability.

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
