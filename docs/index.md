# Inference plugin for OpenCode

Inference is an OpenCode plugin on [plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract) v0. It
sends text, a local file or an artifact that a call supplies to OpenRouter's alpha Extractions and Decisions APIs, and
keeps every nullable value, evidence span, probability, refusal, coverage and cost in the result. Every send runs on the
account's own OpenRouter key, on a route that is enabled only while its compatibility canary has passed for the
adapter's wire revision.

It is for a person who works in OpenCode and needs one field, one label or one probability out of a document they have,
with the evidence and the price in front of them. It reads nothing on its own and schedules nothing: `status`, `probe`,
`capabilities` and `plan` are local, and only `extract` and `decide` send. Several OpenRouter accounts can be signed in
at once, one per alias.

## Where to start

- [Installation](getting-started/installation.md): add the plugin to OpenCode and sign in.
- [Quickstart](getting-started/quickstart.md): quote a call, extract a field and decide a question.
- [Configuration](configuration.md): every option and a full example.
- [Accounts](accounts.md): one OpenRouter key per alias.
- [Capabilities](capabilities.md): the methods, the routes and the fixture behind them.
- [Security](security.md): what leaves the machine and what the plugin never does.
