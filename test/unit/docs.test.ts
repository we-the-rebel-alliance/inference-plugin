// The package and the docs that a reader installs from: the manifest is the one the kit reads, the README and the site
// carry the repository style, nothing legacy is left, the fixed-context text stays within budget, every install line
// names a release tag, and every workflow calls the organisation's reusable workflows at the reviewed commit.
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkManifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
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

/** The vendored and built-site trees a brand scan skips: they are not the plugin's own text. `dist/` is scanned because it ships. */
const SKIPPED_TREES = new Set([".git", "node_modules", "site", "release", ".venv", "coverage"])
const TEXT_FILE = /\.(?:md|ts|tsx|mjs|js|json|ya?ml|css|txt|toml|html|sh)$/

/** Every text file under a folder, as a path from the repository root, without the lockfile or a generated tree. */
function textFiles(at: string): string[] {
  return readdirSync(join(ROOT, at), { withFileTypes: true }).flatMap((entry) => {
    const path = at === "." ? entry.name : `${at}/${entry.name}`
    if (entry.isDirectory()) return SKIPPED_TREES.has(entry.name) ? [] : textFiles(path)
    return TEXT_FILE.test(entry.name) && entry.name !== "package-lock.json" ? [path] : []
  })
}

/** The SHA-256 of a committed file, as the attribution tables print it. */
const sha256 = (path: string) => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex")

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

function contract(text: string): { label: string; text: string }[] {
  const section = /^#{1,6}\s+Contract\s*$([\s\S]*?)(?=^#{1,6}\s|(?![\s\S]))/m.exec(text)
  if (section === null) return []
  return CONTRACT.map((label) => {
    const line = new RegExp(`^\\s*[-*]\\s+\\*\\*${label}:\\*\\*(.*)$`, "m").exec(section[1] ?? "")
    return { label, text: line?.[1]?.trim() ?? "" }
  })
}
const METADATA = ["README.md", "mkdocs.yml", "AGENTS.md", "CONTRIBUTING.md", "package.json"]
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
  test("carries a valid v2 capabilities manifest, version 0.0.15, the standard name and exports, and no runtime dependency", () => {
    const { version, capabilities } = packageOf()
    expect(version).toBe("0.0.15")
    expect(capabilities.version).toBe(2)
    expect(checkManifest(capabilities)).toEqual({ ok: true, value: capabilities })
    const pkg = JSON.parse(read("package.json")) as Record<string, unknown> & {
      exports: Record<string, string>
      files: string[]
      devDependencies: Record<string, string>
      scripts: Record<string, string>
    }
    expect(pkg["name"]).toBe("@we-the-rebel-alliance/inference-plugin")
    expect(pkg["repository"]).toBe("github:we-the-rebel-alliance/inference-plugin")
    expect(pkg["exports"]).toEqual({
      "./server": "./dist/index.js",
      "./tui": "./dist/tui.js",
      "./package.json": "./package.json",
      "./presentation.v1.json": "./presentation.v1.json",
      "./icon.svg": "./assets/icon.svg",
      "./icon-128.png": "./assets/icon-128.png",
      "./icon-256.png": "./assets/icon-256.png",
    })
    expect(pkg["files"]).toEqual(["dist", "skills", "assets", "presentation.v1.json", "README.md", "LICENSE", "NOTICE"])
    // Nothing is published to npm: the package is private, carries no publish config, and no workflow publishes it.
    expect(pkg["private"]).toBe(true)
    expect(pkg["publishConfig"]).toBeUndefined()
    expect(existsSync(join(ROOT, ".npmrc"))).toBe(false)
    for (const name of readdirSync(join(ROOT, ".github/workflows")).filter((file) => file.endsWith(".yml"))) {
      expect(read(`.github/workflows/${name}`)).not.toMatch(/npm publish|NPM_TOKEN|registry\.npmjs\.org/)
    }
    // The one `overrides` entry is the dev-only cross-spawn pin that keeps the lockfile past GHSA-ghv9-86vm-4v8m,
    // checked in dependencies.test.ts; nothing here is a runtime dependency.
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "sources", "opencode"]) expect(pkg[field]).toBeUndefined()
    expect(Object.keys(pkg.devDependencies).sort()).toContain("@we-the-rebel-alliance/plugin-contract")
    expect(pkg.devDependencies["@we-the-rebel-alliance/plugin-contract"]).toMatch(/^git\+https:\/\/github\.com\/we-the-rebel-alliance\/plugin-contract\.git#(?:v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|[0-9a-f]{40})$/)
  })

  test("keeps the fixed context inside budget: the namespace line, every skill description, and no pinned method", () => {
    const { capabilities } = packageOf()
    expect(capabilities.plugin.summary.length).toBeLessThanOrEqual(400)
    expect(capabilities.plugin.summary.includes("\n")).toBe(false)
    for (const skill of skillsOf(ROOT)) expect({ file: skill.file, length: skill.description?.length }).toEqual({ file: skill.file, length: expect.any(Number) })
    for (const skill of skillsOf(ROOT)) expect(skill.description!.length).toBeLessThanOrEqual(300)
    for (const [name, method] of Object.entries(capabilities.methods)) {
      const description = method.description ?? ""
      expect({ name, singleLine: !description.includes("\n"), withinBudget: description.length <= 300 }).toEqual({ name, singleLine: true, withinBudget: true })
    }
    for (const action of capabilities.actions) {
      expect({ action: action.id, singleLine: !String(action.description).includes("\n"), withinBudget: String(action.description).length <= 300 }).toEqual({
        action: action.id,
        singleLine: true,
        withinBudget: true,
      })
    }
    expect(Object.values(capabilities.methods).filter((method) => method.pinned === true)).toEqual([])
    // Allow-by-default permissions under access: all; no method carries a narrowing effect override.
    expect(Object.entries(capabilities.methods).filter(([, method]) => method.effect !== undefined).map(([name, method]) => [name, method.effect])).toEqual([])
    expect(capabilities.egress).toBeUndefined()
  })

  test("every declared method is a contract method and status is present; no pass-through MCP server exists", () => {
    const { capabilities } = packageOf()
    expect(Object.keys(capabilities.methods).sort()).toEqual([
      "accounts_list",
      "capabilities",
      "commit_decide",
      "commit_extract",
      "plan",
      "plan_decide",
      "plan_extract",
      "probe",
      "status",
    ])
    const shape = (name: string) => {
      const { description, input, ...rest } = capabilities.methods[name]!
      expect(typeof description).toBe("string")
      expect(description!.length).toBeGreaterThan(0)
      expect(input).toBeDefined()
      return rest
    }
    expect(shape("status")).toEqual({ class: "read", accounts: "none" })
    expect(shape("accounts_list")).toEqual({ class: "read", accounts: "none" })
    expect(shape("probe")).toEqual({ class: "read", accounts: "optional" })
    // Each send is owned by an action: a preview that writes nothing, and a commit that takes only the planId.
    expect(shape("plan_extract")).toEqual({ class: "read", accounts: "optional", plans: true })
    expect(shape("commit_extract")).toEqual({ class: "send", accounts: "none", commits: "plan_extract", operations: ["models.chat"] })
    expect(shape("plan_decide")).toEqual({ class: "read", accounts: "optional", plans: true })
    expect(shape("commit_decide")).toEqual({ class: "send", accounts: "none", commits: "plan_decide", operations: ["models.systemone"] })
    expect(capabilities.sources).toEqual([])
    expect(capabilities.events).toEqual({ account: {} })
    expect(Object.keys(capabilities.methods).filter((method) => method.startsWith("mcp:"))).toEqual([])
  })

  test("every method that writes or spends is owned by an action, and every rendered action input and output property is titled", () => {
    const { capabilities } = packageOf()
    // Nothing outside `read` is left without an action: a send that spends is previewed and committed like any write.
    const owned = Object.entries(capabilities.methods).filter(([, method]) => method.class !== "read")
    const commits = new Set(capabilities.actions.map((action) => action.commit))
    expect(owned.filter(([name]) => !commits.has(name)).map(([name]) => name)).toEqual([])
    // Each action's own two methods: a preview is a read that plans, a commit names that plan.
    for (const action of capabilities.actions) {
      expect({ action: action.id, preview: capabilities.methods[action.preview]?.class, plans: capabilities.methods[action.preview]?.plans }).toEqual({ action: action.id, preview: "read", plans: true })
      expect({ action: action.id, commit: capabilities.methods[action.commit]?.class, commits: capabilities.methods[action.commit]?.commits }).toEqual({ action: action.id, commit: "send", commits: action.preview })
      expect(action.effects).toEqual(["spend"])
      expect(action.reversible).toBe(false)
      expect(action.title.length).toBeGreaterThan(0)
      expect(action.description).toContain("off this machine")
      expect(action.description).toContain("charged")
    }
    /** Every object property a form can render, at any depth, has a title. */
    const untitled = (schema: unknown, path = ""): string[] => {
      if (Array.isArray(schema)) return schema.flatMap((item, index) => untitled(item, `${path}[${index}]`))
      if (typeof schema !== "object" || schema === null) return []
      const record = schema as Record<string, unknown>
      const found: string[] = []
      if (typeof record["properties"] === "object" && record["properties"] !== null) {
        for (const [name, child] of Object.entries(record["properties"] as Record<string, unknown>)) {
          const property = child as { title?: unknown }
          if (typeof property.title !== "string" || property.title.trim() === "") found.push(`${path}.${name}`)
          found.push(...untitled(child, `${path}.${name}`))
        }
      }
      for (const key of ["anyOf", "oneOf", "allOf", "items", "additionalProperties"]) {
        if (record[key] !== undefined) found.push(...untitled(record[key], `${path}.${key}`))
      }
      return found
    }
    for (const action of capabilities.actions) {
      expect({ action: action.id, untitled: untitled(action.input) }).toEqual({ action: action.id, untitled: [] })
      expect({ action: action.id, untitled: untitled(action.output) }).toEqual({ action: action.id, untitled: [] })
    }
    const optionGaps = Object.entries((capabilities.options as { properties?: Record<string, { title?: unknown; description?: unknown }> }).properties ?? {}).flatMap(([name, property]) =>
      typeof property.title === "string" && typeof property.description === "string" ? [] : [name],
    )
    expect(optionGaps).toEqual([])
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
    // The faces' attribution pages travel with the site but sit outside the reader's nav, as in the references.
    const navPages = pages("docs").filter((page) => !page.startsWith("docs/fonts/"))
    expect([...inNav].sort()).toEqual(navPages.map((page) => page.replace(/^docs\//, "")).sort())
    const requirements = read("docs/requirements.txt")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
    expect(requirements).toEqual(["mkdocs==1.6.1", "mkdocs-material==9.7.7", "mkdocs-minify-plugin==0.8.0", "pymdown-extensions==11.0"])
  })

  test("the site sets code in OpenMono and text in Inter, self-hosted with their licences and SHA-256 pins", () => {
    const config = read("mkdocs.yml")
    expect(config).toMatch(/^\s*font:\s*false\s*$/m)
    expect(config).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/)
    const css = read("docs/stylesheets/extra.css")
    expect(css).toContain('--md-code-font: "OpenMono"')
    expect(css).toContain('--md-text-font: "Inter"')
    const faces: readonly [string, string][] = [
      ["openmono", "OpenMono-Regular.woff2"],
      ["openmono", "OpenMono-Italic.woff2"],
      ["openmono", "OpenMono-SemiBold.woff2"],
      ["openmono", "OpenMono-Bold.woff2"],
      ["inter", "InterVariable.woff2"],
      ["inter", "InterVariable-Italic.woff2"],
    ]
    for (const [face, file] of faces) {
      const path = `docs/fonts/${face}/${file}`
      const attribution = read(`docs/fonts/${face}/ATTRIBUTION.md`)
      expect(css).toContain(`url("../fonts/${face}/${file}")`)
      expect(attribution).toContain(`\`${file}\``)
      expect(attribution).toContain(sha256(path))
    }
    for (const face of ["openmono", "inter"]) expect(existsSync(join(ROOT, `docs/fonts/${face}/OFL.txt`))).toBe(true)
    expect(pages("docs").map(read).join("\n")).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/)
  })

  test("the site loads no remote script: no page or config asks a script host", () => {
    const config = read("mkdocs.yml")
    // Material's own bundle and the two self-hosted faces are the only assets, so no `extra_javascript` remains and no
    // fence is rendered by a plugin the site does not carry.
    expect(config).not.toMatch(/^extra_javascript:/m)
    expect(config).not.toMatch(/https?:\/\/(?:unpkg|cdn|cdnjs|jsdelivr)\./)
    expect(config).not.toContain("mermaid")
    expect(existsSync(join(ROOT, "docs/javascripts"))).toBe(false)
    expect(pages("docs").map(read).join("\n")).not.toMatch(/^```mermaid$/m)
  })

  test("CI calls the reusable plugin CI, and the required ci aggregates it with the Bun suites, the site, the brand guard and the repository check", () => {
    const ci = jobs(read(".github/workflows/ci.yml"))
    expect([...ci.keys()]).toEqual(["plugin", "suite", "docs", "brand", "repo-check", "ci"])
    const plugin = ci.get("plugin") ?? ""
    expect(plugin).toContain(
      "uses: we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-ci.yml@master",
    )
    expect(plugin).toContain("runner: boxd-public")
    expect(plugin).toContain("install: true")
    expect(plugin).toContain('opencode-version: "2.6.7"')
    expect(ci.get("suite") ?? "").toContain("npm run test:unit")
    const docs = ci.get("docs") ?? ""
    expect(docs).toContain(".venv/bin/mkdocs build --strict")
    expect(docs).toContain("site/fonts/openmono/")
    expect(docs).toContain('--md-code-font: "OpenMono"')
    expect(docs).toContain("fonts\\.googleapis\\.com")
    const brand = ci.get("brand") ?? ""
    expect(brand).toContain("bash ./scripts/check-brand.sh --self-test")
    expect(brand).toContain("bash ./scripts/check-brand.sh")
    const repository = ci.get("repo-check") ?? ""
    expect(repository).toContain(
      "uses: we-the-rebel-alliance/.github/.github/workflows/reusable-repository-check-v2.yml@1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1",
    )
    expect(repository).toContain("runner: boxd-public")
    expect(repository).toContain("kind: plugin")
    expect(repository).toContain("scripts_ref: 1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1")
    expect(repository).toContain("check_site_assets: true")
    expect(repository).toContain("check_llms: true")
    // A skipped required check counts as passed, so the gate runs whatever the jobs did and refuses anything but
    // success.
    const gate = ci.get("ci") ?? ""
    expect(gate).toMatch(/needs:\s*\[plugin, suite, docs, brand, repo-check\]\s*$/m)
    expect(gate).toMatch(/if:\s*always\(\)\s*$/m)
    expect(gate).toContain("for result in $RESULTS")
    expect(gate).toContain("exit 1")
    const workflow = read(".github/workflows/ci.yml")
    expect(workflow).toContain("merge_group:")
    expect(workflow).toMatch(/group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}/)
    expect(workflow).toMatch(/cancel-in-progress: \$\{\{ github\.ref != 'refs\/heads\/master' \}\}/)
  })

  test("the docs workflow publishes to Pages itself and the release calls the reusable workflow, both pinned", () => {
    const docs = read(".github/workflows/docs.yml")
    const docsJobs = jobs(docs)
    const build = docsJobs.get("build") ?? ""
    const deploy = docsJobs.get("deploy") ?? ""
    expect(docs).toContain("actions/configure-pages@45bfe0192ca1faeb007ade9deae92b16b8254a0d")
    expect(docs).toContain("actions/upload-pages-artifact@fc324d3547104276b827a68afc52ff2a11cc49c9")
    expect(docs).toContain("actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346")
    expect(docs).toContain("mkdocs build --strict")
    // configure-pages reads the repository's Pages configuration, so the build needs pages access of its own even
    // though the workflow-level token is contents only.
    expect(build).toMatch(/permissions:\s*\n\s+contents: read\s*\n\s+pages: (?:write|read)/)
    expect(deploy).toMatch(/permissions:\s*\n\s+pages: write\s*\n\s+id-token: write/)
    expect(docs).toMatch(/if:\s*github\.event_name == 'push' && github\.ref == 'refs\/heads\/master'/)
    expect(docs).toMatch(/branches:\s*\n\s+- master/)
    const release = jobs(read(".github/workflows/release.yml")).get("release") ?? ""
    expect(release).toContain(
      "uses: we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml@676c58ee37ae4d3661ffca68150f37bfe84adabc",
    )
    expect(release).toMatch(/permissions:\s*\n\s*contents: write/)
    expect(release).toContain("runner: boxd-public")
    // The reusable workflow publishes the committed dist/ and writes bare-filename SHA256SUMS; this repository neither
    // rebuilds dist/ nor writes the sums at release time.
    expect(release).not.toContain("npm run bundle")
    expect(release).not.toContain("sha256sum")
  })

  test("the release workflow verifies the published files against SHA256SUMS, as a person does", () => {
    const workflow = read(".github/workflows/release.yml")
    const verify = jobs(workflow).get("verify") ?? ""
    // The reusable workflow is a called job: `verify` waits for it, then fetches the published files back and checks
    // them in the download folder.
    expect(verify).toMatch(/needs:\s*release\s*$/m)
    expect(verify).toContain('gh release download "$TAG" --repo "$REPO" --dir "$folder"')
    expect(verify).toContain("sha256sum -c SHA256SUMS")
    expect(verify).toContain("runs-on: boxd-public")
  })

  test("every call of a reusable workflow is pinned by commit, except plugin CI at master per decision 0058", () => {
    const calls = readdirSync(join(ROOT, ".github/workflows"))
      .filter((name) => name.endsWith(".yml"))
      .flatMap((name) =>
        [...read(`.github/workflows/${name}`).matchAll(/uses:\s*(we-the-rebel-alliance\/\.github\/[^@\s]+)@(\S+)/g)].map((match) => ({
          name,
          target: match[1] ?? "",
          pin: match[2] ?? "",
        })),
      )
    expect(calls.map((call) => call.target).sort()).toEqual([
      "we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-ci.yml",
      "we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml",
      "we-the-rebel-alliance/.github/.github/workflows/reusable-repository-check-v2.yml",
    ])
    // Decision 0058 names plugin CI at `master`; the release workflow and repository check v2 stay on reviewed commits.
    const AT_MASTER = new Set([
      "we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-ci.yml",
    ])
    for (const call of calls) {
      const expected = AT_MASTER.has(call.target) ? "master" : /^[0-9a-f]{40}$/
      const accepted = typeof expected === "string" ? call.pin === expected : expected.test(call.pin)
      expect({ name: call.name, target: call.target, pin: call.pin, accepted }).toEqual({ name: call.name, target: call.target, pin: call.pin, accepted: true })
    }
    expect(calls.find((call) => call.target.endsWith("reusable-repository-check-v2.yml"))?.pin).toBe("1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1")
    for (const label of ["boxd", "boxd-public", "boxd-windows", "boxd-deploy"]) expect(read(".github/actionlint.yaml")).toContain(label)
  })

  test("no legacy word appears in the README, the docs, the site or the metadata files", () => {
    const found = METADATA.concat(pages("docs")).flatMap((file) => {
      const text = prose(read(file))
      return LEGACY.filter(([pattern]) => pattern.test(text)).map(([, what]) => `${file}: ${what}`)
    })
    expect(found).toEqual([])
  })

  test("no product brand word appears anywhere in the plugin's own committed text or paths", () => {
    // Built from parts, so this file does not itself carry a word the scan refuses. The first two names are
    // unanchored, so a concatenated or underscored name fails; the third is bounded, so an ordinary word such as
    // prune passes.
    const parts = [["jel", "ly"].join(""), ["to", "qan"].join(""), ["ru", "ne"].join("")]
    const brand = new RegExp(`${parts[0]}|${parts[1]}|(?:^|[^a-z0-9])${parts[2]}s?(?:[^a-z0-9]|$)`, "i")
    expect(brand.test(`docs/${parts[1]}_notes.md`)).toBe(true)
    expect(brand.test(`${parts[0]}Host`)).toBe(true)
    expect(brand.test("prune")).toBe(false)
    // The built bundle ships to people, so it carries no product brand either.
    for (const file of ["dist/index.js", "dist/tui.js"]) {
      expect({ file, path: brand.test(file) }).toEqual({ file, path: false })
      expect({ file, lines: read(file).split("\n").flatMap((line, index) => (brand.test(line) ? [`${file}:${index + 1}`] : [])) }).toEqual({ file, lines: [] })
    }
    const found = textFiles(".").flatMap((file) => {
      const lines = read(file).split("\n").flatMap((line, index) => (brand.test(line) ? [`${file}:${index + 1}`] : []))
      return brand.test(file) ? [file, ...lines] : lines
    })
    expect(found).toEqual([])
    const allow = join(ROOT, ".plugin-kit/forbidden-allow")
    if (existsSync(allow)) expect(readFileSync(allow, "utf8")).not.toMatch(brand)
  })

  test("the brand guard's --help prints only its header comment", () => {
    const help = execFileSync("bash", [join(ROOT, "scripts/check-brand.sh"), "--help"], { encoding: "utf8" }).trimEnd()
    const header: string[] = []
    for (const line of read("scripts/check-brand.sh").split("\n").slice(1)) {
      if (!line.startsWith("#")) break
      header.push(line.replace(/^# ?/, ""))
    }
    expect(help).toBe(header.join("\n").trimEnd())
    expect(help).not.toContain("set -Eeuo pipefail")
    expect(help).not.toContain("repo_root=")
  })

  test("no em or en dash appears in hand-written prose or the generated tables", () => {
    const found = ["README.md", "CHANGELOG.md", ...pages("docs"), ...skillsOf(ROOT).map((skill) => skill.file)].flatMap((file) => (/[—–]/.test(prose(read(file))) ? [file] : []))
    expect(found).toEqual([])
  })

  test("no contraction appears in hand-written prose, skills or the changelog", () => {
    const contraction = /\b(?:\w+(?:n't|'ll|'re|'ve|'d|'m))\b/i
    const found = ["README.md", "CHANGELOG.md", ...pages("docs"), ...skillsOf(ROOT).map((skill) => skill.file)].flatMap((file) => (contraction.test(prose(read(file))) ? [file] : []))
    expect(found).toEqual([])
  })

  test("install from the published v0.0.15 release tag", () => {
    const readme = read("README.md")
    const installation = read("docs/getting-started/installation.md")
    const { version } = packageOf()
    expect(version).toBe("0.0.15")
    for (const page of [readme, installation]) expect(page).toContain("opencode plugin add github:we-the-rebel-alliance/inference-plugin#v0.0.15")
    for (const page of ["README.md", "docs/getting-started/installation.md", "docs/reference/contract.md", "docs/development/release.md", "CHANGELOG.md"]) {
      expect(read(page)).toContain("v0.0.15")
      expect(read(page)).not.toMatch(/reserved for a separately approved release/i)
    }
    expect(`${readme}\n${installation}`).not.toMatch(/opencode plugin add github:we-the-rebel-alliance\/inference-plugin\s*$/m)
    for (const page of ["README.md", ...pages("docs")]) expect({ page, stale: /#v0\.0\.0-beta/.test(read(page)) }).toEqual({ page, stale: false })
  })

  test("every install line names the package release tag only", () => {
    const { version } = packageOf()
    const tag = `v${version}`
    const found = ["README.md", ...pages("docs")].flatMap((page) =>
      [...read(page).matchAll(/github:we-the-rebel-alliance\/inference-plugin#((?:beta-)?v\d+\.\d+\.\d+(?:-beta(?:\.\d+)?)?)/g)].map((match) => ({ page, tag: match[1] })),
    )
    expect(found.length).toBeGreaterThan(0)
    expect(found.filter((entry) => entry.tag !== tag)).toEqual([])
    expect(tag).toBe("v0.0.15")
  })

  test("CHANGELOG keeps its release line clean: the newest section is the package version and no history is claimed", () => {
    const changelog = read("CHANGELOG.md")
    const { version } = packageOf()
    const headings = changelog.match(/^## .*$/gm) ?? []
    expect(headings[0]).toBe(`## [${version}] - 2026-12-30`)
    expect(headings.at(-1)).toBe("## 0.0.0 (2026-12-06)")
    expect(changelog).not.toMatch(/Removed since v0\.0\./i)
    expect(changelog).not.toMatch(/earlier release/i)
  })
})

describe("the host range", () => {
  test("the supported host is exact 2.6.7, tested is empty pending binary proof, and every page that names it agrees", () => {
    const { capabilities } = packageOf()
    expect(capabilities.plugin.host).toEqual({ opencode: "2.6.7", tested: [] })
    // The host release appears in the prose a person reads, so it moves with the manifest and never drifts.
    const pages = ["README.md", "docs/getting-started/installation.md", "docs/reference/contract.md", "docs/reference/errors.md", "docs/architecture.md"]
    for (const page of pages) {
      expect({ page, names: read(page).includes("2.6.7") }).toEqual({ page, names: true })
      expect(read(page)).not.toMatch(/>=\d+\.\d+\.\d+ <\d+\.\d+\.\d+/)
      expect(read(page)).not.toMatch(/tested (?:on|at) \d+\.\d+\.\d+/)
    }
  })
})
