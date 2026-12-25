// Applies the Pi CLI's config to every conversation of a session. `codemode.mode` and the context file are read at each
// request; the queue modes and compaction once, when the session's worker starts (from a broken file: once it is whole).
import { contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { defineExtension, GenerationTask, hook, section } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HarnessSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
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

export default defineFacet((host, self) => {
	const dir = agentDir();
	const settings = lastGood<CliSettings | undefined>("settings.json", () => readSettings(dir), undefined);
	const contextFile = lastGood<string | undefined>("the context file", () => readContextFile(dir), undefined);

	contribute(host, piCliConfigPlugin.id("settings"), (object) => {
		// The settings at the worker's start; of a file that can't be read then, the first good ones.
		const start = object.writable(settings());
		const providers = object.writable<Parameters<typeof overridesFor>[1]>([]);
		object.contribute(
			HarnessSettings,
			object.derive([start, providers], ([now, held]) => {
				if (now === undefined) return {};
				const { codemodeOnly: _, compaction, ...run } = now;
				const { modelOverrides, ...general } = compaction ?? {};
				if (modelOverrides === undefined) return { ...run, ...(compaction && { compaction }) };
				return { ...run, compaction: { ...general, modelOverrides: overridesFor(modelOverrides, held) } };
			}),
		);
		thingHarness(object, ModelProvider, (things) => {
			providers.set(things.map(({ thing, ref }) => ({ id: thing, type: ref.info.value.providerType })));
			return {};
		});
		object.contribute(HarnessPlugins, [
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
	});
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: piCliConfigPlugin.id("agent"),
			sections: [
				section("pi_cli_instructions", () => contextFile()),
				section("codemode_only", ({ agent }) => {
					const hidden = settings()?.codemodeOnly ? hiddenTools(agent) : [];
					return hidden.length === 0 ? undefined : hiddenToolsText(hidden);
				}),
			],
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async ({ messages }, api, context) => {
						// As the prompt of this request says: settings.json may have changed since it was rendered.
						const told = messages.findLast(
							(sent) => sent.role === "system" && "codemode_only" in (sent.sections ?? {}),
						);
						if (told?.role !== "system" || !told.sections?.codemode_only) return undefined;
						const hidden = new Set(hiddenTools(await api.agent(context)).map(({ name }) => name));
						return { messages: withoutDeclarations(messages, hidden) };
					},
				}),
			],
		}),
	]);
});
