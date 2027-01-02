// Reads the Pi CLI's settings and context file. Only the fields named here leave this file: nothing else of
// settings.json is kept. models.json, which may hold keys, and auth.json are read by `keeper.ts` alone; mcp.json by
// `mcp-keeper.ts`.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Found } from "../contract.ts";

export type QueueMode = "all" | "one-at-a-time";
export type ModelCompaction = { reserveTokens?: number; keepRecentTokens?: number };
export type Compaction = ModelCompaction & { enabled?: boolean; modelOverrides?: Record<string, ModelCompaction> };
export type CliSettings = {
	readonly codemodeOnly: boolean;
	readonly steeringMode?: QueueMode;
	readonly followUpMode?: QueueMode;
	readonly compaction?: Compaction;
};

const CONTEXT_FILES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

/** The Pi CLI's config folder: `PI_CODING_AGENT_DIR`, else `~/.pi/agent`. */
export function agentDir(env: NodeJS.ProcessEnv = process.env): string {
	const given = env.PI_CODING_AGENT_DIR;
	if (!given) return join(homedir(), ".pi", "agent");
	return given === "~" || given.startsWith("~/") ? join(homedir(), given.slice(1)) : given;
}

/** The settings this plugin applies; a field with a value the Pi CLI would not take is left out. */
export function parseSettings(text: string): CliSettings {
	const root = record(JSON.parse(text));
	const steeringMode = queueMode(root.steeringMode);
	const followUpMode = queueMode(root.followUpMode);
	const compaction = compactionOf(record(root.compaction));
	return {
		codemodeOnly: record(root.codemode).mode === "only",
		...(steeringMode && { steeringMode }),
		...(followUpMode && { followUpMode }),
		...(compaction && { compaction }),
	};
}

/** settings.json of `dir`: none of its settings when there is no such file. Throws on a file it can't read or parse. */
export function readSettings(dir: string): CliSettings {
	const text = readText(join(dir, "settings.json"));
	return text === undefined ? { codemodeOnly: false } : parseSettings(text);
}

/** The first context file in `dir`, if any, unless it is empty. */
export function readContextFile(dir: string): { path: string; text: string } | undefined {
	for (const name of CONTEXT_FILES) {
		const path = join(dir, name);
		const text = readText(path)?.trim();
		if (text !== undefined) return text ? { path, text } : undefined;
	}
	return undefined;
}

/** What the files of `dir` say now, for Settings. */
export function findConfig(dir: string): Found {
	const found: Found = { settingsFile: join(dir, "settings.json") };
	try {
		const agentsFile = readContextFile(dir)?.path;
		if (agentsFile !== undefined) found.agentsFile = agentsFile;
	} catch (error) {
		found.unreadAgentsFile = (error as { path: string }).path;
	}
	let settings: CliSettings;
	try {
		settings = readSettings(dir);
	} catch {
		return found;
	}
	const { compaction, ...run } = settings;
	const { modelOverrides = {}, ...general } = compaction ?? {};
	const byModel = Object.entries(modelOverrides).map(([model, tokens]) => ({ model, ...tokens }));
	return { ...found, settings: { ...run, ...(Object.keys(general).length > 0 && { compaction: general }), byModel } };
}

/** The text of the file at `path`, if there is one. Throws on one it can't read, a pipe too. */
export function readText(path: string): string | undefined {
	try {
		// Reading a pipe would wait for a writer, and everything else with it.
		if (statSync(path).isFIFO()) throw new Error(`${path} is a pipe`);
		return readFileSync(path, "utf8");
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		if (code === "ENOENT" || code === "EISDIR") return undefined;
		throw Object.assign(error as Error, { path });
	}
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function queueMode(value: unknown): QueueMode | undefined {
	return value === "all" || value === "one-at-a-time" ? value : undefined;
}

function compactionOf(given: Record<string, unknown>): Compaction | undefined {
	const compaction: Compaction = tokensOf(given);
	if (typeof given.enabled === "boolean") compaction.enabled = given.enabled;
	const overrides = Object.entries(record(given.modelOverrides))
		.map(([key, value]) => [key, tokensOf(record(value))] as const)
		.filter(([, tokens]) => Object.keys(tokens).length > 0);
	if (overrides.length > 0) compaction.modelOverrides = Object.fromEntries(overrides);
	return Object.keys(compaction).length === 0 ? undefined : compaction;
}

function tokensOf(given: Record<string, unknown>): ModelCompaction {
	const tokens: ModelCompaction = {};
	for (const field of ["reserveTokens", "keepRecentTokens"] as const) {
		const value = given[field];
		if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) tokens[field] = value;
	}
	return tokens;
}

/** `overrides` (by the Pi CLI's `provider/model`) keyed by the id of each provider of that type the session holds. */
export function overridesFor(
	overrides: Record<string, ModelCompaction>,
	providers: readonly { readonly id: string; readonly type: string }[],
): Record<string, ModelCompaction> {
	return Object.fromEntries(
		providers.flatMap(({ id, type }) =>
			Object.entries(overrides)
				.filter(([key]) => key.startsWith(`${type}/`))
				.map(([key, value]) => [id + key.slice(type.length), value]),
		),
	);
}
