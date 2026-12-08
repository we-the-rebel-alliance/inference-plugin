// The dependency tree the lockfile resolves and the advisory it must be past: cross-spawn, which @opencode/util pins to
// 7.0.6 and which the dev toolchain also reaches through @modelcontextprotocol/client and foreground-child.
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), "utf8")

/** GHSA-ghv9-86vm-4v8m (CVE-2026-137199) covers cross-spawn from 7.0.0 up to 7.1.0; the task raises the lockfile to 7.1.2 or later, so 7.1.2 is the floor here. */
const PATCHED: readonly number[] = [7, 1, 2]

/** A release from the registry, compared with the patched floor: below 0 is older, 0 is the floor, above 0 is newer. */
function compareRelease(version: string, floor: readonly number[]): number {
  const release = version.split("-")[0] ?? ""
  const parts = release.split(".").map((part) => Number(part))
  if (parts.length !== floor.length || parts.some((part) => !Number.isInteger(part))) return -1
  for (const [at, want] of floor.entries()) {
    const have = parts[at] ?? 0
    if (have !== want) return have - want
  }
  // A pre-release sorts below the release it leads to.
  return version.includes("-") ? -1 : 0
}

const CONTRACT = "@we-the-rebel-alliance/plugin-contract"

/** The tag in `package.json` and the 40-hex commit the lockfile resolves it to, read from the tree itself. */
function contractPin(): { spec: string; tag: string; commit: string } {
  const pkg = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> }
  const lock = JSON.parse(read("package-lock.json")) as {
    packages: Record<string, { version?: string; resolved?: string }>
  }
  const spec = pkg.devDependencies[CONTRACT] ?? ""
  const tag = spec.slice(spec.indexOf("#") + 1)
  const resolved = lock.packages[`node_modules/${CONTRACT}`]?.resolved ?? ""
  return { spec, tag, commit: resolved.split("#")[1] ?? "" }
}

describe("the contract pin", () => {
  test("package.json names a release tag, and the lockfile resolves it over git+https at one commit", () => {
    const { spec, tag, commit } = contractPin()
    expect(spec).toMatch(/^github:we-the-rebel-alliance\/plugin-contract#v\d+\.\d+\.\d+$/)
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { version?: string; resolved?: string; devDependencies?: Record<string, string> }>
    }
    expect(lock.packages[""]?.devDependencies?.[CONTRACT]).toBe(spec)
    expect(lock.packages[`node_modules/${CONTRACT}`]?.version).toBe(tag.replace(/^v/, ""))
    expect(lock.packages[`node_modules/${CONTRACT}`]?.resolved).toBe(
      `git+https://github.com/we-the-rebel-alliance/plugin-contract.git#${commit}`,
    )
    expect(read("package-lock.json")).not.toContain("git+ssh://git@github.com/we-the-rebel-alliance/plugin-contract")
  })

  test("the README, the contract page, the testing page and the changelog name the same tag and commit", () => {
    const { tag, commit } = contractPin()
    expect(read("README.md")).toContain(`plugin-contract ${tag} at commit \`${commit}\``)
    const contract = read("docs/reference/contract.md")
    expect(contract).toContain(tag)
    expect(contract).toContain(commit)
    const testing = read("docs/development/testing.md")
    expect(testing).toContain(`plugin-contract#${tag}\``)
    expect(testing).toContain(commit)
    const changelog = read("CHANGELOG.md")
    expect(changelog).toContain(`plugin-contract\` ${tag}, commit \`${commit}\``)
  })
})

describe("the lockfile", () => {
  test("resolves no cross-spawn below 7.1.2, so an install is past GHSA-ghv9-86vm-4v8m", () => {
    const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { version?: string }> }
    const entries = Object.entries(lock.packages).filter(([path]) => /(?:^|\/)node_modules\/cross-spawn$/.test(path))
    // Three packages pull it in today; an empty list would mean this test read nothing at all.
    expect(entries.length).toBeGreaterThan(0)
    expect(entries.filter(([, entry]) => compareRelease(entry.version ?? "", PATCHED) < 0).map(([path, entry]) => `${path}: ${entry.version}`)).toEqual([])
  })

  test("pins an exact patched release in the manifest, whatever a dependency asks for", () => {
    const pkg = JSON.parse(read("package.json")) as { overrides?: Record<string, string> }
    // One override, for the advisory: no dependency range of ours is changed by it.
    expect(Object.keys(pkg.overrides ?? {})).toEqual(["cross-spawn"])
    expect(compareRelease(pkg.overrides?.["cross-spawn"] ?? "", PATCHED)).toBeGreaterThanOrEqual(0)
  })
})

/** Every source the dev toolchain runs, as a path from the repository root: the build scripts, src/ and test/. */
function sources(at: string): string[] {
  return readdirSync(join(ROOT, at), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(`${at}/${entry.name}`) : /\.(?:ts|tsx|mjs|json)$/.test(entry.name) ? [`${at}/${entry.name}`] : [],
  )
}

/**
 * A package used through its tool rather than an import: the linter is run from `package.json` scripts, and TypeScript
 * reads its Bun types from `tsconfig.json`, so neither name appears in a source file.
 */
const THROUGH_A_TOOL = new Set(["@biomejs/biome", "@types/bun"])

describe("the dev toolchain", () => {
  test("names only a package the tree reaches, so no declared dependency is dead weight", () => {
    // Every devDependency is named by an import in the build, a test or a script, or by one of the two packages a config
    // file reaches through its tool. One that is not is a package the plugin no longer uses, and the sweep deletes it.
    // A name counts only as a module specifier, so a word in prose that happens to match is no use. `package.json` is
    // not read: it names the dependency it declares. The lockfile is excluded because it names every transitive
    // package, not what this repository asks for.
    const pkg = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> }
    const texts = ["scripts", "src", "test"].flatMap(sources).map(read).join("\n")
    const imported = (name: string) => new RegExp(`["']${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/[^"']*)?["']`).test(texts)
    const unused = Object.keys(pkg.devDependencies).filter((name) => !THROUGH_A_TOOL.has(name) && !imported(name))
    expect(unused).toEqual([])
  })
})
