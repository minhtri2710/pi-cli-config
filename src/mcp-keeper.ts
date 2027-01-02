// Keeps an MCP server thing of Pi's own kind per server of the Pi CLI's mcp.json that is switched on at a place,
// following the file's edits. What is stored: per place, the switches and the names of the servers made. Only servers
// made here are ever changed or removed: their ids come from this plugin's keys.
import { unwatchFile, watchFile } from "node:fs";
import { join } from "node:path";
import {
	arr,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	callerKeyOf,
	type FacetHost,
	invalid,
	isChordError,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	reportError,
	str,
	ThingId,
	WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { Gives, makeThing, OneThing, ServerRuntime, Things, thingIdFor } from "@earendil-works/pi-roam/v1/server";
import { CliMcp, McpView } from "../contract.ts";
import { messages } from "../messages.ts";
import { piCliConfigPlugin } from "../plugin.ts";
import { type CheckedServer, readServers } from "./cli-mcp.ts";
import { agentDir, readText } from "./config.ts";

const Choice = obj({ name: str(), program: bool() });

export const McpKeeper = piCliConfigPlugin.local("mcp-keeper", {
	version: 1,
	params: {},
	members: {
		/** What the page shows, by settings thing; `blank` for one nobody switched yet. */
		views: map(McpView),
		blank: McpView,
		/** `mayRun`: whether the caller may start programs on this machine from `home`. */
		setOn: method(obj({ thing: ThingId, home: WorkspaceId, mayRun: bool(), on: bool() })),
		choose: method(
			obj({ thing: ThingId, home: WorkspaceId, mayRun: bool(), name: str(), program: bool(), on: bool() }),
		),
		/** The settings thing was opened at `home`, where it lives: one moved there is switched off. */
		look: method(obj({ thing: ThingId, home: WorkspaceId })),
		/** The settings thing is deleted. */
		drop: method(obj({ thing: ThingId })),
	},
});

/** A server made here, and where. */
const Made = obj({ name: str(), home: WorkspaceId });
const Place = obj({ home: WorkspaceId, on: bool(), chosen: arr(Choice), made: arr(Made) });
type Place = {
	home: WorkspaceId;
	on: boolean;
	chosen: { name: string; program: boolean }[];
	made: { name: string; home: WorkspaceId }[];
};

const Kept = piCliConfigPlugin.document("mcp-places", {
	version: 1,
	schema: obj({ places: map(Place) }),
	initial: () => ({ places: {} as Record<string, Place> }),
	persist: true,
	checkpointWhen: () => true,
});

/** How often the file's time and size are looked at. */
const LOOK_EVERY_MS = 1000;
/**
 * How often everything is looked at again: what failed, a place archived or back, a settings thing moved, a server
 * someone deleted.
 */
const AGAIN_MS = 30_000;

/** The server's part of its tools' names, as Pi Roam makes it: two servers with one part stand in each other's way. */
const partOf = (name: string): string =>
	name
		.replace(/[^A-Za-z0-9]+/g, "_")
		.replace(/^_|_$/g, "")
		.slice(0, 30)
		.replace(/_$/, "");

const isProgram = (checked: CheckedServer | undefined) => checked?.kind === "ok" && checked.transport.kind === "stdio";

const switchOff = (place: Place) => {
	place.on = false;
	place.chosen = [];
};

/** How long a server's own page is waited for: none comes while Pi's MCP servers are switched off. */
const ANSWER_MS = 5000;

type Row = McpView["servers"][number];

export function serveMcp(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(McpKeeper, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const things = self.get(Things, {});
		const kept = self.document(Kept);
		const file = join(agentDir(), "mcp.json");
		/** The file's servers as last read whole. */
		let servers: ReadonlyMap<string, CheckedServer> = new Map();
		let timer: NodeJS.Timeout | undefined;
		/** What failed (a settings thing, or one and a server's name), each logged once. */
		const failed = new Set<string>();
		const blank = self.writable<McpView>({ on: false, file, unread: false, servers: [] });
		const views = self.writable<Record<string, McpView>>({});

		const read = (): ReadonlyMap<string, CheckedServer> | undefined => {
			try {
				return readServers(readText(file) ?? "");
			} catch {
				return undefined;
			}
		};
		/** Logs that `what` failed, once until it works again; a refusal's own text may quote a command or an address. */
		const fail = (key: string, what: string, error: unknown, ctx: Ctx<PiRoamPrincipal>) => {
			const why = new Error(isChordError(error) ? error.code : "failed");
			if (!failed.has(key)) reportError(`pi-cli-config: ${what}`, why, ctx);
			failed.add(key);
		};
		/** Without a switch: what a server is, or why it can't be used. */
		const rowOf = (name: string, checked: CheckedServer): Row => ({
			name,
			program: isProgram(checked),
			chosen: false,
			state: checked.kind === "ok" ? "off" : checked.kind,
			detail: checked.kind === "ok" ? "" : checked.detail,
		});
		const change = (thing: string, edit: (place: Place) => void, ctx: Ctx<PiRoamPrincipal>) =>
			self.tx(async (tx) => {
				const place = (await tx.draft(kept)).places[thing];
				if (place !== undefined) edit(place);
			}, ctx);

		/** The MCP server `thing` at `home`; rejects soon when there is none to be had. */
		const serverAt = (home: WorkspaceId, thing: ThingId, ctx: Ctx<PiRoamPrincipal>) =>
			awaitWithContext(
				ctx.get(McpServerKind.contract, { workspace: home, thing: thing as never }),
				withAbortSignal(AbortSignal.timeout(ANSWER_MS), ctx),
			);

		/** The other MCP server whose tools would have `name`'s names at `home`, if any. */
		const sameName = async (home: WorkspaceId, name: string, ctx: Ctx<PiRoamPrincipal>) => {
			const callerKey = callerKeyOf({ kind: "person", person: await things.owner({}, ctx) });
			const answers = (await ctx.get(Gives, { workspace: home, callerKey })).answers.value;
			for (const [id, answer] of Object.entries(answers)) {
				if (answer.kind !== McpServerKind.name) continue;
				const { alias } = await serverAt(home, id as ThingId, ctx);
				if (partOf(alias?.value || answer.name) === partOf(name)) return answer.name;
			}
			return undefined;
		};

		/** Makes settings thing `thing`'s servers what its switches and the file say; what the page shows of them. */
		const keepPlace = async (
			thing: string,
			{ home, on, chosen, made }: Place,
			whole: boolean,
			pi: WorkspaceId,
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<Row[]> => {
			const idFor = (name: string) =>
				thingIdFor(pi, McpServerKind, `${piCliConfigPlugin.id("mcp")}:${thing}:${name}`);
			const isThere = async (name: string) => (await things.nameOf({ thing: idFor(name) }, ctx)) !== null;
			const rows = new Map([...servers].map(([name, checked]) => [name, rowOf(name, checked)]));
			const gone = whole ? chosen.filter(({ name }) => !servers.has(name)).map(({ name }) => name) : [];
			if (gone.length > 0)
				await change(
					thing,
					(place) => {
						place.chosen = place.chosen.filter(({ name }) => !gone.includes(name));
					},
					ctx,
				);
			const wanted = new Set<string>();
			for (const { name, program } of chosen) {
				if (gone.includes(name)) continue;
				const checked = servers.get(name);
				const row: Row = { ...(rows.get(name) ?? { name, program, state: "off", detail: "" }), chosen: true };
				rows.set(name, row);
				if (!on || checked?.kind === "disabled") continue;
				const before = made.find((one) => one.name === name);
				const there = before?.home === home && (await isThere(name));
				if (checked?.kind !== "ok" || !whole) {
					// Its last good form, if any, stays as it was made.
					if (!there) continue;
					wanted.add(name);
					row.state = checked === undefined || checked.kind === "ok" ? "used" : "kept";
					continue;
				}
				// Switched on as an address: starting a program is another thing to agree to.
				if (isProgram(checked) && !program) {
					row.state = "changed";
					continue;
				}
				// Made at the place the settings thing was moved from, which may be archived: that one goes first.
				if (before !== undefined && before.home !== home) {
					row.state = "oldPlace";
					continue;
				}
				const { transport } = checked;
				let inUse = false;
				try {
					if (there) {
						wanted.add(name);
						const ref = await serverAt(home, idFor(name), ctx);
						if (ref.setTransport === undefined) throw new Error("not given");
						inUse = true;
						if (JSON.stringify(ref.transport?.value) !== JSON.stringify(transport))
							await ref.setTransport({ transport }, ctx);
					} else {
						const other = await sameName(home, name, ctx);
						if (other !== undefined) {
							row.state = "sameName";
							row.detail = other;
							continue;
						}
						wanted.add(name);
						// Before the make: what a stop cuts off is known at the next start.
						await change(
							thing,
							(place) => {
								if (before === undefined) place.made.push({ name, home });
							},
							ctx,
						);
						const by = { kind: "plugin", plugin: piCliConfigPlugin.name } as const;
						const key = `${piCliConfigPlugin.id("mcp")}:${thing}:${name}`;
						await makeThing(things, McpServerKind, { workspace: home, by, key, name, input: { transport } }, ctx);
					}
					row.state = "used";
					failed.delete(`${thing}:${name}`);
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) throw error;
					row.state = inUse ? "kept" : "notMade";
					fail(`${thing}:${name}`, `MCP server ${name} was not added or changed`, error, ctx);
				}
			}
			for (const { name, home: at } of made) {
				if (at === home && wanted.has(name)) continue;
				if (await archivedNow(at, ctx)) continue;
				if (await isThere(name)) await things.remove({ thing: idFor(name) }, ctx);
				await change(
					thing,
					(place) => {
						place.made = place.made.filter((one) => one.name !== name);
					},
					ctx,
				);
			}
			return [...rows.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
		};

		const archivedNow = async (workspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>) =>
			(await things.archivedOf({ workspaces: [workspace] }, ctx))[0]?.archived === true;
		/** Whether settings thing `thing` lives in `home`, by the answer its owner gets there. */
		const livesIn = async (thing: ThingId, home: WorkspaceId, ctx: Ctx<PiRoamPrincipal>) => {
			const callerKey = callerKeyOf({ kind: "person", person: await things.owner({}, ctx) });
			return (await things.answerOf({ workspace: home, thing, callerKey }, ctx))?.depth === 0;
		};

		const keep = async (ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
			const now = read();
			if (now !== undefined) servers = now;
			const unread = now === undefined;
			const all = [...servers]
				.map(([name, checked]) => rowOf(name, checked))
				.sort((a, b) => (a.name < b.name ? -1 : 1));
			blank.set({ on: false, file, unread, servers: all });
			const pi = await things.pi({}, ctx);
			// The one at Global never moves: no answer for it means that none can be had for the others now either.
			const fixed = (await ctx.get(OneThing, { kind: CliMcp.name })).thing.value;
			const answers = fixed !== "" && (await livesIn(fixed as ThingId, pi, ctx));
			const next: Record<string, McpView> = {};
			for (const [id, place] of Object.entries(kept.value.places)) {
				const thing = id as ThingId;
				const last = views.value[id];
				try {
					// Deleted: its servers go with it, one in an archived place once that is back.
					if ((await things.nameOf({ thing }, ctx)) === null) {
						await keepPlace(id, { ...place, on: false, chosen: [] }, false, pi, ctx);
						await self.tx(async (tx) => {
							const { places } = await tx.draft(kept);
							if (places[id]?.made.length === 0) delete places[id];
						}, ctx);
						continue;
					}
					// Nothing can be changed in an archived place: once it is back.
					if (await archivedNow(place.home, ctx)) {
						if (last !== undefined) next[id] = last;
						continue;
					}
					if ((place.on || place.chosen.length > 0) && answers && !(await livesIn(thing, place.home, ctx))) {
						await change(id, switchOff, ctx);
						next[id] = {
							on: false,
							file,
							unread,
							servers: await keepPlace(id, { ...place, on: false, chosen: [] }, !unread, pi, ctx),
						};
					} else next[id] = { on: place.on, file, unread, servers: await keepPlace(id, place, !unread, pi, ctx) };
					failed.delete(id);
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) throw error;
					next[id] = { ...(last ?? blank.value), on: place.on };
					fail(id, "the MCP servers of a place were not followed", error, ctx);
				}
			}
			views.set(next);
		};

		let line: Promise<unknown> = Promise.resolve();
		/** The server's own, never a caller's: a page that closes must not stop a switch-off half way. */
		let live: Ctx<PiRoamPrincipal> | typeof BACKGROUND_CONTEXT = BACKGROUND_CONTEXT;
		/** Runs `keep` after the runs before it. */
		const follow = (): Promise<void> => {
			const run = line.then(() => runtime.value.host.root(keep, live));
			line = run.catch(() => {});
			return run;
		};
		/** Whether a run is waiting for its turn already: it sees all there is then. */
		let waiting = false;
		const again = () => {
			const ctx = live;
			if (waiting || ctx === BACKGROUND_CONTEXT || ctx.abortSignal?.aborted === true) return;
			waiting = true;
			void line.then(() => {
				waiting = false;
			});
			follow().then(
				() => failed.delete(""),
				(error: unknown) => {
					if (ctx.abortSignal?.aborted !== true)
						fail("", "mcp.json was not followed", error, ctx as Ctx<PiRoamPrincipal>);
				},
			);
		};
		self.open(
			async () => {
				watchFile(file, { interval: LOOK_EVERY_MS, persistent: false }, again);
				timer = setInterval(again, AGAIN_MS).unref();
			},
			() => {
				unwatchFile(file, again);
				clearInterval(timer);
			},
		);
		self.onLive(async (ctx) => {
			live = ctx;
			again();
		});

		const refuse = (key: "noProgram" | "mcpChanged") =>
			invalid("args", `pi-cli-config: ${key}`, { message: messages.message(key) });
		/** Changes the switches of `thing`, those of a thing nobody switched yet too, then follows them. */
		const edit = async (thing: string, home: WorkspaceId, fn: (place: Place) => void, ctx: Ctx<PiRoamPrincipal>) => {
			await self.tx(async (tx) => {
				const { places } = await tx.draft(kept);
				places[thing] ??= { home, on: false, chosen: [], made: [] };
				fn(places[thing]);
			}, ctx);
			await follow();
			if (failed.has(thing)) throw new Error("pi-cli-config: saved, but not carried out yet; it is tried again");
			return null;
		};
		return {
			views: self.derive([views], ([now]) => now),
			blank: self.derive([blank], ([now]) => now),
			setOn: ({ thing, home, mayRun, on }, ctx) =>
				edit(
					thing,
					home,
					(place) => {
						if (on && !mayRun && place.chosen.some(({ program }) => program)) throw refuse("noProgram");
						place.on = on;
					},
					ctx,
				),
			choose: async ({ thing, home, mayRun, name, program, on }, ctx) => {
				const checked = on ? read()?.get(name) : undefined;
				// What was agreed to is what the page showed.
				if (on && (checked?.kind !== "ok" || isProgram(checked) !== program)) throw refuse("mcpChanged");
				if (on && program && !mayRun) throw refuse("noProgram");
				return edit(
					thing,
					home,
					(place) => {
						place.chosen = place.chosen.filter((one) => one.name !== name);
						if (on) place.chosen.push({ name, program });
					},
					ctx,
				);
			},
			// Neither waits for the servers: what a switch changes next must not stand behind them.
			look: async ({ thing, home }, ctx) => {
				if ((kept.value.places[thing]?.home ?? home) !== home)
					await change(
						thing,
						(place) => {
							place.home = home;
							switchOff(place);
						},
						ctx,
					);
				again();
				return null;
			},
			drop: async ({ thing }, ctx) => {
				await change(thing, switchOff, ctx);
				again();
				return null;
			},
		};
	});
}
