// The egress policy for the Models gateway. Options may choose any bare HTTPS origin, or an exact documented loopback
// host over HTTP or HTTPS for local self-hosting and synthetic tests. Credentials, paths, queries, fragments and
// non-loopback HTTP origins are refused before a transport exists.

/** The exact reviewed egress hosts, when a manifest declares any. */
export const REVIEWED_EGRESS_HOSTS = Object.freeze([] as const)
/** The exact loopback hosts accepted for local self-hosting and isolated synthetic tests. */
export const LOOPBACK_HOSTS = Object.freeze(["127.0.0.1", "localhost", "[::1]"] as const)

/** The deployment policy. Loopback hosts are accepted over HTTP or HTTPS; any bare HTTPS origin is accepted. */
export interface EgressPolicy {
  readonly hosts: readonly string[]
  readonly loopbackHosts: readonly string[]
}

export const EGRESS_POLICY: EgressPolicy = Object.freeze({
  hosts: REVIEWED_EGRESS_HOSTS,
  loopbackHosts: LOOPBACK_HOSTS,
})

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Validate a manifest's optional egress host declaration at setup. Absent (`undefined`) declares no fixed host list, so
 * any HTTPS gateway origin configured in the person's own options is accepted.
 */
export function pinnedEgressPolicy(declaredHosts: readonly string[] | undefined): EgressPolicy {
  if (declaredHosts === undefined) return EGRESS_POLICY
  const valid =
    Array.isArray(declaredHosts) &&
    declaredHosts.length > 0 &&
    declaredHosts.every((host) => typeof host === "string" && HOST.test(host))
  if (!valid) throw new Error("the manifest egress hosts are invalid")
  return EGRESS_POLICY
}

/** True for a documented exact loopback host accepted for local self-hosting and synthetic tests. */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.includes(hostname as (typeof LOOPBACK_HOSTS)[number])
}

/** Why an origin is not allowed, or undefined when it is a bare HTTPS origin or an exact loopback origin. */
export function originProblem(origin: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return "must be a bare origin"
  }
  // Credentials in an origin are refused explicitly: they are never accepted and never echoed into an error.
  if (parsed.username !== "" || parsed.password !== "") return "must not include credentials"
  if (parsed.origin !== origin) return "must be a bare origin with no path, query or fragment"
  const hostname = parsed.hostname
  const loopback = isLoopbackHost(hostname)
  if (parsed.protocol === "https:" && hostname !== "") return undefined
  if (parsed.protocol === "http:" && loopback) return undefined
  return "must be an https origin or a documented exact loopback address"
}

/** The bare origin, or a refusal naming the policy. */
export function checkedOrigin(origin: string): string {
  const problem = originProblem(origin)
  if (problem !== undefined) throw new Error(`the transport origin ${problem}`)
  return origin
}

/** The host a verified origin names, as disclosed in previews and plans. */
export function hostOf(origin: string): string {
  return new URL(checkedOrigin(origin)).hostname
}

/** The origin for one account alias: its trusted profile override, or the trusted deployment origin. */
export function gatewayOriginFor(config: { readonly gatewayUrl: string; readonly accountGatewayUrls: Readonly<Record<string, string>> }, alias: string): string {
  return checkedOrigin(new Map(Object.entries(config.accountGatewayUrls)).get(alias) ?? config.gatewayUrl)
}
