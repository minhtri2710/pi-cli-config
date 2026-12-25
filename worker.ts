// Applies the parts of the Pi CLI's config that are switched on to every conversation of a session. `codemode.mode` and
// the context file are read at each request; the queue modes and compaction once, when the session's worker starts (from
// a broken file: once it is whole). A switch applies at once.
import { contribute, defineFacet, reportError, withTicks } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { defineExtension, GenerationTask, hook, section } from "@earendil-works/pi-roam/v1/worker";
import { againWhen, HarnessPlugins, HarnessSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { CliConfig, type Switches } from "./contract.ts";
import { piCliConfigPlugin } from "./plugin.ts";
import { hiddenTools, hiddenToolsText, withoutDeclarations } from "./src/codemode-only.ts";
import { agentDir, type CliSettings, overridesFor, readContextFile, readSettings } from "./src/config.ts";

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
	const settings = lastGood<CliSettings | undefined>("settings.json", () => readSettings(dir), undefined);
	const contextFile = lastGood("the context file", () => readContextFile(dir), undefined);

	contribute(host, piCliConfigPlugin.id("run"), (self) => {
		// The settings at the worker's start; of a file that can't be read then, the first good ones.
		const start = self.writable(settings());
		const switches = self.writable<Switches | undefined>(undefined);
		const providers = self.writable<Parameters<typeof overridesFor>[1]>([]);
		self.contribute(
			HarnessSettings,
			self.derive([start, switches, providers], ([now, on, held]) => {
				if (now === undefined) return {};
				const { codemodeOnly: _, compaction, ...queueModes } = now;
				const { modelOverrides, ...general } = compaction ?? {};
				return {
					...(on?.queueModes && queueModes),
					...(on?.compaction &&
						compaction && {
							compaction: {
								...general,
								...(modelOverrides && { modelOverrides: overridesFor(modelOverrides, held) }),
							},
						}),
				};
			}),
		);
		thingHarness(self, ModelProvider, (things) => {
			providers.set(things.map(({ thing, ref }) => ({ id: thing, type: ref.info.value.providerType })));
			return {};
		});
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: piCliConfigPlugin.id("start"),
				hooks: [
					hook(GenerationTask, {
						beforeRequest: () => {
							if (start.value === undefined) start.set(settings());
							return undefined;
						},
					}),
				],
			}),
		]);

		thingHarness(self, CliConfig, (things) => {
			const read = withTicks(things.at(-1)?.ref, "read");
			switches.set(read?.switches.value);
			if (read === undefined) return {};
			return {
				again: againWhen([read.switches], (value) => value),
				prompt: [
					section("pi_cli_instructions", () => {
						const file = read.switches.value.agentsFile ? contextFile() : undefined;
						return file && `<project_instructions path="${file.path}">\n${file.text}\n</project_instructions>`;
					}),
					section("codemode_only", ({ agent }) => {
						const hidden = read.switches.value.codeMode && settings()?.codemodeOnly ? hiddenTools(agent) : [];
						return hidden.length === 0 ? undefined : hiddenToolsText(hidden);
					}),
				],
				hooks: [
					hook(GenerationTask, {
						beforeRequest: async ({ messages }, api, context) => {
							// As the prompt of this request says: the file or the switch may have changed since it was rendered.
							const told = messages.findLast(
								(sent) => sent.role === "system" && "codemode_only" in (sent.sections ?? {}),
							);
							if (told?.role !== "system" || !told.sections?.codemode_only) return undefined;
							const hidden = new Set(hiddenTools(await api.agent(context)).map(({ name }) => name));
							return { messages: withoutDeclarations(messages, hidden) };
						},
					}),
				],
			};
		});
	});
});
