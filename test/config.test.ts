import "./isolated.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { Agent, Message } from "@earendil-works/pi-roam/v1/worker";
import { hiddenTools, hiddenToolsText, withoutDeclarations } from "../src/codemode-only.ts";
import { agentDir, overridesFor, parseSettings, readContextFile } from "../src/config.ts";

it("takes only the settings it applies, and only valid values", () => {
	assert.deepEqual(
		parseSettings(
			JSON.stringify({
				codemode: { mode: "only" },
				steeringMode: "one-at-a-time",
				followUpMode: "sometimes",
				compaction: {
					enabled: true,
					reserveTokens: 100,
					keepRecentTokens: -1,
					modelOverrides: { "a/b": {}, "a/c": { reserveTokens: 5 } },
				},
				apiKey: "x",
			}),
		),
		{
			codemodeOnly: true,
			steeringMode: "one-at-a-time",
			compaction: { enabled: true, reserveTokens: 100, modelOverrides: { "a/c": { reserveTokens: 5 } } },
		},
	);
	assert.deepEqual(parseSettings("{}"), { codemodeOnly: false });
	assert.throws(() => parseSettings("{"));
});

it("keys model overrides by the id of every provider of their type", () => {
	const five = { reserveTokens: 5 };
	assert.deepEqual(
		overridesFor({ "a/x/y": five, "ab/z": five }, [
			{ id: "1", type: "a" },
			{ id: "2", type: "a" },
			{ id: "3", type: "c" },
		]),
		{ "1/x/y": five, "2/x/y": five },
	);
});

it("finds the config folder", () => {
	assert.equal(agentDir({ PI_CODING_AGENT_DIR: "/x" }), "/x");
	assert.match(agentDir({}), /\/\.pi\/agent$/);
});

it("takes the first context file, passing over a folder of that name", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pi-cli-config-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	assert.equal(readContextFile(dir), undefined);
	await mkdir(join(dir, "AGENTS.override.md"));
	await writeFile(join(dir, "AGENTS.md"), "Be brief.\n");
	await writeFile(join(dir, "CLAUDE.md"), "Not this.\n");
	assert.deepEqual(readContextFile(dir), { path: join(dir, "AGENTS.md"), text: "Be brief." });
});

it("keeps a one-shot subagent's reply tool offered", () => {
	const tools = ["codemode", "bash", "reply", "handoff"].map((name) => ({ name }));
	const agent = { tools, callable: tools.slice(0, 3) } as unknown as Pick<Agent, "tools" | "callable">;
	assert.deepEqual(
		hiddenTools(agent).map(({ name }) => name),
		["bash"],
	);
});

it("drops a later message that only changed hidden tools", () => {
	const tool = (name: string) => ({ name, description: "", parameters: {} });
	const sections = { codemode_only: hiddenToolsText([tool("bash")] as never) };
	const messages = [
		{ role: "system", content: "base", sections, toolsAdded: [tool("codemode"), tool("bash")], timestamp: 0 },
		{ role: "user", content: "hi", timestamp: 1 },
		{ role: "system", content: "", toolsRemoved: [{ name: "bash" }], timestamp: 2 },
	] as unknown as Message[];
	const kept = withoutDeclarations(messages);
	assert.deepEqual(kept, [
		{ role: "system", content: "base", sections, toolsAdded: [tool("codemode")], timestamp: 0 },
		messages[1],
	]);
	const unlisted = messages.map((message) => (message.role === "system" ? { ...message, sections: {} } : message));
	assert.equal(withoutDeclarations(unlisted), unlisted);
});

it("declares an offered tool anew when its definition changes", () => {
	const tool = (description: string) => ({ name: "handoff", description, parameters: {} });
	const sections = { codemode_only: hiddenToolsText([{ ...tool(""), name: "bash" }] as never) };
	const messages = [
		{ role: "system", content: "", sections, toolsAdded: [tool("old")], timestamp: 0 },
		{ role: "system", content: "", toolsAdded: [tool("new")], toolsRemoved: [{ name: "handoff" }], timestamp: 1 },
	] as unknown as Message[];
	assert.deepEqual(withoutDeclarations(messages), messages);
});

it("does not wait for a pipe in place of a file", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pi-cli-config-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	for (const name of ["AGENTS.md", "settings.json"]) spawnSync("mkfifo", [join(dir, name)]);
	// In a process of its own: a read that waits stops the whole process.
	const code = `import(${JSON.stringify(new URL("../src/config.ts", import.meta.url).href)}).then((m) => console.log(JSON.stringify(m.findConfig(process.argv[1]))))`;
	const { stdout } = spawnSync(process.execPath, ["-e", code, dir], { encoding: "utf8", timeout: 10_000 });
	assert.deepEqual(JSON.parse(stdout || "null"), {
		settingsFile: join(dir, "settings.json"),
		unreadAgentsFile: join(dir, "AGENTS.md"),
	});
});
