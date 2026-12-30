// The Pi CLI's models.json: pi's format read, one entry checked, and its models made as pi makes them. Pure. A refusal
// names the field and the rule, never a value: an entry may hold keys, headers and addresses.
import {
	type Api,
	arr,
	bool,
	checkValue,
	type Model,
	ModelCostSchema,
	ModelInputLimitsSchema,
	ModelInputModalitySchema,
	ModelPromptCacheSchema,
	map,
	openObject,
	opt,
	ProviderCompatSchema,
	type Schema,
	type Static,
	str,
	ThinkingLevelMapSchema,
	unknown,
	unsafe,
} from "@earendil-works/pi-roam/v1";
import { COMPATIBLE_APIS } from "@earendil-works/pi-roam/v1/providers";

const Text = str({ min: 1 });
const Positive = unsafe<number>({ type: "number", exclusiveMinimum: 0 });
const Shared = {
	name: opt(Text),
	reasoning: opt(bool()),
	thinkingLevelMap: opt(ThinkingLevelMapSchema),
	input: opt(arr(ModelInputModalitySchema)),
	inputLimits: opt(ModelInputLimitsSchema),
	promptCache: opt(ModelPromptCacheSchema),
	contextWindow: opt(Positive),
	maxTokens: opt(Positive),
	samplingParams: opt(map(unknown())),
	samplingParamsByThinkingLevel: opt(map(map(unknown()))),
	headers: opt(map(str())),
	compat: opt(ProviderCompatSchema),
};
const CliModel = openObject({ ...Shared, id: Text, api: opt(Text), baseUrl: opt(Text), cost: opt(ModelCostSchema) });
const { required: _, ...PartialCost } = ModelCostSchema as Schema & { required?: unknown };
const CliOverride = openObject({
	...Shared,
	cost: opt(unsafe<Partial<Static<typeof ModelCostSchema>>>(PartialCost)),
});
const CliProviderEntry = openObject({
	name: opt(Text),
	baseUrl: opt(Text),
	apiKey: opt(Text),
	api: opt(Text),
	headers: opt(map(str())),
	compat: opt(ProviderCompatSchema),
	authHeader: opt(bool()),
	models: opt(arr(CliModel)),
	modelOverrides: opt(map(CliOverride)),
});

/** A checked entry. `apiKey` and `headers` are the file's texts, resolved only for a request. */
export type CliEntry = {
	/** Its name in the file. */
	readonly key: string;
	readonly apiKey: string | undefined;
	readonly headers: Readonly<Record<string, string>>;
	readonly authHeader: boolean;
	readonly models: readonly Model<Api>[];
	/** Each address its requests go to (`addressOf`). */
	readonly addresses: readonly string[];
};
export type Checked =
	| { readonly kind: "ok"; readonly entry: CliEntry }
	| { readonly kind: "refused"; readonly why: string };

/** The entries of models.json `text`; `undefined` when it is not whole (its parser's message would quote it). */
export function parseModels(text: string): Record<string, unknown> | undefined {
	const blank = (part: string) => (part.startsWith('"') ? part : "");
	const json = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, blank).replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, blank);
	try {
		const { providers } = JSON.parse(json);
		return isRecord(providers) ? providers : undefined;
	} catch {
		return undefined;
	}
}

/** Checks entry `key`; `base` are the models of the built-in provider of that name, which the entry extends. */
export function checkEntry(key: string, value: unknown, base: readonly Model<Api>[]): Checked {
	const refused = (why: string): Checked => ({ kind: "refused", why });
	if (key === "" || key.length > 200 || /\p{Cc}/u.test(key)) return refused("its name can't be used");
	const problem = checkValue(CliProviderEntry, value);
	if (problem !== undefined) return refused(inKnownWords(problem));
	const given = value as Static<typeof CliProviderEntry>;
	const definitions = given.models ?? [];
	const overrides = Object.values(given.modelOverrides ?? {});
	for (const one of [...definitions, ...overrides]) {
		if ("apiKey" in one || "oauth" in one) return refused("a model has a key of its own");
		if (Object.values(one.headers ?? {}).some(isReference))
			return refused("a model's header reads a variable or command");
	}
	const models = new Map(base.map((model) => [model.id, connected(model, given)]));
	const seen = new Set<string>();
	for (const [at, definition] of definitions.entries()) {
		const where = `/models/${at}`;
		if (seen.has(definition.id)) return refused(`${where}: its id is there twice`);
		seen.add(definition.id);
		const api = definition.api ?? given.api;
		const known = [...models.values()];
		const like =
			models.get(definition.id) ??
			known.find((model) => model.api === api) ??
			known.find((model) => model.api === "openai-completions") ??
			known[0];
		const model = {
			id: definition.id,
			name: definition.name ?? definition.id,
			api: api ?? like?.api,
			provider: key,
			baseUrl: definition.baseUrl ?? given.baseUrl ?? like?.baseUrl,
			reasoning: definition.reasoning ?? false,
			thinkingLevelMap: definition.thinkingLevelMap,
			input: definition.input ?? ["text"],
			inputLimits: definition.inputLimits,
			cost: definition.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			promptCache: definition.promptCache,
			contextWindow: definition.contextWindow ?? 128_000,
			maxTokens: definition.maxTokens ?? 16_384,
			samplingParams: definition.samplingParams,
			samplingParamsByThinkingLevel: definition.samplingParamsByThinkingLevel,
			headers: definition.headers,
			compat: merged(given.compat, definition.compat),
		};
		if (!isUsableApi(model.api))
			return refused(`${where}: its api is missing or not one Pi Roam sends custom models to`);
		if (model.baseUrl === undefined) return refused(`${where}: no baseUrl`);
		models.set(model.id, model as Model<Api>);
	}
	for (const [id, override] of Object.entries(given.modelOverrides ?? {})) {
		const model = models.get(id);
		if (model !== undefined) models.set(id, merged(model, override) as Model<Api>);
	}
	const usable = [...models.values()].filter(({ api }) => isUsableApi(api));
	if (usable.length === 0) return refused("it has no models");
	const addresses = new Set<string>();
	for (const { baseUrl } of usable) {
		const address = addressOf(baseUrl);
		if (address === undefined) return refused("a baseUrl is no http or https address");
		// It would be in every error and log line that names the address.
		if (hasLogin(baseUrl))
			return refused("a baseUrl holds a user name or password: put the key into apiKey or headers");
		addresses.add(address);
	}
	return {
		kind: "ok",
		entry: {
			key,
			apiKey: given.apiKey,
			headers: given.headers ?? {},
			authHeader: given.authHeader ?? false,
			models: usable,
			addresses: [...addresses],
		},
	};
}

/** The fields of an entry: the only names a refusal repeats, since a key may be typed where a name belongs. */
const FIELDS = new Set<string>();
const collect = (schema: unknown): void => {
	if (Array.isArray(schema)) for (const one of schema) collect(one);
	else if (isRecord(schema)) {
		if (isRecord(schema.properties)) for (const name of Object.keys(schema.properties)) FIELDS.add(name);
		for (const one of Object.values(schema)) collect(one);
	}
};
collect(CliProviderEntry);

/** `checkValue`'s `/path: what is wrong`, each name in the path that is not a field's as `…`. */
function inKnownWords(problem: string): string {
	const end = problem.lastIndexOf(": ");
	const path = problem.slice(0, end).split("/");
	return path.map((name) => (/^\d*$/.test(name) || FIELDS.has(name) ? name : "…")).join("/") + problem.slice(end);
}

/** What a request's models and key must share: each model's address, API, headers and compat, by `MODEL_PREFIX` + id. */
export function boundTo(models: readonly Model<Api>[]): Record<string, string> {
	return Object.fromEntries(
		models.map(({ id, api, baseUrl, headers = {}, compat = {} }) => [
			MODEL_PREFIX + id,
			JSON.stringify([api, baseUrl, headers, compat]),
		]),
	);
}
export const MODEL_PREFIX = "pi-cli-config model ";

function hasLogin(url: string): boolean {
	const { username, password } = new URL(url);
	return username !== "" || password !== "";
}

/** `host:port` of `url`, this machine's own spelled `localhost`; `undefined` when it is no http(s) address. */
export function addressOf(url: string): string | undefined {
	const parsed = URL.parse(url);
	if (parsed?.protocol !== "http:" && parsed?.protocol !== "https:") return undefined;
	const name = parsed.hostname.replace(/\.$/, "");
	const host = /^(127(\.\d+){3}|\[::1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\]|(.+\.)?localhost)$/.test(name)
		? "localhost"
		: name;
	return `${host}:${parsed.port || (parsed.protocol === "https:" ? 443 : 80)}`;
}

/** A key's or header's text: a command, or literal parts and variables. */
export type Value = { readonly command: string } | readonly (string | { readonly name: string })[];

/** Reads `text` as pi does: `!command`; `$NAME`, `${NAME}`; `$$` and `$!` for the character itself. */
export function parseValue(text: string): Value {
	if (text.startsWith("!")) return { command: text.slice(1) };
	const parts = text.match(/\$[$!]|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$|[^$]+/g) ?? [];
	return parts.map((part) => {
		if (part === "$$" || part === "$!") return part.slice(1);
		const name = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(part)?.[1];
		return name === undefined ? part : { name };
	});
}

/** The variables `text` reads. */
export function variablesOf(text: string): string[] {
	const value = parseValue(text);
	return "command" in value ? [] : value.flatMap((part) => (typeof part === "string" ? [] : [part.name]));
}

function isReference(text: string): boolean {
	return text.startsWith("!") || variablesOf(text).length > 0;
}

function isUsableApi(api: string | undefined): boolean {
	return (COMPATIBLE_APIS as readonly (string | undefined)[]).includes(api);
}

function connected(
	model: Model<Api>,
	{ baseUrl = model.baseUrl, compat }: Static<typeof CliProviderEntry>,
): Model<Api> {
	return { ...model, baseUrl, compat: merged(model.compat, compat) } as Model<Api>;
}

/** `over` laid over `base`, records within them too. */
function merged(base: unknown, over: unknown): unknown {
	if (over === undefined) return base;
	if (!isRecord(base) || !isRecord(over)) return over;
	const result = { ...base };
	for (const [name, value] of Object.entries(over)) result[name] = merged(base[name], value);
	return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
