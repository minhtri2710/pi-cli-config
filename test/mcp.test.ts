// The servers of the Pi CLI's mcp.json in a real Pi, with a made-up MCP server. Every credential is made up, and home and
// config folder are the test's own (`isolated.ts`).

import "./isolated.ts";
import assert from "node:assert/strict";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	sessionOf,
	type ThingId,
	until,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { Gives, makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	builtInPlugin,
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { CliConfig, CliMcp, type McpView } from "../contract.ts";
import { readServers } from "../src/cli-mcp.ts";
import { AGENT_DIR } from "./isolated.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILE = join(AGENT_DIR, "mcp.json");
const FAKE = { command: process.execPath, args: [fileURLToPath(new URL("./fake-mcp-server.ts", import.meta.url))] };
const WEB = { url: "http://127.0.0.1:9/mcp" };
/** Every made-up credential of this file: none may be found anywhere but in mcp.json. */
const SECRETS = {
	env: "fake-env-value-1111",
	header: "fake-header-value-2222",
	token: "sk-fake-token-3333",
	query: "fake-query-value-4444",
	oauth: "fake-client-secret-5555",
	field: "fake-field-value-6666",
};
const CARRIERS = {
	env: { ...FAKE, env: { FAKE_VALUE: SECRETS.env } },
	headers: { ...WEB, headers: { Authorization: `Bearer ${SECRETS.header}` } },
	args: { ...FAKE, args: [...FAKE.args, "--api-key", SECRETS.token] },
	query: { url: `${WEB.url}?token=${SECRETS.query}` },
	oauth: { ...WEB, oauth: { clientId: "me", clientSecret: SECRETS.oauth } },
	odd: { ...WEB, [SECRETS.field]: SECRETS.field },
};

let server: TestServer;
let h: TestHarness;
let owner: PagePerson;
let pi: WorkspaceId;
let global: ThingId;
let printed = "";

const root = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => server.host.root(fn, context);
const save = async (servers: unknown) => {
	await writeFile(`${FILE}.new`, typeof servers === "string" ? servers : JSON.stringify({ mcpServers: servers }));
	await rename(`${FILE}.new`, FILE);
};
type Ref = Reference<typeof CliMcp.contract>;
type At = { as?: PiRoamPrincipal; thing?: ThingId; workspace?: WorkspaceId };
/** Calls `fn` with a settings thing: the one at Global, held as the machine's owner, unless given. */
const settings = <T>(
	fn: (ref: Ref, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	{ as = owner, thing = global, workspace = pi }: At = {},
) =>
	server.host.root(
		async (ctx) => fn(await ctx.get(CliMcp.contract, { workspace, thing: thing as never }), ctx),
		context,
		{
			principal: as,
		},
	);
const turn = (on: boolean, at?: At) => settings((ref, ctx) => ref.setOn!({ on }, ctx), at);
const choose = (name: string, on: boolean, at?: At, program = true) =>
	settings((ref, ctx) => ref.choose!({ name, program, on }, ctx), at);
const shown = (what: string, done: (view: McpView) => boolean, at?: At): Promise<McpView> =>
	settings((ref) => until(ref.view!, done, within(what, context)), at);
const states = ({ servers }: McpView) => Object.fromEntries(servers.map(({ name, state }) => [name, state]));
/** The MCP servers Pi has at `workspace`, by name. */
const servers = (workspace = pi) =>
	root(async (ctx) => {
		const { answers } = await ctx.get(Gives, { workspace, callerKey: callerKeyOf(owner) });
		return Object.fromEntries(
			Object.entries(answers.value).flatMap(([thing, { kind, name }]) =>
				kind === McpServerKind.name ? [[name, thing as ThingId]] : [],
			),
		);
	});
const transportOf = (thing: ThingId) =>
	root(async (ctx) => {
		const ref = await ctx.get(McpServerKind.contract, { workspace: pi, thing: thing as never });
		return ref.transport?.value;
	});
const by = () => ({ kind: "person", person: owner.person }) as const;
/** Waits until Pi has no MCP server at `workspace`: a deleted thing's own cleanup runs after the delete. */
const none = async (workspace: WorkspaceId) => {
	while (Object.keys(await servers(workspace)).length > 0) await new Promise((resolve) => setTimeout(resolve, 50));
};
const byHand = (name: string, workspace = pi) =>
	root(async (ctx) => {
		const input = { transport: { kind: "http" as const, url: "http://127.0.0.1:9/by-hand" } };
		return (await makeThing(await ctx.get(Things, {}), McpServerKind, { workspace, name, input, by: by() }, ctx))
			.thing;
	});
const remove = (thing: ThingId) => root(async (ctx) => (await ctx.get(Things, {})).remove({ thing }, ctx));
/** A place below Pi, with settings of its own. */
const place = (name: string) =>
	root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: pi, name, input: {}, by: by() },
			ctx,
		);
		const { thing } = await makeThing(things, CliMcp, { workspace, name, input: {}, by: by() }, ctx);
		return { workspace, thing: thing as ThingId };
	});
/** What a script of the session's agent gives. */
const script = async (code: string) => {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage("ok"),
	]);
	await h.ask("run", context);
	const result = h.results().findLast(({ tool }) => tool === "codemode");
	assert.ok(result);
	return result;
};
const ECHO = 'return JSON.stringify(await tools.mcp__fake__echo({ text: "hi" }))';

before(async () => {
	for (const stream of [process.stdout, process.stderr]) {
		const write = stream.write;
		stream.write = ((chunk: string, ...rest: []) => {
			printed += chunk;
			return write.call(stream, chunk, ...rest);
		}) as typeof stream.write;
	}
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(server, context);
	[pi, global] = await root(async (ctx) => [
		await (await ctx.get(Things, {})).pi({}, ctx),
		(await until((await ctx.get(OneThing, { kind: CliMcp.name })).thing, (id) => id !== "", ctx)) as ThingId,
	]);
	h = await testHarness(server, { plugins: [ROOT, builtInPlugin("mcp")] }, context);
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
});
beforeEach(async () => {
	await turn(false);
	for (const { name, chosen, program } of (await shown("the settings", () => true)).servers)
		if (chosen) await choose(name, false, {}, program);
	await rm(FILE, { force: true });
	assert.deepEqual(await servers(), {});
});

it("refuses every form of a credential, quoting none, and takes a server without one", () => {
	const held = (entry: object) => {
		const checked = readServers(JSON.stringify({ mcpServers: { x: entry } }))?.get("x");
		assert.ok(checked);
		return checked;
	};
	for (const [name, entry] of Object.entries(CARRIERS)) {
		const checked = held(entry);
		assert.notEqual(checked.kind, "ok", name);
		for (const secret of Object.values(SECRETS)) assert.ok(!JSON.stringify(checked).includes(secret), name);
	}
	// Put together here: whole, they look like real keys to GitHub, which refuses the push.
	const HEX = "0123456789abcdef".repeat(3).slice(0, 40);
	const UUID = ["01234567", "89ab", "cdef", "0123", "456789abcdef"].join("-");
	const VARIABLE = ["$", "{NAME}"].join("");
	const long = "aB3dE5gH7jK9mN1pQ3sT5v";
	for (const entry of [
		{ url: "https://me:pw@example.com/mcp" },
		{ url: `https://example.com/s/${long}/mcp` },
		{ url: "https://example.com/0123456789abcdef0123456789abcdef" },
		{ url: `https://example.com/${VARIABLE}` },
		{ command: "npx", args: ["--token=abc"] },
		{ command: "npx", args: ["API_KEY=abc"] },
		{ command: "npx", args: ["--header", "Authorization: Bearer abc"] },
		{ command: "npx", args: [`${VARIABLE}/x`] },
		{ command: "npx", args: [`--id=${long}`] },
		{ command: "npx", args: ["postgres://me:pw@db/x"] },
		{ command: "npx", auth: "oauth" },
		...[
			["--header", "CONTEXT7_API_KEY: abc"],
			["--header=X-API-Key: abc"],
			["Authorization: Token abc"],
			["Cookie: session=abc"],
			["run", "--env=API_KEY=abc"],
			["run", "-e", "REGION=abc"],
			["GITHUB_PAT=abc"],
			["-c", "export API_KEY=abc; x"],
			["-c", "npx foo --api-key abc"],
			["--passphrase", "abc"],
			["--pat", "abc"],
			["--user", "me:pw"],
			["-u", "me:pw"],
			["Server=db;Password=abc"],
			["postgresql://app:p#ss@db/x"],
			["app:pw@tcp(db:3306)/x"],
			["--proxy", "me:pw@host:80"],
			["--login", "me:pw"],
			["--secretkey", "abc"],
			["--dbpass", "abc"],
			["--dsn=postgres%3A%2F%2Fme%3Apw%40db"],
			['{"apiKey":"abc"}'],
			[`sbp_${HEX}`],
			[`pat-na1-${UUID}`],
		].map((args) => ({ command: "npx", args })),
		{ command: "srv --token abc" },
		{ url: "https://example.com/mcp?dsn=postgres%3A%2F%2Fme%3Apw%40db" },
		{ url: "https://example.com/mcp#token=abc" },
		{ url: "https://example.com/mcp?authkey=abc" },
		{ url: "https://example.com/mcp;token=abc" },
		{ url: "https://example.com/mcp?access%5Ftoken=abc" },
		{ url: "https://example.com/a1b2c3d4e5f6g7h8i9j0k1l2/mcp" },
	])
		assert.equal(held(entry).kind, "secret", JSON.stringify(entry));
	for (const entry of [
		{ command: "npx", args: ["-y", "@modelcontextprotocol/server-everything@2026.1.2"], description: "All" },
		{ command: "/opt/homebrew/bin/semble", args: ["mcp", "--root", "/Users/me/Work"] },
		{ url: "https://mcp.example.com/mcp?project=website", enabled: true },
		{ url: "https://example.com/@me/server/mcp" },
		{ command: "deno", args: ["run", "npm:@scope/server@1.2.3", "--origin", "https://example.com:8080/mcp"] },
		{ command: "python3", args: ["-u", "/Users/me/keyboard/server.py", "--port=80", "--author", "me"] },
	])
		assert.equal(held(entry).kind, "ok", JSON.stringify(entry));
	for (const entry of [7, {}, { url: 7 }, { url: "https://example.com", type: "sse" }, { command: "x", cwd: "here" }])
		assert.equal(held(entry as object).kind, "invalid", JSON.stringify(entry));
	assert.equal(readServers("{"), undefined);
	assert.equal(readServers('{"mcpServers":[]}'), undefined);
	const pasted = readServers(JSON.stringify({ mcpServers: { [SECRETS.token]: WEB } }));
	assert.deepEqual(
		[...(pasted ?? [])],
		[["(entry 1)", { kind: "invalid", detail: "its name looks like a credential" }]],
	);
});

it("gives agents a server only while it is switched on and in the file", async () => {
	await save({ fake: FAKE, other: WEB });
	const view = await shown("the file", ({ servers }) => servers.length === 2);
	assert.equal(view.on, false);
	assert.deepEqual(states(view), { fake: "off", other: "off" });
	assert.equal((await script(ECHO)).isError, true);

	await turn(true);
	assert.deepEqual(await servers(), {}, "the switch alone adds none");
	await choose("fake", true);
	assert.deepEqual(Object.keys(await servers()), ["fake"]);
	assert.deepEqual(states(await shown("it on", () => true)), { fake: "used", other: "off" });
	await h.held((await servers()).fake as ThingId, () => true, context);
	const answer = await script(ECHO);
	assert.equal(answer.isError, false, answer.text);
	assert.match(answer.text, /fake says hi/);

	await turn(false);
	assert.deepEqual(await servers(), {});
	assert.equal((await script(ECHO)).isError, true);

	await turn(true);
	assert.deepEqual(Object.keys(await servers()), ["fake"]);
	await save({ other: WEB });
	await shown("it gone", ({ servers }) => servers.length === 1);
	assert.deepEqual(await servers(), {});
	await save({ fake: FAKE, other: WEB });
	const back = await shown("it back", ({ servers }) => servers.length === 2);
	assert.deepEqual(states(back), { fake: "off", other: "off" }, "back in the file, it waits for a person again");
});

it("follows an edit under the same id, but not from an address to a program", async () => {
	await save({ fake: WEB });
	await shown("the file", ({ servers }) => servers.length === 1);
	await turn(true);
	await assert.rejects(choose("fake", true, {}, true), /mcpChanged/, "not what the page showed");
	await choose("fake", true, {}, false);
	const { fake } = await servers();
	const next = { url: "http://127.0.0.1:9/next" };
	await save({ fake: next });
	while (JSON.stringify(await transportOf(fake as ThingId)) !== JSON.stringify({ kind: "http", ...next }))
		await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal((await servers()).fake, fake);

	await save({ fake: FAKE });
	await shown("the change", (now) => states(now).fake === "changed");
	assert.deepEqual(await servers(), {});
	await choose("fake", false);
	await choose("fake", true);
	assert.deepEqual(Object.keys(await servers()), ["fake"]);
});

it("leaves a server a person made as it is, and says which has the name", async () => {
	const mine = await byHand("Fake");
	const before = await transportOf(mine);
	await save({ Fake: FAKE, fake2: FAKE });
	await shown("the file", ({ servers }) => servers.length === 2);
	await turn(true);
	await choose("Fake", true);
	await choose("fake2", true);
	const view = await shown("both", () => true);
	assert.deepEqual(states(view), { Fake: "sameName", fake2: "used" });
	assert.equal((await servers()).Fake, mine);
	await save({});
	await shown("none", ({ servers }) => servers.length === 0);
	await turn(false);
	assert.deepEqual(await servers(), { Fake: mine });
	assert.deepEqual(await transportOf(mine), before);
	await remove(mine);
});

it("keeps what it has while the file is broken or gone, and the rest of the plugin works", async () => {
	await save({ fake: FAKE, wrong: 7, off: { ...FAKE, enabled: false } });
	await shown("the file", ({ servers }) => servers.length === 3);
	await turn(true);
	await choose("fake", true);
	assert.deepEqual(states(await shown("each", () => true)), { fake: "used", off: "disabled", wrong: "invalid" });
	const { fake } = await servers();
	for (const broken of ['{"mcpServers":{"fake"', "[]", undefined]) {
		if (broken === undefined) await rm(FILE);
		else await save(broken);
		const view = await shown("unread", ({ unread }) => unread);
		assert.equal(states(view).fake, "used");
		assert.equal((await servers()).fake, fake);
		const found = await root(async (ctx) => {
			const thing = await until((await ctx.get(OneThing, { kind: CliConfig.name })).thing, (id) => id !== "", ctx);
			return (await ctx.get(CliConfig.contract, { workspace: pi, thing: thing as never })).found!({}, ctx);
		});
		assert.equal(found.settingsFile, join(AGENT_DIR, "settings.json"));
		await save({ fake: FAKE });
		await shown("read", ({ unread }) => !unread);
	}
	await save({ fake: { ...FAKE, env: { A: "b" } } });
	assert.equal(states(await shown("kept", (now) => states(now).fake !== "used")).fake, "kept");
	assert.equal((await servers()).fake, fake);
});

it("uses a server at one place only, until its settings go or move", async () => {
	await save({ fake: FAKE });
	await shown("the file", ({ servers }) => servers.length === 1);
	const [a, b] = [await place("A"), await place("B")];
	await turn(true, a);
	await choose("fake", true, a);
	assert.deepEqual(Object.keys(await servers(a.workspace)), ["fake"]);
	assert.deepEqual(await servers(b.workspace), {});
	assert.deepEqual(await servers(), {});
	// Above and below at once: the nearer one is not added beside the one that comes down.
	await turn(true);
	await choose("fake", true);
	await turn(true, b);
	await choose("fake", true, b);
	assert.equal(states(await shown("b", () => true, b)).fake, "sameName");
	await turn(false);
	await turn(false, b);

	await remove(a.thing);
	await none(a.workspace);

	await turn(true, b);
	assert.deepEqual(Object.keys(await servers(b.workspace)), ["fake"]);
	await server.host.root(
		async (ctx) =>
			(await ctx.get(Workspace, { workspace: a.workspace })).moveThing!({ thing: b.thing, from: b.workspace }, ctx),
		context,
		{ principal: owner },
	);
	// Without anyone opening the page.
	await none(b.workspace);
	const moved = { workspace: a.workspace, thing: b.thing };
	const view = await shown("moved", ({ on }) => !on, moved);
	assert.deepEqual(states(view), { fake: "off" });
	assert.deepEqual(await servers(b.workspace), {});
	assert.deepEqual(await servers(a.workspace), {});
});

it("lets only an Admin of the place switch, and no agent; a program only who may use this machine", async () => {
	await save({ fake: FAKE, web: WEB });
	await shown("the file", ({ servers }) => servers.length === 2);
	const a = await place("Roles");
	const give = (one: PagePerson, role: "admin" | "none", workspace: WorkspaceId, thing: ThingId) =>
		server.host.root(
			async (ctx) => {
				const ref = await ctx.get(Workspace, { workspace });
				await ref.setRole!({ party: { kind: "person", person: one.person }, role, thing }, ctx);
			},
			context,
			{ principal: owner },
		);
	for (const rung of ["viewer", "editor"] as const) {
		const one = await person(server, { name: rung, in: [a.workspace], role: rung }, context);
		await assert.rejects(turn(true, { ...a, as: one }), rung);
		await assert.rejects(choose("fake", true, { ...a, as: one }), rung);
		// Admin of the settings thing alone, as its maker stays after losing the place.
		await give(one, "admin", a.workspace, a.thing);
		await assert.rejects(turn(true, { ...a, as: one }), /only an Admin/, rung);
	}
	// Also agents someone made Admin there.
	const session = sessionOf(a.workspace);
	await server.host.root(
		async (ctx) => {
			const ref = await ctx.get(Workspace, { workspace: a.workspace });
			await ref.setRole!({ party: { kind: "agent", session }, role: "admin" }, ctx);
		},
		context,
		{ principal: owner },
	);
	const agent = { kind: "worker", session } as PiRoamPrincipal;
	await assert.rejects(turn(true, { ...a, as: agent }));
	await assert.rejects(choose("fake", true, { ...a, as: agent }));
	assert.equal((await shown("unchanged", () => true, a)).on, false);
	const local = await person(server, { name: "local", in: [a.workspace], role: "admin" }, context);
	const device = await root(async (ctx) => (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value);
	await give(local, "none", pi, device);
	await turn(true, { ...a, as: local });
	await choose("web", true, { ...a, as: local }, false);
	await assert.rejects(choose("fake", true, { ...a, as: local }), /noProgram/);
	assert.deepEqual(Object.keys(await servers(a.workspace)), ["web"]);
	await turn(false, a);
	// From a place below, Global's are not switched.
	await assert.rejects(turn(true, { workspace: a.workspace }), /only an Admin/);
});

it("keeps every credential out of the page, the log and the database", async () => {
	await save({ ...CARRIERS, fake: FAKE });
	const view = await shown("the file", ({ servers }) => servers.length === 7);
	assert.deepEqual(states(view), {
		args: "secret",
		env: "env",
		fake: "off",
		headers: "secret",
		oauth: "secret",
		odd: "invalid",
		query: "secret",
	});
	await turn(true);
	for (const name of Object.keys(CARRIERS))
		for (const program of [true, false])
			await choose(name, true, {}, program).then(
				() => assert.fail(name),
				(error: Error) => {
					for (const secret of Object.values(SECRETS))
						assert.ok(!`${error.stack}${JSON.stringify(error)}`.includes(secret));
				},
			);
	await choose("fake", true);
	assert.deepEqual(Object.keys(await servers()), ["fake"]);
	const page = JSON.stringify(await shown("the page", () => true));
	const files = await readdir(server.dataDir, { recursive: true, withFileTypes: true });
	const texts = await Promise.all(
		files
			.filter((one) => one.isFile())
			.map((one) => readFile(join(one.parentPath, one.name), "latin1").catch(() => "")),
	);
	for (const [name, secret] of Object.entries(SECRETS)) {
		assert.ok(!page.includes(secret), `${name} on the page`);
		assert.ok(!printed.includes(secret), `${name} in the log`);
		assert.ok(!texts.some((text) => text.includes(secret)), `${name} in the data directory`);
	}
});

const archive = (workspace: WorkspaceId, archived: boolean) =>
	server.host.root(
		async (ctx) => (await ctx.get(Workspace, { workspace: pi })).archiveWorkspace!({ workspace, archived }, ctx),
		context,
		{ principal: owner },
	);

it("lets no archived place hold up the others, and catches up once it is back", async () => {
	await save({ fake: FAKE, web: WEB });
	await shown("the file", ({ servers }) => servers.length === 2);
	const [away, here] = [await place("Away"), await place("Here")];
	await turn(true, away);
	await choose("fake", true, away);
	await turn(true, here);
	await choose("web", true, here, false);
	await archive(away.workspace, true);
	await save({ web: WEB });
	await shown("it gone", ({ servers }) => servers.length === 1);
	await turn(false, here);
	assert.deepEqual(await servers(here.workspace), {});
	await archive(away.workspace, false);
	await shown("caught up", ({ servers }) => servers.length === 1, away);
	await none(away.workspace);
});

it("takes a server from an archived place once it is back, also when its settings moved on and were deleted", async () => {
	await save({ fake: FAKE });
	await shown("the file", ({ servers }) => servers.length === 1);
	const [old, next] = [await place("Old"), await place("Next")];
	await turn(true, old);
	await choose("fake", true, old);
	await server.host.root(
		async (ctx) =>
			(await ctx.get(Workspace, { workspace: next.workspace })).moveThing!(
				{ thing: old.thing, from: old.workspace },
				ctx,
			),
		context,
		{ principal: owner },
	);
	await archive(old.workspace, true);
	const moved = { workspace: next.workspace, thing: old.thing };
	await turn(true, moved);
	await choose("fake", true, moved);
	assert.equal(states(await shown("why", ({ on }) => on, moved)).fake, "oldPlace");
	assert.deepEqual(await servers(next.workspace), {});
	await remove(old.thing);
	await archive(old.workspace, false);
	await none(old.workspace);
});

it("carries a switch-off out when its caller goes away", async () => {
	const many = { one: FAKE, two: FAKE, three: FAKE };
	await save(many);
	await shown("the file", ({ servers }) => servers.length === 3);
	await turn(true);
	for (const name of Object.keys(many)) await choose(name, true);
	// Once it is saved, while the servers are being taken away.
	const caller = new AbortController();
	const off = server.host.root(
		async (ctx) =>
			(await ctx.get(CliMcp.contract, { workspace: pi, thing: global as never })).setOn!({ on: false }, ctx),
		withAbortSignal(caller.signal, context),
		{ principal: owner },
	);
	while (Object.keys(await servers()).length === 3) await new Promise((resolve) => setImmediate(resolve));
	caller.abort();
	await off.catch(() => {});
	await none(pi);
	assert.equal((await shown("off", () => true)).on, false);
});

it("has the same servers after a restart", async () => {
	await save({ fake: FAKE });
	await shown("the file", ({ servers }) => servers.length === 1);
	await turn(true);
	await choose("fake", true);
	const { fake } = await servers();
	await h.close(context);
	await writeFile(FILE, "{");
	server = await server.restart(context);
	assert.equal(states(await shown("unread", ({ unread }) => unread)).fake, "used");
	assert.equal((await servers()).fake, fake);
	await turn(false);
	assert.deepEqual(await servers(), {});
});

it("saves a switch-off at once while Pi's own MCP servers are off", async () => {
	await save({ fake: FAKE, web: WEB });
	await shown("the file", ({ servers }) => servers.length === 2);
	await turn(true);
	await choose("fake", true);
	await choose("web", true, {}, false);
	const { dataDir } = server;
	const start = async (leaveOut: string[]) => {
		await server.stop(context);
		server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER], dataDir, leaveOut }, context);
	};
	await start(["mcp"]);
	await turn(false);
	await start([]);
	await shown("off", ({ on, servers }) => !on && servers.length === 2);
	assert.deepEqual(await servers(), {});
});
