// Writes `capabilities.options` into package.json from the domain Options schema, so the manifest's form labels and
// the options the plugin loads cannot drift.
//
//   npm run manifest:options
//
// It edits exactly one key of the manifest, `capabilities.options`; every other byte of package.json is preserved.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { OPTIONS_JSON_SCHEMA } from "../src/domain/config.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const path = join(root, "package.json")
const pkg = JSON.parse(readFileSync(path, "utf8")) as { capabilities: { options: unknown } }
pkg.capabilities.options = OPTIONS_JSON_SCHEMA
writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`)
console.log("wrote options schema into package.json")
