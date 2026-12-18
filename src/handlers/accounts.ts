import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { refusal, RegisterError, type MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountDetailsFor } from "../accounts.js"
import type { HandlerDeps } from "./deps.js"
import { EMPTY_INPUT } from "./schemas.js"

// `accounts_list`: every configured Inference account alias, in the options' order, without mutating active credentials
// or resolving the Models credential.

const DESCRIPTION =
  "List every configured Inference account alias with its integration, non-secret connection details and whether its sign-in is active. It reads no key and calls no provider."

const ACCOUNTS_LIST_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    accounts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          account: { type: "string", minLength: 1 },
          integration: { type: "string", minLength: 1 },
          credentialID: { type: "string", minLength: 1 },
          label: { type: "string", minLength: 1 },
          active: { type: "boolean" },
        },
        required: ["account", "integration", "active"],
        additionalProperties: false,
      },
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["accounts", "trust"],
  additionalProperties: false,
}

export function accountsListHandler(deps: HandlerDeps): MethodHandler {
  return {
    description: DESCRIPTION,
    input: EMPTY_INPUT,
    output: ACCOUNTS_LIST_OUTPUT,
    async run(raw) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new RegisterError(refusal("INPUT_INVALID", "accounts_list input must be an object", "Pass {} with no extra fields."))
      }
      const extra = Object.keys(raw)
      if (extra.length > 0) {
        throw new RegisterError(refusal("INPUT_INVALID", `accounts_list takes no input fields; remove ${extra.join(", ")}`, "Pass {} with no extra fields."))
      }
      const accounts = await Promise.all(deps.profiles.map((profile) => accountDetailsFor(deps.integration, profile.alias)))
      return { accounts, trust: TRUST }
    },
  }
}
