# Accounts

Inference signs in through OpenCode with **one integration per account alias** (contract §5, `accounts.via:
"integration"`). The plugin holds one Models gateway credential per alias, or resolves a short-lived bearer token through the neutral
`resourceToken("models")` host accessor. A profile may override the gateway origin for that alias to any
HTTPS origin, or to a loopback address for local self-hosting and tests. The plan binds the alias's configured origin, so a commit cannot move to another destination.

<!-- generated:accounts -->
Accounts are held by the **integration** mechanism: the plugin holds the credentials.

| Field | Type | Required |
|---|---|---|
| `gatewayUrl` | string | no |
<!-- /generated:accounts -->

## Sign in per alias

| Alias | Integration id | How to sign in |
|---|---|---|
| `default` (no `accounts` option) | `inference` | `/connect`, choose **Inference** |
| `work` | `inference-work` | `/connect`, choose **Inference (work)** |
| `personal` | `inference-personal` | `/connect`, choose **Inference (personal)** |

The same integration can also be signed in from a terminal with `opencode auth login inference-work`. A hyphen
separates the plugin's name from the alias, so an alias itself is lowercase letters and digits and has no hyphen.

The credential is resolved at the transport boundary only, when `commit_extract` or `commit_decide` runs on an enabled
route, through `resourceToken("models")`, and is sent only to the configured Models gateway origin (`gatewayUrl`, or
`http://127.0.0.1:8080` by default). It is never a plugin option, never returned, logged or stored, and `status` reads
only whether the connection or host accessor is present and usable.

OpenCode owns the sign-in page, account selection and connection state. `presentation.v1.json` supplies only neutral
provider copy and the plugin's own mark: the provider label is **Inference**, the account label is **Inference
account**, and the instructions disclose that a confirmed commit transfers the selected content off this machine to the
Models gateway and charges the account. The integration uses a `key` auth method, so the plugin requests no OAuth
scopes and its scope dictionary is empty; requested and verified scopes are both empty and a missing scope never
appears. No `connection.setup` is declared because no administrator registration is required, and no provider artwork
is claimed because the shipped mark is the plugin's own. Changing an alias changes its integration id (`inference` or
`inference-<alias>`); the host asks for the new alias separately and an old alias or credential never approves it.

## Pick an account in a call

Every method that uses the key takes an `account`:

```json
{ "account": "work", "model": "deepseek-v4.1-flash", "source": { "kind": "text", "text": "…" }, "fields": { "total": { "type": "number" } } }
```

- With one account, omitting `account` is fine.
- With several, omitting it is `ACCOUNT_REQUIRED`; the next step lists the aliases.
- An alias the plugin does not serve is `ACCOUNT_UNKNOWN`.
- A method that takes no account (`status`, `accounts_list`, `capabilities`, `plan`, and either commit) refuses an `account` field with
  `INPUT_INVALID`. A preview and the `plan` method do take one, because the plan names the account the commit runs as.
- A preview made for one alias cannot be committed by another: the commit takes only the planId and runs as the
  preview's account. The refusal is `ACCOUNT_MISMATCH` at the gate or `PLAN_INVALID` when the plan's account differs.

`commit_extract` and `commit_decide` are billed to the account's own Models credential and keep their own journal, so a call on `work` and a call on
`personal` never mix reservations.

## Status and probe

`status` lists every alias in the options' order with `ready`, `needs_sign_in` or `error`, and answers `ready` only when
every alias is usable. `accounts_list` lists every configured alias with its integration id, non-secret connection
details and `active` state without mutating active credentials or resolving the key. `probe({ account })` reads that alias's connection and answers the integration that holds it:

```json
{ "source": "models", "account": "work", "owner": { "id": "integration:inference-work", "label": "inference-work (Models gateway key)", "verified": false }, "trust": "untrusted" }
```

`verified` is `false` because OpenCode knows the integration is signed in, not whose Models account the credential
belongs to. The probe reads no content and never the credential. It emits the `account` nudge: `ready` when the alias is usable,
`needs_sign_in` when it is not.

## Many accounts at once

```json
{
  "access": "ask-changes",
  "accounts": {
    "work": {},
    "personal": {}
  }
}
```

`status` then shows both aliases, a preview and the `plan` method take `account`, the commits take only the planId, and each alias signs in and refreshes
independently. A saved approval for `work` never approves a call on `personal`: the contract's permission resource
starts with the alias.
