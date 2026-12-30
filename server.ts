import {
	type Ctx,
	callerKeyOf,
	constant,
	defineFacet,
	forbidden,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { OwnerAccess, thingServer } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import { ALL_ON, CliConfig, Switches as SwitchesSchema } from "./contract.ts";
import { messages } from "./messages.ts";
import { piCliConfigPlugin } from "./plugin.ts";
import { agentDir, findConfig } from "./src/config.ts";
import { CLI_DEFINITIONS, Keeper, serveModels } from "./src/keeper.ts";

const Switches = piCliConfigPlugin.thingValue(CliConfig, "switches", {
	version: 1,
	schema: SwitchesSchema,
	empty: ALL_ON,
});

export default defineFacet((host, facet) => {
	serveModels(host);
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
});
