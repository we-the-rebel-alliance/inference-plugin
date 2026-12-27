// The reviewed egress policy: one pinned external host, exact documented loopback over HTTP or HTTPS, no caller
// destination widening and no credentials in an origin or an error.
import { describe, expect, test } from "bun:test"
import { loadConfig } from "../../src/domain/config.js"
import { ExtractInput } from "../../src/domain/contracts.js"
import {
  EGRESS_POLICY,
  LOOPBACK_HOSTS,
  REVIEWED_EGRESS_HOSTS,
  checkedOrigin,
  gatewayOriginFor,
  isLoopbackHost,
  originProblem,
  pinnedEgressPolicy,
} from "../../src/domain/egress.js"
import { createTransport, TransportError } from "../../src/provider/http.js"
import { manifestOf } from "../support/manifest.js"

describe("the egress policy", () => {
  test("omits fixed manifest egress hosts and keeps the exact loopback set", () => {
    const manifest = manifestOf()
    expect(manifest.egress).toBeUndefined()
    expect(pinnedEgressPolicy(manifest.egress?.hosts)).toBe(EGRESS_POLICY)
    expect(EGRESS_POLICY.loopbackHosts).toEqual(LOOPBACK_HOSTS)
    expect(Object.isFrozen(EGRESS_POLICY)).toBe(true)
    expect(Object.isFrozen(REVIEWED_EGRESS_HOSTS)).toBe(true)
    expect(Object.isFrozen(LOOPBACK_HOSTS)).toBe(true)
    // A manifest that declares invalid, empty or wildcard hosts is still refused.
    for (const hosts of [[], ["*.models.example.com"], ["Models.example.com"], ["models.example.com."]]) {
      expect(() => pinnedEgressPolicy(hosts)).toThrow(/egress hosts are invalid/)
    }
    for (const host of LOOPBACK_HOSTS) expect(isLoopbackHost(host)).toBe(true)
    for (const host of ["127.0.0.2", "0.0.0.0", "localhost.evil.com", "127.0.0.1.evil.com", "[::ffff:127.0.0.1]"]) expect(isLoopbackHost(host)).toBe(false)
  })

  test("allows any bare HTTPS origin and exact loopback over HTTP or HTTPS, and refuses every other origin", () => {
    const allowed = [
      "https://models.example.com",
      "https://models.mycompany.com",
      "https://models.mycompany.com:8443",
      "https://sub.models.example.com",
      "https://127.0.0.1",
      "https://127.0.0.1:8443",
      "https://localhost",
      "https://localhost:8443",
      "https://[::1]",
      "https://[::1]:8443",
      "http://127.0.0.1:8080",
      "http://localhost:8080",
      "http://[::1]:8080",
    ]
    for (const origin of allowed) expect({ origin, problem: originProblem(origin) }).toEqual({ origin, problem: undefined })
    const refused = [
      "http://models.example.com",
      "http://models.mycompany.com",
      "https://models.example.com/v1",
      "https://models.example.com/?x=1",
      "https://models.example.com/#frag",
      "https://models.example.com:bad",
      "http://127.0.0.2:8080",
      "http://0.0.0.0:8080",
      "http://localhost.evil.com",
      "http://127.0.0.1.evil.com",
      "http://[::ffff:127.0.0.1]:8080",
      "file:///etc/passwd",
      "ftp://127.0.0.1",
      "not an origin",
    ]
    for (const origin of refused) expect({ origin, refused: originProblem(origin) !== undefined }).toEqual({ origin, refused: true })
  })

  test("refuses origins that carry credentials and never echoes them in an error", () => {
    const marker = ["info", "marker", "77"].join("-")
    for (const origin of [`https://user:${marker}@models.example.com`, `https://${marker}@127.0.0.1`, `http://user:${marker}@localhost:8080`, `https://user:${marker}@[::1]:8443`]) {
      expect(originProblem(origin)).toBe("must not include credentials")
      let message = ""
      try {
        checkedOrigin(origin)
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toMatch(/^the transport origin must not include credentials$/)
      expect(message).not.toContain(marker)
      expect(message).not.toContain("user")
    }
    // Configuration refuses a credential-bearing URL without echoing its value either.
    let configMessage = ""
    try {
      loadConfig({ gatewayUrl: `https://user:${marker}@models.example.com` })
    } catch (error) {
      configMessage = (error as Error).message
    }
    expect(configMessage).toMatch(/^OPTIONS_INVALID: .*must not include credentials/)
    expect(configMessage).not.toContain(marker)
  })
})

describe("options and callers", () => {
  test("trusted options accept any bare HTTPS origin or exact loopback, on main and per-account origins", () => {
    expect(loadConfig({ gatewayUrl: "https://models.example.com" }).gatewayUrl).toBe("https://models.example.com")
    expect(loadConfig({ gatewayUrl: "https://models.mycompany.com" }).gatewayUrl).toBe("https://models.mycompany.com")
    expect(loadConfig({ gatewayUrl: "https://127.0.0.1:8443" }).gatewayUrl).toBe("https://127.0.0.1:8443")
    expect(loadConfig({ gatewayUrl: "https://localhost:8443" }).gatewayUrl).toBe("https://localhost:8443")
    expect(loadConfig({ gatewayUrl: "https://[::1]:8443" }).gatewayUrl).toBe("https://[::1]:8443")
    expect(loadConfig({ accounts: { work: { gatewayUrl: "https://models.mycompany.com:9443" } } }).accountGatewayUrls["work"]).toBe("https://models.mycompany.com:9443")
    const withUserinfo = ["https://", "user", ":", "pass", "@", "models.example.com"].join("")
    for (const gatewayUrl of [
      "http://models.example.com",
      "http://models.mycompany.com",
      "http://127.0.0.2:8080",
      "http://localhost.evil.com",
      withUserinfo,
    ]) {
      expect(() => loadConfig({ gatewayUrl })).toThrow(/^OPTIONS_INVALID: /)
      expect(() => loadConfig({ accounts: { work: { gatewayUrl } } })).toThrow(/^OPTIONS_INVALID: /)
      expect(() => loadConfig({ modelsUrl: gatewayUrl })).toThrow(/^OPTIONS_INVALID: /)
    }
    // No option key and no method input can replace the policy or name a destination.
    expect(() => loadConfig({ egress: { hosts: ["evil.example.com"] } })).toThrow(/options\.egress is not an Inference option/)
    const base = { profile: "extract-typed", source: { kind: "text", text: "Paid." }, fields: { total: { type: "number" } } }
    expect(ExtractInput.safeParse({ ...base, gatewayUrl: "https://evil.example.com" }).success).toBe(false)
    expect(ExtractInput.safeParse({ ...base, origin: "https://evil.example.com" }).success).toBe(false)
    expect(ExtractInput.safeParse({ ...base, destination: "https://evil.example.com" }).success).toBe(false)
  })

  test("a non-loopback HTTP origin or tampered resolver is refused before any credential is resolved", async () => {
    const bad = { gatewayUrl: "http://evil.example.com", accountGatewayUrls: {} }
    expect(() => gatewayOriginFor(bad, "default")).toThrow(/^the transport origin must be an https origin/)
    let resolved = 0
    const integration = {
      connection: {
        active: async () => ({ type: "credential", id: "cred_1", label: "test", method: "key" }) as never,
        resolve: async () => {
          resolved += 1
          return { type: "key", key: "synthetic-egress-key" } as never
        },
        status: async () => undefined,
      },
    } as never
    const transport = createTransport({
      integration,
      manifest: manifestOf(),
      gatewayUrl: "https://models.example.com",
      gatewayUrlFor: (alias) => (alias === "work" ? "http://evil.example.com" : undefined),
    })
    const account = (await transport.account("work")) as Exclude<Awaited<ReturnType<typeof transport.account>>, string | undefined>
    const error = await transport
      .post({
        path: "/v1/chat/completions",
        body: new TextEncoder().encode("{}"),
        account,
        deadlineMs: 1000,
        maxRequestBytes: 1024,
        maxResponseBytes: 1024,
        signal: new AbortController().signal,
      })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      )
    expect(error).toBeInstanceOf(TransportError)
    expect(error).toMatchObject({ kind: "path_refused", sent: false })
    expect(resolved).toBe(0)
    expect(String(error)).not.toContain("synthetic-egress-key")
  })
})
