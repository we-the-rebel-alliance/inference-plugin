# Architecture

Inference is a plugin on `plugin-contract` v0. The contract owns the doors, the manifest, accounts, access, the bus,
status, the error table and the plan/commit rules. This repository owns what only this provider knows: the routes, the
wire adapters, the source handling, the budget and the journal. No module of the contract is re-implemented here.

## Layers

```
package.json            the capabilities manifest, version, exports and devDependencies
src/
  index.ts              Plugin.define: assertHost, accounts, one register call, skills and the /inference command
  accounts.ts           one integration per alias, its key auth method, connection state and the probe owner
  authorize.ts          the file-effect asserts (read, external_directory) and their contract refusal
  commands.ts           /inference: the status answer as text
  files.ts              metadata before approval, a descriptor read after it
  journal-store.ts      the private 0700/0600 journal and its cross-process lock
  skills.ts             the three shipped skills: the main one always, the topics while their module is on
  status-text.ts        the status answer as people read it (TUI and command; no zod)
  tui.tsx               the /inference status dialog, reading the status RPC under an open session
  domain/               pure rules: options, contracts, planning, capabilities, acceptance, money, errors
  handlers/             one file per method: status, accounts_list, probe, capabilities, plan, the two previews and the two commits
  provider/             the provider client: the one origin, the API paths, the wire adapters, the fixture
  runtime/              the operation pipeline, the budget, the journal and source handling
```

`src/index.ts` reads `package.json` from the package root at load time (one level above `src/` or `dist/`), so the
manifest the kit reads from disk is the manifest the handlers answer with. It calls `assertHost(ctx, manifest)` first, so
a host that lacks a required API leaves no half-wired plugin.

## One register call

`register(ctx, manifest, handlers)` validates the handler table against the manifest, resolves the accounts, generates
the access rules into every agent, registers one tool per method in the `inference` namespace, registers one RPC id
`inference` with the declared `account` event, and returns the registration. It also gives every handler call
`call.account`, `call.bus` and `call.unguardedAgents()`, so no handler keeps state between setup and a call. Each file in
`src/handlers/` exports one method handler: its description, its input and output JSON Schemas, and its `run`.

## The provider client

`src/provider/http.ts` is the only module that resolves a credential or calls `fetch`. It allows any bare HTTPS origin
configured in plugin options, or an exact documented loopback host (`127.0.0.1`, `localhost` or `[::1]`) over HTTP or
HTTPS for tests and local self-hosting, and the reviewed API paths exactly (`/v1/chat/completions` and `/v1/systemone`).
Plans disclose that configured gateway host and origin, and a plan's digest binds the destination so a commit cannot
move to another origin. The credential is resolved
at dispatch
through neutral `resourceToken("models")` for the account alias, put into one `Authorization` header and nowhere else. Redirects are never followed, so the key cannot reach another origin; a
deadline, a request-byte cap, a response-byte cap and the call's cancellation all apply. Every failure says whether the
request can have been sent, which is what the journal records.

`src/provider/capabilities.ts` is the reviewed fixture: each route's inputs, field and question kinds, limits, price and
canary. The built-in fixture is documentation-derived and unverified, and its per-token prices are estimates. On stock
OpenCode an old, unverified or missing price never refuses a commit: the preview and confirmation question say so, and a
finite spend cap still holds when a positive estimate exists. On a hosted or signed-grant path, stale, unverified,
estimate-only and unavailable prices stay visible to the free planner and are refused before a file is read, a
credential is resolved or anything is sent. `catalog.ts` compares the fixture with the Models catalogue; `extractions.ts` and `decisions.ts` are the two wire
adapters: chat completions with `response_format: json_schema` and System One, each with a quote, the exact request,
and a strict parse that verifies spans, consistent measured usage and never repairs a malformed answer into success.

## The operation pipeline

`runtime/operation.ts` runs one send in a fixed order:

1. resolve the requested profile or model and the route, from trusted options and the fixture only;
2. resolve the account's key presence (not the key);
3. identify the source from its descriptor and file metadata, reading no bytes;
4. assert the file effects (`read`, and `external_directory` outside the project) on the real folder, raced against
   cancellation;
5. read the approved bytes through a descriptor, verify they are still the approved file, sniff the type and freeze a
   private snapshot with its SHA-256;
6. re-validate the route against the snapshot and build the exact request;
7. reserve the budget and persist the `planned` and `dispatching` records;
8. send through the one transport;
9. parse the answer strictly and settle the journal with the reported charges, or keep the reservation when the cost is
   unknown.

A file replaced, grown or touched between approval and reading is refused; so is a symbolic link, a `..` segment, a
foreign artifact and a file over the route's byte limit. The method's own action was already asserted by the contract's
register on `<alias>:<operation>` before the handler ran, so the pipeline adds only the file effects.

## Budget and journal

`runtime/budget.ts` is operation-keyed: a call checks the request cap before locating or reading a file, reserves its
estimate, or on a hosted path its verified upper bound, before it sends, and checks a cap against committed, reserved and unknown spend at the
request, session and rolling 24-hour scopes. On a hosted path, estimates, unavailable prices and zero or non-positive
prices are refused before reservation. The defaults are finite (`0.10`, `1.00` and `10.00` USD); an explicit `null` removes the limit on that scope, and
setting all three to `null` removes the local caps. On stock OpenCode an old, unverified or missing price never refuses a
commit: the question says so, and any finite cap the person set still holds when a positive estimate exists. A hosted
path requires a verified price revision and approved bound to match before execution.
`runtime/journal.ts` persists hashes, ids, the route, timing, amounts and error codes;
`src/journal-store.ts` keeps the journal private (0700 folder, 0600 file) and replaces it atomically under an exclusive
lock. A completed call settles only on consistent, reported USD usage within the approved bound; missing,
contradictory, non-USD or over-bound usage is uncertain and keeps the reservation. The journal never holds a key,
source text, a request or response body, a URL or a query string. An account's journal folder is keyed on a hash of its
connection, so two aliases never share a reservation ledger.

**No operation-status lookup:** this plugin does not inject its journal into `status` and exposes no operation-status
or recovery method; `status` stays the contract's account and host shape. Record an operation id and do not resubmit
an uncertain call.

## Accounts and access

`src/accounts.ts` uses the contract's `accounts` module: `accountsOf` reads `options.accounts`, `registerAccounts`
registers one integration per alias with a `key` auth method, and `accountStatuses`/`statusAnswer` build the status
answer. The plugin never resolves a key to make status; it reads the connection's presence and status only.

The access rules are the contract's `access` module's: reads always run, sends follow `access`. The plugin names no rule
and patches no agent. `status` reports an agent whose later rules no longer give every generated rule its effect, and
never fixes it behind the person's back.

## Status, probe and the bus

`status` passes the manifest, the installed and host versions, every alias's state, the setup problems and
`await call.unguardedAgents()` to `statusAnswer`; it keeps no state of its own. An unreadable agent list is unknown, never
zero, so it becomes a problem and the state says `error`. `probe` reads the alias's connection and answers the
contract's probe shape; it emits `account` when the alias is ready or needs a sign-in. `rpc.inference.account` is the one
declared event: a nudge with no content. There is no `changed` event, because there is no source.

## The TUI and the command

`src/tui.tsx` registers `/inference` in the palette and the slash commands. It calls the status RPC under the active
session's rules and renders the answer; it changes nothing and polls nothing. `src/commands.ts` posts the same answer
into a session for people who work in the terminal.

## What is not here

- **No source, cursor or scope.** The plugin reads what a call supplies. There is no feed to page through and no cursor
  to bind, so no source is declared.
- **No result cache, and no silent fallback.** A new call is a new send and a new charge; a completed `planId` replay
  returns its first result without a second charge. A disabled, failed or uncertain route is not replaced by another
  route or account, and the private journal is not exposed as an operation-status API.
- **No per-request hook.** The fixed context is the manifest's summary and the three skills; cost is in each result.
- **No compatibility path.** The contract v0 shape is the only shape. `scripts/build.mjs` is the plugin's only build, and
  no other script, key or RPC shape is kept beside it.

## OpenCode APIs used

Public `@opencode/plugin` 2.6.7 only: `ctx.app.version` for the host gate, `ctx.tool`, `ctx.rpc`, `ctx.session`,
`ctx.agent`, `ctx.permission`, `ctx.integration`, `ctx.skill`, `ctx.command` and `ctx.location`. The contract's
`register` narrows those types structurally, so the plugin's published declarations name no host type. No internal
OpenCode module is imported.
