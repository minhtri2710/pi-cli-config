// The settings page in a real browser, against a config folder the test writes. Needs CHROMIUM_BIN; screenshots go to
// PI_ROAM_SHOTS.
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, openPage, owner, PHONE, SHOTS } from "@earendil-works/pi-roam/v1/testing";
import { CliConfig } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const skip = process.env.CHROMIUM_BIN === undefined ? "needs CHROMIUM_BIN" : false;

it("shows which context file can't be read, and the rest of the page", { skip }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pi-cli-config-"));
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(async () => {
		delete process.env.PI_CODING_AGENT_DIR;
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
