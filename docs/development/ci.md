# CI

Every check runs on the organisation's own runners: the `boxd-public` scale set for this public repository. No job uses
a GitHub-hosted runner, and every action is pinned by commit.

## The required check

`ci` is the one required check. It needs every job above it, so a site that does not build, a failed suite or a skipped
job fails `ci` as well.

| Job | Runs |
|---|---|
| `plugin` | the organisation's reusable plugin CI: lint, typecheck, the committed bundle, `npm test` on Node, `npx plugin-kit check`, the generated docs check, `mkdocs build --strict`, actionlint and an OpenCode install smoke test |
| `suite` | the Bun suites: `test:unit` (`bun test test/unit`), `test:conformance`, `test:host` and `test:pack` |
| `docs` | builds the site strictly and proves it carries its self-hosted OpenMono and Inter faces, sets code in OpenMono, and asks no font host |
| `brand` | proves no file names another product, and that the guard fails on a planted name and passes an ordinary word that ends in the same letters |
| `ci` | the aggregate: it passes only when `plugin`, `suite`, `docs` and `brand` all succeeded |

The reusable workflow's own jobs report as `plugin / check`, `plugin / docs`, `plugin / actionlint`, `plugin / install`
and `plugin / ci`, so the calling job is not named `ci`: the branch rule needs a check named exactly `ci`, and the
aggregate above is that check.

The gate is the same one a person runs locally with `npm ci --ignore-scripts && npm run check`; see
[Testing](testing.md). CI checks `master` and every pull request, and it never pushes to a branch.

The workflow sets `NODE_EXTRA_CA_CERTS` to `/etc/ssl/certs/ca-certificates.crt`, so `actions/setup-node` and `npm ci`
in the `suite` job trust the certificate of the `boxd-public` runner's egress proxy. The called workflow sets its own.

## Bun on the runner

Every `boxd-public` runner brings Bun already, first on `JOB_PATH` at `/opt/bun/bin/bun`, at 1.4.5 or newer. The
`suite` job uses that copy, because the setup action downloads the release through GitHub Actions' Node HTTP client,
which refuses the runner's proxy certificate and stops with `self-signed certificate in certificate chain`.

The job reads `bun --version` and compares it with the pin, 1.4.5. A runner with no `bun` on `PATH`, or with one older
than the pin, gets the pin from `https://bun.sh/install` instead, and `GITHUB_PATH` carries it to the later steps. The
last line prints the version in use, so the log names the Bun that ran the suites.

## The other workflows

- `release` runs on a tag `v*` and calls the organisation's reusable plugin release. It checks that the tag is on
  `master` and names `package.json`'s version, runs `plugin-kit check` against the committed `dist/` without rebuilding
  it, packs the tarball with the conformance report and bare-filename `SHA256SUMS`, and creates the GitHub Release. Its
  `verify` job then downloads the published files back and checks them with `sha256sum -c SHA256SUMS`, exactly as a
  person does. See [Release](release.md).
- `docs` runs on a push to `master`, and on a manual run. It builds the site strictly with `mkdocs build --strict`,
  uploads it with `actions/upload-pages-artifact`, and publishes it to GitHub Pages with `actions/deploy-pages`; the
  deploy job carries `if: github.event_name == 'push' && github.ref == 'refs/heads/master'`, so it never runs in a pull
  request and never from a manual run on another branch. It sets the same `NODE_EXTRA_CA_CERTS`, so the Pages actions
  trust the runner's proxy certificate.

## Pull requests

A pull request from a fork waits for approval before its jobs run. While `master` is red, only the fixes that make it
green merge.
