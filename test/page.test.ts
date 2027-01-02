// The settings page in a real browser, against a config folder the test writes. Needs CHROMIUM_BIN; screenshots go to
// PI_ROAM_SHOTS.

import "./isolated.ts";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, openPage, owner, PHONE, SHOTS } from "@earendil-works/pi-roam/v1/testing";
import { CliConfig, CliMcp } from "../contract.ts";
import { AGENT_DIR } from "./isolated.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const skip = process.env.CHROMIUM_BIN === undefined ? "needs CHROMIUM_BIN" : false;

it("shows which context file can't be read, and the rest of the page", { skip }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pi-cli-config-"));
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(async () => {
		process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
		await rm(dir, { recursive: true, force: true });
	});
	await writeFile(join(dir, "settings.json"), JSON.stringify({ codemode: { mode: "only" }, steeringMode: "all" }));
	const file = join(dir, "AGENTS.md");
	await writeFile(file, "Be brief.\n");
	await chmod(file, 0o000);
	const page = await openPage({ plugins: [ROOT], as: owner, viewport: DESKTOP }, context);
	try {
		const { browser, server } = page;
		const [pi, thing] = await server.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: CliConfig.name });
			return [await (await ctx.get(Things, {})).pi({}, ctx), await until(one.thing, (id) => id !== "", ctx)];
		}, context);
		for (const [size, viewport] of [
			["1280", { ...DESKTOP, width: 1280 }],
			["390", { ...PHONE, width: 390 }],
		] as const) {
			await browser.size(viewport);
			await page.open(`/w/${pi}/t/${thing}/settings`);
			await browser.wait(`document.body.innerText.includes(${JSON.stringify(file)})`);
			await browser.screenshot(join(SHOTS, `unread-${size}.png`));
			const text = await browser.text("body");
			assert.ok(text.includes(`${file} can't be read.`), text);
			for (const part of ["codemode.mode: only", "steeringMode: all", join(dir, "settings.json")])
				assert.ok(text.includes(part), `${part} in ${text}`);
			assert.ok(await browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), "no sideways scroll");
		}
		assert.deepEqual(browser.errors, []);
	} finally {
		await page.close(context);
	}
});

it("shows what became of each entry of models.json, and no key", { skip }, async () => {
	const file = join(AGENT_DIR, "models.json");
	const entry = {
		baseUrl: "http://127.0.0.1:9/v1",
		api: "openai-completions",
		apiKey: "sk-fake",
		models: [{ id: "m" }],
	};
	const { apiKey: _, ...open } = entry;
	await writeFile(file, JSON.stringify({ providers: { mine: entry, open, wrong: { ...entry, api: "sk-fake" } } }));
	const auth = join(AGENT_DIR, "auth.json");
	await writeFile(
		auth,
		JSON.stringify({ open: { type: "api_key", key: "sk-fake" }, signed: { type: "oauth", access: "sk-fake" } }),
	);
	const page = await openPage({ plugins: [ROOT], as: owner, viewport: { ...PHONE, width: 390 } }, context);
	try {
		const { browser, server } = page;
		const [pi, thing] = await server.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: CliConfig.name });
			return [await (await ctx.get(Things, {})).pi({}, ctx), await until(one.thing, (id) => id !== "", ctx)];
		}, context);
		await page.open(`/w/${pi}/t/${thing}/settings`);
		await browser.wait('document.body.innerText.includes("Use the models of models.json")');
		assert.ok(!(await browser.text("body")).includes("In use."), "off at first");
		const press = (label: string) =>
			browser.evaluate(
				`[...document.querySelectorAll('[role="switch"], input[type="checkbox"]')].find((one) => (one.closest("label") ?? one.parentElement.parentElement).innerText.includes(${JSON.stringify(label)})).click()`,
			);
		await press("models.json");
		await browser.wait('document.body.innerText.includes("In use.")');
		const text = await browser.text("body");
		await browser.screenshot(join(SHOTS, "models-390.png"));
		assert.ok(text.includes("Not used: it has no key."), text);
		assert.ok(text.includes("Not used, invalid:"), text);
		await press("auth.json");
		await browser.wait('document.body.innerText.includes("signed. Sign in")');
		await browser.wait('!document.body.innerText.includes("it has no key")');
		await browser.screenshot(join(SHOTS, "auth-390.png"));
		assert.ok(!(await browser.evaluate<string>("document.documentElement.outerHTML")).includes("sk-fake"));
		assert.ok(await browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), "no sideways scroll");
		assert.deepEqual(browser.errors, []);
	} finally {
		await page.close(context);
		await rm(file);
		await rm(auth);
	}
});

for (const colorScheme of ["light", "dark"] as const)
	it(`shows each server of mcp.json, what became of it and no credential, ${colorScheme}`, { skip }, async () => {
		const file = join(AGENT_DIR, "mcp.json");
		const fake = {
			command: process.execPath,
			args: [fileURLToPath(new URL("./fake-mcp-server.ts", import.meta.url))],
		};
		const web = { url: "http://127.0.0.1:9/mcp" };
		const mcpServers = {
			semble: fake,
			website: web,
			signed: { ...web, headers: { Authorization: "Bearer sk-fake" } },
			tracker: { ...fake, env: { KEY: "sk-fake" } },
			paused: { ...web, enabled: false },
			wrong: { url: "sk-fake" },
		};
		await writeFile(file, JSON.stringify({ mcpServers }));
		const page = await openPage({ plugins: [ROOT], as: owner, viewport: DESKTOP, colorScheme }, context);
		try {
			const { browser, server } = page;
			const [pi, thing] = await server.host.root(async (ctx) => {
				const one = await ctx.get(OneThing, { kind: CliMcp.name });
				return [await (await ctx.get(Things, {})).pi({}, ctx), await until(one.thing, (id) => id !== "", ctx)];
			}, context);
			const press = (label: string) =>
				browser.evaluate(
					`[...document.querySelectorAll('[role="switch"], input[type="checkbox"]')].find((one) => (one.closest("label") ?? one.parentElement.parentElement).innerText.includes(${JSON.stringify(label)})).click()`,
				);
			await page.open(`/w/${pi}/t/${thing}/settings`);
			await browser.wait('document.body.innerText.includes("tracker")');
			assert.ok(!(await browser.text("body")).includes("In use here."), "off at first");
			await press("Use MCP servers of mcp.json");
			await browser.wait(
				`[...document.querySelectorAll('[role="switch"], input[type="checkbox"]')].some((one) => !one.disabled && one.getAttribute("aria-disabled") !== "true" && (one.closest("label") ?? one.parentElement.parentElement).innerText.includes("semble"))`,
			);
			await press("semble");
			await browser.wait('document.body.innerText.includes("In use here.")');
			for (const [size, viewport] of [
				["1280", { ...DESKTOP, width: 1280 }],
				["390", { ...PHONE, width: 390 }],
			] as const) {
				await browser.size(viewport);
				await page.open(`/w/${pi}/t/${thing}/settings`);
				await browser.wait('document.body.innerText.includes("In use here.")');
				await browser.screenshot(join(SHOTS, `mcp-${size}-${colorScheme}.png`));
				assert.ok(
					await browser.evaluate("document.documentElement.scrollWidth <= innerWidth"),
					"no sideways scroll",
				);
			}
			const text = await browser.text("body");
			for (const part of [
				'"headers" holds a credential',
				"it needs environment variables",
				"switched off in mcp.json",
				"Not used, invalid:",
			])
				assert.ok(text.includes(part), `${part} in ${text}`);
			assert.ok(!(await browser.evaluate<string>("document.documentElement.outerHTML")).includes("sk-fake"));
			assert.deepEqual(browser.errors, []);
		} finally {
			await page.close(context);
			await rm(file);
		}
	});
