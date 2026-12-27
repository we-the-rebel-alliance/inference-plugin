/** Check the package as a host sees it, without executing the plugin or contacting a provider. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { indexPresentation } from "@we-the-rebel-alliance/plugin-contract/kit"
import { connectionPage, connectionView } from "@we-the-rebel-alliance/plugin-contract/presentation"

const out = mkdtempSync(join(realpathSync(tmpdir()), "plugin-presentation-"))
try {
  const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", out], { encoding: "utf8" })
  const [{ filename }] = JSON.parse(packed)
  execFileSync("tar", ["-xzf", join(out, filename), "-C", out])
  const dir = join(out, "package")
  const { name, presentation, artwork } = indexPresentation(dir)
  const resolve = createRequire(join(dir, "package.json")).resolve
  for (const file of ["package.json", "presentation.v1.json"]) {
    assert.equal(resolve(name + "/" + file), join(dir, file))
  }
  for (const file of ["icon.svg", "icon-128.png", "icon-256.png"]) {
    const path = resolve(name + "/" + file)
    assert.equal(path, join(dir, "assets", file))
    assert.ok(artwork.some(icon => join(dir, icon.src) === path))
  }
  const bytes = readFileSync(resolve(name + "/icon-128.png"))
  const providerIcon = "data:image/png;base64," + bytes.toString("base64")
  const stage = presentation.connection ? "review" : "ready"
  const input = { presentation, providerIcon, stage }
  const plain = connectionPage(input)
  const harbour = connectionPage({ ...input, brand: { name: "Harbour", accent: "#3454bc" } })
  const orchard = connectionPage({ ...input, brand: { name: "Orchard", accent: "#2f7d4a" }, theme: "dark" })
  assert.ok(plain.includes(providerIcon) && harbour.includes(providerIcon) && orchard.includes(providerIcon))
  assert.ok(!plain.includes("Harbour") && !plain.includes("Orchard"))
  assert.ok(harbour.includes("Harbour") && !harbour.includes("Orchard"))
  assert.ok(orchard.includes("Orchard") && !orchard.includes("Harbour"))
  assert.equal(connectionView(input).stage, stage)
  if (presentation.connection) {
    assert.equal(connectionView({ ...input, stage: "connected" }).stage, "verifying")
    const target = { host: "host-synthetic", subject: "subject-work", workspace: "workspace-synthetic", provider: "inference", alias: "work", attempt: "attempt-1" }
    const wrong = connectionView({
      ...input,
      stage: "connected",
      target,
      observation: { target: { ...target, alias: "personal", subject: "subject-personal" }, state: "ready", grantedScopes: [] },
    })
    assert.equal(wrong.stage, "failed")
    assert.equal(wrong.account, undefined)
  } else {
    assert.throws(() => connectionView({ ...input, stage: "review" }))
  }
} finally {
  rmSync(out, { recursive: true, force: true })
}
