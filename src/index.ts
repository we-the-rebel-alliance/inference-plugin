import { readFileSync } from "node:fs"
import { Plugin } from "@opencode/plugin"
import { accountsOf, type AccountProfile } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { assertHost, type HostRegistration, register } from "@we-the-rebel-alliance/plugin-contract/register"
import { register as registerAccounts } from "./accounts.js"
import { createAuthorize } from "./authorize.js"
import { commandStatus, commandTransform } from "./commands.js"
import { loadConfig } from "./domain/config.js"
import { pinnedEgressPolicy } from "./domain/egress.js"
import { InferenceError } from "./domain/errors.js"
import { files } from "./files.js"
import { grantWiringFor } from "./grant.js"
import { createHandlers } from "./handlers/index.js"
import { journalDirectory, journalStore, stateRoot } from "./journal-store.js"
import { MODELS_CAPABILITIES } from "./provider/capabilities.js"
import { decisionsAdapter } from "./provider/decisions.js"
import { extractionsAdapter } from "./provider/extractions.js"
import { createTransport } from "./provider/http.js"
import { Journal } from "./runtime/journal.js"
import type { OperationRuntime } from "./runtime/operation.js"
import { readSkills, registerSkills } from "./skills.js"

// The server entry: one `Plugin.define`, the host gate, then one `register` call that wires every method through the
// contract's doors. Handlers live in src/handlers/, the provider in src/provider/ and the accounts wiring in
// src/accounts.ts. Nothing here writes door code, permission code or a bus.

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string; capabilities: Manifest }
const manifest = pkg.capabilities

export default Plugin.define({
  id: manifest.plugin.name,

  async setup(context, hostRegister?: HostRegistration["register"]) {
    // First, so a host that lacks a required API leaves no half-wired plugin behind.
    assertHost(context, manifest)
    // Pin the reviewed egress host declaration before any option or call can name a destination.
    pinnedEgressPolicy(manifest.egress?.hosts)

    const config = loadConfig(context.options)
    const plan = accountsOf(manifest, context.options ?? {})
    if (!plan.ok) throw new InferenceError("OPTIONS_INVALID", `The plugin's accounts option is invalid: ${plan.problems.join("; ")}.`)
    const profiles: readonly AccountProfile[] = plan.value.accounts
    // The main skill always; the two topic skills while their module is on. The loader checks every file as YAML first.
    const skillModules = new Map<string, "extractions" | "decisions">([
      ["inference-extract", "extractions"],
      ["inference-decide", "decisions"],
    ])
    const skills = readSkills().filter((skill) => {
      const module = skillModules.get(skill.id)
      return module === undefined || config.modules[module]
    })

    const grant = grantWiringFor(context, pkg.name)
    // Stock OpenCode supplies no host registration, no persisted origin field and no host-published action key, so its
    // path is plugin-local: a fresh unverified price is disclosed in vendor units and asked fresh every time. A hosted
    // loader or signed-grant wiring keeps the strict verified-USD-bound path.
    const spendAuthority = hostRegister === undefined && grant === undefined ? ("plugin-local" as const) : ("host" as const)

    const root = stateRoot()
    const journals = new Map<string, Journal>()
    const accounts = await registerAccounts(context, manifest, context.options, {
      onRevoke: (_alias, scope) => {
        if (scope !== undefined) journals.delete(scope)
      },
    })
    const operation: OperationRuntime = {
      config,
      fixture: MODELS_CAPABILITIES,
      project: { id: context.location.project.id, directory: context.location.directory, worktree: context.location.project.directory },
      files,
      authorize: createAuthorize((input) => context.permission.assert(input)),
      transport: createTransport({
        integration: context.integration,
        manifest,
        options: context.options ?? {},
        gatewayUrl: config.gatewayUrl,
        gatewayUrlFor: (alias) => new Map(Object.entries(config.accountGatewayUrls)).get(alias),
      }),
      journal: (scope) => {
        const journal = journals.get(scope) ?? new Journal(journalStore(journalDirectory(root, scope)), scope)
        journals.set(scope, journal)
        return journal
      },
      adapters: { extract: extractionsAdapter, decide: decisionsAdapter },
      authority: spendAuthority,
    }

    const accountProblems = [...accounts.problems]
    const handlers = createHandlers({
      manifest,
      version: pkg.version,
      hostVersion: context.app.version,
      config,
      fixture: MODELS_CAPABILITIES,
      profiles,
      accountProblems,
      integration: context.integration,
      operation,
      spendAuthority,
    })

    const registration = await (hostRegister ?? register)(context, manifest, handlers, {
      // A commit that carries a host-signed grant is verified here; a commit from a person's ask needs no key.
      ...(grant === undefined ? {} : { grant }),
      telemetry: { version: pkg.version },
    }).catch(async (error) => {
      await accounts.dispose().catch(() => undefined)
      throw error
    })

    // The command posts the same answer the status method returns: one status answer, one place it is built. The rules
    // are the access module's pure function of the manifest and the options, because the registration no longer exposes
    // them; the handler itself reads the rules' live result from its call.
    const rules = rulesFor(manifest, config.access, profiles.map((profile) => profile.alias))
    const status = () => commandStatus(handlers.status!, () => context.agent.list(), rules)

    const stops: { dispose(): Promise<void> | void }[] = [accounts]
    try {
      stops.push(await registerSkills(context, skills))
      stops.push(await context.command.transform(commandTransform({ synthetic: (input) => context.session.synthetic(input), status })))
    } catch (error) {
      for (const stop of stops.reverse()) await Promise.resolve(stop.dispose()).catch(() => undefined)
      await registration.dispose().catch(() => undefined)
      throw error
    }

    return async () => {
      for (const stop of stops.reverse()) await Promise.resolve(stop.dispose()).catch(() => undefined)
      await registration.dispose()
    }
  },
})
