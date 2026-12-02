// The committed bundle, on Node alone. The organisation's reusable plugin CI runs `npm test` before it installs
// OpenCode, and it sets up no Bun: this checks that both entries the package exports are the version's committed build
// and import without the host. The Bun suites run in the `suite` job, which the required `ci` job needs.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
const pkg = JSON.parse(read("package.json"))
const lock = JSON.parse(read("package-lock.json"))

test("package.json and package-lock.json name the same version", () => {
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[""].version, pkg.version)
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
})

for (const [name, target] of Object.entries(pkg.exports)) {
  test(`the ${name} export is the committed build of ${pkg.version}`, () => {
    const source = read(target.replace(/^\.\//, ""))
    assert.ok(
      source.includes(`// ${pkg.name} ${pkg.version}. Built by scripts/build.mjs; do not edit.`),
      `${target} carries the banner for ${pkg.name} ${pkg.version}`,
    )
  })
}

test("both entries import in Node without the host", async () => {
  for (const target of Object.values(pkg.exports)) {
    const entry = await import(new URL(`../../${target.replace(/^\.\//, "")}`, import.meta.url))
    assert.ok(entry.default, `${target} exports a default`)
  }
})
