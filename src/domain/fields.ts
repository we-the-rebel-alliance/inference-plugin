import { createHash } from "node:crypto"
import { canonicalJson } from "@we-the-rebel-alliance/plugin-contract/manifest"
import * as z from "zod"
import { ExtractField, Key } from "./contracts.js"

/** A versioned field set: its field names, kinds and options are part of its version. */
export const FieldSet = z.strictObject({ fields: z.record(Key, ExtractField) }).describe("A versioned field set: its field names, kinds and options are part of its version.")
export type FieldSet = z.infer<typeof FieldSet>

/** The canonical SHA-256 digest of a field set's exact fields. */
export const fieldSetDigest = (set: FieldSet) => `sha256:${createHash("sha256").update(canonicalJson(set.fields)).digest("hex")}`
