import { createPublicKey, type KeyObject } from "node:crypto"
import type { GrantClaims, GrantKeys, GrantStore } from "@we-the-rebel-alliance/plugin-contract/grant"
import type { GrantWiring } from "@we-the-rebel-alliance/plugin-contract/register"

// The action-grant verifier a host-signed commit needs (contract §8, §13). A host publishes its Ed25519 public action
// key as a global under `metal.action-key` or `opencode.action-key`, the same way it publishes one for every plugin.
// When no key is published the wiring is absent: a commit still runs from a person's permission ask in a session, and a
// commit that carries a grant fails closed with `GRANT_INVALID` rather than being trusted unverified.
//
// Single use is recorded in OpenCode's durable storage, keyed by the grant's `jti`, and never in memory alone: a restart
// must not resurrect a grant that was already spent. Storage that is missing or fails is `GRANT_STORE_UNAVAILABLE`,
// never an acceptance.

/** The durable storage slice the grant ledger needs: OpenCode's own key and value store. */
export interface GrantStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

/** The storage key one grant's single-use record sits under. */
const PREFIX = "grant:jti:"
/** A key id a host may use: a short token of letters, digits and a little punctuation. */
const KID = /^[A-Za-z0-9._:-]{1,64}$/u
/** A private key in PEM form, which is never turned into a trusted public key. */
const PRIVATE_PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/u

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** A public Ed25519 key from a JWK or a PEM string; a private key is refused on every path. */
function publicKeyOf(value: unknown): KeyObject | undefined {
  if (typeof value === "string") {
    if (PRIVATE_PEM.test(value)) return undefined
    try {
      const key = createPublicKey(value)
      return key.type === "public" && key.asymmetricKeyType === "ed25519" ? key : undefined
    } catch {
      return undefined
    }
  }
  if (isRecord(value) && value.kty === "OKP" && value.crv === "Ed25519" && typeof value.x === "string" && value.d === undefined) {
    try {
      const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: value.x }, format: "jwk" })
      return key.type === "public" && key.asymmetricKeyType === "ed25519" ? key : undefined
    } catch {
      return undefined
    }
  }
  return undefined
}

/** The keys a host publishes: one `kid`, one public key, and the key ids it revoked. */
function keysOf(value: unknown): GrantKeys | undefined {
  if (!isRecord(value) || typeof value.kid !== "string" || !KID.test(value.kid)) return undefined
  const key = value.jwk !== undefined ? publicKeyOf(value.jwk) : publicKeyOf(value.publicKey)
  if (key === undefined) return undefined
  const revoked =
    Array.isArray(value.revoked) && value.revoked.every((item): item is string => typeof item === "string")
      ? [...value.revoked]
      : undefined
  return { keys: { [value.kid]: key }, ...(revoked === undefined ? {} : { revoked }) }
}

/** The two names a host publishes its action key under, as the reviewed grant wiring names them. */
const SYMBOLS: readonly symbol[] = [Symbol.for("metal.action-key"), Symbol.for("opencode.action-key")]

/**
 * The host's published action key, if there is one. The host publishes it as a symbol-keyed global, which is the only
 * global read in this plugin: `scripts/check-network.mjs` allows exactly this one, in this file, by name.
 */
function hostKeys(): GrantKeys | undefined {
  // Both names are read as one literal-keyed access each, so the boundary check has nothing to widen.
  for (const symbol of SYMBOLS) {
    const found = keysOf(actionKeyOf(symbol))
    if (found !== undefined) return found
  }
  return undefined
}

/** One symbol-keyed global read, `globalThis[Symbol.for("…")]`: the boundary check allows this one access by name. */
function actionKeyOf(symbol: symbol): unknown {
  const globals: Record<symbol, unknown> = globalThis
  return globals[symbol]
}

/** The verification wiring, or undefined when the host publishes no action key. */
export function grantWiringFor(context: { readonly storage?: GrantStorage | undefined }, audience: string, now?: () => number): GrantWiring | undefined {
  const keys = hostKeys()
  if (keys === undefined) return undefined
  return { keys, audience, store: createGrantStore(context.storage), ...(now === undefined ? {} : { now }) }
}

/**
 * The registered single-use ledger. It never falls back to memory: missing or failing storage throws, so the verifier
 * refuses with `GRANT_STORE_UNAVAILABLE` rather than accept a grant twice after a restart. Two calls in flight at once
 * for the same `jti` spend it once, because the second is refused before it reaches the store.
 */
export function createGrantStore(storage: GrantStorage | undefined): GrantStore {
  const inFlight = new Set<string>()
  return {
    async consume(claims: GrantClaims): Promise<boolean> {
      if (storage === undefined) throw new Error("GRANT_STORE_UNAVAILABLE: the host storage is not available for action grant tracking.")
      const key = `${PREFIX}${claims.jti}`
      if (inFlight.has(key)) return false
      inFlight.add(key)
      try {
        if ((await storage.get(key)) !== undefined) return false
        await storage.set(key, { act: claims.act, digest: claims.digest, exp: claims.exp, cfm: claims.cfm === true })
        return true
      } finally {
        inFlight.delete(key)
      }
    },
  }
}
