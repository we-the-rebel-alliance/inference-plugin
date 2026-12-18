// The arguments every opt-in canary takes, checked the same way: an explicit key from MODELS_CANARY_KEY, a budget of
// at most 0.10, a per-call worst case of at most the budget, --yes-spend, never in CI. Anything missing exits 2 before
// any request exists.
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { compare, money, type Money } from "../src/domain/money.js"
import { CanaryBudget } from "./canary-budget.js"

export const MAX_BUDGET = money("0.10")

export interface CanaryArgs<C extends string> {
  readonly key: string
  readonly budget: Money
  readonly perCall: Money
  readonly spend: CanaryBudget
  readonly selected: ReadonlySet<C>
  readonly dryRun: boolean
  /** --shape: record each answer's structure and the adapter's exact refusal in the report (canary-shape.ts). No extra request. */
  readonly shape: boolean
}

export function canaryArgs<C extends string>(script: string, canaries: readonly C[], argv: readonly string[], env: NodeJS.ProcessEnv): CanaryArgs<C> {
  const refuse = (reason: string): never => {
    console.error(`${script}: refused: ${reason}`)
    console.error(`usage: MODELS_CANARY_KEY=<key> bun scripts/${script}.ts --budget-usd <at most 0.10> --per-call-usd <worst case per call> --yes-spend [--only ${canaries.join(",")}] [--shape] [--dry-run]`)
    process.exit(2)
  }
  const flag = (name: string) => argv.includes(name)
  const value = (name: string) => {
    const index = argv.indexOf(name)
    return index === -1 ? undefined : argv[index + 1]
  }
  const amount = (name: string, example: string) => {
    const text = value(name)
    if (text === undefined) return undefined
    try {
      return money(text)
    } catch {
      return refuse(`${name} must be an exact decimal such as ${example}`)
    }
  }
  for (const arg of argv) if (arg.startsWith("--") && !["--budget-usd", "--per-call-usd", "--yes-spend", "--only", "--shape", "--dry-run"].includes(arg)) refuse(`unknown option ${arg}`)
  if (env.CI) refuse("CI is set: the canary spends money and never runs in CI")
  if (!flag("--yes-spend")) refuse("--yes-spend is required: the canary sends requests that are charged")
  const budget = amount("--budget-usd", "0.02") ?? refuse("--budget-usd is required")
  if (compare(budget, MAX_BUDGET) > 0) refuse("--budget-usd is above the canary's ceiling of 0.10")
  if (budget.units === 0n) refuse("--budget-usd must be above zero")
  const perCall = amount("--per-call-usd", "0.005") ?? refuse("--per-call-usd is required: the worst case of one call, checked before each call")
  if (perCall.units === 0n || compare(perCall, budget) > 0) refuse("--per-call-usd must be above zero and at most --budget-usd")
  const key = env.MODELS_CANARY_KEY ?? env.OPENROUTER_CANARY_KEY
  if (!key) refuse("MODELS_CANARY_KEY is not set: the canary uses only an explicitly given key, never OpenCode's")
  const only = (value("--only") ?? canaries.join(",")).split(",")
  for (const name of only) if (!(canaries as readonly string[]).includes(name)) refuse(`unknown canary ${name}`)
  return { key: key!, budget, perCall, spend: new CanaryBudget(budget, perCall), selected: new Set(only as C[]), dryRun: flag("--dry-run"), shape: flag("--shape") }
}

/**
 * Where a report comes from: the checkout's commit (40 hex characters, or "unknown" outside a git checkout) and whether
 * its tracked files differ from that commit. Never a path. A pass is evidence for this commit's adapters only.
 */
export function provenance(): { readonly commit: string; readonly dirty: boolean | "unknown" } {
  const cwd = fileURLToPath(new URL("../", import.meta.url))
  const git = (...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000 })
  const head = git("rev-parse", "HEAD")
  const commit = head.status === 0 && /^[0-9a-f]{40}$/.test(head.stdout.trim()) ? head.stdout.trim() : "unknown"
  if (commit === "unknown") return { commit, dirty: "unknown" }
  const status = git("status", "--porcelain", "--untracked-files=no")
  return { commit, dirty: status.status === 0 ? status.stdout.trim().length > 0 : "unknown" }
}
