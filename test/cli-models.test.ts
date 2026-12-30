// models.json as the plugin reads it. Every key here is made up.
import "./isolated.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { addressOf, type Checked, checkEntry, parseModels, parseValue } from "../src/cli-models.ts";

const KEY = "sk-fake-literal-0001";
const model = { id: "m1" };
const entry = { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: KEY, models: [model] };
const ok = (checked: Checked) => {
	assert.equal(checked.kind, "ok", JSON.stringify(checked));
	return (checked as Extract<Checked, { kind: "ok" }>).entry;
};

it("reads pi's format, comments and trailing commas too, and never quotes the text of a broken file", () => {
	const text = `{ // mine\n "providers": { "a": { "baseUrl": "http://x/v1", }, }, }`;
	assert.deepEqual(parseModels(text), { a: { baseUrl: "http://x/v1" } });
	for (const broken of ["", "  ", `{"providers":{"a":{"apiKey":"${KEY}"`, "[]", "{}", `{"providers":"${KEY}"}`]) {
		assert.equal(parseModels(broken), undefined);
	}
});

it("makes pi's model of an entry's, with pi's defaults, its overrides merged", () => {
	const made = ok(
		checkEntry(
			"mine",
			{
				...entry,
				compat: { supportsStore: false },
				models: [model, { id: "m2", name: "Two", reasoning: true, contextWindow: 5, baseUrl: "http://other:1/v1" }],
				modelOverrides: { m1: { cost: { input: 2 }, compat: { supportsDeveloperRole: false } } },
			},
			[],
		),
	);
	assert.deepEqual(JSON.parse(JSON.stringify(made.models)), [
		{
			id: "m1",
			name: "m1",
			api: "openai-completions",
			provider: "mine",
			baseUrl: "http://127.0.0.1:9/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 2, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 16384,
			compat: { supportsStore: false, supportsDeveloperRole: false },
		},
		{
			id: "m2",
			name: "Two",
			api: "openai-completions",
			provider: "mine",
			baseUrl: "http://other:1/v1",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 5,
			maxTokens: 16384,
			compat: { supportsStore: false },
		},
	]);
	assert.deepEqual(made.addresses, ["localhost:9", "other:1"]);
	assert.ok(!JSON.stringify(made.models).includes(KEY));
});

it("extends the built-in provider an entry is named after", () => {
	const base = [
		{
			...ok(checkEntry("anthropic", { ...entry, api: "anthropic-messages" }, [])).models[0]!,
			id: "known",
			baseUrl: "https://a.example",
		},
	];
	const made = ok(checkEntry("anthropic", { apiKey: KEY, modelOverrides: { known: { name: "Mine" } } }, base));
	assert.deepEqual(
		made.models.map(({ id, name, baseUrl }) => [id, name, baseUrl]),
		[["known", "Mine", "https://a.example"]],
	);
	assert.deepEqual(made.addresses, ["a.example:443"]);
});

it("refuses an entry it can't use, saying where and never what", () => {
	const bad: Record<string, unknown> = {
		text: KEY,
		"no models": { ...entry, models: [] },
		"no address": { ...entry, baseUrl: undefined },
		"no http": { ...entry, baseUrl: `ftp://${KEY}` },
		"unknown api": { ...entry, api: KEY },
		"no api": { ...entry, api: undefined },
		twice: { ...entry, models: [model, model] },
		"key of a model": { ...entry, models: [{ ...model, apiKey: KEY }] },
		"variable in a model's header": { ...entry, models: [{ ...model, headers: { a: "$KEY" } }] },
		"wrong type": { ...entry, headers: { a: { b: KEY } } },
		"key no text": { ...entry, apiKey: [KEY] },
		"user in the address": { ...entry, baseUrl: `http://${KEY}@a.example/v1` },
		"password in a model's address": { ...entry, models: [{ ...model, baseUrl: `http://u:${KEY}@a.example/v1` }] },
		"key as a header's name": { ...entry, headers: { [KEY]: 3 } },
		"key as a compat field": { ...entry, compat: { [KEY]: true, supportsStore: KEY } },
		"key as an override's model": { ...entry, modelOverrides: { [KEY]: { name: 3 } } },
		"key as a level": { ...entry, models: [{ ...model, samplingParamsByThinkingLevel: { [KEY]: KEY } }] },
	};
	for (const [what, value] of Object.entries(bad)) {
		const checked = checkEntry("mine", JSON.parse(JSON.stringify(value)), []);
		assert.equal(checked.kind, "refused", what);
		assert.ok(!JSON.stringify(checked).includes(KEY), what);
	}
	assert.equal(checkEntry("a\nb", entry, []).kind, "refused");
});

it("knows one address in its other spellings", () => {
	for (const url of [
		"http://127.0.0.1:9",
		"http://[::1]:9/v1",
		"HTTP://LOCALHOST:9",
		"http://localhost.:9",
		"http://127.1:9",
	])
		assert.equal(addressOf(url), "localhost:9", url);
	assert.equal(addressOf("https://Gate.example./v1"), "gate.example:443");
	assert.equal(addressOf("https://127.0.0.1.example"), "127.0.0.1.example:443");
});

it("reads a key's text as pi does", () => {
	assert.deepEqual(parseValue("!op read x"), { command: "op read x" });
	// biome-ignore lint/suspicious/noTemplateCurlyInString: pi's own syntax.
	assert.deepEqual(parseValue("a$B${C}$$d$!e$ ${1}"), [
		"a",
		{ name: "B" },
		{ name: "C" },
		"$",
		"d",
		"!",
		"e",
		"$",
		" ",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: pi's own syntax.
		"${1}",
	]);
});
