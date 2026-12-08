// Greenfield: every export in src/ is named somewhere besides its own declaration, and every module is reachable from
// one of the two entries. A sweep that deletes dead code needs a check that notices it coming back; this is that check.
// It reads names, not types, so it catches a helper, a constant or a type that nothing else names.
import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, posix, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))

/** Every TypeScript source under a folder, as a path from its root. */
function sources(at: string): string[] {
  return readdirSync(join(ROOT, at), { withFileTypes: true }).flatMap((entry) => {
    const path = at === "." ? entry.name : `${at}/${entry.name}`
    if (entry.isDirectory()) return sources(path)
    return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : []
  })
}

/** Every name a file declares with `export`, from a function to a type. */
function exportsOf(text: string): string[] {
  const named = [...text.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z0-9_$]+)/gm)]
  const listed = [...text.matchAll(/^export\s*\{\s*([^}]+)\s*\}/gm)].flatMap((match) =>
    (match[1] ?? "")
      .split(",")
      .map((part) => part.trim().split(/\s+as\s+/).pop()?.trim() ?? "")
      .filter((name) => name !== ""),
  )
  return [...new Set([...named.map((match) => match[1] ?? ""), ...listed])].filter((name) => name !== "")
}

const SRC = sources("src")
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

/** The file a relative import names: `./x.js` from `src/a.ts` is `src/x.ts`, `src/x.tsx` or `src/x/index.ts`. */
function resolve(from: string, specifier: string): string {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier.replace(/\.js$/, "")))
  return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((candidate) => existsSync(join(ROOT, candidate))) ?? base
}

describe("src/ keeps no dead export", () => {
  test("every export is named again somewhere in the tree", () => {
    // One occurrence is its own declaration. One that is never named again in any file, tests and the canaries
    // included, is dead, whether or not a file still exports it.
    const all = [...SRC, ...sources("test"), ...sources("scripts")].map(read).join("\n")
    const dead = SRC.flatMap((file) =>
      exportsOf(read(file))
        .filter((name) => (all.match(new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`, "g")) ?? []).length < 2)
        .map((name) => `${file}: ${name}`),
    )
    expect(dead).toEqual([])
  })

  test("every module is reachable from one of the two entries", () => {
    // The package's `exports` point at src/index.ts and src/tui.tsx; a module no chain of relative imports reaches from
    // either one is dead weight, however well it compiles.
    const reached = new Set<string>()
    const walk = (file: string) => {
      if (reached.has(file)) return
      reached.add(file)
      for (const match of read(file).matchAll(/from\s+"(\.[^"]+)"/g)) walk(resolve(file, match[1] ?? ""))
    }
    for (const entry of ["src/index.ts", "src/tui.tsx", ...sources("scripts").filter((file) => /\.ts$/.test(file))]) walk(entry)
    const names = new Set([...reached].map((file) => relative("src", file).split("\\").join("/").replace(/\.tsx?$/, "")))
    const orphans = SRC.map((file) => relative("src", file).split("\\").join("/").replace(/\.tsx?$/, "")).filter((file) => !names.has(file))
    expect(orphans).toEqual([])
  })
})
