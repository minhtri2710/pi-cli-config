// Applies the Pi CLI's config to every conversation of a session. `codemode.mode` and the context file are read at each
// request; the queue modes and compaction once, when the session's worker starts.
import { defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook, section } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HarnessSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { piCliConfigPlugin } from "./plugin.ts";
import { hiddenTools, hiddenToolsText, withoutDeclarations } from "./src/codemode-only.ts";
import { agentDir, readContextFile, readSettings } from "./src/config.ts";

/** `read`, keeping its last good value while the file can't be read (an edit under way), reported once per error. */
function lastGood<T>(what: string, read: () => T, first: T): () => T {
	let value = first;
	let reported: string | undefined;
	return () => {
		try {
			value = read();
			reported = undefined;
		} catch (error) {
			const text = String(error);
			if (text !== reported) reportError(`pi-cli-config: ${what} was not read`, error);
			reported = text;
		}
		return value;
	};
}

export default defineFacet((_host, self) => {
	const dir = agentDir();
	const settings = lastGood("settings.json", () => readSettings(dir), { codemodeOnly: false });
	const contextFile = lastGood<string | undefined>("the context file", () => readContextFile(dir), undefined);

	const { codemodeOnly: _, ...run } = settings();
	self.contribute(HarnessSettings, run);
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: piCliConfigPlugin.id("agent"),
			sections: [
				section("pi_cli_instructions", () => contextFile()),
				section("codemode_only", ({ agent }) => {
					const hidden = settings().codemodeOnly ? hiddenTools(agent) : [];
					return hidden.length === 0 ? undefined : hiddenToolsText(hidden);
				}),
			],
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async ({ messages }, api, context) => {
						if (!settings().codemodeOnly) return undefined;
						const hidden = new Set(hiddenTools(await api.agent(context)).map(({ name }) => name));
						return { messages: withoutDeclarations(messages, hidden) };
					},
				}),
			],
		}),
	]);
});
