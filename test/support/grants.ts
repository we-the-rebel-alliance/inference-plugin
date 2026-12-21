/**
 * The five grant cases `plugin-kit` replays for a plugin whose actions reach beyond the machine.
 *
 * Both actions are `spend`, so each needs a host-signed, single-use grant: the kit proves one verifies and four are
 * refused, one per code it requires: another audience, another input, an expired window and a spent `jti`. The cases are
 * signed here with a throwaway Ed25519 pair and bound to the fixture's account, act, capability and manifest hash. The
 * public key is recorded beside them; the private key is never written anywhere, and every value is synthetic.
 *
 * The `manifest` here is a dummy hash: a grant binds the manifest by hash, and the fixture is recorded against a
 * placeholder so the cases stay stable when a doc or a handler changes.
 */
import { createPrivateKey, createPublicKey } from "node:crypto"
import type { KeyObject } from "node:crypto"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"

/** The account and consumer every recorded grant names. */
const GRANT_ACCOUNT = "work"
const CONSUMER = "consumer:fixture"
const NOW = 1_800_000_000
const KID = "host_fixture"
/** A manifest hash no real manifest has: the cases bind it, and only the case's own request repeats it. */
const MANIFEST = `sha256:${"a".repeat(64)}`

/** The act and method one set of cases is signed for. */
interface GrantSubject {
  readonly act: string
  readonly capability: string
  readonly audience: string
  readonly input: Readonly<Record<string, unknown>>
}

/** One case's signature material, shared by every case so the recording holds one public key. */
export interface Signer {
  readonly publicKey: string
  readonly signingMaterial: KeyObject
}

/**
 * The fixed 32-byte seed the recording's key is derived from. A fresh random key would make every recording differ, so
 * the fixture could never be rebuilt and compared; a published seed is safe because the key proves nothing: it signs
 * this fixture only, and no deployment trusts it.
 */
const SEED = Buffer.from("i".repeat(32), "utf8")

/** The recording's signer: one deterministic Ed25519 pair, so a rebuild produces byte-identical cases. */
export function createSigner(): Signer {
  // A PKCS#8 document for an Ed25519 private key is a fixed 16-byte prefix and the 32-byte seed.
  const prefix = Buffer.from("302e020100300506032b657004220420", "hex")
  const privateKey = createPrivateKey({ key: Buffer.concat([prefix, SEED]), format: "der", type: "pkcs8" })
  const publicKey = createPublicKey(privateKey)
  return { publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(), signingMaterial: privateKey }
}

/** One token, with the claims a verifier will match. */
function token(signer: Signer, subject: GrantSubject, options: { readonly jti: string; readonly audience?: string; readonly input?: unknown; readonly iat?: number; readonly exp?: number }): string {
  return signGrant({
    key: signer.signingMaterial,
    kid: KID,
    audience: options.audience ?? subject.audience,
    consumer: CONSUMER,
    capability: subject.capability,
    account: GRANT_ACCOUNT,
    act: subject.act,
    manifest: MANIFEST,
    input: options.input ?? subject.input,
    iat: options.iat ?? NOW,
    exp: options.exp ?? NOW + 60,
    jti: options.jti,
    cfm: true,
  })
}

/** The request every case shares, apart from the token and the input its digest binds. */
function request(subject: GrantSubject): Record<string, unknown> {
  return {
    act: subject.act,
    actions: { [subject.act]: "required" },
    audience: subject.audience,
    consumer: CONSUMER,
    capability: subject.capability,
    account: GRANT_ACCOUNT,
    scope: {},
    manifest: MANIFEST,
    now: NOW,
  }
}

/**
 * The five cases for one subject: `valid` verifies, and `wrong-audience`, `wrong-input`, `expired` and `replayed` are
 * refused with a code the kit requires. The `replayed` case carries the `valid` token a second time, so its `jti` is
 * spent; the store each case is given starts empty except that one, which the case itself marks used before the call.
 */
export function grantCases(signer: Signer, subject: GrantSubject) {
  const valid = token(signer, subject, { jti: `${subject.act}_valid` })
  return [
    { name: "valid", token: valid, input: subject.input, request: request(subject), store: { used: [] }, expect: { ok: true } },
    {
      name: "wrong-audience",
      token: token(signer, subject, { jti: `${subject.act}_wrong_audience`, audience: "@we-the-rebel-alliance/another-plugin" }),
      input: subject.input,
      request: request(subject),
      store: { used: [] },
      expect: { ok: false, code: "GRANT_AUDIENCE_MISMATCH" },
    },
    {
      name: "wrong-input",
      token: token(signer, subject, { jti: `${subject.act}_wrong_input`, input: { planId: "plan_another_fixture" } }),
      input: subject.input,
      request: request(subject),
      store: { used: [] },
      expect: { ok: false, code: "GRANT_DIGEST_MISMATCH" },
    },
    {
      name: "expired",
      token: token(signer, subject, { jti: `${subject.act}_expired`, iat: NOW - 120, exp: NOW - 60 }),
      input: subject.input,
      request: request(subject),
      store: { used: [] },
      expect: { ok: false, code: "GRANT_EXPIRED" },
    },
    {
      name: "replayed",
      token: valid,
      input: subject.input,
      request: request(subject),
      store: { used: [`${subject.act}_valid`] },
      expect: { ok: false, code: "GRANT_REPLAYED" },
    },
  ]
}
