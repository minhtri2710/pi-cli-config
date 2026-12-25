// Applies the parts of the Pi CLI's config that are switched on to every conversation of a session. `codemode.mode` and
// the context file are read at each request; the queue modes and compaction once, when the session's worker starts. A
// switch applies at once.
import { contribute, defineFacet, reportError, withTicks } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { GenerationTask, hook, section } from "@earendil-works/pi-roam/v1/worker";
import { againWhen, HarnessSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { CliConfig, type Switches } from "./contract.ts";
import { piCliConfigPlugin } from "./plugin.ts";
import { hiddenTools, hiddenToolsText, withoutDeclarations } from "./src/codemode-only.ts";
import { agentDir, type ModelCompaction, overridesFor, readContextFile, readSettings } from "./src/config.ts";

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

export default defineFacet((host) => {
	const dir = agentDir();
	const settings = lastGood("settings.json", () => readSettings(dir), { codemodeOnly: false });
	const contextFile = lastGood("the context file", () => readContextFile(dir), undefined);

	contribute(host, piCliConfigPlugin.id("run"), (self) => {
		const { codemodeOnly: _, compaction, ...queueModes } = settings();
		const { modelOverrides, ...general } = compaction ?? {};
		const switches = self.writable<Switches | undefined>(undefined);
		const byProvider = self.writable<Record<string, ModelCompaction>>({});
		self.contribute(
			HarnessSettings,
			self.derive([switches, byProvider], ([on, now]) => ({
				...(on?.queueModes && queueModes),
				...(on?.compaction &&
					compaction && { compaction: { ...general, ...(modelOverrides && { modelOverrides: now }) } }),
			})),
		);
		if (modelOverrides !== undefined)
			thingHarness(self, ModelProvider, (things) => {
				const providers = things.map(({ thing, ref }) => ({ id: thing, type: ref.info.value.providerType }));
				byProvider.set(overridesFor(modelOverrides, providers));
				return {};
			});

		thingHarness(self, CliConfig, (things) => {
			const read = withTicks(things.at(-1)?.ref, "read");
			switches.set(read?.switches.value);
			if (read === undefined) return {};
			const codemodeOnly = () => read.switches.value.codeMode && settings().codemodeOnly;
			return {
				again: againWhen([read.switches], (value) => value),
				prompt: [
					section("pi_cli_instructions", () => {
						const file = read.switches.value.agentsFile ? contextFile() : undefined;
						return file && `<project_instructions path="${file.path}">\n${file.text}\n</project_instructions>`;
					}),
					section("codemode_only", ({ agent }) => {
						const hidden = codemodeOnly() ? hiddenTools(agent) : [];
						return hidden.length === 0 ? undefined : hiddenToolsText(hidden);
					}),
				],
				hooks: [
					hook(GenerationTask, {
						beforeRequest: async ({ messages }, api, context) => {
							if (!codemodeOnly()) return undefined;
							const hidden = new Set(hiddenTools(await api.agent(context)).map(({ name }) => name));
							return { messages: withoutDeclarations(messages, hidden) };
						},
					}),
				],
			};
		});
	});
});
