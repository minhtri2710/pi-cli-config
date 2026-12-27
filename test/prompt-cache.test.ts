// What a request sends stays the start of the next one's, whatever becomes of the hidden tools.
import assert from "node:assert/strict";
import { cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, type Message } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/changing-tools", import.meta.url));

it("keeps what was sent while hidden tools go, come back, are offered and hidden again, also over a restart", async (t) => {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-cli-config-")));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const changing = join(dir, "changing-tools");
	await cp(FIXTURE, changing, { recursive: true });
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => delete process.env.PI_CODING_AGENT_DIR);
	const settings = (mode: string) => writeFile(join(dir, "settings.json"), JSON.stringify({ codemode: { mode } }));
	await settings("only");
	const server = await testServer({ plugins: [ROOT, changing, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [ROOT, changing] }, context);
	t.after(() => h.close(context));

	let before: string[] = [];
	/** One request: the tools it declares and those its prompt lists for scripts. */
	const request = async () => {
		let sent: readonly Message[] = [];
		h.respond([
			({ messages }) => {
				sent = structuredClone(messages) as readonly Message[];
				return fauxAssistantMessage("ok");
			},
		]);
		await h.ask("hi", context);
		const now = sent.map((message) => JSON.stringify(message));
		assert.deepEqual(now.slice(0, before.length), before);
		before = now;
		const declared = new Set<string>();
		for (const message of sent) {
			if (message.role !== "system") continue;
			for (const { name } of message.toolsRemoved ?? [])
				assert.ok(declared.delete(name), `${name} was not declared`);
			for (const { name } of message.toolsAdded ?? []) declared.add(name);
		}
		const listed = [...(h.sections().get("codemode_only") ?? "").matchAll(/^## tools\.(\w+)\(args\)$/gm)];
		return {
			declared: ["one", "two"].filter((name) => declared.has(name)),
			listed: listed.map(([, name]) => name).filter((name) => name === "one" || name === "two"),
		};
	};
	const { tools } = globalThis as { tools?: (names: readonly string[], modelOnly?: boolean) => void };
	const both = ["one", "two"];

	assert.deepEqual(await request(), { declared: [], listed: both });
	tools!(["one"]);
	assert.deepEqual(await request(), { declared: [], listed: ["one"] });
	tools!(both);
	assert.deepEqual(await request(), { declared: [], listed: both });
	tools!(both, true);
	assert.deepEqual(await request(), { declared: both, listed: [] });
	tools!(both);
	assert.deepEqual(await request(), { declared: [], listed: both });
	await settings("on");
	assert.deepEqual(await request(), { declared: both, listed: [] });
	await settings("only");
	assert.deepEqual(await request(), { declared: [], listed: both });
	await h.restart(context);
	assert.deepEqual(await request(), { declared: [], listed: both });
});
