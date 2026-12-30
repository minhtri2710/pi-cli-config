// The plugin in a real session worker, against a config folder the test writes.
import "./isolated.ts";
import assert from "node:assert/strict";
import { chmod, cp, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { HarnessSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { CliConfig, type Found, type Switches } from "../contract.ts";
import { AGENT_DIR } from "./isolated.ts";

type Edit = {
	found(args: object, ctx: Ctx<PiRoamPrincipal>): Promise<Found>;
	set(args: Partial<Switches>, ctx: Ctx<PiRoamPrincipal>): Promise<unknown>;
};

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
	process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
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

/** Runs `run` on the seeded thing as the machine's owner. */
async function asOwner<T>(run: (edit: Edit, ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return server.host.root(
		async (ctx) => {
			const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
			const one = await ctx.get(OneThing, { kind: CliConfig.name });
			const thing = await until(one.thing, (id) => id !== "", within("thing", ctx));
			const ref = await ctx.get(CliConfig.contract, { workspace, thing: thing as never });
			return run(withTicks(ref, "edit") as unknown as Edit, ctx);
		},
		context,
		{ principal: await owner(server, context) },
	);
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

it("tells Settings what the files say", async () => {
	const found = await asOwner((edit, ctx) => edit.found({}, ctx));
	assert.equal(found.agentsFile, join(dir, "AGENTS.md"));
	assert.deepEqual(found.settings, { codemodeOnly: true, byModel: [] });
	await settings("{");
	assert.equal((await asOwner((edit, ctx) => edit.found({}, ctx))).settings, undefined);
	await settings({ codemode: { mode: "only" } });
});

it("tells Settings which context file can't be read, and the rest", async () => {
	await settings({ codemode: { mode: "only" } });
	const override = join(dir, "AGENTS.override.md");
	await writeFile(override, "Not for you.\n");
	await chmod(override, 0o000);
	try {
		const found = await asOwner((edit, ctx) => edit.found({}, ctx));
		assert.equal(found.unreadAgentsFile, override);
		assert.equal(found.agentsFile, undefined);
		assert.deepEqual(found.settings, { codemodeOnly: true, byModel: [] });
	} finally {
		await rm(override);
	}
	assert.equal((await asOwner((edit, ctx) => edit.found({}, ctx))).unreadAgentsFile, undefined);
});

it("leaves each part switched off to Pi Roam, in the running session", async () => {
	const run = await h.host.registry(HarnessSettings, context);
	const set = (change: Partial<Switches>) => asOwner((edit, ctx) => edit.set(change, ctx));
	await set({ queueModes: false });
	await until(run, (now) => now?.steeringMode === "all", within("queue modes", context));
	assert.equal(run.value?.compaction?.reserveTokens, 1234);
	await set({ compaction: false, codeMode: false, agentsFile: false });
	await until(run, (now) => now?.compaction === undefined, within("compaction", context));
	assert.ok((await request()).includes("echo"));
	assert.equal(h.sections().get("pi_cli_instructions"), undefined);
	assert.equal(h.sections().get("codemode_only"), undefined);
	await set({ queueModes: true, compaction: true, codeMode: true, agentsFile: true });
	await until(run, (now) => now?.compaction?.reserveTokens === 1234, within("compaction", context));
	assert.equal(run.value?.steeringMode, "one-at-a-time");
	assert.ok(!(await request()).includes("echo"));
	assert.match(h.sections().get("pi_cli_instructions") ?? "", /Answer in Vietnamese\./);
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
