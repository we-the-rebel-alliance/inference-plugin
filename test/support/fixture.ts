/**
 * Builds `fixtures/conformance.json`, so the recording is the handlers' own answers rather than a copy of them.
 *
 * Every action is previewed through the real handler with a synthetic request; the preview is local, so it needs no
 * account, no provider and no network. The commit's recorded answer is the shape its schema describes, with invented
 * values: a commit would spend, and the recording proves the confirm-then-commit flow, not a live call. The grants are
 * signed after everything else, because the kit's redaction would replace every signed token.
 *
 * `FIXTURE_NOW` pins the clock: a quote reports its freshness in days, and a recording that moved with the day would
 * fail its own replay tomorrow. Run `npm run test:conformance` after a change to a preview or an action: it rebuilds
 * this file and fails when the committed one has drifted.
 */
import { createHash } from "node:crypto"
import { grantCases, createSigner } from "./grants.js"
import { manifestOf, packageOf } from "./manifest.js"

/** The fixed clock the recording uses, so a recorded quote's freshness cannot move with the test's own day. */
export const FIXTURE_NOW = new Date("2026-12-21T12:00:00Z")

/** The two preview inputs, each valid for its method and independent of any network. */
export const PREVIEW_INPUTS = {
  plan_extract: {
    profile: "extract-typed",
    source: { kind: "text", text: "Invoice AB-72. Total EUR 120.00." },
    fields: { total: { type: "number", decimals: 2 } },
  },
  plan_decide: {
    profile: "decide-text",
    source: { kind: "text", text: "Paid in full." },
    questions: { paid: { type: "noul", prompt: "Is the invoice paid in full?" } },
  },
} as const

/** The canonical SHA-256 of a value, as every digest in the manifest's answers uses. */
const digest = (value: unknown) => `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`

/** A recorded commit answer, in the shape its action declares. The values are invented; nothing was charged. */
const COMMIT_ANSWERS = {
  commit_extract: {
    output: {
      schemaVersion: 1,
      operationId: "op_00000000-0000-4000-8000-000000000001",
      data: {
        fields: {
          total: {
            type: "number",
            value: 120,
            exact: "120.00",
            derivation: "extracted",
            confidence: 0.88,
            evidence: [
              {
                sourceHash: digest("Invoice AB-72. Total EUR 120.00.").replace(/^sha256:/, ""),
                basis: "exact-text",
                textRange: { start: 22, end: 28, unit: "unicode-code-point", textHash: digest("120.00").replace(/^sha256:/, "") },
              },
            ],
            review: [],
          },
        },
      },
      route: { provider: "models", model: "deepseek-v4.1-flash", apiRoute: "POST /v1/chat/completions", endpointProfile: "models-chat-json-schema", capabilityRevision: "fixture" },
      coverage: { status: "complete", basis: "provided-text", sourceTruncated: false, warnings: [] },
      review: { required: true, reasons: ["CALIBRATION_UNAVAILABLE"], profileVersion: "review-first-v1" },
      usage: { charges: [{ party: "platform", currency: "USD", amount: "0.000012", basis: "reported" }], costStatus: "known" },
      trace: { elapsedMs: 812, attempts: 1, cacheHit: false },
      trust: "untrusted",
    },
    trust: "untrusted",
  },
  commit_decide: {
    output: {
      schemaVersion: 1,
      operationId: "op_00000000-0000-4000-8000-000000000002",
      data: {
        answers: { paid: { type: "noul", probability: "0.12", acceptance: { disposition: "review", reasons: ["LOW_PROBABILITY"] } } },
        acceptanceProfile: { name: "review-first-v1", mode: "review" },
      },
      route: { provider: "models", model: "jev-1.14", apiRoute: "POST /v1/systemone", endpointProfile: "models-systemone", capabilityRevision: "fixture" },
      coverage: { status: "complete", basis: "provided-text", sourceTruncated: false, warnings: [] },
      review: { required: true, reasons: ["CALIBRATION_UNAVAILABLE"], profileVersion: "review-first-v1" },
      usage: { charges: [{ party: "platform", currency: "USD", amount: "0.000004", basis: "reported" }], costStatus: "known" },
      trace: { elapsedMs: 641, attempts: 1, cacheHit: false },
      trust: "untrusted",
    },
    trust: "untrusted",
  },
} as const

/** The preview fields a person confirms, from the handler's own answer. The kept `request` is not recorded. */
function recordedPreview(answer: Record<string, unknown>) {
  return { answer: { output: answer["output"], changes: answer["changes"], cost: answer["cost"], trust: answer["trust"] } }
}

/** The whole fixture, with the previews recorded and the grants signed. */
export async function buildFixture(preview: (method: "plan_extract" | "plan_decide", input: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const manifest = manifestOf()
  const { version } = packageOf()
  const previews: Record<string, Record<string, unknown>> = {}
  for (const method of ["plan_extract", "plan_decide"] as const) previews[method] = await preview(method, PREVIEW_INPUTS[method] as unknown as Record<string, unknown>)

  const actions = manifest.actions.map((action) => {
    const method = action.preview as "plan_extract" | "plan_decide"
    const answer = previews[method]!
    const commit = COMMIT_ANSWERS[action.commit as keyof typeof COMMIT_ANSWERS]
    return { id: action.id, preview: recordedPreview(answer), commit: { answer: { output: commit.output, trust: commit.trust } } }
  })

  const signer = createSigner()
  const subject = (action: { readonly id: string; readonly commit: string }) => ({
    act: action.id,
    capability: `inference.${action.commit}`,
    audience: "@we-the-rebel-alliance/inference-plugin",
    input: { planId: "plan_fixture" },
  })

  return {
    $comment:
      "Recorded from the plugin's own handlers: two synthetic Models accounts, a status answer with neither signed in, the account nudge probe emits, each action's local preview, the shape its commit answers, and the inputs the RPC door refuses without a confirmation. Every person, key and request is invented.",
    plugin: "@we-the-rebel-alliance/inference-plugin",
    accounts: {
      real: false,
      aliases: ["work", "personal"],
      required: { method: "probe", code: "ACCOUNT_REQUIRED" },
      unknown: { method: "probe", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" },
      cursors: [],
    },
    events: {
      emitted: ["account"],
      status: {
        name: "inference",
        version,
        host: { version: "2.6.7", range: "2.6.7", tested: [], note: "OpenCode 2.6.7 is the supported target for inference, and has not been recorded as tested yet." },
        state: "needs_sign_in",
        accounts: [
          { alias: "work", state: "needs_sign_in", reason: "Not signed in yet." },
          { alias: "personal", state: "needs_sign_in", reason: "Not signed in yet." },
        ],
        unguardedAgents: [],
        nextStep: "Open /connect, choose Inference (work) and sign in, or run: opencode auth login inference-work",
      },
    },
    rpc: { inputs: { plan_extract: PREVIEW_INPUTS.plan_extract, plan_decide: PREVIEW_INPUTS.plan_decide } },
    actions,
    grants: { publicKey: signer.publicKey, cases: manifest.actions.flatMap((action) => grantCases(signer, subject(action))) },
    // The project-scoped resource-token cases, and the claim contract they are minted under. `inference` declares the
    // `models` audience, so the kit requires the bound-project success and its unbound, unknown and unauthorised
    // refusals here. `npm run fixtures` must record them, or regenerating silently drops what `plugin-kit check` needs.
    resourceToken: {
      claims: {
        version: 2,
        typ: "resource+jwt",
        denyUnknownFields: true,
        fields: [
          "iss", "aud", "sub", "jti", "iat", "exp", "hst", "ses", "agt", "on_behalf_of", "project", "project_role",
          "role", "org", "org_domain", "teams", "plan", "app", "scope", "tenancy", "rev", "cnf", "grant_id",
          "grant_rev", "grants", "cv",
        ],
      },
      cases: [
        {
          label: "bound project",
          request: { audience: "models", account: "work", sessionID: "ses_fixture_1", project: "prj_fixture_team_1" },
          broker: { projectRole: "edit", expiresAt: 1800000600 },
          expect: { ok: true, project: "prj_fixture_team_1", projectRole: "edit" },
        },
        {
          label: "unconfirmed project refuses",
          request: { audience: "models", project: "prj_fixture_team_1" },
          broker: { project: null },
          expect: { ok: false, code: "PERMISSION_DENIED" },
        },
        {
          label: "revoked membership refuses without fallback",
          request: { audience: "models", project: "prj_fixture_team_2" },
          broker: { ok: false, code: "PERMISSION_DENIED" },
          expect: { ok: false, code: "PERMISSION_DENIED" },
        },
        {
          label: "no project keeps legacy behaviour",
          request: { audience: "models" },
          broker: { expiresAt: 1800000600 },
          expect: { ok: true },
        },
      ],
    },
    namespace: manifest.plugin.summary,
  }
}
