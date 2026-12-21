# Inference plugin for OpenCode

Inference is an OpenCode plugin on [plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract) v0. It
sends text, a local file or an artifact that a call supplies to a Models gateway, using chat completions with
`response_format: json_schema` for extraction and `POST /v1/systemone` for bounded decisions, and keeps every nullable
value, verified evidence span, probability, refusal, coverage and cost in the result. Every send runs on the
account's own Models credential, on a route that is enabled only while its compatibility canary has passed for the
adapter's wire revision.

It is for a person who works in OpenCode and needs one field, one label or one probability out of a document they have,
with the evidence and the price in front of them. It reads nothing on its own and schedules nothing: `status`, `probe`,
`capabilities`, `plan`, `plan_extract` and `plan_decide` are local, and only `commit_extract` and `commit_decide` send, each after
the plan it quotes. Several Models accounts can be used at once, one per alias.

## Where to start

- [Installation](getting-started/installation.md): add the plugin to OpenCode and sign in.
- [Quickstart](getting-started/quickstart.md): quote a call, extract a field and decide a question.
- [Configuration](configuration.md): every option and a full example.
- [Accounts](accounts.md): one Models credential per alias.
- [Capabilities](capabilities.md): the methods, the routes and the fixture behind them.
- [Security](security.md): what leaves the machine and what the plugin never does.
