import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { ALL_ON, CliConfig, Switches as SwitchesSchema } from "./contract.ts";
import { piCliConfigPlugin } from "./plugin.ts";
import { agentDir, findConfig } from "./src/config.ts";

const Switches = piCliConfigPlugin.thingValue(CliConfig, "switches", {
	version: 1,
	schema: SwitchesSchema,
	empty: ALL_ON,
});

export default defineFacet((host) => {
	thingServer(host, CliConfig, {
		values: [Switches],
		implement: ({ thing, self }) => {
			const switches = Switches.at(self, thing);
			return {
				switches: () => switches.value,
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
