// The dependency tree the lockfile resolves and the advisory it must be past: cross-spawn, which @opencode/util pins to
// 7.0.6 and which the dev toolchain also reaches through @modelcontextprotocol/client and foreground-child.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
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
