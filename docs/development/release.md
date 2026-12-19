# Release

Releases are tags, not npm packages, and this package is private. A consumer pins the tag:

```sh
opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.11
```

`v0.0.11` is the latest release.

## Cutting a release

A release is prepared in one pull request, `chore(release): prepare vX.Y.Z`, with:

- the version in `package.json` and `package-lock.json`;
- the `CHANGELOG.md` section;
- `npx plugin-kit docs` if the manifest changed.

The owner pushes the tag after `master`'s CI passed. The release workflow calls the organisation's reusable plugin
release, which:

1. checks that the tag is on the default branch and names the package's version;
2. fetches the contract over HTTPS, runs `npm ci --ignore-scripts` and writes the conformance report from the committed
   `dist/` without rebuilding it;
3. packs the tarball, writes bare-filename `SHA256SUMS` and checks the files against it;
4. creates the non-draft GitHub Release with exactly the tarball, `conformance.json` and `SHA256SUMS`.

The workflow's `verify` job then downloads the published files back and checks them a second time with
`sha256sum -c SHA256SUMS`, so the release proves what a person will get, in the folder they download it into.

Each sum names its file by bare name, so `sha256sum -c SHA256SUMS` passes in the folder a person downloads the Release
into.

Only the owner decides a release; an agent never pushes a tag on its own.

## The version line

While the plugin is `0.x`, a minor release may break. Only the latest release is supported, and
[the organisation's security policy](https://github.com/we-the-rebel-alliance/.github/blob/master/SECURITY.md) says so.
