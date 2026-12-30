import "./isolated.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("./", import.meta.url));

it("keeps every test off this machine's own Pi CLI folder", () => {
	for (const name of readdirSync(DIR).filter((file) => file.endsWith(".test.ts"))) {
		const text = readFileSync(`${DIR}${name}`, "utf8");
		assert.equal(/^import .*$/m.exec(text)?.[0], 'import "./isolated.ts";', `${name}: its first import`);
		assert.ok(!/delete process\.env/.test(text), `${name}: deletes no variable`);
	}
	const { scripts } = JSON.parse(readFileSync(`${DIR}../package.json`, "utf8"));
	assert.match(scripts.test, /^PI_CODING_AGENT_DIR= HOME="\$\(mktemp -d\)" node /, "the test command's own guard");
});
