// The Pi CLI's models.json in a real Pi: its entries as model providers, their requests, and where their keys go. Every
// key is made up, and home and config folder are the test's own (`isolated.ts`).

import "./isolated.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
	type Ctx,
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	sessionOf,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { CompatibleKind, ModelProvider, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { Gives, makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	modelProviderCases,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CliConfig, CliProvider, type Models } from "../contract.ts";
import { fakeEndpoint } from "./fake-endpoint.ts";
import { AGENT_DIR, HOME } from "./isolated.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILE = join(AGENT_DIR, "models.json");
/** Every made-up secret of this file: none may be found anywhere but in a request. */
const SECRETS = {
	literal: "sk-fake-literal-1111",
	variable: "sk-fake-variable-2222",
	command: "sk-fake-command-3333",
	header: "fake-header-4444",
	bad: "sk-fake-bad-5555",
};

let endpoint: Awaited<ReturnType<typeof fakeEndpoint>>;
let server: TestServer;
let owner: PagePerson;
let printed = "";
const { write } = process.stderr;
const writeOut = process.stdout.write;

const root = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => server.host.root(fn, context);
const save = async (providers: unknown) => {
	await writeFile(`${FILE}.new`, typeof providers === "string" ? providers : JSON.stringify({ providers }));
	await rename(`${FILE}.new`, FILE);
};
const entry = (more: object = {}) => ({
	baseUrl: endpoint.url,
	api: "openai-completions",
	apiKey: SECRETS.literal,
	models: [{ id: "m1" }],
	...more,
});
type Settings = Reference<typeof CliConfig.contract>;
/** Calls `fn` with the settings thing, held as `principal`: the machine's owner unless given. */
const settings = <T>(fn: (ref: Settings, ctx: Ctx<PiRoamPrincipal>) => Promise<T>, principal: PagePerson = owner) =>
	root(async (outer) => {
		const thing = await until((await outer.get(OneThing, { kind: CliConfig.name })).thing, (id) => id !== "", outer);
		const workspace = await (await outer.get(Things, {})).pi({}, outer);
		return server.host.root(
			async (ctx) => fn(await ctx.get(CliConfig.contract, { workspace, thing: thing as never }), ctx),
			context,
			{ principal },
		);
	});
const turn = (on: boolean) => settings((ref, ctx) => ref.setModels!({ on }, ctx));
/** Waits until the page's part says `done`. */
const shown = (what: string, done: (models: Models) => boolean): Promise<Models> =>
	settings((ref) => until(ref.models!, done, within(what, context)));
const states = ({ entries }: Models) => Object.fromEntries(entries.map(({ name, state }) => [name, state]));
/** The model providers in Pi, by name. */
const providers = () =>
	root(async (ctx) => {
		const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
		const { answers } = await ctx.get(Gives, { workspace, callerKey: callerKeyOf(owner) });
		return Object.fromEntries(
			Object.entries(answers.value).flatMap(([thing, answer]) => {
				const provider = idOf(ModelProvider, { ...answer, thing: thing as ThingId });
				return provider === undefined ? [] : [[answer.name, provider]];
			}),
		) as Record<string, ProviderId>;
	});
let asked = 0;
/** Asks model `model` of `provider` in a new session's real worker; what the session kept of its answer. */
const ask = async (provider: ProviderId, model = "m1") => say(await newSession(provider, model));
const newSession = (provider: ProviderId, model = "m1") =>
	root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: await things.pi({}, ctx),
				name: `Session ${++asked}`,
				input: { model: { provider, model: ids.model(model), thinking: "off" } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return sessionOf(made.workspace);
	});
/** Asks in `session`; the last answer it has then. */
const say = (session: SessionId) =>
	root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session });
		const before = endpoint.requests.length;
		const author = { kind: "plugin", plugin: "test", name: "Test" } as never;
		await control.send({ text: "Hi", author, requestId: `${++asked}` }, ctx);
		for (let tries = 0; tries < 200; tries++) {
			const { state, answers } = await control.answer({}, ctx);
			if (state === "idle" && (answers.length > 0 || endpoint.requests.length > before)) return answers.at(-1)?.text;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error("no answer");
	});
/** Adds a compatible endpoint as a person does. */
const byHand = (name: string, baseUrl: string) =>
	root(async (ctx) => {
		const things = await ctx.get(Things, {});
		// Its key needs the vault, which a new Pi makes a moment after its start.
		await until((await ctx.get(OneThing, { kind: FileVaultKind.name })).thing, (id) => id !== "", ctx);
		const signIns = await ctx.get(CredentialSignIns, { person: owner.person });
		const credential = { type: "api_key", key: "sk-fake-by-hand" } as const;
		const attempt = await signIns.hold({ flow: flowOf(CompatibleKind), credential }, ctx);
		const { thing } = await makeThing(
			things,
			CompatibleKind,
			{
				workspace: await things.pi({}, ctx),
				name,
				input: { connection: { api: "openai-completions", baseUrl }, attempt },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return thing;
	});
/** Every file below `dir` that holds one of the secrets. */
const leaks = async (dir: string): Promise<string[]> => {
	const files = await readdir(dir, { recursive: true, withFileTypes: true });
	const found: string[] = [];
	for (const file of files) {
		if (!file.isFile()) continue;
		const text = await readFile(join(file.parentPath, file.name), "latin1").catch(() => "");
		for (const [name, secret] of Object.entries(SECRETS))
			if (text.includes(secret)) found.push(`${file.name}: ${name}`);
	}
	return found;
};

before(async () => {
	await writeFile(join(HOME, ".profile"), `export FAKE_KEY=${SECRETS.variable}\n`);
	await writeFile(join(HOME, "key.txt"), `${SECRETS.command}\n`);
	endpoint = await fakeEndpoint();
	process.stderr.write = ((chunk: string, ...rest: []) => {
		printed += chunk;
		return write.call(process.stderr, chunk, ...rest);
	}) as typeof write;
	process.stdout.write = ((chunk: string, ...rest: []) => {
		printed += chunk;
		return writeOut.call(process.stdout, chunk, ...rest);
	}) as typeof writeOut;
});
after(() => endpoint.close());
/** Starts the test's server; with `more`, in place of the one it had. */
const start = async (more: object = {}) => {
	await server?.close(context);
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER], ...more }, context);
	owner = await machineOwner(server, context);
};
beforeEach(async () => {
	await rm(FILE, { force: true });
	endpoint.requests.length = 0;
	await start();
});
afterEach(async () => {
	await server.close(context);
});

it("adds nothing until it is switched on, then each entry; follows edits; takes all away when switched off", async () => {
	await save({ mine: entry() });
	const { on, file, entries } = await shown("the settings", () => true);
	assert.deepEqual({ on, file, entries }, { on: false, file: FILE, entries: [] });
	assert.deepEqual(await providers(), {});
	await turn(true);
	const { mine } = await providers();
	assert.ok(mine);
	assert.equal(await ask(mine), "Hello.");

	await save({
		mine: entry({ models: [{ id: "m2" }] }),
		other: entry({ baseUrl: endpoint.url.replace("127.0.0.1", "localhost") }),
	});
	await shown("the edit", (models) => states(models).other === "used");
	await root(async (ctx) => {
		const at = { workspace: await (await ctx.get(Things, {})).pi({}, ctx), thing: mine as never };
		const { models } = await ctx.get(CliProvider.contract, at);
		await until(
			models,
			({ rows }) => rows.map(({ model }) => model).join() === "m2",
			within("the new model", context),
		);
	});
	await save({ other: entry() });
	await shown("the entry gone", (models) => states(models).mine === undefined);
	await turn(true);
	assert.deepEqual(Object.keys(await providers()), ["other"]);

	await save({ mine: entry() });
	await shown("the entry back", (models) => states(models).mine === "used");
	await turn(true);
	assert.deepEqual(await providers(), { mine }, "the same thing: a choice of its models works again");
	await turn(false);
	assert.deepEqual(await providers(), {});
	assert.deepEqual((await shown("off", ({ on }) => !on)).entries, []);
});

it("sends a literal key, a variable, a command's output and headers, each resolved for the request", async () => {
	await save({
		literal: entry(),
		// biome-ignore lint/suspicious/noTemplateCurlyInString: pi's own syntax.
		variable: entry({ apiKey: "${FAKE_KEY}", headers: { "x-team": SECRETS.header } }),
		command: entry({ apiKey: `!cat "$HOME/key.txt"`, authHeader: true }),
	});
	await turn(true);
	const made = await providers();
	for (const name of ["literal", "variable", "command"] as const) {
		assert.equal(await ask(made[name]!), "Hello.", name);
		assert.equal(endpoint.requests.at(-1)?.headers.authorization, `Bearer ${SECRETS[name]}`, name);
	}
	assert.equal(endpoint.requests.find(({ headers }) => headers["x-team"])?.headers["x-team"], SECRETS.header);
	await writeFile(join(HOME, "key.txt"), "sk-fake-next\n");
	assert.equal(await ask(made.command!), "Hello.");
	assert.equal(endpoint.requests.at(-1)?.headers.authorization, "Bearer sk-fake-next", "run again, not kept");
	await writeFile(join(HOME, "key.txt"), `${SECRETS.command}\n`);
	assert.deepEqual(await leaks(server.dataDir), []);
});

it("shows a command's text to the process list, as the Pi CLI does, and never the key it prints", async () => {
	await save({ command: entry({ apiKey: `!sleep 2; cat "$HOME/key.txt"` }) });
	await turn(true);
	const asking = ask((await providers()).command!);
	let seen = "";
	for (let tries = 0; tries < 100 && !seen.includes("sleep 2; cat"); tries++) {
		seen = (await promisify(execFile)("ps", ["-axww", "-o", "args="], { maxBuffer: 1 << 26 })).stdout;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.ok(seen.includes("sleep 2; cat"), "looked while it ran");
	for (const secret of Object.values(SECRETS)) assert.ok(!seen.includes(secret));
	assert.equal(await asking, "Hello.");
});

it("keeps the key out of an answer that quotes it, a failed command, the page, the logs and every stored file", async () => {
	await save({
		bad: entry({ apiKey: SECRETS.bad, headers: { "x-team": SECRETS.header } }),
		failing: entry({ apiKey: `!echo ${SECRETS.command} >&2; echo ${SECRETS.command}; exit 3` }),
		unset: entry({ apiKey: "$NOT_THERE" }),
		invalid: entry({ apiKey: SECRETS.literal, api: SECRETS.literal }),
	});
	await turn(true);
	const made = await providers();
	await ask(made.bad!);
	assert.equal(endpoint.requests.at(-1)?.headers.authorization, `Bearer ${SECRETS.bad}`);
	const refused = async (provider: ProviderId) =>
		root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const at = { workspace: await things.pi({}, ctx), thing: provider as never };
			return (await ctx.get(CliProvider.contract, at)).authorize!({}, ctx).then(
				() => assert.fail("refused"),
				(error: Error) => error.message,
			);
		});
	assert.equal(await refused(made.failing!), "The key of failing: its command failed.");
	assert.equal(await refused(made.unset!), "The variable NOT_THERE is not set in the login shell.");
	const page = JSON.stringify(await shown("the page", () => true));
	const stored = await leaks(server.dataDir);
	assert.deepEqual(stored, []);
	for (const [name, secret] of Object.entries(SECRETS)) {
		assert.ok(!page.includes(secret), `the page: ${name}`);
		assert.ok(!printed.includes(secret), `the log: ${name}`);
	}
	assert.ok(!page.includes("127.0.0.1"), "no address either");
});

it("keeps the last good state of a broken file and of an invalid entry, and names the entry", async () => {
	await save({ mine: entry(), second: entry() });
	await turn(true);
	const made = await providers();
	assert.deepEqual(Object.keys(made).sort(), ["mine", "second"]);
	for (const broken of [`{"providers": {"mine": {"apiKey": "${SECRETS.literal}"`, "", "{}"]) {
		await save(broken);
		await shown("broken", ({ unread }) => unread);
		assert.deepEqual(await providers(), made);
		assert.equal(await ask(made.mine!), "Hello.");
		await save({ mine: entry(), second: entry() });
		await shown("whole", ({ unread }) => !unread);
	}
	await rm(FILE);
	await shown("missing", ({ unread }) => unread);
	assert.equal(await ask(made.mine!), "Hello.");
	await save({ mine: entry({ api: "nonsense" }), second: entry(), third: { models: 3 } });
	const now = await shown("invalid", (models) => states(models).mine === "kept");
	assert.deepEqual(states(now), { mine: "kept", second: "used", third: "invalid" });
	assert.equal(await ask(made.mine!), "Hello.");
	assert.deepEqual((await settings((ref, ctx) => ref.found!({}, ctx))).settings, { codemodeOnly: false, byModel: [] });

	server = await server.restart(context);
	await shown("after a restart", (models) => states(models).mine === "invalid");
	assert.deepEqual(await providers(), made, "stays, without models, until its entry is whole");
	await save({ mine: entry(), second: entry() });
	await shown("whole again", (models) => states(models).mine === "used");
	assert.equal(await ask(made.mine!), "Hello.");
});

it("adds no second provider for an address one in Pi has, and leaves that one as it is", async () => {
	const existing = await byHand("Mine by hand", endpoint.url);
	const config = () =>
		root(async (ctx) => {
			const at = { workspace: await (await ctx.get(Things, {})).pi({}, ctx), thing: existing };
			const ref = await ctx.get(CompatibleKind.contract, at);
			return JSON.stringify([ref.config!.value, ref.source.value, ref.info.value]);
		});
	const before = await config();
	const faux = await testModelProvider(
		server,
		{ workspace: await root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx)), by: owner },
		context,
	);
	await save({
		same: entry({ baseUrl: endpoint.url.replace("/v1", "/other") }),
		faux: entry({ baseUrl: "http://localhost:0/v1" }),
		free: entry({ baseUrl: "http://127.0.0.1:9/v1" }),
	});
	await turn(true);
	const { entries } = await shown("compared", (models) => models.entries.length === 3);
	assert.deepEqual(entries, [
		{ name: "faux", state: "sameAddress", detail: "Faux" },
		{ name: "free", state: "used", detail: "" },
		{ name: "same", state: "sameAddress", detail: "Mine by hand" },
	]);
	const now = await providers();
	assert.deepEqual(Object.keys(now).sort(), ["Faux", "Mine by hand", "free"]);
	assert.equal(now["Mine by hand"], existing);
	assert.equal(now.Faux, faux);
	assert.equal(await config(), before);
	await save({ free: entry() });
	await shown("moved to its address", (models) => states(models).free === "sameAddress");
	await turn(true);
	assert.deepEqual(Object.keys(await providers()).sort(), ["Faux", "Mine by hand"]);
	await turn(false);
	assert.deepEqual(Object.keys(await providers()).sort(), ["Faux", "Mine by hand"]);
	assert.equal(await config(), before);
});

it("follows entries named as an object's own members, and takes them away again", async () => {
	const names = ["constructor", "toString", "__proto__"];
	await save({ mine: entry() });
	await turn(true);
	const all = [...names, "later"].map((name) => `${JSON.stringify(name)}: ${JSON.stringify(entry())}`);
	await save(`{"providers": {${all.join()}}}`);
	await turn(true);
	assert.deepEqual(Object.keys(await providers()).sort(), [...names, "later"].sort());
	server = await server.restart(context);
	await save({ mine: entry() });
	await turn(true);
	assert.deepEqual(Object.keys(await providers()), ["mine"]);
});

it("stores no host name: a key could be in it", async () => {
	await save({ mine: entry({ baseUrl: `http://${SECRETS.literal}.invalid:9/v1`, apiKey: "sk-fake-other" }) });
	await turn(true);
	assert.deepEqual(Object.keys(await providers()), ["mine"]);
	// Compared again after a restart, by what is stored.
	server = await server.restart(context);
	await shown("made", (models) => states(models).mine === "used");
	assert.deepEqual(await leaks(server.dataDir), []);
});

it("adds no second provider when an entry moved to a taken address while Pi was off", async () => {
	await byHand("Mine by hand", "http://localhost:4711/v1");
	await save({ mine: entry({ baseUrl: "http://127.0.0.1:9/v1" }) });
	await turn(true);
	assert.deepEqual(states(await shown("made", () => true)), { mine: "used" });
	await save({ mine: entry({ baseUrl: "http://[::1]:4711/v1" }) });
	server = await server.restart(context);
	await shown("moved", (models) => states(models).mine === "sameAddress");
	await turn(true);
	assert.deepEqual(Object.keys(await providers()), ["Mine by hand"]);
});

it("sends a running session's request to the edited entry's address, with its headers", async () => {
	// Its worker keeps running, with the models it has.
	await start({ idleMs: 120_000 });
	const other = await fakeEndpoint();
	try {
		const two = (url: string, apiKey: string) =>
			entry({
				apiKey,
				models: [
					{ id: "m1", baseUrl: url },
					{ id: "m2", baseUrl: "http://127.0.0.1:9/v1" },
				],
			});
		const one = (baseUrl: string, apiKey: string, team: string) =>
			entry({ baseUrl, apiKey, models: [{ id: "m1", headers: { "x-team": team } }] });
		await save({ two: two(endpoint.url, "sk-fake-old"), one: one(endpoint.url, "sk-fake-old", "old-team") });
		await turn(true);
		const made = await providers();
		const sessions = [await newSession(made.two!), await newSession(made.one!)];
		for (const session of sessions) assert.equal(await say(session), "Hello.");
		assert.equal(endpoint.requests.length, 2);
		await save({ two: two(other.url, "sk-fake-new"), one: one(other.url, "sk-fake-new", "new-team") });
		await new Promise((resolve) => setTimeout(resolve, 3000));
		for (const session of sessions) await say(session);
		assert.equal(endpoint.requests.length, 2, "nothing more to the old address");
		assert.deepEqual(
			other.requests.map(({ headers }) => [headers.authorization, headers["x-team"]]),
			[
				["Bearer sk-fake-new", undefined],
				["Bearer sk-fake-new", "new-team"],
			],
		);
	} finally {
		other.close();
	}
});

it("lets only an owner of this Pi switch, not another Admin", async () => {
	await save({ mine: entry() });
	const workspace = await root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx));
	const admin = await person(server, { name: "Admin", in: [workspace], role: "admin" }, context);
	for (const on of [true, false])
		await assert.rejects(
			settings((ref, ctx) => ref.setModels!({ on }, ctx), admin),
			/only an owner/i,
		);
	assert.equal(await settings(async (ref) => ref.owner!.value, admin), false);
	assert.equal(await settings(async (ref) => ref.owner!.value), true);
	assert.deepEqual(await providers(), {});
	await settings((ref, ctx) => ref.set!({ codeMode: false }, ctx), admin);
});

it("says so when this Pi's policy lets no model provider be made", async () => {
	const folder = await realpath(await mkdtemp(join(HOME, "admin-")));
	await writeFile(
		join(folder, "pi.json"),
		JSON.stringify({ kinds: { "pi.providers.model-provider": { make: "none" } } }),
	);
	await start({ admin: { folder } });
	await save({ mine: entry() });
	await turn(true);
	assert.deepEqual(states(await shown("the entry", () => true)), { mine: "notMade" });
	const logged = () => printed.split("model provider mine was not made").length - 1;
	assert.equal(logged(), 1);
	await turn(true);
	assert.equal(logged(), 1, "once, however often it is tried");
	assert.deepEqual(await providers(), {});
});

it("names an entry without a key, and adds none", async () => {
	await save({ open: entry({ apiKey: undefined }) });
	await turn(true);
	assert.deepEqual(states(await shown("the entry", () => true)), { open: "noKey" });
	assert.deepEqual(await providers(), {});
});

modelProviderCases("an entry of models.json", async () => {
	await save({ mine: entry() });
	await turn(true);
	const { mine } = await providers();
	const workspace = await root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx));
	// Where the agent is present: what Pi itself has reaches it there.
	const place = await root(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const things = await ctx.get(Things, {});
		return (await makeWorkspace(things, SessionWorkspace, { workspace, name: "S", input: {}, by }, ctx)).workspace;
	});
	return {
		host: server.host,
		Kind: CliProvider,
		workspace: place,
		provider: mine!,
		maker: owner,
		reader: await person(server, { name: "Reader", in: [workspace], role: "viewer" }, context),
		outsider: await person(server, { name: "Outsider" }, context),
		agent: { kind: "worker", session: sessionOf(place) },
	};
});
