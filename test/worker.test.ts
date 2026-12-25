// The plugin in a real session worker, against a config folder the test writes.
import assert from "node:assert/strict";
import { cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { HarnessSettings } from "@earendil-works/pi-roam/v1/worker/harness";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/direct-tool", import.meta.url));

let dir: string;
let fixtures: string;
let server: TestServer;
let h: TestHarness;
const settings = (value: unknown) =>
	writeFile(join(dir, "settings.json"), typeof value === "string" ? value : JSON.stringify(value));

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "pi-cli-config-"));
	process.env.PI_CODING_AGENT_DIR = dir;
	await settings({
		codemode: { mode: "only" },
		steeringMode: "one-at-a-time",
		compaction: { reserveTokens: 1234, modelOverrides: { "faux/faux-1": { reserveTokens: 99 } } },
	});
	await writeFile(join(dir, "AGENTS.md"), "Answer in Vietnamese.\n");
	// Outside this plugin: plugins never lie inside one another.
	fixtures = await realpath(await mkdtemp(join(tmpdir(), "pi-cli-config-fixtures-")));
	const direct = join(fixtures, "direct-tool");
	await cp(FIXTURE, direct, { recursive: true });
	server = await testServer({ plugins: [ROOT, direct, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(server, { plugins: [ROOT, direct] }, context);
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
	delete process.env.PI_CODING_AGENT_DIR;
	await rm(dir, { recursive: true, force: true });
	await rm(fixtures, { recursive: true, force: true });
});

/** The names of the tools a request declares, its system messages replayed. */
function declared(messages: readonly Message[]): string[] {
	const names = new Set<string>();
	for (const message of messages) {
		if (message.role !== "system") continue;
		for (const { name } of message.toolsAdded ?? []) names.add(name);
		for (const { name } of message.toolsRemoved ?? []) names.delete(name);
	}
	return [...names];
}

async function request(): Promise<string[]> {
	let names: string[] = [];
	h.respond([
		(sent) => {
			names = declared(sent.messages);
			return fauxAssistantMessage("ok");
		},
	]);
	await h.ask("hi", context);
	return names;
}

it("hides the tools scripts can call and says how scripts call the rest", async () => {
	const names = await request();
	assert.ok(names.includes("codemode"));
	assert.ok(!names.includes("echo"));
	assert.ok(names.includes("model_only"));
	assert.match(h.sections().get("codemode_only") ?? "", /tools\.echo\(args\)\nSays the text back\./);
	assert.match(h.sections().get("pi_cli_instructions") ?? "", /Answer in Vietnamese\./);
});

it("still lets a script call a hidden tool", async () => {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code: 'return await tools.echo({ text: "x" })' })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("done"),
	]);
	await h.ask("run", context);
	const [result] = h.results().filter(({ tool }) => tool === "codemode");
	assert.equal(result?.isError, false);
	assert.match(result?.text ?? "", /echo:x/);
});

it("gives the queue mode and compaction, Pi Roam's own where unset", async () => {
	const run = (await h.host.registry(HarnessSettings, context)).value;
	assert.equal(run?.steeringMode, "one-at-a-time");
	assert.equal(run?.followUpMode, "all");
	assert.equal(run?.compaction?.reserveTokens, 1234);
	const [[key, override] = []] = Object.entries(run?.compaction?.modelOverrides ?? {});
	assert.match(key ?? "", /^[0-9a-f-]{36}\/faux-1$/);
	assert.deepEqual(override, { reserveTokens: 99 });
});

it("follows codemode.mode at the next request, keeping the last while the file is broken", async () => {
	await settings({ codemode: { mode: "on" } });
	assert.ok((await request()).includes("echo"));
	assert.equal(h.sections().get("codemode_only"), undefined);
	await settings("{");
	assert.ok((await request()).includes("echo"));
	await settings({ codemode: { mode: "only" } });
	assert.ok(!(await request()).includes("echo"));
});

it("hides tools in a request only when its prompt says so, though the mode changed in between", async () => {
	const world = globalThis as { between?: () => Promise<void> };
	const change = async (from: string, to: string) => {
		await settings({ codemode: { mode: from } });
		world.between = () => settings({ codemode: { mode: to } });
		try {
			const names = await request();
			return { hidden: !names.includes("echo"), told: h.sections().has("codemode_only") };
		} finally {
			delete world.between;
		}
	};
	assert.deepEqual(await change("on", "only"), { hidden: false, told: false });
	assert.deepEqual(await change("only", "on"), { hidden: true, told: true });
});

it("applies the queue mode and compaction once settings.json, broken at the worker's start, is whole", async () => {
	await settings("{");
	await h.restart(context);
	await h.harness(context);
	const run = await h.host.registry(HarnessSettings, context);
	assert.equal(run.value?.steeringMode, "all");
	await settings({
		steeringMode: "one-at-a-time",
		compaction: { reserveTokens: 1234, modelOverrides: { "faux/faux-1": { reserveTokens: 99 } } },
	});
	await request();
	assert.equal(run.value?.steeringMode, "one-at-a-time");
	assert.equal(run.value?.compaction?.reserveTokens, 1234);
	assert.deepEqual(Object.values(run.value?.compaction?.modelOverrides ?? {}), [{ reserveTokens: 99 }]);
	await settings({ steeringMode: "all" });
	await request();
	assert.equal(run.value?.steeringMode, "one-at-a-time");
});
