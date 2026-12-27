import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { canonicalJson } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { questionSetDigest } from "../../src/domain/acceptance.js"
import { tempRoot } from "../support/temp.js"
import { DEFAULT_PROFILES, loadConfig, OPTIONS_JSON_SCHEMA } from "../../src/domain/config.js"
import { packageOf } from "../support/manifest.js"

describe("the plugin options", () => {
  test("the manifest carries exactly the domain's options schema", () => {
    expect(packageOf().capabilities.options).toEqual(OPTIONS_JSON_SCHEMA)
  })

  test("default to finite spend caps, with every module except reading on and no secrets", () => {
    const config = loadConfig(undefined)
    expect(config).toEqual({
      access: "all",
      modules: { extractions: true, decisions: true, understanding: false },
      profiles: DEFAULT_PROFILES,
      limits: { concurrency: 2, maxFields: 32, deadlineMs: 60_000 },
      spend: { requestUsd: "0.10", sessionUsd: "1.00", rolling24hUsd: "10.00" },
      data: { requireZdr: false },
      allowUntestedHost: false,
      gatewayUrl: "http://127.0.0.1:8080",
      accountGatewayUrls: {},
      questionSets: {},
      fieldSets: {},
      acceptanceProfiles: {},
    })
    expect(JSON.stringify(config)).not.toMatch(/key|token|secret/i)
  })

  test("accept the documented shape, and profiles replace the defaults", () => {
    const config = loadConfig({
      access: "ask-changes",
      modules: { decisions: false },
      profiles: { "invoice-text": { model: "cloudflare/clairic" } },
      limits: { maxFields: 8 },
      spend: { requestUsd: "0.01" },
      data: { requireZdr: true },
    })
    expect(config.access).toBe("ask-changes")
    expect(config.modules).toEqual({ extractions: true, decisions: false, understanding: false })
    expect(config.profiles).toEqual({ "invoice-text": { model: "cloudflare/clairic" } })
    expect(config.limits).toEqual({ concurrency: 2, maxFields: 8, deadlineMs: 60_000 })
    expect(config.spend).toMatchObject({ requestUsd: "0.01", sessionUsd: "1.00", rolling24hUsd: "10.00" })
    // Any scope may be set to null, including all three for no local spend limit.
    expect(loadConfig({ spend: { sessionUsd: "1.00", rolling24hUsd: null } }).spend).toMatchObject({ requestUsd: "0.10", sessionUsd: "1.00", rolling24hUsd: null })
    expect(loadConfig({ spend: { requestUsd: null, sessionUsd: null, rolling24hUsd: null } }).spend).toEqual({ requestUsd: null, sessionUsd: null, rolling24hUsd: null })
    // Legacy compatibility flags remain accepted.
    expect(loadConfig({ spend: { requirePricedRoute: false, requireUpperBound: false } }).spend).toEqual({ requestUsd: "0.10", sessionUsd: "1.00", rolling24hUsd: "10.00" })
    expect(config.data.requireZdr).toBe(true)
    expect(loadConfig({ data: { zdrOnly: true } }).data.requireZdr).toBe(true)
    expect(loadConfig({ gatewayUrl: "https://models.example.com/" }).gatewayUrl).toBe("https://models.example.com")
    expect(loadConfig({ gatewayUrl: "https://models.mycompany.com/" }).gatewayUrl).toBe("https://models.mycompany.com")
    expect(loadConfig({ modelsUrl: "https://models.example.com" }).gatewayUrl).toBe("https://models.example.com")
    expect(loadConfig({ gatewayUrl: "http://127.0.0.1:8080" }).gatewayUrl).toBe("http://127.0.0.1:8080")
    expect(() => loadConfig({ gatewayUrl: "http://models.mycompany.com" })).toThrow(/OPTIONS_INVALID: .*https origin/)
  })

  test("are strict: an unknown key is named, at any depth", () => {
    expect(() => loadConfig({ acess: "all" })).toThrow(/OPTIONS_INVALID: .*options\.acess is not an Inference option/)
    expect(() => loadConfig({ limits: { maxFeilds: 3 } })).toThrow(/options\.limits\.maxFeilds is not an Inference option/)
    expect(() => loadConfig({ profiles: { "x": { model: "cloudflare/clairic", temperature: 0 } } })).toThrow(/options\.profiles\.x\.temperature/)
  })

  test("refuse invalid values with the option named and the next step", () => {
    for (const options of [
      { access: "everything" },
      { limits: { maxFields: 0 } },
      { limits: { maxFields: 65 } },
      { spend: { requestUsd: 0.05 } },
      { spend: { requestUsd: "-1" } },
      { profiles: { Bad_Name: { model: "cloudflare/clairic" } } },
      { profiles: { good: { model: "Bad/Model" } } },
      { routing: { mode: "auto" } },
    ])
      expect(() => loadConfig(options)).toThrow(/OPTIONS_INVALID: .* Next step: Fix the named option/)
  })

  test("refuse what is not implemented: automatic fallback and the result cache", () => {
    expect(() => loadConfig({ routing: { fallbacks: ["scaledown/extract"] } })).toThrow(/options\.routing is not an Inference option/)
    expect(() => loadConfig({ cache: { enabled: true } })).toThrow(/options\.cache is not an Inference option/)
  })

  test("never take a secret: a key-like option is refused by path, and its value is never echoed", () => {
    const value = "placeholder-value"
    for (const options of [{ apiKey: value }, { models: { api_key: value } }, { profiles: { p: { model: "a/b", token: value } } }, { authorization: value }]) {
      let message = ""
      try {
        loadConfig(options)
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toMatch(/^OPTIONS_INVALID: .*look like secrets.*Next step: .*\/connect/)
      expect(message).not.toContain(value)
    }
  })
})

describe("promoted profile files and field set files", () => {
  const KIND = { questions: { paid: { type: "noul" as const, prompt: "Paid?" } } }
  const report = () => ({
    schemaVersion: 1 as const,
    profile: "paid-auto-v1",
    model: "jev-1.14",
    questionSet: "paid-v1",
    questionSetDigest: questionSetDigest(KIND),
    adapterRevision: "models-systemone-2026-12-18.1",
    thresholds: { noul: { accept: 0.9 } },
    dataset: { revision: "r1", sha256: "a".repeat(64), tuning: 100, heldOut: 299 },
    heldOut: { answers: 299, accepted: 299, falseAccepts: 0, reviewed: 0, refused: 0 },
    createdAt: "2026-12-18T00:00:00Z",
  })
  const options = (file: string) => ({
    questionSets: { "paid-v1": KIND },
    acceptanceProfiles: {
      "paid-auto-v1": { mode: "automatic" as const, model: "jev-1.14", questionSet: "paid-v1", rules: { noul: { accept: 0.9 } }, maxFalseAcceptRate: "0.01", reportFile: file },
    },
  })
  test("a promoted digest-bound report file loads, and a changed digest or unpromoted stage is refused", () => {
    const dir = tempRoot("promoted")
    const value = report()
    const digest = `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`
    const file = join(dir, "promoted.json")
    writeFileSync(file, JSON.stringify({ stage: "promote", report: value, digest }))
    expect(loadConfig(options(file)).acceptanceProfiles["paid-auto-v1"]!.mode).toBe("automatic")
    writeFileSync(file, JSON.stringify({ stage: "promote", report: value, digest: `sha256:${"0".repeat(64)}` }))
    expect(() => loadConfig(options(file))).toThrow(/digest does not match/)
    writeFileSync(file, JSON.stringify({ stage: "shadow", report: value, digest }))
    expect(() => loadConfig(options(file))).toThrow(/not promoted/)
  })

  test("a field set may come from a versioned JSON data file and carries its canonical digest", () => {
    const dir = tempRoot("fieldset")
    const file = join(dir, "invoice-v1.json")
    writeFileSync(file, JSON.stringify({ fields: { total: { type: "number", decimals: 2 } } }))
    const config = loadConfig({ fieldSets: { "invoice-v1": file } })
    expect(Object.keys(config.fieldSets["invoice-v1"]!.fields)).toEqual(["total"])
    expect(() => loadConfig({ fieldSets: { "invoice-v1": join(dir, "missing.json") } })).toThrow(/OPTIONS_INVALID/)
  })
})
