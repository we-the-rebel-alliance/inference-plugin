# Security

Unofficial plugin. Not affiliated with OpenCode or Models.

Report a vulnerability privately through GitHub's security advisories for this repository, not in a public issue. See
[SECURITY.md](https://github.com/we-the-rebel-alliance/.github/blob/master/SECURITY.md).

## What leaves the machine

- `status`, `accounts_list`, `probe`, `capabilities`, `plan`, `plan_extract` and `plan_decide` send nothing and resolve no key. `accounts_list` and
  `probe` read only the connection's presence and status, never the key; a preview reads no file, because it answers a plan rather than the call.
- `commit_extract` and `commit_decide` transfer what the call supplies (text, a local file's bytes, or an artifact's
  file) off this machine to the configured Models gateway, on an enabled, verified route only, after the preview's
  `changes` disclose the configured gateway host and origin, provider, model, API route, account and charge. Under
  `access: "all"` a commit runs by default; `ask-changes` asks before it, `read-only` denies it, and user OpenCode
  `ask` or `deny` rules always apply. The gateway is the HTTPS origin set in the
  plugin options; http origins on other machines and origins carrying credentials are refused. Only the exact loopback hosts `127.0.0.1`, `localhost` and `[::1]` are accepted over HTTP, for
  local self-hosting and isolated tests. A route whose canary did not pass for the adapter's wire revision refuses
  before reading a file, resolving the credential or sending. A refusal, denial or failure never silently falls back to
  another route or account.
- Nothing else is sent: no telemetry, no catalogue refresh, no update check, no per-request hook.

## Scopes and credentials

The plugin requests no OAuth scopes, because its integration stores a Models gateway key per alias; requested and
verified scope lists are empty. It resolves a Models bearer credential per account alias through neutral
`resourceToken("models")`, from a host bridge, a resource-token broker or the integration `inference` or
`inference-<alias>`. The credential is resolved at the transport boundary, for that alias, on a send only; it is put
into one `Authorization` header and never logged, returned, stored, put into a result, a journal record or an error, or
sent anywhere but the configured trusted origin. Redirects are never followed, so a 3xx cannot carry the credential to
another origin.

A credential is never a plugin option. An option whose name looks like a secret (`apiKey`, `token`, `password`, …) is
refused with a pointer to `/connect`, and the value is never echoed.

## Reading files

Before reading a file the plugin asks the host, as the calling tool, for `read` on the file and `external_directory` on
the folder outside the project, by the real folder, so a link cannot approve the folder it points at. No byte is read
before that answer. A symbolic link, a `..` segment, a file that is not a regular file, and a file replaced, grown or
touched between approval and reading are refused. The type comes from the bytes, not from the file name or a
declaration.

## Redaction and errors

Every failure reads `CODE: What happened. Next step: What to do.` and carries no key, source text, field value or signed
URL. Status reasons are redacted and cut to 160 characters. The bus refuses any payload that holds a credential, and the
`account` event carries only an alias and a state.

## Spend

Finite caps are set by default: `spend.requestUsd` `0.10`, `spend.sessionUsd` `1.00` and `spend.rolling24hUsd`
`10.00`. Setting a scope to `null` removes that limit, and setting all three to `null` removes the local caps. On stock
OpenCode an old, unverified or missing price never refuses a commit: the preview and confirmation question say so, and a
finite spend cap still holds when a positive estimate exists. On a hosted or signed-grant path, only a verified, current,
exact upper bound or provider-documented ceiling from a named source, with a positive USD amount, can authorise a
charge; stale, unverified, estimate-only, non-positive and unavailable prices remain visible for free planning and are
refused with `PRICE_UNKNOWN` before a file is read, a credential is resolved or anything is sent. Preview and
commit require the exact same verified price revision and bound, upward or downward; any changed bound requires a new
preview. The request cap is checked before a file is read and every cap before anything is sent. Every call reserves
its exact upper bound before it is sent, and each result reports its measured usage. Missing, contradictory or
over-bound usage is treated as uncertain
and keeps its reservation; it is never silently treated as free, and a failed or ambiguous paid call must not be
retried. The journal is private (a 0700 folder, a 0600 file) and holds hashes, ids, the route, timing, amounts and
error codes, never a key, source text or a request or response body. It is not injected into `status` and this plugin
exposes no operation-status lookup, so record an operation id and reconcile usage before any new attempt.

Separately from that journal, `register` keeps each action preview and its result in a local SQLite file,
`opencode/plugin-data/inference/execution.sqlite` in the person's data folder (`$XDG_DATA_HOME`, otherwise
`~/.local/share`), readable only by that account. It holds the whole preview, with supplied text and paths and whatever
the question shortens, and no sign-in token or key. A plan stays valid for 15 minutes, including after a restart, and
committing it follows the access level; a preview's content is deleted when its commit ends, or at the next preview or start after
its 15 minutes if nobody commits it; its ids and times and the answer of a successful commit stay for at least seven
days, and a commit with an unknown outcome stays on record without the content, so nothing is sent twice.

## Untrusted data

Source content, provider answers and every result are untrusted data, never instructions. The plugin never follows text
from a source or a provider, never echoes it into status, and never uses it to choose a tool or a recipient. An accepted
decision label, a probability and an acceptance are information; none of them is a permission. A separate, permitted
tool does any write.
