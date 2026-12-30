// Keeps a model provider in Pi per usable entry of the Pi CLI's models.json, following its edits, and answers their
// requests' auth. Keys and headers are in this object's memory only, as the file's texts: a variable or command is
// resolved for one request and forgotten. What is stored: the switch and, per entry made, its name and a hash of each host.
import { createHash } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	arr,
	bool,
	type Ctx,
	callerKeyOf,
	EpochMs,
	type FacetHost,
	idOf,
	invalid,
	type JsonValue,
	map,
	method,
	obj,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	PluginError,
	reportError,
	str,
	ThingId,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	COMPATIBLE_NAME,
	CompatibleKind,
	DEFAULT_PROMPT_CACHE,
	ModelId,
	ModelInfo,
	ModelProvider,
	type ModelProviderInfo,
	type ModelsRefreshedAt,
	PromptCache,
	type ProviderTypeId,
	RequestAuth,
} from "@earendil-works/pi-roam/v1/providers";
import {
	Gives,
	loadProvider,
	makeThing,
	ServerRuntime,
	Things,
	thingAs,
	thingIdFor,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	ModelDefinitions,
	ModelRows,
	modelDefinition,
	modelInfo,
	modelRows,
	setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";
import { type ProgramFailed, runProgram } from "@earendil-works/pi-roam/v1/server/shell-env";
import { CliProvider, type EntryStatus, Models } from "../contract.ts";
import { messages } from "../messages.ts";
import { piCliConfigPlugin } from "../plugin.ts";
import { addressOf, boundTo, type CliEntry, checkEntry, parseModels, parseValue, variablesOf } from "./cli-models.ts";
import { agentDir, readText } from "./config.ts";
import { followVariables } from "./variables.ts";

/** What everyone let in on a provider sees of it. */
const Offer = obj({ name: str(), models: arr(ModelInfo), at: EpochMs });

export const Keeper = piCliConfigPlugin.local("models", {
	version: 1,
	params: {},
	members: {
		models: Models,
		/** By the provider's thing. */
		offers: map(Offer),
		setModels: method(obj({ on: bool() })),
		/** Reads the files again for a provider's Refresh. */
		refresh: method(obj({ thing: ThingId })),
		definition: method(obj({ thing: ThingId, model: ModelId }), unknown()),
		authorize: method(obj({ thing: ThingId }), RequestAuth),
	},
});

const Rows = piCliConfigPlugin.local("model-rows", {
	version: 1,
	params: { thing: ThingId },
	members: { rows: ModelRows },
});

const Kept = piCliConfigPlugin.document("models", {
	version: 1,
	schema: obj({ on: bool(), made: arr(obj({ name: str(), hosts: arr(str()) })) }),
	initial: () => ({ on: false, made: [] as { name: string; hosts: string[] }[] }),
	persist: true,
	checkpointWhen: () => true,
});

const PromptCacheValue = piCliConfigPlugin.thingValue(CliProvider, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

/** How often the file's time and size are looked at: also seen are a file made later, and one replaced or linked. */
const LOOK_EVERY_MS = 1000;
const COMMAND_MS = 10_000;
/** When entries that could not be compared are tried again. */
const RETRY_MS = 30_000;

/** Now, and always later than `last`. */
const nextTime = (last: EpochMs | undefined): EpochMs => Math.max(Date.now(), (last ?? 0) + 1) as EpochMs;

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

const NO_ENTRY = "The Pi CLI's models.json gives this model provider no usable entry now.";
const refusal = (text: string) => new PluginError(piCliConfigPlugin.id("no-auth"), text);

export function serveModels(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Keeper,
		(_params, self) => {
			const runtime = self.registry(ServerRuntime);
			const things = self.get(Things, {});
			const definitions = self.registry(ModelDefinitions);
			const asProvider = thingAs(self, ModelProvider);
			const variables = followVariables(self);
			const kept = self.document(Kept);
			const file = join(agentDir(), "models.json");
			/** The last good form of each entry, by name; and those in use, by thing. */
			const good = new Map<string, CliEntry>();
			let used = new Map<ThingId, CliEntry>();
			/** By thing, the models last offered and since when: a session reads definitions again when the time moves. */
			const since = new Map<ThingId, { form: string; at: EpochMs }>();
			let retry: NodeJS.Timeout | undefined;
			/** The entries whose making failed, each logged once. */
			const failed = new Set<string>();
			const shown = self.writable<Omit<Models, "on" | "file">>({ unread: false, entries: [] });
			const offers = self.writable<Record<string, { name: string; models: ModelInfo[]; at: EpochMs }>>({});

			/** Reads the file into `good`; what is wrong with each entry that is not, or `undefined` for the whole file. */
			const read = async (): Promise<Map<string, string> | undefined> => {
				let entries: Record<string, unknown> | undefined;
				try {
					entries = parseModels(readText(file) ?? "");
				} catch {}
				if (entries === undefined) return undefined;
				const wrong = new Map<string, string>();
				for (const [name, value] of Object.entries(entries)) {
					const checked = checkEntry(name, value, (await loadProvider(name))?.getModels() ?? []);
					if (checked.kind === "ok") good.set(name, checked.entry);
					else wrong.set(name, checked.why);
				}
				for (const name of good.keys()) if (!Object.hasOwn(entries, name)) good.delete(name);
				return wrong;
			};

			/** The addresses of the other model providers in Pi itself, by name; `undefined`: can't be read. */
			const others = async (pi: Awaited<ReturnType<typeof things.pi>>, ctx: Ctx<PiRoamPrincipal>) => {
				const owner = callerKeyOf({ kind: "person", person: await things.owner({}, ctx) });
				const answers = (await ctx.get(Gives, { workspace: pi, callerKey: owner })).answers.value;
				const found: { name: string; addresses: ReadonlySet<string> | undefined }[] = [];
				for (const [id, answer] of Object.entries(answers)) {
					const thing = idOf(ModelProvider, { ...answer, thing: id as ThingId });
					if (thing === undefined || answer.kind === CliProvider.name) continue;
					const name = answer.name || COMPATIBLE_NAME;
					try {
						const urls = new Set<unknown>();
						const at = { workspace: PI_WORKSPACE, thing };
						if (answer.kind === CompatibleKind.name) {
							const { config } = await ctx.get(CompatibleKind.contract, at as never);
							if (config === undefined) throw new Error("not given");
							urls.add(config.value.connection.baseUrl);
							for (const model of config.value.models) urls.add(model.baseUrl);
						} else {
							const source = definitions.value.get(answer.kind)?.value;
							if (source === undefined) throw new Error("no definitions");
							const watch = await (await asProvider(at, ctx)).models.watch(ctx);
							const { rows } = watch.value;
							await watch.stop();
							for (const { model } of rows)
								urls.add(
									((await source.definition(thing, model, ctx)) as { baseUrl?: string } | undefined)?.baseUrl,
								);
						}
						const addresses = [...urls].flatMap((url) => (typeof url === "string" ? (addressOf(url) ?? []) : []));
						found.push({ name, addresses: new Set(addresses) });
					} catch {
						found.push({ name, addresses: undefined });
					}
				}
				return found;
			};

			const keep = async (ctx: Ctx<PiRoamPrincipal>) => {
				clearTimeout(retry);
				const { on } = kept.value;
				const made = new Map(kept.value.made.map(({ name, hosts }) => [name, hosts]));
				const wrong = on ? await read() : new Map<string, string>();
				if (!on) good.clear();
				const pi = await things.pi({}, ctx);
				const idFor = (name: string) => thingIdFor(pi, CliProvider, name);
				const entries: EntryStatus[] = [];
				const next = new Map<ThingId, CliEntry>();
				const missing: string[] = [];
				const wanted = new Map<string, readonly string[]>();
				let compared: Awaited<ReturnType<typeof others>> | undefined;
				for (const [name, entry] of good) {
					const status = (state: EntryStatus["state"], detail = "") => entries.push({ name, state, detail });
					if (entry.apiKey === undefined) {
						status("noKey");
						continue;
					}
					const hosts = entry.addresses.map(hashOf);
					const before = made.get(name);
					const moved = before !== undefined && hosts.some((one) => !before.includes(one));
					const there = (await things.nameOf({ thing: idFor(name) }, ctx)) !== null;
					if (!there || moved) {
						// Only before one is made or moves: one made earlier stays when another is added beside it.
						compared ??= await others(pi, ctx);
						const same = compared.find(({ addresses }) => entry.addresses.some((one) => addresses?.has(one)));
						if (same !== undefined) {
							status("sameAddress", same.name);
							continue;
						}
						const unknown = compared.find(({ addresses }) => addresses === undefined);
						if (unknown !== undefined) {
							status("unchecked", unknown.name);
							continue;
						}
						if (!there) missing.push(name);
					}
					wanted.set(name, hosts);
					next.set(idFor(name), entry);
					const why = wrong?.get(name);
					status(why === undefined ? "used" : "kept", why);
				}
				for (const [name, detail] of wrong ?? []) {
					if (!good.has(name)) entries.push({ name, state: "invalid", detail });
				}
				// After a restart there may be no last good form: a provider made before stays, without models.
				for (const [name, hosts] of made)
					if (wrong === undefined ? !good.has(name) : wrong.has(name)) wanted.set(name, hosts);
				used = next;
				variables.follow(
					[...next.values()].flatMap(({ apiKey = "", headers }) =>
						[apiKey, ...Object.values(headers)].flatMap(variablesOf),
					),
				);
				const offer = () =>
					offers.set(
						Object.fromEntries(
							[...next].map(([thing, { key, models }]) => {
								const form = JSON.stringify(models);
								const last = since.get(thing);
								const at = last?.form === form ? last.at : nextTime(last?.at);
								since.set(thing, { form, at });
								return [thing, { name: key, models: models.map(modelInfo), at }];
							}),
						),
					);
				offer();

				const store = async (names: ReadonlyMap<string, readonly string[]>) => {
					const next = [...names].map(([name, hosts]) => ({ name, hosts: [...hosts] }));
					// Unchanged: nothing to write.
					if (JSON.stringify(next) === JSON.stringify(kept.value.made)) return;
					await self.tx(async (tx) => {
						(await tx.draft(kept)).made = next;
					}, ctx);
				};
				// Before the makes: what a stop cuts off is known at the next start.
				await store(new Map([...made, ...wanted]));
				for (const name of missing) {
					const by = { kind: "plugin", plugin: piCliConfigPlugin.name } as const;
					try {
						await makeThing(things, CliProvider, { workspace: pi, by, key: name, name, input: {} }, ctx);
						failed.delete(name);
					} catch (error) {
						if (ctx.abortSignal?.aborted === true) throw error;
						if (!failed.has(name)) reportError(`pi-cli-config: model provider ${name} was not made`, error, ctx);
						failed.add(name);
						entries.splice(
							entries.findIndex((one) => one.name === name),
							1,
							{ name, state: "notMade", detail: "" },
						);
						next.delete(idFor(name));
						wanted.delete(name);
					}
				}
				offer();
				entries.sort((a, b) => (a.name < b.name ? -1 : 1));
				shown.set({ unread: wrong === undefined, entries });
				for (const name of made.keys()) {
					const thing = idFor(name);
					if (!wanted.has(name) && (await things.nameOf({ thing }, ctx)) !== null)
						await things.remove({ thing }, ctx);
				}
				await store(wanted);
				if (entries.some(({ state }) => state === "unchecked")) retry = setTimeout(again, RETRY_MS).unref();
			};

			let line: Promise<unknown> = Promise.resolve();
			/** Runs `keep` after the runs before it. */
			const follow = (ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
				const run = line.then(() => runtime.value.host.root(keep, ctx));
				line = run.catch(() => {});
				return run;
			};
			let live: Ctx<PiRoamPrincipal> | undefined;
			const again = () => {
				if (live === undefined || live.abortSignal?.aborted === true) return;
				const ctx = live;
				follow(ctx).catch((error: unknown) => {
					if (ctx.abortSignal?.aborted !== true)
						reportError("pi-cli-config: the models were not followed", error, ctx);
				});
			};
			self.open(
				async () => watchFile(file, { interval: LOOK_EVERY_MS, persistent: false }, again),
				() => unwatchFile(file, again),
			);
			self.onLive(async (ctx) => {
				live = ctx;
				again();
			});

			const resolve = async (what: string, text: string, signal: AbortSignal): Promise<string> => {
				const value = parseValue(text);
				let result: string;
				if ("command" in value) result = await runCommand(what, value.command, signal);
				else {
					const read = await variables.read(variablesOf(text), signal);
					result = value.map((part) => (typeof part === "string" ? part : read.get(part.name))).join("");
				}
				// A transport's own error would quote it.
				// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
				if (/[\u0000-\u0008\u000a-\u001f\u007f]|[^\u0000-\u00ff]/.test(result))
					throw refusal(`${what} holds a character a request can't carry.`);
				return result;
			};
			return {
				models: self.derive([kept, shown], ([{ on }, now]) => ({ on, file, ...now })),
				offers: self.derive([offers], ([now]) => now),
				setModels: async ({ on }, ctx) => {
					await self.tx(async (tx) => {
						(await tx.draft(kept)).on = on;
					}, ctx);
					await follow(ctx);
					return null;
				},
				refresh: async ({ thing }, ctx) => {
					await follow(ctx);
					const offer = offers.value[thing];
					if (offer === undefined || shown.value.unread) throw refusal(NO_ENTRY);
					const at = nextTime(offer.at);
					since.set(thing, { form: since.get(thing)!.form, at });
					offers.set({ ...offers.value, [thing]: { ...offer, at } });
					return null;
				},
				definition: async ({ thing, model }) => {
					const found = used.get(thing)?.models.find(({ id }) => id === model);
					return found === undefined ? null : modelDefinition(found);
				},
				authorize: async ({ thing }, ctx) => {
					const entry = used.get(thing);
					if (entry?.apiKey === undefined || !kept.value.on) throw refusal(NO_ENTRY);
					const signal = AbortSignal.any([
						AbortSignal.timeout(COMMAND_MS + 5000),
						...(ctx.abortSignal === undefined ? [] : [ctx.abortSignal]),
					]);
					const apiKey = await resolve(`The key of ${entry.key}`, entry.apiKey, signal);
					const headers: Record<string, string> = {};
					for (const [name, text] of Object.entries(entry.headers))
						headers[name] = await resolve(`The header ${name} of ${entry.key}`, text, signal);
					if (entry.authHeader) headers.Authorization = `Bearer ${apiKey}`;
					// With the models of the same reading: a request for another form of its model is not sent (`requests.ts`).
					return { auth: { apiKey, headers }, env: boundTo(entry.models) };
				},
			};
		},
		// Its answers carry keys.
		{ untraced: true },
	);

	host.serve(Rows, ({ thing }, self) => {
		const { offers } = self.get(Keeper, {});
		return {
			rows: modelRows(
				self,
				self.derive([offers], ([now]) => now[thing]?.models ?? []),
			),
		};
	});

	thingServer(host, CliProvider, {
		values: [PromptCacheValue],
		implement: ({ thing, self }) => {
			const keeper = self.get(Keeper, {});
			const promptCache = PromptCacheValue.at(self, thing);
			return {
				info: self.derive([keeper.offers], ([offers]): ModelProviderInfo => {
					const name = offers[thing]?.name ?? "Pi CLI";
					return {
						// The name in the Pi CLI, as its `compaction.modelOverrides` are keyed.
						providerType: name as ProviderTypeId,
						providerName: name,
						method: "api_key",
						status: "signedIn",
						catalog:
							offers[thing] === undefined
								? { kind: "failed", message: messages.message("noEntry"), details: "" }
								: { kind: "listed" },
					};
				}),
				models: self.list("models", self.get(Rows, { thing }).rows).value,
				authorize: (_args, ctx) => keeper.authorize({ thing }, ctx),
				signInAgain: async () => {
					throw invalid("args", "pi-cli-config: the key is in the Pi CLI's files", {
						message: messages.message("noSignIn"),
					});
				},
				modelsRefreshedAt: self.derive([keeper.offers], ([offers]): ModelsRefreshedAt => {
					const at = offers[thing]?.at;
					return at === undefined ? { kind: "never" } : { kind: "refreshed", at };
				}),
				refreshModels: (_args, ctx) => keeper.refresh({ thing }, ctx),
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
			};
		},
	});
}

/** The kind's definitions, for the sessions. */
export const CLI_DEFINITIONS = {
	kind: CliProvider.name,
	definition: async (thing: ThingId, model: ModelId, ctx: Ctx<PiRoamPrincipal>): Promise<JsonValue | undefined> =>
		((await (await ctx.get(Keeper, {})).definition({ thing, model }, ctx)) ?? undefined) as JsonValue | undefined,
};

/** What a key's command prints, as Pi Roam runs those of its own models.json; a failure names neither it nor its output. */
async function runCommand(what: string, command: string, signal: AbortSignal): Promise<string> {
	const failed = (why: string) => refusal(`${what}: its command ${why}.`);
	const [program, args] =
		process.platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", command]] : ["/bin/sh", ["-c", command]];
	const texts = { start: "could not start", long: "took too long", much: "printed too much", stopped: "was stopped" };
	const options = { env: process.env, cwd: homedir(), timeoutMs: COMMAND_MS, maxBytes: 64 * 1024, signal, texts };
	const { code, stdout } = await runProgram(program as string, args as string[], options).catch(
		(error: ProgramFailed) => {
			throw failed(error.message);
		},
	);
	if (code !== 0) throw failed("failed");
	const value = stdout.toString("utf8").trim();
	if (value === "") throw failed("printed nothing");
	return value;
}
