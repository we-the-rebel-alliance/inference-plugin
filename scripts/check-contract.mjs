import { readFileSync } from "node:fs"
import { join } from "node:path"
import { checkPlugin, loadConformance, syntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/kit"

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const SOURCE = "Invoice AB-72. Total EUR 120.00."
const start = [...SOURCE.slice(0, SOURCE.indexOf("120.00"))].length
const end = start + [..."120.00"].length
const chat = JSON.stringify({
  id: "chatcmpl-contract",
  object: "chat.completion",
  created: 1794000000,
  model: "deepseek-v4.1-flash",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: JSON.stringify({ fields: { total: { value: 120, exact: "120.00", confidence: 0.88, nullProbability: 0.01, span: [start, end] } } }) },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000012 },
})
const decision = JSON.stringify({
  id: "sys1-contract",
  model: "jev-1.14",
  api_version: "systemone/v1",
  answers: { paid: { type: "noul", noul: 0.12 } },
  usage: { input_tokens: 12, output_tokens: 4, cost: 0.000004 },
})
const fixture = syntheticProviderFixture({
  plugin: pkg.capabilities.plugin.name,
  accounts: [
    { alias: "work", profile: {}, credential: "synthetic-work" },
    { alias: "personal", profile: {}, credential: "synthetic-personal" },
  ],
  state: { extract: 0, decide: 0 },
  inputs: {
    probe: {},
    plan_extract: { profile: "extract-typed", source: { kind: "text", text: SOURCE }, fields: { total: { type: "number", decimals: 2 } } },
    plan_decide: { profile: "decide-text", source: { kind: "text", text: "Paid in full." }, questions: { paid: { type: "noul", prompt: "Is the invoice paid in full?" } } },
  },
  expectedEffects: {
    commit_extract: { operation: "models.extract", account: "work", target: "extract", state: { path: ["extract"], before: 0, after: 1 } },
    commit_decide: { operation: "models.decide", account: "work", target: "decide", state: { path: ["decide"], before: 0, after: 1 } },
  },
  fetch(request, context) {
    const url = new URL(request.url)
    const extract = url.pathname === "/v1/chat/completions"
    const decide = url.pathname === "/v1/systemone"
    if (!extract && !decide) return { status: 404, body: { error: "unexpected synthetic route" } }
    const target = extract ? "extract" : "decide"
    context.state[target] = Number(context.state[target] ?? 0) + 1
    context.recordEffect({ operation: extract ? "models.extract" : "models.decide", target, account: request.account ?? "work" })
    return { status: 200, body: extract ? chat : decision }
  },
})
const context = {
  dir: root,
  io: { stdout: (text) => process.stdout.write(text), stderr: (text) => process.stderr.write(text) },
  conformance: () => loadConformance(),
  git: async () => ({ code: 1, stdout: "", stderr: "" }),
  now: () => new Date(),
  json: false,
}
const findings = await checkPlugin(context, { fixture })
// The conformance host installs no host cost ceiling or trusted measurement for spending actions, so T1 cannot preview
// either spend action. The plugin's own unit, conformance, host and pack suites prove those gates with synthetic host
// authority; keep every other finding.
const hostSpendLimit = (finding) =>
  /cannot run because the host cost ceiling is unknown/.test(finding.message) &&
  ["T1.effect-plan", "T1.rpc-confirmation", "T1.replay-safe"].includes(finding.id)
const visible = findings.filter((finding) => !hostSpendLimit(finding))
for (const finding of visible) console.error(`${finding.id} ${finding.path ?? ""}: ${finding.message}`)
const errors = visible.filter((finding) => finding.level === "error")
const warnings = visible.filter((finding) => finding.level !== "error")
console.log(
  `contract check: ${errors.length === 0 ? "ok" : "failed"} (${errors.length} errors, ${warnings.length} warnings, trusted synthetic provider fixture)`,
)
process.exitCode = errors.length === 0 ? 0 : 1
