# CI

Every check runs on the organisation's own runners: the `boxd-public` scale set for this public repository. No job uses
a GitHub-hosted runner, and every action is pinned by commit.

## The required check

`ci` is the one required check. It needs the `docs` job, so a site that does not build fails `ci` as well.

| Job | Runs |
|---|---|
| `docs` | `mkdocs build --strict` with the pinned requirements in `docs/requirements.txt` |
| `ci` | actionlint, then the whole gate: lint, typecheck, bundle and the committed-dist freshness check, the unit, conformance, host and pack suites, `npx plugin-kit check` and the generated docs |

The gate is the same one a person runs locally with `npm ci --ignore-scripts && npm run check`; see
[Testing](testing.md). CI checks `master` and every pull request, and it never pushes to a branch.

## The other workflows

- `release` runs on a tag `v*`. It checks that the tag names `package.json`'s version, runs the gate, packs the tarball
  with the conformance report and `SHA256SUMS`, checks the files against the sums, and creates the GitHub Release. See
  [Release](release.md).
- `docs` runs on a push to `master`, and on a manual run. It builds the site strictly and publishes it to GitHub Pages.
  The deploy job runs only on a push to `master`, never in a pull request and never from a manual run on another
  branch.

## Pull requests

A pull request from a fork waits for approval before its jobs run. While `master` is red, only the fixes that make it
green merge.
