// A request of the Pi CLI's model providers, without a Pi: what is sent, and what an error keeps.
import "./isolated.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, it } from "node:test";
import type { Api, Model } from "@earendil-works/pi-roam/v1";
import { COMPATIBLE_APIS } from "@earendil-works/pi-roam/v1/providers";
import { boundTo, checkEntry } from "../src/cli-models.ts";
import { cliProvider } from "../src/requests.ts";

const PATH = "sk-fake-path+1111";
const QUERY = "sk-fake-query-2222";
const BARE = "sk-fake-bare-3333";
let port = 0;
let sent = 0;
const server = createServer((request, response) => {
	sent++;
	response.writeHead(404, { "content-type": "text/plain" });
	const names = [...new URL(request.url ?? "", "http://a").searchParams.keys()];
	response.end(
		`Unsupported api-version. Cannot POST ${request.url} ${decodeURIComponent(request.url ?? "")} ${names.join(" ")}`,
	);
});
before(async () => {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
});
after(() => {
	server.closeAllConnections();
	server.close();
});

const modelAt = (baseUrl: string, api: string, more: object = {}): Model<Api> => {
	const checked = checkEntry("mine", { baseUrl, api, apiKey: "sk-fake-key", models: [{ id: "m", ...more }] }, []);
	assert.ok(checked.kind === "ok");
	return checked.entry.models[0]!;
};
const errorOf = async (model: Model<Api>, bound: Model<Api>): Promise<string> => {
	const context = { messages: [{ role: "user", content: "Hi", timestamp: 1 }] } as never;
	const options = { apiKey: "sk-fake-key", env: boundTo([bound]), maxRetries: 0 };
	for await (const event of cliProvider().streamSimple(model, context, options))
		if (event.type === "error") return JSON.stringify(event.error);
	return "";
};

it("keeps a key in the address's path or query out of every API's errors", async () => {
	for (const api of COMPATIBLE_APIS) {
		const model = modelAt(
			`http://127.0.0.1:${port}/${encodeURIComponent(PATH)}/v1?key=${QUERY}&api-version=2024&${BARE}`,
			api,
		);
		const before = sent;
		const error = await errorOf(model, model);
		assert.ok(sent > before, `${api}: sent`);
		assert.ok(error.includes("errorMessage"), api);
		for (const secret of [PATH, encodeURIComponent(PATH), QUERY, BARE])
			assert.ok(!error.includes(secret), `${api}: ${error}`);
		assert.ok(error.includes("Unsupported api-version."), `${api}: a parameter's name stays: ${error}`);
	}
});

it("sends nothing when the model is not of the key's reading of the file", async () => {
	const old = modelAt(`http://127.0.0.1:${port}/v1`, "openai-completions");
	const others = [
		modelAt("http://127.0.0.1:9/v1", "openai-completions"),
		modelAt(old.baseUrl, "openai-responses"),
		modelAt(old.baseUrl, old.api, { headers: { a: "new" } }),
		{ ...old, id: "another" },
	];
	for (const now of others) {
		const before = sent;
		assert.match(await errorOf(old, now), /models\.json changed/);
		assert.equal(sent, before);
	}
});
