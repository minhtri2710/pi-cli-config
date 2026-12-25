import { defineFacet, obj, str } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const args = obj({ text: str() });
const says = (text: string) => ({ output: [{ type: "text" as const, text: `echo:${text}` }] });

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: "test.direct-tool.tools",
			// What a test does between the prompt's rendering and the hook of the plugin under test.
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async () => {
						await (globalThis as { between?: () => Promise<void> }).between?.();
						return undefined;
					},
				}),
			],
			tools: [
				defineTool({
					name: "echo",
					direct: true,
					description: "Says the text back.",
					parameters: args,
					execute: async ({ text }) => says(text),
				}),
				defineTool({
					name: "model_only",
					direct: true,
					callers: ["model"],
					description: "A tool scripts can't call.",
					parameters: args,
					execute: async ({ text }) => says(text),
				}),
			],
		}),
	]);
});
