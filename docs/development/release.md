# Release

Releases are tags, not npm packages, and this package is private. A consumer pins the tag:

```sh
opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.2
```

`v0.0.2` is the latest release.

## Cutting a release

A release is prepared in one pull request, `chore(release): prepare vX.Y.Z`, with:

- the version in `package.json` and `package-lock.json`;
- the `CHANGELOG.md` section;
- `npx plugin-kit docs` if the manifest changed.

The owner pushes the tag after `master`'s CI passed. The release workflow then:

1. checks that the tag names the package's version;
2. runs `npm run check`;
3. rebuilds `dist/` and fails if the committed bundle differs;
4. writes the conformance report, packs the tarball, writes `SHA256SUMS` and checks the files against it;
5. creates the GitHub Release with exactly the tarball, `conformance.json` and `SHA256SUMS`.

Each sum names its file by bare name, so `sha256sum -c SHA256SUMS` passes in the folder a person downloads the Release
into.

Only the owner decides a release; an agent never pushes a tag on its own.

## The version line

While the plugin is `0.x`, a minor release may break. Only the latest release is supported, and
[SECURITY.md](https://github.com/we-the-rebel-alliance/inference-plugin/blob/master/SECURITY.md) says so.
