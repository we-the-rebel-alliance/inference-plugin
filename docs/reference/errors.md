# Errors

Every failure reads `CODE: What happened. Next step: What to do.` The code is stable, so a script can branch on it; the
next step says what a person can do now. The full table, generated from the contract, is in the
[README](https://github.com/we-the-rebel-alliance/inference-plugin#errors). This page covers the codes a person meets.

## Sign-in and accounts

- **`NEEDS_SIGN_IN`**: the alias has no usable key. Run `/connect` and choose the integration for that alias,
  **Inference** or **Inference (work)**, then sign in or paste a Models gateway credential. `probe` reports
  the alias's state without reading the key.
- **`ACCOUNT_REQUIRED`**: several aliases are configured and the call named none. Pass `account`, such as `work`; the
  refusal's next step lists the aliases.
- **`ACCOUNT_UNKNOWN`**: the alias is not one that `options.accounts` declares. Add it and sign it in, or pass one of
  the listed aliases.

## The request

- **`INPUT_INVALID`**: the request does not match the method's schema, or the selected route cannot serve it. The
  message names the real reason, such as `CAPABILITY_UNSUPPORTED` with its exclusion (`FIELD_TYPE_UNSUPPORTED`,
  `QUESTION_TYPE_UNSUPPORTED`, `MODALITY_UNSUPPORTED`, `BUNDLE_UNSUPPORTED` or `ROUTE_DISABLED`), `PROFILE_UNKNOWN` or
  `ROUTE_NOT_VERIFIED`. Call `plan` with the same input and `capabilities` with the operation; nothing was read or sent.
- **`INPUT_INVALID` with `PRICE_UNKNOWN`**: on a hosted or signed-grant path, no verified, current, exact upper bound
  or documented ceiling with a positive USD amount can authorise a charge for the route. The preview explains whether
  the price is unavailable, documentation-derived and unverified, stale, only an estimate, or not positive. On stock
  OpenCode an old, unverified or missing price is disclosed in the question and never refuses.
- **`TOO_LARGE`**: the source is over the route's request cap, or over its context. The enabled extraction route caps a
  request at 16 MiB; the enabled decisions route checks the state and questions against its reviewed 64,000-token
  context net of its documented template allowance and refuses rather than truncating.
- **`OPTIONS_INVALID`**: the plugin's options do not match their schema. Every offending key is named and no value is
  echoed. A name that looks like a secret points to `/connect`.
- **`SOURCE_DISABLED`**: the module for the method is off in `options.modules`. A send is refused before a file is read
  or a byte is sent.

## Permission and spend

- **`PERMISSION_DENIED`**: the agent's rules, the plugin's `access` level, or an unanswered ask or declined confirmation
  refused the call. A declined change or a `read-only` refusal is final for that run: do not ask again or try another
  route or tool. A saved "Always allow" does not confirm a send over RPC.
- **`BUDGET_EXCEEDED`**: the call would cost more than a `spend` cap allows, or a cap has no room left. Each result
  reports its own cost; `status` has no total.

## The provider

- **`RATE_LIMITED`**: Models asked the plugin to slow down. Wait, and do not retry in a loop.
- **`UNAVAILABLE`**: Models could not be reached, or the call's outcome is unknown. The plugin maps
  `SUBMISSION_UNKNOWN` and `DEADLINE_EXCEEDED` here, and the reservation is kept because the call may have been
  charged. Record the operation id and do not call again; this plugin exposes no operation-status lookup.
- **`SCHEMA_VIOLATION`**: an answer did not keep the contract's shape. The plugin never repairs a malformed answer into
  success. Call again, and if it keeps failing check `status`.

## The host

- **`HOST_UNTESTED`**: legacy code; the plugin is made for OpenCode `2.6.7`, and any other OpenCode version now starts
  and `status` reports it as untested. Only a missing required host API refuses (with `UNAVAILABLE`, naming each missing
  API). `options.allowUntestedHost` is accepted and has no effect. The manifest's `tested` list stays empty until stock
  binary qualification is recorded.

## Status names a problem

`status` names an agent whose rules no longer give every generated rule its effect. The agent was added after the
plugin loaded, or its later rules override them. Restart OpenCode or fix the agent's own rules; the plugin never patches
it.
