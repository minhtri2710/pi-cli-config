import { contribute, defineFacet, obj } from "@earendil-works/pi-roam/v1";
import { defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const tool = (name: string, modelOnly: boolean) =>
	defineTool({
		name,
		direct: true,
		...(modelOnly && { callers: ["model" as const] }),
		description: `Tool ${name}.`,
		parameters: obj({}),
		execute: async () => ({ output: [{ type: "text" as const, text: name }] }),
	});
const tools = (names: readonly string[], modelOnly = false) => [
	defineExtension({ name: "test.changing-tools.tools", tools: names.map((name) => tool(name, modelOnly)) }),
];

export default defineFacet((host) => {
	contribute(host, "test.changing-tools.run", (self) => {
		const world = globalThis as { tools?: (names: readonly string[], modelOnly?: boolean) => void };
		const now = self.writable(tools(["one", "two"]));
		self.contribute(HarnessPlugins, now);
		world.tools = (names, modelOnly) => now.set(tools(names, modelOnly));
	});
});
