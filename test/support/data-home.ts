// The contract's event log lives under XDG_DATA_HOME, and every status list writes there. Point the whole test run at a
// throwaway data root, so no test appends to the developer's own log. The one test that reads the log back sets its own
// root for its duration. Loaded before every test file by `[test] preload`.
import { rmSync } from "node:fs"
import { afterAll } from "bun:test"
import { tempRoot } from "./temp.js"

const root = tempRoot("data-home")
process.env["XDG_DATA_HOME"] = root
afterAll(() => rmSync(root, { recursive: true, force: true }))
