import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { createResourceTokenAccessor, type ResourceTokenAccessor, type ResourceTokenCallOptions } from "@we-the-rebel-alliance/plugin-contract/credentials"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { PLUGIN_NAME } from "../domain/ids.js"

// The transport boundary: the ONLY module allowed to call `fetch` or resolve a Models credential. Everything that
// leaves the machine goes through `post`:
//
// - one trusted origin, configured for the deployment or loopback for tests. A bare https origin, or a loopback http
//   or https origin, is accepted; any other origin is refused at construction;
// - a path is one of Models' two reviewed API paths, matched exactly, never a URL from a response or an input;
// - the credential is resolved here, at dispatch, through the contract's neutral `resourceToken("models")` accessor
//   (host bridge, broker or the account's own `/connect` sign-in). It is put into one header and nowhere else and is
//   never logged, returned, stored or put into an error;
// - redirects are never followed, so the credential never reaches another origin, and a 3xx answer is a failure;
// - a deadline, a request-size cap, a streamed response-byte cap and the caller's cancellation all apply;
// - every failure says whether the request can have been sent (`sent`), which decides what the journal records.

/** The local bare-metal Models gateway address, used when no gatewayUrl option is configured. */
export const MODELS_ORIGIN = "http://127.0.0.1:8080"
/** Alias for the default gateway origin, kept descriptive for callers. */
export const DEFAULT_GATEWAY_URL = MODELS_ORIGIN
/** The Models API paths this transport may call. A path is matched exactly. */
export const API_PATHS = ["/v1/systemone", "/v1/chat/completions"] as const
export const RESOURCE_AUDIENCE = "models"
// Captured at module load: the request URL is the trusted origin string plus one of these exact path strings, compared
// with ===, so no later change to a built-in (URL, Array.prototype.includes, Set.prototype.has) can widen either.
const PATH_SYSTEMONE = API_PATHS[0]
const PATH_CHAT = API_PATHS[1]
const reviewedPath = (path: unknown) => path === PATH_SYSTEMONE || path === PATH_CHAT

type Integration = Pick<Plugin.Context["integration"], "connection">
type Connection = NonNullable<Awaited<ReturnType<Integration["connection"]["active"]>>>

/** The account a request is billed to, by a non-secret label. Never the credential. */
export interface Account {
  /** The contract alias the call resolved, such as work. */
  readonly alias: string
  /** The integration that alias signs in to: `inference` or `inference-<alias>`. */
  readonly integrationID: string
  /** `models:<16 hex>`: a hash of the host's connection id, stable while the same key stays connected. */
  readonly scope: string
  /** The OpenCode connection that authorised the call, when the account uses one. */
  readonly connection?: Connection
}

export interface TransportRequest {
  readonly path: string
  readonly body: Uint8Array
  readonly account: Account
  readonly deadlineMs: number
  readonly maxRequestBytes: number
  readonly maxResponseBytes: number
  readonly signal: AbortSignal
  /** W3C trace context and session, forwarded only to the resource token accessor. */
  readonly sessionID?: string
  readonly traceparent?: string
  readonly tracestate?: string
}

export interface TransportResponse {
  readonly status: number
  readonly contentType?: string
  readonly requestId?: string
  readonly body: Uint8Array
  readonly elapsedMs: number
}

export type TransportFailure =
  | "auth_missing" // no usable credential: nothing was sent
  | "path_refused" // not a reviewed API path on the trusted origin: nothing was sent
  | "request_too_large" // refused before sending
  | "not_sent" // the connection could not be opened: nothing was sent
  | "redirect" // the server answered with a redirect, which is never followed
  | "response_too_large" // the answer passed the byte cap and was cut off
  | "timeout" // the deadline passed after the request may have been sent
  | "cancelled" // the caller cancelled after the request may have been sent
  | "ambiguous" // the connection failed after the request may have been sent

/** A transport failure. Its message is the kind alone: no URL, header, key or body. */
export class TransportError extends Error {
  constructor(
    readonly kind: TransportFailure,
    /** False only when the request certainly did not leave this process. */
    readonly sent: boolean,
  ) {
    super(kind)
    this.name = "TransportError"
  }
}

export interface AccountContext {
  readonly sessionID?: string
  readonly traceparent?: string
  readonly tracestate?: string
}

export interface Transport {
  /** The connected account for one alias, from the host's active connection or the Models resource-token accessor. */
  account(alias: string, context?: AccountContext): Promise<Account | "needs_auth" | undefined>
  post(request: TransportRequest): Promise<TransportResponse>
}

export interface ModelsTransportOptions {
  readonly integration: Integration
  readonly manifest?: Manifest
  readonly options?: Readonly<Record<string, unknown>>
  /** A custom resource-token accessor, for embedded hosts and tests. */
  readonly accessor?: ResourceTokenAccessor
  /** The trusted Models gateway origin. Defaults to MODELS_ORIGIN. */
  readonly gatewayUrl?: string
  /** Per-alias gateway origins from the trusted options, when a profile overrides the deployment address. */
  readonly gatewayUrlFor?: (alias: string) => string | undefined
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"])

/** The trusted origin: a deployment's bare https origin, or a loopback server for tests and local self-hosting. */
export function trustedOrigin(origin: string) {
  const url = new URL(origin)
  if (url.origin !== origin) throw new Error("the transport origin must be a bare origin")
  if (url.protocol === "https:") return url
  if (url.protocol === "http:" && LOOPBACK.has(url.hostname)) return url
  throw new Error("the transport origin must be https or a loopback test server")
}

export const scopeOf = (connection: Connection) =>
  `models:${createHash("sha256").update(connection.type === "credential" ? `credential:${connection.id}` : `env:${connection.name}`).digest("hex").slice(0, 16)}`

const resourceScope = (alias: string) => `models:${createHash("sha256").update(`resource:${alias}`).digest("hex").slice(0, 16)}`

/** Error codes that mean the connection was never opened, so no request byte left. */
const NOT_SENT = /^(?:ECONNREFUSED|ConnectionRefused|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|FailedToOpenSocket|CERT_|ERR_TLS_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT|UNABLE_TO_)/
const codeOf = (error: unknown): string => {
  const value = error as { code?: unknown; cause?: { code?: unknown } } | undefined
  return String(value?.code ?? value?.cause?.code ?? "")
}

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,256}$/

const isIntegration = (value: unknown): value is Integration => typeof value === "object" && value !== null && "connection" in value

function accessorOf(input: Integration | ModelsTransportOptions): { accessor: ResourceTokenAccessor; integration: Integration; origin: string; gatewayUrlFor?: (alias: string) => string | undefined } {
  if (isIntegration(input)) {
    return {
      accessor: createResourceTokenAccessor({ plugin: PLUGIN_NAME, integration: input }),
      integration: input,
      origin: MODELS_ORIGIN,
    }
  }
  const configured = input.gatewayUrl ?? MODELS_ORIGIN
  trustedOrigin(configured)
  const accessor =
    input.accessor ??
    createResourceTokenAccessor({
      plugin: PLUGIN_NAME,
      integration: input.integration,
      ...(input.manifest === undefined ? {} : { manifest: input.manifest }),
      ...(input.options === undefined ? {} : { options: input.options }),
    })
  return { accessor, integration: input.integration, origin: configured, ...(input.gatewayUrlFor === undefined ? {} : { gatewayUrlFor: input.gatewayUrlFor }) }
}

export function createTransport(input: Integration | ModelsTransportOptions, origin?: string): Transport {
  const resolved = accessorOf(isIntegration(input) ? input : origin === undefined ? input : { ...input, gatewayUrl: origin })
  const { accessor, integration } = resolved
  // The origin is validated once, here, and kept as a string; requests never parse a URL again.
  if (isIntegration(input)) trustedOrigin(origin ?? MODELS_ORIGIN)
  else if (origin !== undefined) trustedOrigin(origin)
  const base = isIntegration(input) ? (origin ?? MODELS_ORIGIN) : (origin ?? input.gatewayUrl ?? MODELS_ORIGIN)

  const account = async (alias: string, context: AccountContext = {}): Promise<Account | "needs_auth" | undefined> => {
    const integrationID = accountName(PLUGIN_NAME, alias)
    const connection = await integration.connection.active(integrationID).catch(() => undefined)
    if (connection) {
      if (connection.status) return "needs_auth"
      return { alias, integrationID, scope: scopeOf(connection), connection }
    }
    // No OpenCode sign-in: a managed host bridge or local broker may still issue a Models resource token.
    const token = await accessor.token(RESOURCE_AUDIENCE, { account: alias, ...(context.sessionID === undefined ? {} : { sessionID: context.sessionID }) })
    if (!token.ok) return token.code === "PERMISSION_DENIED" ? "needs_auth" : undefined
    return { alias, integrationID, scope: resourceScope(alias) }
  }

  /** Resolve the credential now through neutral resourceToken("models"), under the same deadline and cancellation. */
  const token = async (expected: Account, call: ResourceTokenCallOptions) => {
    if (expected.connection !== undefined) {
      const current = await integration.connection.active(expected.integrationID).catch(() => undefined)
      if (!current || current.status || scopeOf(current) !== expected.scope) throw new TransportError("auth_missing", false)
    }
    const resolvedToken = await accessor.token(RESOURCE_AUDIENCE, { account: expected.alias, ...call })
    if (!resolvedToken.ok) throw new TransportError("auth_missing", false)
    const value = resolvedToken.value.accessToken
    if (typeof value !== "string" || value.length === 0 || /[\r\n]/.test(value)) throw new TransportError("auth_missing", false)
    return value
  }

  const post = async (request: TransportRequest): Promise<TransportResponse> => {
    if (!reviewedPath(request.path)) throw new TransportError("path_refused", false)
    const originForAccount = resolved.gatewayUrlFor?.(request.account.alias) ?? base
    try {
      trustedOrigin(originForAccount)
    } catch {
      throw new TransportError("path_refused", false)
    }
    const url = originForAccount + request.path
    if (request.body.byteLength > request.maxRequestBytes) throw new TransportError("request_too_large", false)
    if (request.signal.aborted) throw new TransportError("cancelled", false)

    // One deadline and the caller's cancellation cover the credential lookup as well as the request.
    const deadline = AbortSignal.timeout(request.deadlineMs)
    const signal = AbortSignal.any([request.signal, deadline])
    const secret = await new Promise<string>((resolve, reject) => {
      const stop = () => reject(new TransportError(request.signal.aborted ? "cancelled" : "timeout", false))
      if (signal.aborted) return stop()
      signal.addEventListener("abort", stop, { once: true })
      token(request.account, {
        sessionID: request.sessionID,
        ...(request.traceparent === undefined ? {} : { traceparent: request.traceparent }),
        ...(request.tracestate === undefined ? {} : { tracestate: request.tracestate }),
        signal,
      })
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", stop))
    })
    const failure = (error: unknown, sent: boolean): TransportError => {
      if (error instanceof TransportError) return error
      if (request.signal.aborted) return new TransportError("cancelled", sent)
      if (deadline.aborted) return new TransportError("timeout", sent)
      if (!sent || NOT_SENT.test(codeOf(error))) return new TransportError("not_sent", false)
      return new TransportError("ambiguous", true)
    }
    const started = Date.now()
    let response: Response
    try {
      const headers: Record<string, string> = { authorization: `Bearer ${secret}`, "content-type": "application/json", accept: "application/json" }
      response = await fetch(url, {
        method: "POST",
        headers,
        body: Uint8Array.from(request.body),
        // Never follow: a followed redirect could carry the credential to another origin, and a POST must not be replayed.
        redirect: "manual",
        signal,
      })
    } catch (error) {
      throw failure(error, true)
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined)
      throw new TransportError("redirect", true)
    }
    const declared = Number(response.headers.get("content-length") ?? "NaN")
    if (Number.isFinite(declared) && declared > request.maxResponseBytes) {
      await response.body?.cancel().catch(() => undefined)
      throw new TransportError("response_too_large", true)
    }
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      if (response.body) {
        const reader = response.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > request.maxResponseBytes) {
            await reader.cancel().catch(() => undefined)
            throw new TransportError("response_too_large", true)
          }
          chunks.push(value)
        }
      }
    } catch (error) {
      throw failure(error, true)
    }
    const body = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      body.set(chunk, offset)
      offset += chunk.byteLength
    }
    const requestId = response.headers.get("x-router-request-id") ?? response.headers.get("x-request-id") ?? undefined
    const contentType = response.headers.get("content-type") ?? undefined
    return {
      status: response.status,
      ...(contentType ? { contentType: contentType.slice(0, 128) } : {}),
      ...(requestId && REQUEST_ID.test(requestId) ? { requestId } : {}),
      body,
      elapsedMs: Date.now() - started,
    }
  }

  return { account, post }
}
