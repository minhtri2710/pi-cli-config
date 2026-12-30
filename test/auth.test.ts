// The API keys of the Pi CLI's auth.json in a real Pi. Every key and token is made up, and home and config folder are the
// test's own (`isolated.ts`).

import "./isolated.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	sessionOf,
	until,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, OneThing, Things, thingIdFor } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CliConfig, CliProvider, type Models } from "../contract.ts";
import { parseLogins } from "../src/cli-auth.ts";
import { AGENT_DIR, HOME } from "./isolated.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MODELS = join(AGENT_DIR, "models.json");
const AUTH = join(AGENT_DIR, "auth.json");
const SECRETS = [
	"sk-fake-auth-1111",
	"sk-fake-auth-2222",
	"sk-fake-auth-3333",
	"fake-access-4444",
	"fake-refresh-5555",
];
const [KEY, NEXT, VARIABLE, ACCESS, REFRESH] = SECRETS as [string, string, string, string, string];
const ENTRY = { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "m1" }] };
const api = (key: string) => ({ type: "api_key", key });
const OAUTH = { type: "oauth", access: ACCESS, refresh: REFRESH, expires: 1 };

let server: TestServer;
let owner: PagePerson;
let printed = "";

const root = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => server.host.root(fn, context);
const save = async (file: string, value: unknown) => {
	await writeFile(`${file}.new`, typeof value === "string" ? value : JSON.stringify(value));
	await rename(`${file}.new`, file);
};
const settings = <T>(fn: (ref: Reference<typeof CliConfig.contract>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
	root(async (outer) => {
		const thing = await until((await outer.get(OneThing, { kind: CliConfig.name })).thing, (id) => id !== "", outer);
		const workspace = await (await outer.get(Things, {})).pi({}, outer);
		return server.host.root(
			async (ctx) => fn(await ctx.get(CliConfig.contract, { workspace, thing: thing as never }), ctx),
			context,
			{ principal: owner },
		);
	});
const turn = (on: { models?: boolean; auth?: boolean }) =>
	settings(async (ref, ctx) => {
		if (on.models !== undefined) await ref.setModels!({ on: on.models }, ctx);
		if (on.auth !== undefined) await ref.setAuth!({ on: on.auth }, ctx);
	});
const shown = (what: string, done: (models: Models) => boolean): Promise<Models> =>
	settings((ref) => until(ref.models!, done, within(what, context)));
const states = ({ entries }: Models) => Object.fromEntries(entries.map(({ name, state }) => [name, state]));
/** The auth a session's agents get for a request of entry `name`. */
const authorize = async (name: string) => (await authorizeWhole(name)).auth;
const authorizeWhole = async (name: string) => {
	const [workspace, thing] = await root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const by = { kind: "person", person: owner.person } as const;
		const made = await makeWorkspace(things, SessionWorkspace, { workspace: pi, name: "S", input: {}, by }, ctx);
		return [made.workspace, thingIdFor(pi, CliProvider, name)] as const;
	});
	return server.host.root(
		async (ctx) => (await ctx.get(CliProvider.contract, { workspace, thing: thing as never })).authorize!({}, ctx),
		context,
		{ principal: { kind: "worker", session: sessionOf(workspace) } },
	);
};
const refused = (name: string) =>
	authorize(name).then(
		() => assert.fail("refused"),
		(error: Error) => error.message,
	);

before(async () => {
	await writeFile(join(HOME, ".profile"), `export FAKE_AUTH_KEY=${VARIABLE}\n`);
	for (const stream of [process.stdout, process.stderr]) {
		const write = stream.write;
		stream.write = ((chunk: string, ...rest: []) => {
			printed += chunk;
			return write.call(stream, chunk, ...rest);
		}) as typeof write;
	}
});
beforeEach(async () => {
	await rm(MODELS, { force: true });
	await rm(AUTH, { force: true });
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(server, context);
});
afterEach(async () => {
	await server.close(context);
});
after(() => {
	for (const secret of SECRETS) assert.ok(!printed.includes(secret), "none in the log");
});

it("reads which logins there are, and nothing from a broken file", () => {
	assert.deepEqual(parseLogins(JSON.stringify({ a: api(KEY), b: OAUTH, c: { type: "api_key" }, d: 3 })), {
		a: { kind: "key", key: KEY },
		b: { kind: "oauth" },
	});
	for (const broken of ["", "[]", "3", `{"a": {"key": "${KEY}"`]) assert.equal(parseLogins(broken), undefined);
});

it("uses auth.json's key for an entry without one, only once switched on, read anew for each request", async () => {
	await save(MODELS, { providers: { bare: ENTRY, own: { ...ENTRY, apiKey: NEXT }, variable: ENTRY } });
	await save(AUTH, { bare: api(KEY), own: api(KEY), variable: api("$FAKE_AUTH_KEY") });
	const before = await stat(AUTH);
	await turn({ models: true });
	assert.deepEqual(states(await shown("off at first", ({ auth }) => !auth)), {
		bare: "noKey",
		own: "used",
		variable: "noKey",
	});
	await turn({ auth: true });
	assert.deepEqual(states(await shown("on", ({ auth }) => auth)), { bare: "used", own: "used", variable: "used" });
	assert.equal((await authorize("bare")).apiKey, KEY);
	assert.equal((await authorize("own")).apiKey, NEXT, "its own key first");
	assert.equal((await authorize("variable")).apiKey, VARIABLE);
	assert.deepEqual(
		[(await stat(AUTH)).mtimeMs, (await stat(AUTH)).ino],
		[before.mtimeMs, before.ino],
		"never written",
	);

	await save(AUTH, { bare: api(NEXT) });
	assert.equal((await authorize("bare")).apiKey, NEXT);
	await shown("the key gone", (models) => states(models).variable === "noKey");
	await turn({ auth: false });
	assert.deepEqual(states(await shown("off", ({ auth }) => !auth)), { bare: "noKey", own: "used", variable: "noKey" });
	await assert.rejects(authorize("bare"));
});

it("gives a new key only with the address of the same moment", async () => {
	const at = (port: number) => ({ providers: { bare: { ...ENTRY, baseUrl: `http://127.0.0.1:${port}/v1` } } });
	await save(MODELS, at(9));
	await save(AUTH, { bare: api(KEY) });
	await turn({ models: true, auth: true });
	for (const [port, key] of [
		[10, NEXT],
		[11, KEY],
		[12, NEXT],
	] as const) {
		await save(MODELS, at(port));
		await save(AUTH, { bare: api(key) });
		const { auth, env } = await authorizeWhole("bare");
		assert.equal(auth.apiKey, key);
		assert.ok(JSON.stringify(env).includes(`127.0.0.1:${port}/`), JSON.stringify(env));
	}
	// The address may have changed too, where it can't be read.
	await save(MODELS, "{");
	assert.equal((await authorize("bare")).apiKey, NEXT, "the last good state");
	await save(AUTH, { bare: api(KEY) });
	assert.match(
		await refused("bare"),
		/^The key of bare in auth\.json changed while it was being read: nothing was sent\./,
	);
	await save(MODELS, at(13));
	const { auth, env } = await authorizeWhole("bare");
	assert.equal(auth.apiKey, KEY);
	assert.ok(JSON.stringify(env).includes("127.0.0.1:13/"));
});

it("still gives an unchanged key when auth.json could not be read for a moment", async () => {
	await save(MODELS, { providers: { bare: ENTRY } });
	await save(AUTH, { bare: api(KEY) });
	await turn({ models: true, auth: true });
	const { readFileSync } = fs;
	let reads = 0;
	const reading = mock.method(fs, "readFileSync", ((path: string, ...rest: []) =>
		path === AUTH && ++reads === 1 ? "{" : readFileSync(path, ...rest)) as typeof readFileSync);
	syncBuiltinESMExports();
	try {
		assert.equal((await authorize("bare")).apiKey, KEY);
		assert.ok(reads > 1, "half written once, then whole");
	} finally {
		reading.mock.restore();
		syncBuiltinESMExports();
	}
});

it("goes off with the models, and comes back only when switched on again", async () => {
	await save(MODELS, { providers: { bare: ENTRY } });
	await save(AUTH, { bare: api(KEY) });
	await turn({ models: true, auth: true });
	await turn({ models: false });
	await turn({ models: true });
	const models = await shown("on again", ({ on }) => on);
	assert.equal(models.auth, false);
	assert.deepEqual(states(models), { bare: "noKey" });
	await turn({ models: false, auth: true });
	assert.equal((await shown("both off", ({ on }) => !on)).auth, false, "not without the models");
});

it("names OAuth logins, and uses none of their tokens", async () => {
	await save(MODELS, { providers: { signed: ENTRY } });
	await save(AUTH, { signed: OAUTH, anthropic: OAUTH, openai: api(KEY) });
	await turn({ models: true, auth: true });
	const models = await shown("the logins", ({ oauth }) => oauth.length > 0);
	assert.deepEqual(models.oauth, ["anthropic", "signed"]);
	assert.deepEqual(states(models), { signed: "oauth" });
	await assert.rejects(authorize("signed"));
});

it("keeps what was made while auth.json is broken, refusing a request without quoting it", async () => {
	await save(MODELS, { providers: { bare: ENTRY } });
	await save(AUTH, { bare: api(KEY) });
	await turn({ models: true, auth: true });
	assert.equal((await authorize("bare")).apiKey, KEY);
	await save(AUTH, `{"bare": {"type": "api_key", "key": "${KEY}`);
	assert.deepEqual(states(await shown("broken", ({ authUnread }) => authUnread)), { bare: "used" });
	assert.equal(await refused("bare"), "The Pi CLI's auth.json can't be read now.");
	server = await server.restart(context);
	await shown("after a restart", ({ authUnread }) => authUnread);
	await save(AUTH, { bare: api(NEXT) });
	await shown("whole again", (models) => states(models).bare === "used");
	assert.equal((await authorize("bare")).apiKey, NEXT);
});

it("keeps keys and tokens out of the page and every stored file", async () => {
	await save(MODELS, { providers: { bare: ENTRY, signed: ENTRY } });
	await save(AUTH, { bare: api(KEY), signed: OAUTH, other: api(VARIABLE) });
	await turn({ models: true, auth: true });
	assert.equal((await authorize("bare")).apiKey, KEY);
	const texts = [JSON.stringify(await shown("the page", () => true))];
	for (const file of await readdir(server.dataDir, { recursive: true, withFileTypes: true }))
		if (file.isFile()) texts.push(await readFile(join(file.parentPath, file.name), "latin1").catch(() => ""));
	assert.ok(texts.length > 5);
	for (const secret of SECRETS) assert.ok(!texts.some((text) => text.includes(secret)));
});
