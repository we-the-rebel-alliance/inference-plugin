// The neutral presentation sidecar and its synthetic screen fixtures: host-owned sign-in, provider copy, empty
// requested and verified scopes, alias changes and a wrong-account callback. No real provider, host or credential is
// used, and the production sidecar carries no host brand.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { connectionPage, connectionView, parsePresentation, type ConnectionInput } from "@we-the-rebel-alliance/plugin-contract/presentation"
import { manifestOf } from "../support/manifest.js"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const rawPresentation = JSON.parse(readFileSync(join(ROOT, "presentation.v1.json"), "utf8")) as unknown
const presentation = parsePresentation(rawPresentation, manifestOf())
const providerIcon = `data:image/png;base64,${readFileSync(join(ROOT, "assets/icon-128.png")).toString("base64")}`
const fixture = (name: string) => JSON.parse(readFileSync(join(ROOT, "fixtures/screens", `${name}.json`), "utf8")) as {
  name: string
  input: Omit<ConnectionInput, "presentation" | "providerIcon">
  expect: { stage: string; provider?: string; title?: string; body?: string; bodyContains?: string; accountLabel?: string; account?: string; access: { scope: string; description: string }[]; contains?: string[]; excludes?: string[] }
}

function render(loaded: ReturnType<typeof fixture>) {
  const input: ConnectionInput = { presentation, providerIcon, ...loaded.input }
  return { view: connectionView(input), page: connectionPage(input) }
}

describe("the neutral presentation sidecar", () => {
  test("matches the manifest, stays neutral, and declares the key sign-in with no OAuth scopes", () => {
    expect(presentation.schemaVersion).toBe(1)
    expect(presentation.provider).toEqual({ id: "inference", label: "Inference" })
    expect(presentation.connection).toBeDefined()
    expect(presentation.connection?.accountLabel).toBe("Inference account")
    expect(presentation.connection?.instructions).toContain("off this machine")
    expect(presentation.connection?.instructions).toContain("charges the account")
    expect(presentation.connection?.instructions.length).toBeLessThanOrEqual(500)
    expect(presentation.connection?.scopeDescriptions).toEqual({})
    expect(presentation.connection?.setup).toBeUndefined()
    for (const artwork of presentation.artwork) expect(artwork.purpose).toBe("plugin")
    expect(presentation.artwork.map((entry) => entry.iconIndex).sort()).toEqual([0, 1, 2])
    const text = JSON.stringify(rawPresentation)
    for (const otherBrand of ["Harbour", "Orchard"]) expect(text).not.toContain(otherBrand)
  })

  for (const name of ["neutral", "brand-harbour", "brand-orchard"] as const) {
    test(`${name}: renders the provider copy, account and empty scope list with the expected brand`, () => {
      const loaded = fixture(name)
      const { view, page } = render(loaded)
      expect(view.stage).toBe("review" as typeof view.stage)
      expect(view.provider).toBe(loaded.expect.provider!)
      expect(view.title).toBe(loaded.expect.title!)
      expect(view.accountLabel).toBe(loaded.expect.accountLabel!)
      expect(view.account).toBe(loaded.expect.account!)
      expect(view.access).toEqual([])
      for (const text of loaded.expect.contains ?? []) expect(page).toContain(text)
      for (const text of loaded.expect.excludes ?? []) expect(page).not.toContain(text)
      if (loaded.expect.bodyContains !== undefined) expect(view.body).toContain(loaded.expect.bodyContains)
    })
  }

  test("verified access replaces requested access only with matching evidence; empty scopes stay empty", () => {
    const target = { host: "host-synthetic", subject: "subject-work", workspace: "workspace-synthetic", provider: "inference", alias: "work", attempt: "attempt-1" }
    const input: ConnectionInput = { presentation, providerIcon, stage: "connected", account: "work", target, observation: { target, state: "ready", grantedScopes: [] } }
    const view = connectionView(input)
    expect(view.stage).toBe("connected")
    expect(view.title).toBe("Connected")
    expect(view.access).toEqual([])
    expect(view.account).toBe("work")
    expect(connectionPage(input)).not.toContain("Requested access")
    // A callback with no fresh matching evidence stays unconfirmed rather than showing connected.
    const pending = connectionView({ ...input, observation: undefined })
    expect(pending.stage).toBe("verifying")
    expect(pending.access).toEqual([])
  })

  test("wrong-account.json: a different alias or subject fails closed and never shows connected or another account", () => {
    const loaded = fixture("wrong-account")
    const { view, page } = render(loaded)
    expect(view.stage).toBe("failed")
    expect(view.title).toBe(loaded.expect.title!)
    expect(view.body).toBe(loaded.expect.body!)
    expect(view.access).toEqual([])
    expect(view.account).toBeUndefined()
    for (const text of loaded.expect.excludes ?? []) expect(page).not.toContain(text)
  })

  test("an alias change is a wrong account even with the same provider and attempt", () => {
    const loaded = fixture("wrong-account")
    const target = loaded.input.target!
    const observation = { target: { ...target, alias: "personal" }, state: "ready" as const, grantedScopes: [] }
    const view = connectionView({ presentation, providerIcon, ...loaded.input, observation })
    expect(view.stage).toBe("failed")
    expect(view.account).toBeUndefined()
  })
})
