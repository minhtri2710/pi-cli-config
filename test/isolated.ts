// Imported first by every test (the test command itself gives the run an empty home too): this process and the ones it starts see an empty home and
// an empty config folder of the test's own, never this machine's `~/.pi/agent` or its `PI_CODING_AGENT_DIR`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agentDir } from "../src/config.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-cli-config-")));
export const HOME = join(root, "home");
export const AGENT_DIR = join(root, "agent");
mkdirSync(HOME);
mkdirSync(AGENT_DIR);
process.env.HOME = HOME;
process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
process.env.SHELL = "/bin/sh";
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

// Refuses to run anywhere else, also where the variable is gone: its fallback is this home.
assert.ok(root.startsWith(realpathSync(tmpdir())));
assert.equal(homedir(), HOME);
assert.equal(agentDir(), AGENT_DIR);
assert.equal(agentDir({}), join(HOME, ".pi", "agent"));
