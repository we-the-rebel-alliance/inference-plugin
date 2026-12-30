# Contract

What this repository is for, what it is not for, what it publishes, what it consumes and who runs it. The
[repository style](https://github.com/we-the-rebel-alliance/principles/blob/master/how-we-work/repository-style.md#the-contract)
asks every repository to state the same five lines; this page is the full version.

- **For:** a person or agent in OpenCode who needs one field, one label or one probability out of text, a local file
  or an artifact that a call supplies, with the evidence and the price in front of them. It extracts named typed
  fields and decides bounded questions, and it keeps every nullable value, evidence span, probability, refusal,
  coverage and cost in the result. It reads nothing on its own and schedules nothing.

- **Not for:** general chat, media generation, provider or model routing, model catalogues or publishing results.
  General model calls and routing belong to the `openrouter` tools; the gateway model catalogue, providers and
  administration belong to the `model` tools; publishing pages, dashboards, decks and apps belongs to the `artifacts`
  tools. Inference accepts an artifact reference as a source but never publishes one, and its "route" means a reviewed
  endpoint profile, not a general router.

- **Publishes:** a GitHub Release for each release tag, not an npm package, holding:

  - the packed plugin tarball `we-the-rebel-alliance-inference-plugin-<version>.tgz` for
    `@we-the-rebel-alliance/inference-plugin`, whose capability manifest `version` is 2 and whose results carry
    `schemaVersion` 1;
  - `conformance.json`, the plugin-contract v0 conformance report;
  - `SHA256SUMS`, the SHA-256 digest of both files.

  `v0.0.15` is the current release for OpenCode 2.6.7. The docs site is published separately to GitHub Pages from
  `master`, not as a release artefact.

- **Consumes:** from other repositories and the vendor, each pinned as follows:

  - [`@we-the-rebel-alliance/plugin-contract`](https://github.com/we-the-rebel-alliance/plugin-contract) v0.8.3, commit `cccf84a31421717b335bde9f7d06bf86e5a863ec` (pinned in `package-lock.json`). It is a development
    dependency; the modules the plugin uses are bundled into `dist/index.js`.
  - OpenCode's `@opencode/plugin` 2.6.7 host API, pinned exactly in `devDependencies`; the plugin supports exact host
    release 2.6.7, and its `tested` list is empty pending stock binary qualification.
  - the Models gateway at `POST /v1/chat/completions` (schema-constrained extraction) and `POST /v1/systemone`
    (bounded decisions), at wire revisions `models-chat-extraction-2026-12-18.1` and
    `models-systemone-2026-12-18.1`. Any bare HTTPS gateway origin configured in plugin options is accepted, and exact
    loopback hosts are accepted over HTTP or HTTPS for local self-hosting and synthetic tests. The wire revision is
    recorded in every evaluation report, and a route runs only while its canary matches.

- **Run by:** the OpenCode hosts that install it. For the hosted product, `deploy` pins a release in its environment
  and the OpenCode host installs it; `deploy` does not run the plugin itself. A person installs the release in their own
  OpenCode with `opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.15`.

## The line in code

From `plugin-contract` it takes the manifest shape, the accounts module, the access rules, the error table and the
one `register` call, all bundled at build time. From OpenCode it takes only the public `@opencode/plugin` 2.6.7 API.
It imports no host or app internals and has no runtime dependency.

## The preview and the commit

Each send is one action with two methods: a preview that writes nothing, and a commit that takes only the planId the
preview answered.

- `plan_extract` answers what `commit_extract` would do, and `plan_decide` what `commit_decide` would. A preview runs the
  same local planner `plan` runs, so the quote, the coverage and the blockers a person confirms are the ones execution
  will meet. Its `changes` state explicitly that the commit transfers the selected source content off this machine to
  the named provider, model and API route, as the named account, and charges that account.
- A preview decides nothing about a person's consent. Both commits are class `send` with no narrowing effect: under
  `access: "all"` they run by default, `ask-changes` asks before them, and `read-only` denies them. The register asserts
  `inference.commit_extract` or `inference.commit_decide` on the commit, so the `access` level, a session's rules, user
  OpenCode rules and a host-signed action grant all apply to the call that spends. A refusal or denial is final for
  that run, and there is no silent fallback to another route or account. The plan digest binds the configured gateway
  origin, so a changed destination is refused before any provider call.
- A commit answers `{ output, trust: "untrusted" }`, where `output` is the same result its send produced before. Only the
  account the preview was made for may commit its plan, because the register resolves a commit's account from its plan.
