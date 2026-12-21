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
    expect(spec).toMatch(/^git\+https:\/\/github\.com\/we-the-rebel-alliance\/plugin-contract\.git#v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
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
    expect(testing).toContain(`plugin-contract.git#${tag}\``)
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
 * A module specifier in a source file: the string in `from "..."`, `import "..."`, `import("...")` or `require("...")`.
 * An ordinary quoted name is no specifier, so `Rule["effect"]` names no module and `"effect"` there is not a use of the
 * package of that name.
 */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*|\bimport\(\s*|\brequire\(\s*)["']([^"'\n]+)["']/g

/** The package a specifier names: `@scope/name/subpath` is `@scope/name`, and `name/subpath` is `name`. */
function packageOf(specifier: string): string {
  const parts = specifier.split("/")
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "")
}

/**
 * A package reached through a tool rather than a module: the linter is run from the `lint` script, and TypeScript reads
 * its Bun types from `tsconfig.json`. Both are named here, so the list is a claim a reviewer can check, not a pattern
 * that hides a dead dependency.
 */
const THROUGH_A_TOOL = new Set(["@biomejs/biome", "@types/bun"])

/**
 * A package reached through a config key rather than a module specifier: the build passes a Babel preset by name, and
 * `jsxImportSource` and the pack test name the two OpenTUI packages. Each entry says where its name is, so the check
 * cannot be widened by a false match such as `Rule["effect"]`.
 */
const THROUGH_A_KEY: Readonly<Record<string, string>> = {
  "@babel/preset-typescript": "scripts/build.mjs, in the Babel `presets` list",
  "babel-preset-solid": "scripts/build.mjs, in the Babel `presets` list",
  "@opentui/solid": 'tsconfig.json `jsxImportSource` and scripts/build.mjs `moduleName`',
  "@opentui/core": "test/pack/pack.test.ts, the host modules an installed package imports",
}

describe("the dev toolchain", () => {
  test("names only a package the tree reaches, so no declared dependency is dead weight", () => {
    // Every devDependency is named by a real module specifier in the build, a test or a script, or by one of the few a
    // config file or a tool reaches by name. One that is not is a package the plugin no longer uses, and the sweep
    // deletes it. A quoted identifier is no use: `Rule["effect"]` in test/support/operation-kit.ts does not reach the
    // `effect` package, which is why that dependency left. `package.json` is not read, since it names the dependency it
    // declares, and the lockfile is excluded because it names every transitive package, not what this repository asks
    // for.
    const pkg = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> }
    const texts = ["scripts", "src", "test"].flatMap(sources).map(read).join("\n")
    const specified = new Set([...texts.matchAll(SPECIFIER)].map((match) => packageOf(match[1] ?? "")).filter((name) => !name.startsWith("node:") && !name.startsWith(".")))
    const unused = Object.keys(pkg.devDependencies).filter((name) => !specified.has(name) && !THROUGH_A_TOOL.has(name) && THROUGH_A_KEY[name] === undefined)
    expect(unused).toEqual([])
  })

  test("every package named as reached through a config key is really named there", () => {
    // The list above is the one place a package may be excused a module specifier, so each excuse is proved: the name
    // appears in the source file it claims, and no more names are excused than the toolchain needs.
    for (const [name, where] of Object.entries(THROUGH_A_KEY)) {
      const file = /^([\w./-]+\.(?:ts|tsx|mjs|json))/.exec(where)?.[1] ?? ""
      expect({ name, file, named: read(file).includes(`"${name}"`) }).toEqual({ name, file, named: true })
    }
    expect(Object.keys(THROUGH_A_KEY).sort()).toEqual(["@babel/preset-typescript", "@opentui/core", "@opentui/solid", "babel-preset-solid"])
  })
})
