// The canaries' malformed requests. Each breaks a rule the Models OpenAPI contract states, so Models must refuse it with
// a 4xx before any model runs; the canary passes when it does. Pure, no network, no key; the adapter itself can never
// build either body.

/** The API references the rules come from. */
export const SOURCES = {
  extractions: "https://models.example.com/v1/openapi.json#/components/schemas/ChatCompletionRequest",
  decisions: "https://models.example.com/v1/openapi.json#/components/schemas/DecisionRequest",
} as const

export type Endpoint = keyof typeof SOURCES

/** What each malformed request breaks, as the report states it. */
export const BREAKS: Readonly<Record<Endpoint, string>> = {
  extractions: "a chat request whose `messages` is not the required message list",
  decisions: "a decision request without the required `state`",
}

/** The malformed request body for an endpoint: otherwise a valid request for `model` on `state`. */
export function malformedBody(endpoint: Endpoint, model: string, state: string): Record<string, unknown> {
  return endpoint === "extractions"
    ? { model, messages: "not-a-list", response_format: { type: "json_schema" } }
    : { model, questions: { kind: { type: "choice", instructions: "Which document is this?" } } }
}

/** The malformed request, ready for the transport. */
export function malformedRequest(endpoint: Endpoint, model: string, state: string) {
  return { path: endpoint === "extractions" ? "/v1/chat/completions" : "/v1/systemone", body: new TextEncoder().encode(JSON.stringify(malformedBody(endpoint, model, state))) }
}
