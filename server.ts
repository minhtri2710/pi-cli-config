import {
	type Ctx,
	callerKeyOf,
	constant,
	defineFacet,
	forbidden,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing, OwnerAccess, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { machineAnswer, machineAvailable } from "@earendil-works/pi-roam/v1/server/environments";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import { ALL_ON, CliConfig, CliMcp, Switches as SwitchesSchema } from "./contract.ts";
import { messages } from "./messages.ts";
import { piCliConfigPlugin } from "./plugin.ts";
import { agentDir, findConfig } from "./src/config.ts";
import { CLI_DEFINITIONS, Keeper, serveModels } from "./src/keeper.ts";
import { McpKeeper, serveMcp } from "./src/mcp-keeper.ts";

const Switches = piCliConfigPlugin.thingValue(CliConfig, "switches", {
	version: 1,
	schema: SwitchesSchema,
	empty: ALL_ON,
});

export default defineFacet((host, facet) => {
	serveModels(host);
	serveMcp(host);
	facet.contribute(ModelDefinitions, [CLI_DEFINITIONS]);
	thingServer(host, CliConfig, {
		values: [Switches],
		implement: ({ thing, self, caller }) => {
			const switches = Switches.at(self, thing);
			const keeper = self.get(Keeper, {});
			const callerKey = callerKeyOf(caller);
			const owner = caller.kind === "person" ? self.get(OwnerAccess, { callerKey }) : undefined;
			// They run the owner's commands and lend out the owner's keys.
			const admitOwner = async (ctx: Ctx<PiRoamPrincipal>) => {
				if (caller.kind === "person" && (await ctx.get(OwnerAccess, { callerKey })).owner.value) return;
				throw forbidden("pi-cli-config: only an owner of this Pi switches these", {
					message: messages.message("ownersOnly"),
				});
			};
			return {
				switches: () => switches.value,
				models: () => keeper.models,
				owner: () => owner?.owner ?? constant(false),
				setModels: async (change, ctx) => {
					await admitOwner(ctx);
					return keeper.setModels(change, ctx);
				},
				setAuth: async (change, ctx) => {
					await admitOwner(ctx);
					return keeper.setAuth(change, ctx);
				},
				found: async () => findConfig(agentDir()),
				set: async (change, ctx) => {
					await switches.update((now) => ({ ...now, ...change }), ctx);
					return null;
				},
			};
		},
		making: async ({ thing }, ctx) => {
			await Switches.start(thing, ALL_ON, ctx);
		},
	});
	thingServer(host, CliMcp, {
		implement: ({ thing, workspace, self, caller }) => {
			const keeper = self.get(McpKeeper, {});
			const things = self.get(Things, {});
			const callerKey = callerKeyOf(caller);
			/** Whether the thing lives in `workspace`, rather than coming down to it. */
			const livesHere = async (ctx: Ctx<PiRoamPrincipal>) => {
				const owner = callerKeyOf({ kind: "person", person: await things.owner({}, ctx) });
				return (await things.answerOf({ workspace, thing, callerKey: owner }, ctx))?.depth === 0;
			};
			// Asked of the place itself: who made the thing stays its Admin after losing the place.
			const admit = async (ctx: Ctx<PiRoamPrincipal>) => {
				const place = await things.answerOf({ workspace, thing: workspace, callerKey }, ctx);
				if (caller.kind !== "person" || !place?.ticks.includes("share") || !(await livesHere(ctx)))
					throw forbidden("pi-cli-config: only an Admin of the place switches its MCP servers", {
						message: messages.message("mcpAdminsOnly"),
					});
				await keeper.look({ thing, home: workspace }, ctx);
				const device = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value;
				const answer = device === "" ? undefined : await machineAnswer(things, workspace, device, caller, ctx);
				return { thing, home: workspace, mayRun: machineAvailable(caller, answer) };
			};
			self.onLive(async (ctx) => {
				if (await livesHere(ctx)) await keeper.look({ thing, home: workspace }, ctx);
			});
			return {
				view: () => self.derive([keeper.views, keeper.blank], ([views, blank]) => views[thing] ?? blank),
				setOn: async (change, ctx) => keeper.setOn({ ...(await admit(ctx)), ...change }, ctx),
				choose: async (change, ctx) => keeper.choose({ ...(await admit(ctx)), ...change }, ctx),
			};
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(McpKeeper, {})).drop({ thing }, ctx);
		},
	});
});
