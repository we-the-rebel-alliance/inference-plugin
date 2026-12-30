// Writes `capabilities.actions` into package.json from the handler schemas the commits answer, so a declared action and
// the code that answers it cannot drift.
//
//   npm run manifest:actions
//
// It edits exactly one key of the manifest, `capabilities.actions`; every other byte of package.json is preserved and
// the file's own two-space JSON layout is kept. Read the diff after a run: only the shapes should move.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { ACTION_DECIDE_INPUT, ACTION_DECIDE_OUTPUT, ACTION_EXTRACT_INPUT, ACTION_EXTRACT_OUTPUT } from "../src/handlers/schemas.js"

interface Action {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly reversible: boolean
  readonly effects: readonly ["spend"]
  readonly preview: string
  readonly commit: string
  readonly input: JsonSchema
  readonly output: JsonSchema
}

/** The two own sends, as actions: each transfers supplied content off this machine, spends through the account's credential, and is previewed before it commits. */
export const ACTIONS: readonly Action[] = [
  {
    id: "inference.extract",
    title: "Extract fields",
    description: "Transfer the supplied source content off this machine to Models chat completions for named typed fields, charged to the account: stock OpenCode discloses an unknown price; ask-changes or a user ask rule asks before spending, and hosted paths need a verified exact bound.",
    reversible: false,
    effects: ["spend"],
    preview: "plan_extract",
    commit: "commit_extract",
    input: ACTION_EXTRACT_INPUT,
    output: ACTION_EXTRACT_OUTPUT,
  },
  {
    id: "inference.decide",
    title: "Decide questions",
    description: "Transfer the supplied source content off this machine to Models System One for bounded questions, charged to the account: stock OpenCode discloses an unknown price; ask-changes or a user ask rule asks before spending, and hosted paths need a verified exact bound.",
    reversible: false,
    effects: ["spend"],
    preview: "plan_decide",
    commit: "commit_decide",
    input: ACTION_DECIDE_INPUT,
    output: ACTION_DECIDE_OUTPUT,
  },
]

const root = fileURLToPath(new URL("../", import.meta.url))
const path = join(root, "package.json")
const pkg = JSON.parse(readFileSync(path, "utf8")) as { capabilities: { actions: readonly Action[] } }
pkg.capabilities.actions = ACTIONS
writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`)
console.log(`wrote ${ACTIONS.length} actions into package.json`)
