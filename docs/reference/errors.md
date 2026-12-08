# Errors

Every failure reads `CODE: What happened. Next step: What to do.` The code is stable, so a script can branch on it; the
next step says what a person can do now. The full table, generated from the contract, is in the
[README](https://github.com/we-the-rebel-alliance/inference-plugin#errors). This page covers the codes a person meets.

## Sign-in and accounts

- **`NEEDS_SIGN_IN`**: the alias has no usable key. Run `/connect` and choose the integration for that alias,
  **Inference** or **Inference (work)**, then paste a key from <https://openrouter.ai/settings/keys>. `probe` reports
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
- **`INPUT_INVALID` with `PRICE_UNKNOWN`**: no price, or no upper bound, is known for the route and the spend options
  require one. Choose a priced route, or change `spend.requirePricedRoute` or `spend.requireUpperBound`.
- **`TOO_LARGE`**: the source is over the route's request cap, or over its context. The enabled extraction route caps a
  request at 16 MiB, and the enabled decisions route at 32,000 bytes of state and questions.
- **`OPTIONS_INVALID`**: the plugin's options do not match their schema. Every offending key is named and no value is
  echoed. A name that looks like a secret points to `/connect`.
- **`SOURCE_DISABLED`**: the module for the method is off in `options.modules`. A send is refused before a file is read
  or a byte is sent.

## Permission and spend

- **`PERMISSION_DENIED`**: the agent's rules, the plugin's `access` level, or an unanswered ask refused the call.
  Change the level or the agent's rule and call again. A saved "Always allow" does not confirm a send over RPC.
- **`BUDGET_EXCEEDED`**: the call would cost more than a `spend` cap allows, or a cap has no room left. Each result
  reports its own cost; `status` has no total.

## The provider

- **`RATE_LIMITED`**: OpenRouter asked the plugin to slow down. Wait, and do not retry in a loop.
- **`UNAVAILABLE`**: OpenRouter could not be reached, or the call's outcome is unknown. The plugin maps
  `SUBMISSION_UNKNOWN` and `DEADLINE_EXCEEDED` here, and the reservation is kept because the call may have been
  charged. Reconcile the operation by its id rather than calling again.
- **`SCHEMA_VIOLATION`**: an answer did not keep the contract's shape. The plugin never repairs a malformed answer into
  success. Call again, and if it keeps failing check `status`.

## The host

- **`HOST_UNTESTED`**: OpenCode is outside the plugin's supported range, `>=2.4.1 <2.5.0`; it is tested on 2.4.5. Use
  a supported release, or set `options.allowUntestedHost` where that is intended.

## Status names a problem

`status` names an agent whose rules no longer give every generated rule its effect. The agent was added after the
plugin loaded, or its later rules override them. Restart OpenCode or fix the agent's own rules; the plugin never patches
it.
