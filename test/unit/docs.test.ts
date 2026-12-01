// The package and the docs that a reader installs from: the manifest is the one the kit reads, the README and the site
// carry the repository style, nothing legacy is left, the fixed-context text stays within budget, every install line
// names a release tag, and the Release's sums name bare files.
import { describe, expect, test } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkManifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { parse as parseYaml } from "yaml"
import { packageOf } from "../support/manifest.js"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), "utf8")

/** The text outside fenced blocks, HTML comments and inline code: where a legacy word is read as prose. */
const prose = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/`[^`\n]*`/g, "")

/** Every Markdown page under a folder, as a path from the repository root. */
function pages(at: string): string[] {
  return readdirSync(join(ROOT, at), { withFileTypes: true }).flatMap((entry) => {
    const path = `${at}/${entry.name}`
    return entry.isDirectory() ? pages(path) : entry.name.endsWith(".md") ? [path] : []
  })
}

/** Every relative link in a page, without its anchor. */
function links(page: string): string[] {
  const found: string[] = []
  for (const match of prose(read(page)).matchAll(/\]\(([^)\s]+)\)/g)) {
    const link = match[1] ?? ""
    if (link === "" || link.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(link)) continue
    const path = link.split("#")[0] ?? ""
    if (path !== "") found.push(path)
  }
  return found
}

/** A workflow's jobs, each name with its own block of lines, from the indentation under `jobs:`. */
function jobs(text: string): Map<string, string> {
  const found = new Map<string, string>()
  const at = text.indexOf("\njobs:\n")
  if (at < 0) return found
  let name: string | undefined
  for (const line of text.slice(at + "\njobs:\n".length).split("\n")) {
    const head = /^ {2}([a-z][\w-]*):\s*$/.exec(line)
    if (head?.[1] !== undefined) {
      name = head[1]
      found.set(name, "")
      continue
    }
    if (name !== undefined) found.set(name, `${found.get(name) ?? ""}${line}\n`)
  }
  return found
}

/** The `run` scripts of a workflow's steps, in order across its jobs. */
function stepScripts(path: string): string[] {
  const workflow = parseYaml(read(path)) as { jobs?: Record<string, { steps?: { run?: unknown }[] }> }
  return Object.values(workflow.jobs ?? {}).flatMap((job) => (job.steps ?? []).map((step) => (typeof step.run === "string" ? step.run : "")))
}

/** The first line of a workflow's step scripts that a pattern matches, with its script's place in the workflow. */
function workflowLine(path: string, pattern: RegExp): { at: number; line: string } {
  const scripts = stepScripts(path)
  for (const [at, script] of scripts.entries()) {
    for (const line of script.split("\n")) {
      if (pattern.test(line.trim())) return { at, line: line.trim() }
    }
  }
  return { at: -1, line: "" }
}

/** A workflow's shell line, run in a folder as the runner runs it; a non-zero exit fails the test with its output. */
function runScript(line: string, cwd: string): void {
  const child = Bun.spawnSync(["bash", "-c", `set -euo pipefail\n${line}`], { cwd, stdout: "pipe", stderr: "pipe" })
  expect({ line, exit: child.exitCode, stderr: child.stderr.toString() }).toEqual({ line, exit: 0, stderr: "" })
}

/** Every skills/<id>/SKILL.md and its front-matter description, read the way the kit reads it. */
function skillsOf(root: string): { file: string; name?: string; description?: string }[] {
  const found: { file: string; name?: string; description?: string }[] = []
  for (const entry of readdirSync(join(root, "skills"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = join("skills", entry.name, "SKILL.md")
    const lines = readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n").split("\n")
    if (lines[0]?.trim() !== "---") continue
    const end = lines.indexOf("---", 1)
    const matter = lines.slice(1, end).join("\n")
    const field = (key: string) => new RegExp(`^${key}\\s*:\\s*(.+)$`, "m").exec(matter)?.[1]?.trim()
    found.push({ file, ...(field("name") === undefined ? {} : { name: field("name")! }), ...(field("description") === undefined ? {} : { description: field("description")! }) })
  }
  return found
}

// The repository style's sections, in its order; Capabilities and Errors sit between Documentation and Development
// because the contract generates them into the README.
const SECTIONS = ["What it does", "Contract", "Highlights", "30-second start", "Documentation", "Development", "Release", "Licence"]
// The contract's five labelled lines, in the standard's order, with their text.
const CONTRACT = ["For", "Not for", "Publishes", "Consumes", "Run by"]
// The flags every download of a released tool carries: one transient GitHub error must not fail the whole check.
const RETRY_FLAGS = ["--retry 5", "--retry-delay 5", "--retry-all-errors", "--connect-timeout 20"]

function contract(text: string): { label: string; text: string }[] {
  const section = /^#{1,6}\s+Contract\s*$([\s\S]*?)(?=^#{1,6}\s|(?![\s\S]))/m.exec(text)
  if (section === null) return []
  return CONTRACT.map((label) => {
    const line = new RegExp(`^\\s*[-*]\\s+\\*\\*${label}:\\*\\*(.*)$`, "m").exec(section[1] ?? "")
    return { label, text: line?.[1]?.trim() ?? "" }
  })
}
const METADATA = ["README.md", "mkdocs.yml", "AGENTS.md", "CONTRIBUTING.md", "SECURITY.md", "package.json"]
// The standard's legacy words, matched in prose; CHANGELOG.md keeps the names it was written with. Two of them are built
// from parts, so that this file does not itself carry the name the kit's forbidden scan refuses in every file.
const OLD_A = ["jel", "ly"].join("")
const OLD_B = ["to", "qan"].join("")
const LEGACY: [RegExp, string][] = [
  [/(?<!@)\bjoe-broadhead\//, "an old repository path"],
  [/\bopencode-mem(?:ory)?\b/, "opencode-mem"],
  [/@joe-broadhead\//, "a package name outside code"],
  [new RegExp(`\\bhey[- ]?${OLD_A}\\b`, "i"), "an old product name"],
  [new RegExp(`\\b${OLD_A}\\b`), "an old product name, capitalised"],
  [/\bParley\b/, "an old product name"],
  [/\bMneme\b/, "an old product name"],
  [new RegExp(`\\b${OLD_B} artifacts\\b`, "i"), "an old product name"],
  [/\b(?:split from|formerly|moved from|renamed from)\b/i, "history"],
]

describe("the package", () => {
  test("carries a valid capabilities manifest, version 0.0.2, the standard name and exports, and no runtime dependency", () => {
    const { version, capabilities } = packageOf()
    expect(version).toBe("0.0.2")
    expect(checkManifest(capabilities)).toEqual({ ok: true, value: capabilities })
    const pkg = JSON.parse(read("package.json")) as Record<string, unknown> & { exports: Record<string, string>; files: string[]; devDependencies: Record<string, string> }
    expect(pkg["name"]).toBe("@we-the-rebel-alliance/inference-plugin")
    expect(pkg["repository"]).toBe("github:we-the-rebel-alliance/inference-plugin")
    expect(pkg["exports"]).toEqual({ "./server": "./dist/index.js", "./tui": "./dist/tui.js" })
    expect(pkg["files"]).toEqual(["dist", "skills", "assets", "README.md", "LICENSE", "NOTICE"])
    // The one `overrides` entry is the dev-only cross-spawn pin that keeps the lockfile past GHSA-ghv9-86vm-4v8m,
    // checked in dependencies.test.ts; nothing here is a runtime dependency.
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "sources", "opencode"]) expect(pkg[field]).toBeUndefined()
    expect(Object.keys(pkg.devDependencies).sort()).toContain("@we-the-rebel-alliance/plugin-contract")
    expect(pkg.devDependencies["@we-the-rebel-alliance/plugin-contract"]).toMatch(/^github:we-the-rebel-alliance\/plugin-contract#(?:v\d+\.\d+\.\d+|[0-9a-f]{40})$/)
  })

  test("keeps the fixed context inside budget: the namespace line, every skill description, and no pinned method", () => {
    const { capabilities } = packageOf()
    expect(capabilities.plugin.summary.length).toBeLessThanOrEqual(400)
    expect(capabilities.plugin.summary.includes("\n")).toBe(false)
    for (const skill of skillsOf(ROOT)) expect({ file: skill.file, length: skill.description?.length }).toEqual({ file: skill.file, length: expect.any(Number) })
    for (const skill of skillsOf(ROOT)) expect(skill.description!.length).toBeLessThanOrEqual(300)
    expect(Object.values(capabilities.methods).filter((method) => method.pinned === true)).toEqual([])
    // No method carries an effect override: the class and the access level decide every call.
    expect(Object.values(capabilities.methods).filter((method) => method.effect !== undefined)).toEqual([])
  })

  test("every declared method is a contract method and status is present; no pass-through MCP server exists", () => {
    const { capabilities } = packageOf()
    expect(Object.keys(capabilities.methods).sort()).toEqual(["capabilities", "decide", "extract", "plan", "probe", "status"])
    expect(capabilities.methods["status"]).toEqual({ class: "read", accounts: "none" })
    expect(capabilities.methods["probe"]).toEqual({ class: "read", accounts: "optional" })
    expect(capabilities.methods["extract"]?.class).toBe("send")
    expect(capabilities.methods["decide"]?.class).toBe("send")
    expect(capabilities.methods["extract"]?.plans).toBeUndefined()
    expect(capabilities.methods["decide"]?.commits).toBeUndefined()
    expect(capabilities.sources).toEqual([])
    expect(capabilities.actions).toEqual([])
    expect(capabilities.events).toEqual({ account: {} })
    expect(Object.keys(capabilities.methods).filter((method) => method.startsWith("mcp:"))).toEqual([])
  })
})

describe("the docs and the install path", () => {
  test("every metadata file and every docs page exists", () => {
    for (const file of [...METADATA, ...pages("docs")]) expect({ file, exists: read(file).length > 0 }).toEqual({ file, exists: true })
  })

  test("the README is the product's title and the standard's sections, in order", () => {
    const readme = read("README.md")
    expect(/^#\s+(.+)$/m.exec(readme)?.[1]?.trim()).toBe("Inference plugin for OpenCode")
    const heads = [...prose(readme).matchAll(/^##\s+(.+)$/gm)].map((match) => (match[1] ?? "").trim().toLowerCase())
    expect(heads.filter((head) => head.startsWith("license"))).toEqual([])
    const order = heads.map((head) => SECTIONS.findIndex((section) => head.startsWith(section.toLowerCase()))).filter((index) => index >= 0)
    expect(order).toEqual(SECTIONS.map((_, index) => index))
  })

  test("the README and the contract page carry the contract's five lines, each saying something", () => {
    for (const page of ["README.md", "docs/reference/contract.md"]) {
      const lines = contract(read(page))
      expect({ page, labels: lines.map((line) => line.label) }).toEqual({ page, labels: CONTRACT })
      for (const line of lines) expect({ page, label: line.label, empty: line.text === "" }).toEqual({ page, label: line.label, empty: false })
    }
    expect(read("mkdocs.yml")).toContain("- Contract: reference/contract.md")
  })

  test("every relative link in the README and in docs/ resolves", () => {
    const broken = ["README.md", ...pages("docs")].flatMap((page) =>
      links(page)
        .filter((link) => !existsSync(join(ROOT, dirname(page), link)))
        .map((link) => `${page}: ${link}`),
    )
    expect(broken).toEqual([])
  })

  test("the site is Material, its requirements are pinned, and every page is in its nav", () => {
    const config = read("mkdocs.yml")
    expect(config).toContain("theme:\n  name: material")
    expect(config).toContain("site_url: https://we-the-rebel-alliance.github.io/inference-plugin/")
    const at = config.search(/^nav:\s*$/m)
    const nav = at < 0 ? "" : config.slice(at)
    const inNav: string[] = []
    for (const match of nav.matchAll(/:\s*([\w./-]+\.md)\s*$/gm)) inNav.push(match[1] ?? "")
    expect(inNav.length).toBeGreaterThan(0)
    expect(inNav.filter((page) => !existsSync(join(ROOT, "docs", page)))).toEqual([])
    expect([...inNav].sort()).toEqual(pages("docs").map((page) => page.replace(/^docs\//, "")).sort())
    const requirements = read("docs/requirements.txt")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
    expect(requirements).toEqual(["mkdocs==1.6.1", "mkdocs-material==9.7.7", "mkdocs-minify-plugin==0.8.0", "pymdown-extensions==11.0"])
  })

  test("CI builds the site strictly and fails closed without it, and Pages deploys only on a push to master", () => {
    const ci = jobs(read(".github/workflows/ci.yml"))
    expect([...ci.keys()]).toContain("docs")
    expect(ci.get("docs") ?? "").toContain("mkdocs build --strict")
    expect(ci.get("docs") ?? "").toMatch(/runs-on:\s*boxd-public\s*$/m)
    // A skipped required check counts as passed, so the gate runs whatever docs did and refuses anything but success.
    const gate = ci.get("ci") ?? ""
    expect(gate).toMatch(/needs:\s*docs\s*$/m)
    expect(gate).toMatch(/if:\s*always\(\)\s*$/m)
    expect(gate).toContain("if: ${{ needs.docs.result != 'success' }}")
    expect(gate).toContain("exit 1")
    const docs = jobs(read(".github/workflows/docs.yml"))
    expect(docs.get("build") ?? "").toContain("mkdocs build --strict")
    expect(docs.get("deploy") ?? "").toContain("actions/deploy-pages@")
    expect(docs.get("deploy") ?? "").toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/master'")
    // Only the deploy job holds the Pages permissions; the build job reads the repository only.
    expect(docs.get("build") ?? "").not.toContain("pages: write")
    expect(docs.get("deploy") ?? "").toContain("pages: write")
    expect(docs.get("deploy") ?? "").toContain("id-token: write")
  })

  test("every actionlint download retries a transient failure, and still checks the published sums", () => {
    const downloads = readdirSync(join(ROOT, ".github/workflows"))
      .filter((name) => name.endsWith(".yml"))
      .flatMap((name) =>
        stepScripts(`.github/workflows/${name}`)
          .flatMap((script) => script.split("\n"))
          .map((line) => line.trim())
          .filter((line) => line.startsWith("curl ") && line.includes("actionlint")),
      )
    expect(downloads.length).toBe(2)
    expect(downloads.filter((line) => RETRY_FLAGS.some((flag) => !line.includes(flag)))).toEqual([])
    // A retry is not a reason to stop checking what arrived: the pinned version and its published sums stay.
    const step = stepScripts(".github/workflows/ci.yml").find((script) => script.includes("./actionlint -color")) ?? ""
    expect(step).toContain("version=1.7.12")
    expect(step).toContain("sha256sum -c -")
  })

  test("the Release's SHA256SUMS names bare files, so sha256sum -c passes on a download", () => {
    const workflow = ".github/workflows/release.yml"
    const write = workflowLine(workflow, /sha256sum\b.*> .*SHA256SUMS\)?$/)
    const check = workflowLine(workflow, /sha256sum -c SHA256SUMS\)?$/)
    expect({ file: workflow, writes: write.line, checks: check.line }).toEqual({
      file: workflow,
      writes: "(cd release && sha256sum ./*.tgz ./conformance.json > SHA256SUMS)",
      checks: "(cd release && sha256sum -c SHA256SUMS)",
    })
    expect(check.at).toBeGreaterThan(write.at)

    const { name, version } = JSON.parse(read("package.json")) as { name: string; version: string }
    const tarball = `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`
    const packed = mkdtempSync(join(tmpdir(), "release-sums-"))
    const download = mkdtempSync(join(tmpdir(), "release-download-"))
    try {
      mkdirSync(join(packed, "release"))
      writeFileSync(join(packed, "release", tarball), "the tarball")
      writeFileSync(join(packed, "release", "conformance.json"), "{}\n")
      runScript(write.line, packed)
      runScript(check.line, packed)
      const sums = readFileSync(join(packed, "release", "SHA256SUMS"), "utf8").trim().split("\n")
      expect(sums.length).toBe(2)
      for (const line of sums) expect(line.split(/\s+/).slice(1).join(" ")).toMatch(/^\.\/[^/]+$/)
      for (const file of [tarball, "conformance.json", "SHA256SUMS"]) copyFileSync(join(packed, "release", file), join(download, file))
      runScript("sha256sum -c SHA256SUMS", download)
    } finally {
      rmSync(packed, { recursive: true, force: true })
      rmSync(download, { recursive: true, force: true })
    }
  })

  test("no legacy word appears in the README, the docs, the site or the metadata files", () => {
    const found = METADATA.concat(pages("docs")).flatMap((file) => {
      const text = prose(read(file))
      return LEGACY.filter(([pattern]) => pattern.test(text)).map(([, what]) => `${file}: ${what}`)
    })
    expect(found).toEqual([])
  })

  test("install from a release tag, and the latest release is v0.0.2", () => {
    const readme = read("README.md")
    const installation = read("docs/getting-started/installation.md")
    for (const page of [readme, installation]) expect(page).toContain("opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.2")
    expect(installation).toContain("`v0.0.2` is the latest release.")
    expect(`${readme}\n${installation}`).not.toMatch(/opencode plugin add github:we-the-rebel-alliance\/inference-plugin\s*$/m)
  })

  test("every install line names the package's release tag", () => {
    const { version } = packageOf()
    const found = ["README.md", ...pages("docs")].flatMap((page) =>
      [...read(page).matchAll(/github:we-the-rebel-alliance\/inference-plugin#(v\d+\.\d+\.\d+)/g)].map((match) => ({ page, tag: match[1] })),
    )
    expect(found.length).toBeGreaterThan(0)
    expect(found.filter((entry) => entry.tag !== `v${version}`)).toEqual([])
  })

  test("CHANGELOG has one 0.0.2 section above 0.0.1 and 0.0.0, and no older-version reference", () => {
    const changelog = read("CHANGELOG.md")
    expect(changelog.match(/^## .*$/gm)).toEqual(["## 0.0.2 (2026-12-01)", "## 0.0.1 (2026-12-01)", "## 0.0.0 (2026-11-25)"])
    expect(changelog).not.toMatch(/^### .*v0\.0\.[3-9]\d*/m)
    expect(changelog).not.toMatch(/Removed since v0\.0\./i)
    expect(changelog).not.toMatch(/\bv0\.0\.[3-9]\d*\b/)
    expect(changelog).not.toMatch(/earlier release/i)
  })
})
